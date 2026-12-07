import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import bundled from "../resources/catalog.json";
import { ConnectService } from "../src/main/connect-service";
import { ModelWatchdog } from "../src/main/engine/model-watchdog";
import { KeyStore } from "../src/main/key-store";
import { Router } from "../src/main/router";
import { ProviderHealth } from "../src/main/router/health";
import { LocalWait, promptProgress } from "../src/main/router/local-wait";
import { catalogSchema } from "../src/shared/catalog-schema";
import { isLocalEndpoint } from "../src/shared/local-endpoint";
import { MODEL_TIMEOUT_MS } from "../src/shared/model-wait";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "test-backend",
    encryptString: (input: string) => Buffer.from(input).reverse(),
    decryptString: (input: Buffer) => Buffer.from(input).reverse().toString()
  }
}));

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

const chunk = (value: unknown) => "data: " + JSON.stringify(value) + "\n\n";
const content = (text: string, finish: string | null = null) =>
  chunk({ choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] });
const progress = (processed: number, total: number) =>
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: null }], prompt_progress: { processed, total, cache: 0, time_ms: processed } });

async function upstream(handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local address");
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return "http://127.0.0.1:" + address.port + "/v1";
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const part of req) chunks.push(part);
  return JSON.parse(Buffer.concat(chunks).toString());
}

