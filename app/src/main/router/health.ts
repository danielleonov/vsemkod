import { z } from "zod";
import { customIdSchema, keyIdSchema, nativeIdSchema, personalIdSchema, type KeyId } from "../../shared/providers";
import type { KeyCredits, ModelLatency, ModelSpeed, ReplySpeed, RouterStats } from "../../shared/api";
import type { Catalog } from "../../shared/catalog-schema";
import { readJson, writeJson } from "../storage";
import { day, keyCredits, openRouterDaily, parseRateHeaders, providerQuota, quotaReset, rateHeaders } from "./quotas";

const counters = z.partialRecord(keyIdSchema, z.object({
  requests: z.int().nonnegative(),
  errors: z.int().nonnegative()
}));

const sample = z.object({
  modelId: z.string(), providerId: keyIdSchema, averageMs: z.number().nonnegative(), samples: z.int().positive()
});
const windows = z.partialRecord(keyIdSchema, z.array(z.number()));
const headers = z.partialRecord(keyIdSchema, rateHeaders);
const speedSample = z.object({
  modelId: z.string(), providerId: z.union([keyIdSchema, nativeIdSchema]),
  samples: z.array(z.number().positive()).min(1).max(5)
});
const recentReply = z.object({
  sessionId: z.string(), speed: z.object({ tokensPerSecond: z.number().positive(), firstTokenMs: z.number().nonnegative(), estimated: z.boolean().optional() })
});
/** Последний раз, когда источник упёрся в лимит: когда вернётся, за какой период и на сколько запросов хватило. */
const exhaustion = z.object({
  at: z.number(), until: z.number().optional(), period: z.enum(["minute", "hour", "day"]).optional(),
  model: z.string().max(300).optional(), used: z.int().nonnegative().optional()
});
const exhausted = z.partialRecord(keyIdSchema, exhaustion);
const usage = z.object({ providers: counters, ttfb: z.array(sample),
  windows: windows.optional(), headers: headers.optional(), credits: keyCredits.optional(), creditsCheckedAt: z.number().optional(), speeds: z.array(speedSample).optional(), replies: z.array(recentReply).optional(),
  exhausted: exhausted.optional() });

const recentMs = 600_000;
type Pause = { failures: number; until: number; limited: boolean };
type RouteHealth = Pause & { attemptedAt: number; averageMs?: number; samples?: number };
type Cooldown = "quota" | "unavailable" | "account" | "rejected" | "concurrent";

export class ProviderHealth {
  private counts: z.infer<typeof counters> = Object.create(null);
  private lastReplies = new Map<string, ReplySpeed>();
  private replySpeeds = new Map<string, z.infer<typeof speedSample>>();
  private firstBytes = new Map<string, z.infer<typeof sample>>();
  private windows: z.infer<typeof windows> = Object.create(null);
  private headers: z.infer<typeof headers> = Object.create(null);
  private credits?: KeyCredits;
  private creditsCheckedAt?: number;
  private exhausted: z.infer<typeof exhausted> = Object.create(null);
  private cooling = new Map<KeyId, Pause>();
  private routes = new Map<KeyId, Map<string, RouteHealth>>();
  private writes = Promise.resolve();

  constructor(private readonly path?: string, private readonly now: () => number = Date.now) {}

  async load(): Promise<void> {
    if (!this.path) return;
    const persisted = await readJson(this.path, usage);
    this.counts = Object.assign(Object.create(null), persisted?.providers ?? await readJson(this.path, counters));
    this.windows = Object.assign(Object.create(null), persisted?.windows);
    this.headers = Object.assign(Object.create(null), persisted?.headers);
    this.credits = persisted?.credits;
    this.creditsCheckedAt = persisted?.creditsCheckedAt;
    this.exhausted = Object.assign(Object.create(null), persisted?.exhausted);
    for (const entry of persisted?.replies?.slice(-1000) ?? []) this.lastReplies.set(entry.sessionId, entry.speed);
    for (const entry of persisted?.speeds ?? []) this.replySpeeds.set(entry.providerId + "/" + entry.modelId, entry);
    for (const entry of persisted?.ttfb ?? []) this.firstBytes.set(entry.providerId + "/" + entry.modelId, entry);
  }

  speeds(): ModelSpeed[] {
    return [...this.replySpeeds.values()].map(entry => this.averageSpeed(entry));
  }

  lastReply(sessionId: string) { return this.lastReplies.get(sessionId); }

  recordSpeed(modelId: string, providerId: ModelSpeed["providerId"], tokensPerSecond: number, reply?: { sessionId: string; speed: ReplySpeed }) {
    if (reply) {
      this.lastReplies.delete(reply.sessionId);
      this.lastReplies.set(reply.sessionId, reply.speed);
      if (this.lastReplies.size > 1000) this.lastReplies.delete(this.lastReplies.keys().next().value!);
    }
    const key = providerId + "/" + modelId;
    const samples = [...(this.replySpeeds.get(key)?.samples ?? []), tokensPerSecond].slice(-5);
    const entry = { modelId, providerId, samples };
    this.replySpeeds.set(key, entry);
    this.save();
    return this.averageSpeed(entry);
  }

