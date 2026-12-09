import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { performance } from "node:perf_hooks";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { activeOffers, automaticModels, rankedModels } from "../../shared/catalog";
import { cloudflareBaseUrl } from "../../shared/cloudflare";
import type { Benchmarks } from "../../shared/benchmarks";
import type { ChatEvent, ModelSpeed, ReplySpeed, RouterStats } from "../../shared/api";
import type { Catalog, Limits } from "../../shared/catalog-schema";
import type { KeyId } from "../../shared/providers";
import type { ConnectService } from "../connect-service";
import { isLocalEndpoint } from "../../shared/local-endpoint";
import { ProviderHealth } from "./health";
import { requestTools, TextToolCalls } from "./text-tools";
import { estimateTokens, LOCAL_FIRST_TOKEN_MS, LOCAL_HEARTBEAT_MS, LOCAL_PROGRESS_STALL_MS, LOCAL_STALL_MS, LocalWait, promptProgress } from "./local-wait";
import { parseKeyCredits } from "./quotas";
import { describeRejection } from "./rejection";
import { readReplyUsage } from "./reply-usage";
import { CompletionStream, errorPrefix, providerNotice, replyModel, replyText, responseChunks, sseFrames, writeChunk } from "./response-stream";
import { ProviderSlots } from "./slots";

type Route = Omit<Extract<ChatEvent, { type: "route" }>, "type">;
export const FREE_FIRST_BYTE_MS = 45_000;
type Completion = Record<string, unknown> & { model: string; messages: unknown[] };
type Candidate = {
  modelId: string;
  provider: { id: KeyId; name: string; baseUrl: string };
  upstreamId: string;
  limits?: Limits;
  needsKey: boolean;
};
type Started = (response: Response, averageMs: number, answeredModel?: string) => void;

interface RouterOptions {
  catalog: () => Catalog;
  benchmarks?: () => Benchmarks | undefined;
  key: (id: KeyId) => string | undefined;
  cloudflareAccount?: (id: KeyId) => string | undefined;
  personal?: ConnectService["personalRoutes"];
  customIds?: () => KeyId[];
  legacyModel?: (id: string) => string | undefined;
  health: ProviderHealth;
  /** Ручной порядок источников и закреплённые за моделями источники (из настроек). */
  priority?: () => { order: readonly string[]; pins: Readonly<Record<string, string>> };
  auto?: () => boolean;
  firstByteMs?: number;
  stallMs?: number;
  waitBudgetMs?: number;
  slotWaitMs?: number;
  /** Паузы между повторами своего ключа после временного сбоя (5xx, обрыв сети, нет первого байта). */
  personalRetryMs?: readonly number[];
  /** Сколько ждать первый токен от модели на этом компьютере или в локальной сети (из настроек). */
  localFirstTokenMs?: () => number;
  /** Какой адрес считать локальным; по умолчанию — этот компьютер и частные сети. */
  localEndpoint?: (baseUrl: string) => boolean;
  localStallMs?: number;
  progressStallMs?: number;
  heartbeatMs?: number;
  onProgress?: (event: Omit<Extract<ChatEvent, { type: "model-progress" }>, "type">) => void;
  onActivity?: (sessionId: string) => void;
  onWait?: (event: Omit<Extract<ChatEvent, { type: "route-wait" }>, "type">) => void;
  onRoute?: (event: Route) => void;
  onExhausted?: (event: Extract<ChatEvent, { type: "route-exhausted" }>) => void;
  onSpeed?: (event: Extract<ChatEvent, { type: "reply-speed" }>) => void;
  onReplyCache?: (sessionId: string, cachePercent?: number) => void;
  onStats?: (stats: RouterStats) => void;
}

class RequestError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

/** Что именно случилось при последней неудачной попытке — чтобы в ошибке была причина, а не «проверьте соединение». */
type Failure = { detail?: string };

function shortText(text: string, limit = 160) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? flat.slice(0, limit - 1) + "…" : flat;
}

function upstreamDetail(status: number, body: string) {
  let message: unknown;
  try {
    const parsed = JSON.parse(body);
    message = parsed?.error?.message ?? parsed?.message ?? parsed?.error;
  } catch { message = body; }
  const text = typeof message === "string" ? shortText(message) : "";
  return "ответ " + status + (text ? ": " + text : "");
}

/** Меняется, когда в потоке появился ответ: текст, рассуждение, вызов инструмента или завершение. */
function answerMark(stream: CompletionStream) {
  return stream.text.length + "/" + stream.reasoning + "/" + stream.tools + "/" + stream.finished + "/" + stream.done;
}