/** Свой OpenAI-совместимый сервер с моделью qwen4, как llama-server на ноутбуке. */
async function localRouter(baseUrl: string, options: Partial<ConstructorParameters<typeof Router>[0]> = {}) {
  const root = await mkdtemp(join(tmpdir(), "vsemkod-local-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const keys = new KeyStore(join(root, "keys.json"));
  await keys.set("custom-loc4qwen", "local-key", { baseUrl, models: [{ id: "qwen4", name: "Qwen 4" }], name: "Ноутбук" });
  const service = new ConnectService(keys);
  const route = service.personalRoutes()[0];
  const events: { sessionId: string; since: number | null; processed?: number; total?: number; others?: number }[] = [];
  const activity = vi.fn();
  const router = new Router({
    catalog: () => catalogSchema.parse(bundled), key: id => service.key(id), personal: () => service.personalRoutes(),
    customIds: () => service.customProviders().map(provider => provider.id), health: new ProviderHealth(),
    // Облачные сроки нарочно короче, чем ответ локальной модели в тестах.
    firstByteMs: 100, stallMs: 100, personalRetryMs: [0, 0],
    localFirstTokenMs: () => 3000, localStallMs: 1000, progressStallMs: 3000, heartbeatMs: 100,
    onActivity: activity, onProgress: event => events.push(event), ...options
  });
  await router.start();
  cleanups.push(() => router.close());
  const sessionId = "session-local";
  /** text — сам запрос: его размер сверяется с total в prompt_progress. */
  const send = (signal?: AbortSignal, { text = "Почини тест", session = sessionId } = {}) => {
    router.setTurn({ sessionId: session, auto: false });
    return fetch(router.baseUrl + "/chat/completions", {
      method: "POST", signal,
      headers: { authorization: "Bearer " + router.token, "content-type": "application/json", "x-vsemkod-session": session },
      body: JSON.stringify({ model: route.model.id, stream: true, messages: [{ role: "user", content: text }] })
    });
  };
  return { router, send, events, activity, sessionId };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Запросы, которые сервер оценит примерно в 14,3 тыс. и 5,7 тыс. токенов. */
const LONG = "Разбери проект. " + "x".repeat(50_000);
const SHORT = "Почини тест. " + "y".repeat(20_000);

/**
 * Локальный сервер, как PolyStrata: читает запросы строго по одному, а prompt_progress активного запроса
 * отправляет во все открытые потоки, в том числе ждущим в очереди.
 */
async function queueServer(plan: (body: { messages: { content: string }[] }) => {
  total: number; steps: number[]; words: string[]; wordMs: number; before?: () => Promise<unknown>;
}) {
  const open = new Set<ServerResponse>();
  const closed: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const arrived: string[] = [];
  const baseUrl = await upstream(async (req, res) => {
    const body = await readBody(req);
    const text = body.messages[0].content as string;
    arrived.push(text);
    res.writeHead(200, { "content-type": "text/event-stream" });
    open.add(res);
    res.on("close", () => { open.delete(res); closed.push(text); });
    const { total, steps, words, wordMs, before } = plan(body);
    const turn = queue.then(async () => {
      await before?.();
      if (res.destroyed) return;
      for (const processed of steps) {
        for (const stream of open) stream.write(progress(processed, total));
        await sleep(30);
      }
      for (const word of words) {
        res.write(content(word));
        await sleep(wordMs);
      }
      res.end(content(" конец", "stop") + "data: [DONE]\n\n");
    });
    queue = turn.catch(() => {});
  });
  return { baseUrl, arrived, closed };
}

async function until(check: () => boolean) {
  for (let step = 0; step < 200 && !check(); step++) await sleep(10);
  expect(check()).toBe(true);
}

test("recognizes this computer and private networks as local endpoints", () => {
  for (const url of ["http://localhost:8080/v1", "http://127.0.0.1:11434/v1", "http://[::1]:1234/v1", "http://192.168.1.20:8080/v1",
    "http://10.0.0.5/v1", "http://172.20.1.1/v1", "http://100.101.102.103/v1", "http://laptop.local:8080/v1", "http://[fd12::1]/v1"]) {
    expect(isLocalEndpoint(url), url).toBe(true);
  }
  for (const url of ["https://api.deepseek.com", "http://172.32.0.1/v1", "http://8.8.8.8/v1", "https://example.com/v1", "not a url"]) {
    expect(isLocalEndpoint(url), url).toBe(false);
  }
});

test("a custom endpoint in the local network may use plain HTTP", async () => {
  const root = await mkdtemp(join(tmpdir(), "vsemkod-lan-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const service = new ConnectService(new KeyStore(join(root, "keys.json")));
  await expect(service.customProviderModels({ baseUrl: "http://192.168.1.20:9/v1", key: "k" })).rejects.not.toThrow("HTTPS");
  await expect(service.customProviderModels({ baseUrl: "http://example.com/v1", key: "k" })).rejects.toThrow("HTTPS");
});

test("reads llama.cpp prompt progress from an SSE event", () => {
  expect(promptProgress(progress(512, 4096))).toEqual({ processed: 512, total: 4096 });
  expect(promptProgress(content("ok"))).toBeUndefined();
  expect(promptProgress(": keep-alive\n\n")).toBeUndefined();
});

test("waits past two minutes for the first token while only heartbeats arrive", () => {
  vi.useFakeTimers();
  const abort = vi.fn();
  const activity = vi.fn();
  const heartbeat = vi.fn();
  const reports: unknown[] = [];
  const wait = new LocalWait({ firstTokenMs: 20 * 60_000, progressStallMs: 180_000, heartbeatMs: 15_000,
    abort, activity, heartbeat, report: event => reports.push(event), now: () => Date.now() });
  wait.start();
  vi.advanceTimersByTime(150_000);
  expect(abort).not.toHaveBeenCalled();
  expect(heartbeat).toHaveBeenCalledTimes(10);
  expect(activity.mock.calls.length).toBeGreaterThan(10);
  wait.finish();
  expect(reports.at(-1)).toEqual({ since: null });
  vi.advanceTimersByTime(30 * 60_000);
  expect(abort).not.toHaveBeenCalled();
});

test("gives up at the first-token deadline and when reported progress stops growing", () => {
  vi.useFakeTimers();
  const options = { firstTokenMs: 10 * 60_000, progressStallMs: 180_000, heartbeatMs: 15_000,
    activity: () => {}, heartbeat: () => {}, report: () => {}, now: () => Date.now() };
  const silent = new LocalWait({ ...options, abort: vi.fn() });
  silent.start();
  vi.advanceTimersByTime(10 * 60_000 + 1000);
  expect(silent.reason).toBe("нет первого токена за 10 мин");
  silent.finish();

  const abort = vi.fn();
  const stuck = new LocalWait({ ...options, abort });
  stuck.start();
  for (let step = 1; step <= 4; step++) {
    stuck.progress({ processed: step * 8000, total: 100_000 });
    vi.advanceTimersByTime(60_000);
  }
  expect(abort).not.toHaveBeenCalled();
  vi.advanceTimersByTime(180_000);
  expect(abort).toHaveBeenCalledTimes(1);
  expect(stuck.reason).toBe("сервер перестал читать запрос на 32000 из 100000 токенах за 3 мин");
  stuck.finish();
});

test("progress that arrives while another request is on the same server is not trusted", () => {
  vi.useFakeTimers();
  let others = 1;
  const abort = vi.fn();
  const reports: { since: number | null; processed?: number; total?: number; others?: number }[] = [];
  const wait = new LocalWait({ firstTokenMs: 20 * 60_000, progressStallMs: 180_000, heartbeatMs: 15_000,
    abort, activity: () => {}, heartbeat: () => {}, report: event => reports.push(event), others: () => others,
    expectedTokens: 6000, now: () => Date.now() });
  wait.start();
  expect(reports[0]).toEqual({ since: expect.any(Number), others: 1 });
  // Прогресс соседнего запроса: в очереди ждём хоть 10 минут, а не обрываем через 3.
  wait.progress({ processed: 13_318, total: 14_435 });
  vi.advanceTimersByTime(10 * 60_000);
  expect(abort).not.toHaveBeenCalled();
  expect(reports.some(event => event.processed !== undefined)).toBe(false);

  // Сосед закончил: свой прогресс снова виден, и настоящее зависание ловится как прежде.
  others = 0;
  vi.advanceTimersByTime(1000);
  expect(reports.at(-1)).toEqual({ since: expect.any(Number) });
  wait.progress({ processed: 2048, total: 5800 });
  expect(reports.at(-1)).toEqual({ since: expect.any(Number), processed: 2048, total: 5800 });
  vi.advanceTimersByTime(181_000);
  expect(abort).toHaveBeenCalledTimes(1);
  expect(wait.reason).toBe("сервер перестал читать запрос на 2048 из 5800 токенах за 3 мин");
  wait.finish();
});

test("progress whose total jumps or does not fit the request size is not trusted", () => {
  vi.useFakeTimers();
  const options = { firstTokenMs: 20 * 60_000, progressStallMs: 180_000, heartbeatMs: 15_000,
    activity: () => {}, heartbeat: () => {}, report: () => {}, now: () => Date.now() };
  const mixed = new LocalWait({ ...options, abort: vi.fn(), expectedTokens: 6000 });
  mixed.start();
  mixed.progress({ processed: 1000, total: 5800 });
  mixed.progress({ processed: 13_318, total: 14_435 });
  vi.advanceTimersByTime(19 * 60_000);
  expect(mixed.reason).toBeUndefined();
  vi.advanceTimersByTime(60_000);
  expect(mixed.reason).toBe("нет первого токена за 20 мин");
  mixed.finish();

  const small = new LocalWait({ ...options, abort: vi.fn(), expectedTokens: 400 });
  small.start();
  small.progress({ processed: 13_318, total: 14_435 });
  vi.advanceTimersByTime(10 * 60_000);
  expect(small.reason).toBeUndefined();
  small.finish();

  const queued = new LocalWait({ ...options, abort: vi.fn(), others: () => 2 });
  queued.start();
  vi.advanceTimersByTime(20 * 60_000 + 1000);
  expect(queued.reason).toBe("нет первого токена за 20 мин; сервер был занят другими запросами vsemkod");
  queued.finish();
});

test("router activity keeps the two-minute model watchdog from firing during a long local read", () => {
  vi.useFakeTimers();
  const timeout = vi.fn();
  const watchdog = new ModelWatchdog(() => {}, timeout);
  watchdog.wait();
  for (let elapsed = 0; elapsed < 10 * 60_000; elapsed += 15_000) {
    vi.advanceTimersByTime(15_000);
    watchdog.wait();
  }
  expect(timeout).not.toHaveBeenCalled();
  vi.advanceTimersByTime(MODEL_TIMEOUT_MS);
  expect(timeout).toHaveBeenCalledTimes(1);
});

test("streams a local answer whose first token comes long after the cloud deadline, with real progress", async () => {
  let request: Record<string, unknown> | undefined;
  const baseUrl = await upstream(async (req, res) => {
    request = await readBody(req);
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const processed of [2048, 4096, 6144, 8192]) {
      res.write(progress(processed, 8192));
      res.write(": keep-alive\n\n");
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    res.write(chunk({ choices: [{ index: 0, delta: { role: "assistant", content: null }, finish_reason: null }] }));
    res.end(content("Готово", "stop") + "data: [DONE]\n\n");
  });
  const { send, events, activity, router, sessionId } = await localRouter(baseUrl);
  const response = await send(undefined, { text: "Почини тест. " + "x".repeat(28_000) });
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).toContain(": vsemkod: модель читает запрос");
  expect(text).toContain("Готово");
  expect(text).not.toContain("prompt_progress");
  expect(router.turnError(sessionId)).toBeUndefined();
  expect(request).toMatchObject({ model: "qwen4", stream: true, return_progress: true });
  expect(events.map(event => event.processed).filter(Boolean)).toEqual([2048, 4096, 6144, 8192]);
  expect(events[0]).toMatchObject({ since: expect.any(Number) });
  expect(events.at(-1)).toEqual({ sessionId: "session-local", since: null });
  expect(activity).toHaveBeenCalled();
});

test("heartbeats without progress do not count as an answer, and a local timeout is not retried", async () => {
  let hits = 0;
  const baseUrl = await upstream((_req, res) => {
    hits++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const beat = setInterval(() => res.write(": keep-alive\n\n"), 50);
    res.on("close", () => clearInterval(beat));
  });
  const { send, router, sessionId } = await localRouter(baseUrl, { localFirstTokenMs: () => 700 });
  const response = await send();
  expect(response.status).toBe(200);
  await expect(response.text()).rejects.toThrow();
  expect(router.turnError(sessionId)).toBe("Ноутбук не ответил (нет первого токена за 1 с). Попыток: 1. Повторите запрос чуть позже.");
  expect(hits).toBe(1);
});

test("a local generation that stalls after it started is cut off with the reason", async () => {
  const baseUrl = await upstream((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(content("Начинаю "));
  });
  const { send, router, sessionId } = await localRouter(baseUrl);
  const response = await send();
  expect(response.status).toBe(200);
  await expect(response.text()).rejects.toThrow();
  expect(router.turnError(sessionId)).toBe("Поток ответа оборвался (поток молчал дольше 1 с).");
});

test("Stop cancels the request to the local server", async () => {
  let closed!: () => void;
  const upstreamClosed = new Promise<void>(resolve => { closed = resolve; });
  let reading!: () => void;
  const started = new Promise<void>(resolve => { reading = resolve; });
  const baseUrl = await upstream((req, res: ServerResponse) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(progress(100, 50_000));
    res.on("close", () => closed());
    reading();
  });
  const { send } = await localRouter(baseUrl);
  const stop = new AbortController();
  const response = send(stop.signal);
  await started;
  stop.abort();
  await expect(response).rejects.toThrow();
  await expect(Promise.race([upstreamClosed.then(() => "closed"),
    new Promise(resolve => setTimeout(() => resolve("still open"), 2000))])).resolves.toBe("closed");
});

test("a request waits in the local queue longer than the progress limit, then reads its own prompt and answers", async () => {
  let shortArrived!: () => void;
  const short = new Promise<void>(resolve => { shortArrived = resolve; });
  const server = await queueServer(body => {
    if (body.messages[0].content === SHORT) {
      shortArrived();
      return { total: 5_800, steps: [2048, 4096, 5_800], words: ["Короткий ответ"], wordMs: 0, before: () => sleep(50) };
    }
    // Длинный запрос начинает читаться, когда второй уже ждёт, и долго генерирует.
    return { total: 14_435, steps: [4096, 8192, 12_288, 13_318], words: Array(10).fill("слово "), wordMs: 100, before: () => short };
  });
  const { send, events, router } = await localRouter(server.baseUrl,
    { progressStallMs: 300, localFirstTokenMs: () => 10_000, heartbeatMs: 50 });
  const first = send(undefined, { text: LONG, session: "session-long" });
  await until(() => server.arrived.length === 1);
  const second = send(undefined, { text: SHORT, session: "session-short" });
  const [long, quick] = await Promise.all([first, second]);
  expect(await long.text()).toContain("конец");
  expect(await quick.text()).toContain("Короткий ответ");
  expect(router.turnError("session-long")).toBeUndefined();
  expect(router.turnError("session-short")).toBeUndefined();

  const waited = events.filter(event => event.sessionId === "session-short");
  expect(waited).toContainEqual({ sessionId: "session-short", since: expect.any(Number), others: 1 });
  const seen = waited.flatMap(event => event.processed === undefined ? [] : [event.processed]);
  expect(seen).not.toContain(13_318);
  expect(seen.at(-1)).toBe(5_800);
  expect(waited.filter(event => event.total !== undefined).every(event => event.total === 5_800)).toBe(true);
});

test("Stop cancels a request that waits in the local queue, and the neighbour finishes", async () => {
  const server = await queueServer(body => body.messages[0].content === LONG
    ? { total: 14_435, steps: [4096, 13_318], words: Array(6).fill("слово "), wordMs: 100 }
    : { total: 5_800, steps: [2048, 5_800], words: ["Ответ"], wordMs: 0 });
  const { send, events } = await localRouter(server.baseUrl, { progressStallMs: 300, localFirstTokenMs: () => 10_000 });
  const first = send(undefined, { text: LONG, session: "session-long" });
  await until(() => server.arrived.length === 1);
  const stop = new AbortController();
  const queued = send(stop.signal, { text: SHORT, session: "session-short" });
  await until(() => server.arrived.length === 2);
  stop.abort();
  await expect(queued.then(response => response.text())).rejects.toThrow();
  await until(() => server.closed.includes(SHORT));
  expect(await (await first).text()).toContain("конец");

  // Счётчик соседей не протёк: следующий одиночный запрос снова видит свой прогресс.
  const alone = await send(undefined, { text: SHORT, session: "session-alone" });
  expect(await alone.text()).toContain("Ответ");
  const own = events.filter(event => event.sessionId === "session-alone");
  expect(own.some(event => event.others)).toBe(false);
  expect(own.flatMap(event => event.processed === undefined ? [] : [event.processed])).toEqual([2048, 5_800]);
});

test("a local server that really stops reading the prompt is still cut off with the reason", async () => {
  const baseUrl = await upstream((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(progress(1000, 5_800));
    const beat = setInterval(() => res.write(": keep-alive\n\n"), 50);
    res.on("close", () => clearInterval(beat));
  });
  const { send, router, sessionId } = await localRouter(baseUrl, { progressStallMs: 1000, localFirstTokenMs: () => 10_000 });
  const response = await send(undefined, { text: SHORT });
  await expect(response.text()).rejects.toThrow();
  expect(router.turnError(sessionId))
    .toBe("Ноутбук не ответил (сервер перестал читать запрос на 1000 из 5800 токенах за 1 с). Попыток: 1. Повторите запрос чуть позже.");
});

test("a cloud key keeps its short deadlines and gets no llama.cpp fields", async () => {
  let request: Record<string, unknown> | undefined;
  const baseUrl = await upstream(async (req, res) => {
    request = await readBody(req);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(content("Привет", "stop") + "data: [DONE]\n\n");
  });
  const { send, events } = await localRouter(baseUrl, { localEndpoint: () => false });
  const response = await send();
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("Привет");
  expect(request).not.toHaveProperty("return_progress");
  expect(events).toEqual([]);

  const slow = await upstream((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    setTimeout(() => res.end(content("поздно", "stop")), 400);
  });
  const cloud = await localRouter(slow, { localEndpoint: () => false, personalRetryMs: [] });
  const late = await cloud.send();
  expect(late.status).toBe(504);
  expect((await late.json()).error.message).toBe("Ноутбук не ответил (нет ответа 0 с). Попыток: 1. Повторите запрос чуть позже.");
});

test("the chat banner shows real progress when the server reports it, and elapsed time otherwise", async () => {
  const { localProgressText } = await import("../src/renderer/local-progress");
  const since = 1_000_000;
  expect(localProgressText({ since, processed: 42_000, total: 118_000 }, since + 151_000))
    .toBe("Локальная модель читает запрос: 42 тыс. из 118 тыс. токенов (35%) · 2:31");
  expect(localProgressText({ since }, since + 65_000))
    .toBe("Локальная модель читает запрос · 1:05. На ноутбуке длинный запрос может читаться несколько минут.");
  expect(localProgressText({ since, others: 1 }, since + 192_000))
    .toBe("Локальная модель занята другим запросом vsemkod, этот ждёт очереди · 3:12");
  expect(localProgressText({ since, others: 2 }, since + 5000))
    .toBe("Локальная модель занята другими запросами vsemkod (2), этот ждёт очереди · 0:05");
});