  private averageSpeed({ modelId, providerId, samples }: z.infer<typeof speedSample>): ModelSpeed {
    return { modelId, providerId, tokensPerSecond: samples.reduce((sum, value) => sum + value, 0) / samples.length };
  }

  latencies(): ModelLatency[] {
    return [...this.firstBytes.values()].map(({ modelId, providerId, averageMs }) => ({ modelId, providerId, averageMs }));
  }

  firstByte(providerId: KeyId, modelId: string, ms: number, upstreamId?: string): number {
    if (upstreamId !== undefined) {
      const route = this.route(providerId, upstreamId);
      route.samples = (route.samples ?? 0) + 1;
      route.averageMs = (route.averageMs ?? ms) + (ms - (route.averageMs ?? ms)) / route.samples;
    }
    const key = providerId + "/" + modelId;
    const previous = this.firstBytes.get(key);
    const samples = (previous?.samples ?? 0) + 1;
    const averageMs = previous ? previous.averageMs + (ms - previous.averageMs) / samples : ms;
    this.firstBytes.set(key, { modelId, providerId, averageMs, samples });
    this.save();
    return averageMs;
  }

  ready(id: KeyId): boolean {
    const now = this.now();
    const recent = this.recentRoutes(id);
    return (this.cooling.get(id)?.until ?? 0) <= now && (!recent.length || recent.some(route => route.until <= now));
  }

  failures(id: KeyId): number {
    return (this.cooling.get(id)?.failures ?? 0) + this.recentRoutes(id).reduce((total, route) => total + route.failures, 0);
  }

  limited(id: KeyId): boolean {
    const pause = this.cooling.get(id);
    if (pause && pause.until > this.now()) return pause.limited;
    const recent = this.recentRoutes(id);
    return recent.length > 0 && recent.every(route => route.until > this.now() && route.limited);
  }

  private recentRoutes(id: KeyId) {
    return [...(this.routes.get(id)?.values() ?? [])].filter(route => route.attemptedAt > this.now() - recentMs);
  }

  private route(id: KeyId, upstreamId: string) {
    let routes = this.routes.get(id);
    if (!routes) this.routes.set(id, routes = new Map());
    let route = routes.get(upstreamId);
    if (!route) routes.set(upstreamId, route = { failures: 0, until: 0, limited: false, attemptedAt: this.now() });
    return route;
  }

  routeFailures(id: KeyId, upstreamId: string) {
    return this.routes.get(id)?.get(upstreamId)?.failures ?? 0;
  }

  routeLatency(id: KeyId, upstreamId: string, modelId: string) {
    return this.knownLatency(id, upstreamId, modelId) ?? Number.MAX_SAFE_INTEGER;
  }

  knownLatency(id: KeyId, upstreamId: string, modelId: string): number | undefined {
    return this.routes.get(id)?.get(upstreamId)?.averageMs ?? this.firstBytes.get(id + "/" + modelId)?.averageMs;
  }

  /** Средняя скорость ответа источника на этой модели, токенов в секунду; нет замеров — undefined. */
  routeSpeed(id: KeyId, modelId: string): number | undefined {
    // Замеры старых версий бывали ложными (ответ одним куском давал тысячи ток/с) — такие не учитываем.
    const samples = this.replySpeeds.get(id + "/" + modelId)?.samples.filter(value => value <= 1500) ?? [];
    return samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : undefined;
  }

  routePause(id: KeyId, upstreamId: string) {
    const provider = this.cooling.get(id);
    const route = this.routes.get(id)?.get(upstreamId);
    const until = Math.max(provider?.until ?? 0, route?.until ?? 0);
    const now = this.now();
    return {
      until,
      remaining: Math.max(0, until - now),
      limited: Boolean(provider?.limited && provider.until > now || route?.limited && route.until > now)
    };
  }

  /** Окно запросов за сутки ведём для всех: по нему видно, на сколько запросов хватило лимита. */
  request(id: KeyId, upstreamId?: string): void {
    if (upstreamId !== undefined) this.route(id, upstreamId).attemptedAt = this.now();
    (this.counts[id] ??= { requests: 0, errors: 0 }).requests++;
    const now = this.now();
    this.windows[id] = [...(this.windows[id] ?? []).filter(at => at > now - day && at <= now), now];
    this.save();
  }

  /** Лимит, в который источник упёрся и который ещё не вернулся; кончившийся лимит без известного сброса помним 15 минут, суточный — до полуночи UTC. */
  private activeExhaustion(id: KeyId, now: number) {
    const entry = this.exhausted[id];
    if (!entry) return;
    const until = entry.until ?? (entry.period === "day" ? Math.floor(entry.at / day) * day + day : entry.at + 900_000);
    return until > now ? entry : undefined;
  }

  response(id: KeyId, responseHeaders: Headers): void {
    const parsed = parseRateHeaders(responseHeaders, this.now());
    if (parsed) this.headers[id] = parsed;
    else if (this.headers[id]) delete this.headers[id];
    else return;
    this.save();
  }