function streamBroken(failure: Failure) {
  return "Поток ответа оборвался" + (failure.detail ? " (" + failure.detail + ")" : "") + ".";
}

function networkDetail(error: unknown) {
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  if (typeof cause?.code === "string") return "сеть: " + cause.code;
  return error instanceof Error && error.message ? shortText(error.message) : "соединение оборвалось";
}

/** Столько разных источников подряд должны отклонить запрос (4xx), чтобы считать, что дело в самом запросе. */
const MAX_REJECTIONS = 4;

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

async function readCompletion(req: IncomingMessage): Promise<Completion> {
  const limit = 20 * 1024 * 1024;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413, "Запрос превышает 20 МБ.");
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* Invalid JSON. */ }
  if (!body || typeof body.model !== "string" || !Array.isArray(body.messages)) {
    throw new RequestError(400, "Укажите модель и сообщения.");
  }
  return body;
}

/**
 * Заглушка reasoning_content для вызовов инструментов в текущем ходе (после последнего сообщения пользователя).
 * Сообщения копируются: тот же запрос может уйти другим источникам, которым это поле не нужно.
 */
function withReasoning(upstream: Completion) {
  const lastUser = upstream.messages.findLastIndex(message => (message as { role?: unknown })?.role === "user");
  let changed = false;
  upstream.messages = upstream.messages.map((message, index) => {
    const value = message as { role?: unknown; tool_calls?: unknown; reasoning_content?: unknown };
    if (index <= lastUser || value?.role !== "assistant" || !Array.isArray(value.tool_calls) || !value.tool_calls.length ||
      typeof value.reasoning_content === "string" && value.reasoning_content) return message;
    changed = true;
    return { ...value, reasoning_content: "(reasoning omitted)" };
  });
  return changed;
}

export class Router {
  readonly token = randomBytes(32).toString("base64url");
  private endpoint?: string;
  private turns = new Map<string, { sessionId: string; auto: boolean; preferredModel?: string; error?: string }>();
  private slots = new ProviderSlots();
  private noStreamOptions = new Set<KeyId>();
  private noProgress = new Set<KeyId>();
  private needsReasoning = new Set<KeyId>();
  /** Сколько запросов сейчас идёт на каждый локальный сервер (host:port). */
  private localRequests = new Map<string, number>();
  private sticky = new Map<string, KeyId>();
  private lastRoutes = new Map<string, Candidate>();
  private server = createServer((req, res) => {
    void this.handle(req, res).catch((error: unknown) => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else json(res, error instanceof RequestError ? error.status : 500, {
        error: error instanceof RequestError
          ? { message: error.message, ...(error.code ? { code: error.code } : {}) }
          : { message: "Внутренняя ошибка маршрутизатора." }
      });
    });
  });

  constructor(private readonly options: RouterOptions) {}

  private isLocal(baseUrl: string) {
    return (this.options.localEndpoint ?? isLocalEndpoint)(baseUrl);
  }

  get baseUrl(): string {
    if (!this.endpoint) throw new Error("Маршрутизатор ещё не запущен.");
    return this.endpoint;
  }

  async start(): Promise<void> {
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("Не удалось запустить маршрутизатор.");
    this.endpoint = "http://127.0.0.1:" + address.port + "/v1";
  }

  async close(): Promise<void> {
    if (this.server.listening) {
      const closed = new Promise<void>((resolve, reject) =>
        this.server.close(error => error ? reject(error) : resolve()));
      this.server.closeAllConnections();
      await closed;
    }
    await this.options.health.flush();
  }

  setTurn(context: { sessionId: string; auto: boolean; preferredModel?: string }): void {
    this.turns.set(context.sessionId, context);
  }

  clearTurn(sessionId: string) {
    this.turns.delete(sessionId);
  }

  turnError(sessionId: string) {
    return this.turns.get(sessionId)?.error;
  }

  reportSpeed(sessionId: string, modelId: string, providerId: ModelSpeed["providerId"], speed: ReplySpeed, live = false) {
    const modelSpeed = live ? undefined : this.options.health.recordSpeed(modelId, providerId, speed.tokensPerSecond, { sessionId, speed });
    this.options.onSpeed?.({ type: "reply-speed", sessionId, speed, live, modelSpeed });
  }

  resetProvider(id: KeyId) {
    this.options.health.reset(id);
    this.slots.reset(id);
    this.noStreamOptions.delete(id);
    this.noProgress.delete(id);
    this.needsReasoning.delete(id);
  }

  stats(): RouterStats {
    this.refreshOpenRouter();
    return this.currentStats();
  }

  private currentStats() {
    const customIds = this.options.customIds?.() ?? this.options.personal?.().map(route => route.provider.id);
    return this.options.health.stats(this.options.catalog(), customIds);
  }

  private publishStats() {
    this.options.onStats?.(this.currentStats());
  }

  private refreshOpenRouter() {
    const key = this.options.key("openrouter");
    if (!key || !this.options.health.beginCreditsCheck()) return;
    void fetch("https://openrouter.ai/api/v1/key", {
      headers: { authorization: "Bearer " + key }, redirect: "error", signal: AbortSignal.timeout(8000)
    }).then(async response => {
      if (!response.ok) { await response.body?.cancel(); return; }
      const credits = parseKeyCredits(await response.json());
      if (credits && this.options.key("openrouter") === key) {
        this.options.health.setCredits(credits);
        this.publishStats();
      }
    }).catch(() => { /* Keep the last credit reading during connection failures. */ });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const actual = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from("Bearer " + this.token);
    if (req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== new URL(this.baseUrl).host ||
      actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new RequestError(401, "Требуется доступ к локальному маршрутизатору.");
    }
    const catalog = this.options.catalog();
    if (req.method === "GET" && req.url === "/v1/models") {
      json(res, 200, {
        object: "list",
        data: [{ id: "auto", vendor: "vsemkod" }, ...rankedModels(catalog),
          ...(this.options.personal?.().map(({ model }) => ({ id: model.id, vendor: model.providerName })) ?? [])].map(model => ({
          id: model.id, object: "model", created: Math.floor(Date.parse(catalog.generatedAt) / 1000), owned_by: model.vendor
        }))
      });
      return;
    }
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      throw new RequestError(404, "Эндпоинт не найден.");
    }
    const cancel = new AbortController();
    res.once("close", () => cancel.abort());
    const header = req.headers["x-vsemkod-session"] ?? req.headers["x-opencode-session-id"] ?? req.headers["x-session-id"];
    const parent = req.headers["x-opencode-parent-session-id"];
    const sessionId = typeof header === "string" ? header.slice(0, 250) : undefined;
    const parentContext = typeof parent === "string" ? this.turns.get(parent) : undefined;
    const context = (sessionId ? this.turns.get(sessionId) : undefined) ?? parentContext;
    const activitySession = parentContext?.sessionId ?? context?.sessionId ?? sessionId;
    const activity = () => { if (activitySession) this.options.onActivity?.(activitySession); };
    if (context) context.error = undefined;
    try {
      const body = await readCompletion(req);
      if (context?.preferredModel && body.model === "relay") body.model = context.preferredModel;
      await this.complete(res, catalog, body, cancel.signal, activity, context?.sessionId ?? sessionId, context?.auto);
    } catch (error) {
      if (context && error instanceof RequestError) context.error = error.message;
      throw error;
    }
  }

  private candidates(catalog: Catalog, body: Completion, auto?: boolean) {
    const explicit = catalog.models.find(model => model.id === body.model);
    const personal = explicit || body.model === "auto" ? undefined : this.options.personal?.().find(route => route.model.id === body.model);
    if (personal) {
      const candidate: Candidate = {
        modelId: personal.model.id, provider: personal.provider, upstreamId: personal.upstreamId, needsKey: true
      };
      return { groups: [[candidate]], explicit, personal: true };
    }
    if (!explicit && body.model !== "auto") throw new RequestError(404, "Модель недоступна. Выберите её заново в списке моделей.");
    const alternatives = automaticModels(catalog, undefined, this.options.benchmarks?.()).filter(model => model.id !== explicit?.id);
    const models = explicit ? [explicit, ...((auto ?? this.options.auto?.() ?? false) ? alternatives : [])] : alternatives;
    const requiresTools = Array.isArray(body.tools) && body.tools.length > 0;
    const groups = models.map(model => activeOffers(catalog, model.id)
      .filter(({ offer }) => offer.free === true && (!requiresTools || offer.supportsTools))
      .flatMap(({ provider, offer }): Candidate[] => {
        const baseUrl = provider.auth.type === "cloudflare"
          ? cloudflareBaseUrl(provider.baseUrl, this.options.cloudflareAccount?.(provider.id)) : provider.baseUrl;
        if (!baseUrl) return [];
        return [{
          modelId: model.id, provider: { ...provider, baseUrl }, upstreamId: offer.providerModelId,
          limits: provider.freeLimits, needsKey: provider.auth.type !== "none"
        }];
      }));
    return { groups, explicit, personal: false };
  }

  /**
   * Порядок источников одной модели. Решает пользователь: закреплённый за моделью источник идёт первым,
   * за ним — источники в порядке из настроек. Без ручного порядка — тот, кто быстрее отдаст типичный ответ (~500 токенов).
   * Без замеров источник считается средним (25 ток/с, 2,5 с до первого токена), поэтому медленный известный
   * уступает непроверенному. Источник сессии держится ради кеша, пока он не медленнее лучшего в полтора раза.
   */
  private preferred(candidates: Candidate[], sessionId?: string) {
    const health = this.options.health;
    const first = candidates[0];
    const expected = new Map(candidates.map(candidate => [candidate,
      (health.knownLatency(candidate.provider.id, candidate.upstreamId, candidate.modelId) ?? 2500) +
      500_000 / (health.routeSpeed(candidate.provider.id, candidate.modelId) ?? 25)]));
    const best = Math.min(...expected.values());
    let sticky = first && sessionId ? this.sticky.get(sessionId + "/" + first.modelId) : undefined;
    const held = candidates.find(candidate => candidate.provider.id === sticky);
    if (held && expected.get(held)! > best * 1.5) sticky = undefined;
    const { order = [], pins = {} } = this.options.priority?.() ?? {};
    const pinned = first ? pins[first.modelId] : undefined;
    const rank = (candidate: Candidate) => {
      const index = order.indexOf(candidate.provider.id);
      return index < 0 ? order.length : index;
    };
    return candidates.toSorted((a, b) => Number(b.provider.id === pinned) - Number(a.provider.id === pinned) ||
      rank(a) - rank(b) ||
      Number(b.provider.id === sticky) - Number(a.provider.id === sticky) ||
      health.routeFailures(a.provider.id, a.upstreamId) - health.routeFailures(b.provider.id, b.upstreamId) ||
      expected.get(a)! - expected.get(b)!);
  }

  private async complete(res: ServerResponse, catalog: Catalog, body: Completion, signal: AbortSignal,
    activity: () => void, sessionId?: string, auto?: boolean) {
    if (/^[^:]+:[a-f0-9]{32}$/.test(body.model)) body.model = this.options.legacyModel?.(body.model) ?? body.model;
    const { groups, explicit, personal } = this.candidates(catalog, body, auto);
    const health = this.options.health;
    const stream = new CompletionStream();
    const blocked = new Set<string>();
    const limited = new Set<string>();
    const keyFor = ({ provider, needsKey }: Candidate) => needsKey ? this.options.key(provider.id) : undefined;
    const routeKey = ({ provider, upstreamId }: Candidate) => provider.id + "/" + upstreamId;
    let first: Candidate | undefined;
    let current: Candidate | undefined;
    let switches = 0;
    let rejection: RequestError | undefined;
    let rejections = 0;
    let timedOut = false;
    let busy = false;
    let exhausted = false;
    const reportExhausted = () => {
      if (sessionId && !exhausted && explicit && first?.modelId === explicit.id) {
        this.options.onExhausted?.({ type: "route-exhausted", sessionId, modelId: explicit.id, providerId: first.provider.id });
        exhausted = true;
      }
    };
    const waitBudget = this.options.waitBudgetMs ?? 180_000;
    // Свой ключ — единственный маршрут: подменить его нечем, поэтому временный сбой повторяем здесь же.
    const retryDelays = personal ? this.options.personalRetryMs ?? [2000, 5000, 10_000] : [];
    let retries = 0;
    let retryPersonal = false;
    let lastResult: string | undefined;
    const failure: Failure = {};
    let retryUntil: number | undefined;
    let usage: ReturnType<typeof readReplyUsage> | undefined;
    const started = performance.now();
    const speed = (live: boolean) => {
      const reply = usage?.speed(live);
      if (reply && current && sessionId) this.reportSpeed(sessionId, current.modelId, current.provider.id, reply, live);
    };
    const live = sessionId && setInterval(() => speed(true), 1000);
    try {
      search: for (;;) {
        const paused = new Map<string, Candidate>();
        for (const candidates of groups) {
          for (const candidate of this.preferred(candidates, sessionId)) {
            if (signal.aborted) return;
            const id = routeKey(candidate);
            const key = keyFor(candidate);
            if (blocked.has(id) || candidate.needsKey && !key) continue;
            const { provider, modelId, upstreamId } = candidate;
            first ??= candidate;
            const pause = health.routePause(provider.id, upstreamId);
            // Пауза после сбоя нужна, чтобы уйти на другой источник. У своего ключа другого нет: пропуск
            // гарантировал бы мгновенную ошибку на каждом повторе, поэтому к нему идём всегда.
            if (pause.remaining > 0 && !personal) {
              paused.set(id, candidate);
              if (pause.limited) limited.add(id);
              continue;
            }

            activity();
            const slot = await this.slots.acquire(provider.id, candidate.limits?.concurrent, this.options.slotWaitMs ?? 15_000, signal);
            if (!slot) { blocked.add(id); continue; }
            const continuation = current !== undefined;
            try {
              if (keyFor(candidate) !== key || !personal && health.routePause(provider.id, upstreamId).remaining > 0) {
                paused.set(id, candidate);
                continue;
              }
              const markStarted: Started = (response, averageMs, answeredModel) => {
                const previous = current ?? (body.model === "auto" && sessionId ? this.lastRoutes.get(sessionId) ?? first : first);
                const fallback = previous && (previous.modelId !== modelId || previous.provider.id !== provider.id);
                // Источник может подменить занятую модель другой бесплатной (BlockRun): в ответе приезжает её ID.
                // Подмена — когда ответившая модель есть в каталоге у этого же источника и отличается от запрошенной;
                // обычный алиас источника (pollinations называет openai-fast иначе) подменой не считается.
                const answered = answeredModel && answeredModel !== upstreamId
                  ? catalog.offers.find(offer => offer.providerId === provider.id && offer.providerModelId === answeredModel)?.modelId
                  : undefined;
                const substituted = answered && answered !== modelId ? answered : undefined;
                // Заголовки уже могли уйти раньше: пока локальная модель читает запрос, роутер подтверждает движку связь.
                if (!continuation && !res.headersSent) {
                  res.writeHead(response.status, {
                    "content-type": response.headers.get("content-type") ?? (body.stream === true ? "text/event-stream" : "application/json"),
                    "cache-control": "no-store", "x-vsemkod-model": substituted ?? modelId,
                    ...(fallback && previous.modelId !== modelId ? { "x-vsemkod-fallback-from": previous.modelId } : {})
                  });
                } else {
                  switches++;
                  activity();
                }
                current = candidate;
                if (sessionId) {
                  this.sticky.set(sessionId + "/" + modelId, provider.id);
                  this.lastRoutes.set(sessionId, candidate);
                  this.options.onRoute?.({
                    sessionId, modelId: substituted ?? modelId, providerId: provider.id, averageMs,
                    previousModelId: substituted ? modelId : fallback || continuation ? previous?.modelId : undefined,
                    previousProviderId: substituted ? provider.id : fallback || continuation ? previous?.provider.id : undefined,
                    reason: substituted ? "substituted" : continuation ? "unavailable" : fallback ? limited.has(routeKey(previous)) ? "quota" : "unavailable" : undefined,
                    midStream: continuation || undefined
                  });
                }
              };
              if (modelId !== explicit?.id) reportExhausted();
              const result = await this.attempt(res, candidate, body, key, stream, signal, slot, markStarted,
                (isSse, chunk) => {
                  usage ??= readReplyUsage(isSse, started);
                  usage.push(chunk);
                }, () => usage?.nextStream(), continuation, personal, failure, { activity, sessionId });
              if (result === undefined) {
                res.end();
                const cachePercent = usage?.finish();
                if (sessionId) this.options.onReplyCache?.(sessionId, cachePercent);
                speed(false);
                return;
              }
              if (result === "aborted") return;
              lastResult = typeof result === "string" ? result : undefined;
              // Локальная модель, не успевшая за отведённые минуты, второй раз быстрее не успеет — не повторяем.
              if (personal && !current && retries < retryDelays.length &&
                (result === "unavailable" || result === "busy" || result === "timeout" && !this.isLocal(provider.baseUrl))) {
                retryPersonal = true;
                continue;
              }
              // Отказ одного источника (400, 404, 413, 422…) не значит, что откажут все: у каждого свои лимиты
              // длины, свои ID моделей и свой разбор инструментов. Пробуем следующий, а этот в запросе больше не трогаем.
              if (result instanceof RequestError) {
                if (personal) throw result;
                rejection ??= result;
                rejections++;
              } else if (result === "quota") limited.add(id);
              else if (result === "busy") busy = true;
              else if (result === "timeout") timedOut = true;
              if (!(result instanceof RequestError) && health.routePause(provider.id, upstreamId).remaining > 0) paused.set(id, candidate);
              else blocked.add(id);
              if (current && (personal || stream.tools || stream.finished || switches >= 3)) {
                throw new RequestError(502, streamBroken(failure));
              }
              if (rejections >= MAX_REJECTIONS) break search;
            } finally { slot.release(); }
          }
        }

        if (personal) {
          if (!retryPersonal || signal.aborted) break;
          retryPersonal = false;
          await this.wait(performance.now(), retryDelays[retries++], activity, signal);
          if (signal.aborted) return;
          continue;
        }
        if (waitBudget <= 0 || signal.aborted) break;
        retryUntil ??= performance.now() + waitBudget;
        const remainingBudget = retryUntil - performance.now();
        if (remainingBudget <= 0) break;
        const next = [...paused.values()].filter(candidate => !candidate.needsKey || keyFor(candidate))
          .map(({ provider, upstreamId }) => health.routePause(provider.id, upstreamId))
          .sort((a, b) => a.remaining - b.remaining)[0];
        if (!next || next.remaining > Math.min(remainingBudget, 90_000)) break;
        if (next.remaining > 0) await this.wait(next.until, next.remaining, activity, signal, sessionId);
      }
    } finally {
      if (live) clearInterval(live);
    }

    if (signal.aborted) return;
    reportExhausted();
    if (current) throw new RequestError(502, streamBroken(failure));
    if (limited.size) throw new RequestError(429, personal ? "Квота этой модели исчерпана. Повторите позже." : "Квота бесплатных моделей исчерпана. Повторите позже.");
    if (personal && first) {
      const reason = failure.detail ? " (" + failure.detail + ")" : "";
      throw new RequestError(lastResult === "timeout" ? 504 : lastResult === "busy" ? 429 : 502,
        first.provider.name + " не ответил" + reason + ". Попыток: " + (retries + 1) + ". Повторите запрос чуть позже.");
    }
    if (busy) throw new RequestError(429, "У провайдера слишком много одновременных запросов. Повторите позже.");
    if (timedOut) throw new RequestError(504, "Провайдер не ответил вовремя. Повторите запрос или выберите другую модель.");
    if (rejection) throw rejections > 1
      ? new RequestError(rejection.status, rejection.message + " Остальные проверенные источники тоже отказали.", rejection.code)
      : rejection;
    if (first) throw new RequestError(502, "Провайдеры не ответили" + (failure.detail ? " (последняя ошибка — " + failure.detail + ")" : "") +
      ". Повторите позже или выберите другую модель.");
    throw new RequestError(503, "Для этой модели сейчас нет доступной бесплатной раздачи.");
  }

  /** Без sessionId ожидание не показывается в чате как «все бесплатные источники на паузе» — только держит сессию живой. */
  private async wait(until: number, ms: number, activity: () => void, signal: AbortSignal, sessionId?: string) {
    if (sessionId) this.options.onWait?.({ sessionId, until });
    activity();
    const pulse = setInterval(activity, 1000);
    try { await delay(ms, undefined, { signal }); }
    catch (error) { if (!signal.aborted) throw error; }
    finally {
      clearInterval(pulse);
      if (sessionId) this.options.onWait?.({ sessionId, until: null });
    }
  }

  private async attempt(res: ServerResponse, candidate: Candidate, body: Completion, key: string | undefined, stream: CompletionStream,
    signal: AbortSignal, slot: NonNullable<Awaited<ReturnType<ProviderSlots["acquire"]>>>, markStarted: Started,
    observe: (isStream: boolean, chunk: Uint8Array) => void, nextStream: () => void, continuation: boolean, personal: boolean,
    failure: Failure, turn: { activity: () => void; sessionId?: string }) {
    const { provider, modelId, upstreamId, needsKey, limits } = candidate;
    // Поле model читаем на каждую попытку: ответ предыдущей попытки не должен протечь в отчёт об этой.
    stream.model = undefined;
    const health = this.options.health;
    const currentKey = () => slot.isCurrent() && (!needsKey || this.options.key(provider.id) === key);
    health.request(provider.id, upstreamId);
    const started = performance.now();
    const deadline = new AbortController();
    // Модель на этом компьютере или в локальной сети: первый токен ждём минутами, а не секундами.
    const local = personal && this.isLocal(provider.baseUrl);
    const localFirstTokenMs = local ? this.options.localFirstTokenMs?.() ?? LOCAL_FIRST_TOKEN_MS : 0;
    const firstByteMs = local ? localFirstTokenMs : this.options.firstByteMs ?? (personal ? 35_000 : FREE_FIRST_BYTE_MS);
    const stallMs = local ? this.options.localStallMs ?? LOCAL_STALL_MS : this.options.stallMs ?? (personal ? 90_000 : 60_000);
    const upstream: Completion = { ...body, model: upstreamId };
    const tools = requestTools(body);
    if (continuation && stream.text) upstream.messages = [...body.messages, { role: "assistant", content: stream.text },
      { role: "user", content: "Продолжи свой предыдущий ответ ровно с места, где он оборвался. Не повторяй уже написанное и ничего не объясняй." }];
    if (body.stream === true) {
      if (this.noStreamOptions.has(provider.id)) delete upstream.stream_options;
      else upstream.stream_options ??= { include_usage: true };
      // llama.cpp сообщает, сколько токенов запроса уже прочитано; остальные серверы это поле игнорируют.
      if (local && !this.noProgress.has(provider.id)) upstream.return_progress = true;
    }
    if (this.needsReasoning.has(provider.id)) withReasoning(upstream);
    // Один сервер обычно читает запросы по очереди: соседние запросы нужны, чтобы не принять чужой прогресс за свой.
    const server = local ? new URL(provider.baseUrl).host : "";
    if (local) this.localRequests.set(server, (this.localRequests.get(server) ?? 0) + 1);
    // Сроки потока с локальной моделью ведёт LocalWait; у облачных — таймер первого байта.
    const wait = local && body.stream === true ? new LocalWait({
      firstTokenMs: localFirstTokenMs,
      progressStallMs: this.options.progressStallMs ?? LOCAL_PROGRESS_STALL_MS,
      heartbeatMs: this.options.heartbeatMs ?? LOCAL_HEARTBEAT_MS,
      others: () => (this.localRequests.get(server) ?? 1) - 1,
      expectedTokens: estimateTokens(upstream),
      abort: () => deadline.abort(),
      activity: turn.activity,
      heartbeat: () => {
        if (res.destroyed || res.writableEnded) return;
        if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-vsemkod-model": modelId });
        res.write(": vsemkod: модель читает запрос\n\n");
      },
      report: event => { if (turn.sessionId) this.options.onProgress?.({ sessionId: turn.sessionId, ...event }); }
    }) : undefined;
    const timer = wait ? undefined : setTimeout(() => deadline.abort(), firstByteMs);
    wait?.start();
    const forward = () => fetch(provider.baseUrl.replace(/\/+$/, "") + "/chat/completions", {
      method: "POST", redirect: "error", signal: AbortSignal.any([signal, deadline.signal]),
      headers: {
        "content-type": "application/json", accept: body.stream ? "text/event-stream" : "application/json",
        ...(key ? { authorization: "Bearer " + key } : {})
      },
      body: JSON.stringify(upstream)
    });
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let waitingForFirst = true;
    try {
      let response = await forward();
      let detail: string | undefined;
      if (response.status === 400) {
        detail = await errorPrefix(response);
        const lower = detail.toLowerCase();
        let retry = false;
        if (upstream.stream_options !== undefined && lower.includes("stream_options")) {
          if (currentKey()) this.noStreamOptions.add(provider.id);
          delete upstream.stream_options;
          retry = true;
        }
        if (upstream.return_progress !== undefined && lower.includes("return_progress")) {
          if (currentKey()) this.noProgress.add(provider.id);
          delete upstream.return_progress;
          retry = true;
        }
        // DeepSeek в режиме размышлений отказывает, если у вызова инструмента в текущем ходе нет reasoning_content,
        // например когда предыдущий шаг сделала другая модель.
        if (lower.includes("reasoning_content") && withReasoning(upstream)) {
          if (currentKey()) this.needsReasoning.add(provider.id);
          retry = true;
        }
        if (retry) {
          detail = undefined;
          response = await forward();
        }
      }
      if (currentKey()) {
        health.response(provider.id, response.headers);
        this.publishStats();
      }
      if (provider.id === "openrouter") this.refreshOpenRouter();
      if (!response.ok) {
        const status = response.status;
        const others = status === 429 ? slot.otherRequests() : 0;
        detail ??= await errorPrefix(response);
        failure.detail = upstreamDetail(status, detail);
        const account = status === 402 || status === 429 &&
          /insufficient|credits|balance|daily|per day|quota exceeded|limit reached/i.test(detail);
        // Kilo без ключа отвечает 401 на модель «только после входа»: закрыта одна модель, а не весь источник.
        const locked = (status === 401 || status === 403) && /paid_model_auth_required|sign in to use this model/i.test(detail);
        const rejected = (status === 401 || status === 403) && !locked;
        const concurrent = status === 429 && !account && others > 0;
        const refusal = !rejected && !locked && status !== 402 && status !== 408 && status !== 429 && status < 500
          ? describeRejection(provider.name, status, detail) : undefined;
        if (signal.aborted) return "aborted";
        if (currentKey()) {
          if (concurrent) slot.learn(others);
          // Исчезнувшую у источника модель отодвигаем; отказ из-за содержимого запроса источник не портит.
          health.error(provider.id, upstreamId,
            rejected ? "rejected" : account ? "account" : concurrent ? "concurrent" : status === 429 ? "quota" :
            locked || status === 408 || status >= 500 || status === 404 || refusal?.kind === "model" ? "unavailable" : undefined,
            response.headers.get("retry-after"), detail);
        }
        if (concurrent) return "busy";
        if (status === 402 || status === 429) return "quota";
        if (status === 408 || status === 504) return "timeout";
        if (status >= 500 || locked) return "unavailable";
        if (!refusal) return new RequestError(status, provider.name + " отклонил доступ к модели.");
        return new RequestError(status, refusal.message, refusal.kind === "context" ? "context_length_exceeded" : undefined);
      }
      if (!response.body) throw new Error("Пустой ответ.");
      reader = response.body.getReader();
      const first = await reader.read();
      if (first.done) throw new Error("Пустой ответ.");
      clearTimeout(timer);
      // У локальной модели первый байт — ещё не ответ: это может быть сердцебиение или прогресс чтения.
      if (!wait) waitingForFirst = false;
      const elapsed = performance.now() - started;
      const averageMs = currentKey() ? health.firstByte(provider.id, modelId, elapsed, upstreamId) : elapsed;
      const chunks = responseChunks(reader, first.value, deadline, wait ? () => wait.done ? stallMs : Infinity : stallMs);
      const contentType = response.headers.get("content-type");
      const isSse = body.stream === true && (!contentType || contentType.includes("text/event-stream"));
      const notice = () => {
        if (currentKey()) health.error(provider.id, upstreamId, "account", null);
        return "quota" as const;
      };
      if (isSse) {
        const textTools = tools.size ? new TextToolCalls(tools) : undefined;
        let opened = false;
        const restart = continuation && !stream.text;
        const textStart = stream.text.length;
        const held: string[] = [];
        for await (const frame of sseFrames(chunks)) {
          const progress = wait && !wait.done ? promptProgress(frame) : undefined;
          if (progress) wait!.progress(progress);
          const before = wait && !wait.done ? answerMark(stream) : undefined;
          const output = stream.event(frame, continuation);
          if (!output) continue;
          if (wait && !wait.done) {
            // Сердцебиение и прогресс чтения подтверждают только связь; пустую роль придержим до начала ответа.
            if (answerMark(stream) === before) {
              if (!progress && !/^\s*:/.test(frame)) held.push(output);
              continue;
            }
            wait.finish();
            waitingForFirst = false;
          }
          if (!opened && !stream.tools) {
            const verdict = providerNotice(stream.text.slice(textStart));
            if (verdict === "notice") return notice();
            if (verdict === "maybe" && !stream.finished && !stream.done) { held.push(output); continue; }
          }
          if (!opened) {
            markStarted(response, averageMs, stream.model);
            if (continuation) nextStream();
            if (restart) {
              const delta = { reasoning_content: "\n\n— Источник оборвал ответ, продолжаю через " + provider.name + " —\n\n" };
              await writeChunk(res, "data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + "\n\n", signal);
            }
            opened = true;
          }
          for (const piece of [...held.splice(0), output]) {
            const ready = textTools ? textTools.push(piece) : piece;
            if (!ready) continue;
            observe(true, Buffer.from(ready));
            await writeChunk(res, ready, signal);
          }
          if (textTools?.converted) stream.tools = true;
          if (stream.done) break;
        }
        if (!stream.finished && !stream.done) throw new Error("Поток ответа оборвался.");
      } else {
        if (continuation) throw new Error("Источник не вернул поток SSE.");
        const buffers: Uint8Array[] = [];
        for await (const chunk of chunks) buffers.push(chunk);
        const result = Buffer.concat(buffers);
        if (providerNotice(replyText(result)) === "notice") return notice();
        observe(false, result);
        markStarted(response, averageMs, replyModel(result));
        if (!res.write(result)) await once(res, "drain", { signal });
      }
      if (currentKey()) health.success(provider.id, upstreamId);
    } catch (error) {
      if (signal.aborted) return "aborted";
      failure.detail = wait?.reason ?? (deadline.signal.aborted
        ? waitingForFirst ? "нет ответа " + Math.round(firstByteMs / 1000) + " с" : "поток молчал дольше " + Math.round(stallMs / 1000) + " с"
        : local && networkDetail(error) === "сеть: ECONNREFUSED"
          ? "сервер не запущен по адресу " + new URL(provider.baseUrl).host
          : networkDetail(error));
      if (currentKey()) health.error(provider.id, upstreamId, "unavailable");
      return waitingForFirst && deadline.signal.aborted ? "timeout" : "unavailable";
    } finally {
      clearTimeout(timer);
      wait?.finish();
      if (local) {
        const left = (this.localRequests.get(server) ?? 1) - 1;
        if (left > 0) this.localRequests.set(server, left);
        else this.localRequests.delete(server);
      }
      await reader?.cancel().catch(() => {});
      this.publishStats();
    }
  }
}