  stats(catalog: Catalog, customIds: KeyId[] = []): RouterStats {
    const now = this.now();
    const result: RouterStats = {};
    const ids = new Set([...catalog.providers.map(provider => provider.id), ...personalIdSchema.options,
      ...customIds.filter(id => customIdSchema.safeParse(id).success)]);
    for (const id of ids) {
      const limits = catalog.providers.find(provider => provider.id === id)?.freeLimits ?? {};
      const entry = this.headers[id];
      const credits = id === "openrouter" ? this.credits : undefined;
      const requests = (credits && openRouterDaily(credits, this.creditsCheckedAt, this.windows[id] ?? [], now)) ??
        providerQuota(id, limits, entry, this.windows[id] ?? [], now);
      const tokens = entry?.tokens && now < (entry.tokens.resetAt ?? entry.at + day) ? entry.tokens : undefined;
      const failures = this.failures(id);
      const exhausted = this.activeExhaustion(id, now);
      if (requests || tokens || credits || failures || exhausted) result[id] = {
        requests, tokens, credits, ready: this.ready(id), limited: this.limited(id), failures, exhausted
      };
    }
    return result;
  }

  beginCreditsCheck(): boolean {
    const now = this.now();
    if (this.creditsCheckedAt !== undefined && now < this.creditsCheckedAt + 600_000) return false;
    this.creditsCheckedAt = now;
    this.save();
    return true;
  }

  setCredits(credits: KeyCredits) {
    this.credits = credits;
    this.save();
  }

  success(id: KeyId, upstreamId: string): void {
    const route = this.route(id, upstreamId);
    route.failures = 0;
    route.until = 0;
    route.limited = false;
    const provider = this.cooling.get(id);
    if (provider && provider.until <= this.now()) this.cooling.delete(id);
    const spent = this.exhausted[id];
    if (spent && (spent.model === undefined || spent.model === upstreamId)) {
      delete this.exhausted[id];
      this.save();
    }
  }

  /** detail — начало тела ошибки: из него берём, когда вернётся лимит (retryDelay, «per day» и т. п.). */
  error(id: KeyId, upstreamId: string, cooldown?: Cooldown, retryAfter?: string | null, detail = ""): void {
    (this.counts[id] ??= { requests: 0, errors: 0 }).errors++;
    if (cooldown) {
      const now = this.now();
      const account = cooldown === "account" || cooldown === "rejected";
      const state = account ? this.cooling.get(id) : this.route(id, upstreamId);
      const failures = (state?.failures ?? 0) + 1;
      const spent = cooldown === "quota" || cooldown === "account";
      const reset = spent ? quotaReset(id, detail, retryAfter, now) : undefined;
      const retryMs = reset ? (reset.until ?? NaN) - now : retryAfter && /^\d+(\.\d+)?$/.test(retryAfter.trim())
        ? Number(retryAfter) * 1000
        : (retryAfter ? Date.parse(retryAfter) - now : NaN);
      const backoff = account ? 900_000 : Math.min(300_000, 15_000 * 2 ** Math.min(failures - 1, 5));
      // Суточный лимит ждём до его сброса (до 26 часов), остальное — не дольше часа.
      const delay = Number.isFinite(retryMs) ? Math.max(0, Math.min(reset?.period === "day" ? 26 * 3_600_000 : 3_600_000, retryMs)) : backoff;
      if (spent) {
        const since = reset?.period === "minute" ? now - 60_000 : reset?.period === "hour" ? now - 3_600_000 : now - day;
        this.exhausted[id] = {
          at: now, until: reset?.until, period: reset?.period, model: account ? undefined : upstreamId,
          used: Math.max(0, (this.windows[id] ?? []).filter(at => at > since && at <= now).length - 1) || undefined
        };
      }
      const until = cooldown === "rejected" ? now + recentMs
        : cooldown === "concurrent" ? now + Math.min(3000, delay) : now + delay;
      const next = { failures, until: Math.max(until, state?.until ?? 0), limited: cooldown === "quota" || cooldown === "account" };
      if (account) this.cooling.set(id, next);
      else Object.assign(this.route(id, upstreamId), next, { attemptedAt: now });
    }
    this.save();
  }

  reset(id: KeyId) {
    this.cooling.delete(id);
    this.routes.delete(id);
    delete this.windows[id];
    delete this.headers[id];
    delete this.exhausted[id];
    if (id === "openrouter") this.credits = undefined;
    this.save();
  }

  flush(): Promise<void> { return this.writes; }

  private save(): void {
    const path = this.path;
    if (path) this.writes = this.writes.then(() => writeJson(path, {
      providers: this.counts, ttfb: [...this.firstBytes.values()], windows: this.windows, headers: this.headers,
      credits: this.credits, creditsCheckedAt: this.creditsCheckedAt,
      exhausted: Object.keys(this.exhausted).length ? this.exhausted : undefined,
      replies: this.lastReplies.size ? [...this.lastReplies].map(([sessionId, speed]) => ({ sessionId, speed })) : undefined,
      speeds: this.replySpeeds.size ? [...this.replySpeeds.values()] : undefined
    })).catch(() => {});
  }
}
