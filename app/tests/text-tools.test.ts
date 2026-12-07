import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import bundled from "../resources/catalog.json";
import { ConnectService } from "../src/main/connect-service";
import { KeyStore } from "../src/main/key-store";
import { Router } from "../src/main/router";
import { ProviderHealth } from "../src/main/router/health";
import { requestTools, TextToolCalls } from "../src/main/router/text-tools";
import { catalogSchema } from "../src/shared/catalog-schema";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "test-backend",
    encryptString: (input: string) => Buffer.from(input).reverse(),
    decryptString: (input: Buffer) => Buffer.from(input).reverse().toString()
  }
}));

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });

const tools = [
  { type: "function", function: { name: "read", parameters: { type: "object", properties: { path: { type: "string" }, limit: { type: "number" } } } } },
  { type: "function", function: { name: "bash", parameters: { type: "object", properties: { command: { type: "string" } } } } }
];
const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
  "data: " + JSON.stringify({ id: "x", model: "m", choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n";

/** Прогоняет ответ модели кусками и собирает, что увидит движок: текст, вызовы и причину остановки. */
function replay(pieces: string[], finish = "stop", options: { native?: boolean } = {}) {
  const converter = new TextToolCalls(requestTools({ tools }));
  let out = converter.push(frame({ role: "assistant", content: "" }));
  if (options.native) out += converter.push(frame({ tool_calls: [{ index: 0, id: "n1", type: "function", function: { name: "bash", arguments: "{}" } }] }));
  for (const piece of pieces) out += converter.push(frame({ content: piece }));
  out += converter.push(frame({}, finish));
  out += converter.push("data: [DONE]\n\n");
  let text = "";
  let finishReason: string | null = null;
  const calls: { name: string; args: unknown; id: string }[] = [];
  for (const event of out.split("\n\n").filter(Boolean)) {
    const data = event.slice(event.indexOf("data:") + 5).trim();
    if (data === "[DONE]") continue;
    const choice = JSON.parse(data).choices[0];
    if (typeof choice.delta?.content === "string") text += choice.delta.content;
    for (const call of choice.delta?.tool_calls ?? []) {
      if (call.id !== "n1") calls.push({ name: call.function.name, args: JSON.parse(call.function.arguments), id: call.id });
    }
    finishReason = choice.finish_reason ?? finishReason;
  }
  return { text, calls, finish: finishReason, converted: converter.converted };
}

test("a Hermes/Qwen JSON tool call written as text becomes a real tool call, even split mid-marker", () => {
  const result = replay(["Прочитаю файл.\n<to", "ol_call>\n{\"name\": \"read\", \"argu", "ments\": {\"path\": \"src/a.ts\"}}\n</tool", "_call>"]);
  expect(result.text).toBe("Прочитаю файл.\n");
  expect(result.calls).toEqual([{ name: "read", args: { path: "src/a.ts" }, id: "call_vsemkod_0" }]);
  expect(result.finish).toBe("tool_calls");
});

test("Qwen XML parameters are typed by the tool schema, and several calls keep their order", () => {
  const result = replay([
    "<tool_call>\n<function=read>\n<parameter=path>\nsrc/a.ts\n</parameter>\n<parameter=limit>\n40\n</parameter>\n</function>\n</tool_call>\n",
    "<tool_call>{\"name\": \"bash\", \"arguments\": \"{\\\"command\\\": \\\"npm test\\\"}\"}</tool_call>"
  ]);
  expect(result.calls.map(call => [call.name, call.args])).toEqual([["read", { path: "src/a.ts", limit: 40 }], ["bash", { command: "npm test" }]]);
  expect(result.calls.map(call => call.id)).toEqual(["call_vsemkod_0", "call_vsemkod_1"]);
  expect(result.text.trim()).toBe("");
});

test("DeepSeek tool-call tokens in the text are turned into calls, in the new and the old format", () => {
  const fresh = replay(["Смотрю.<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>read<｜tool▁sep｜>{\"path\": \"a.ts\"}<｜tool▁call▁end｜><｜tool▁calls▁end｜>"]);
  expect(fresh.text).toBe("Смотрю.");
  expect(fresh.calls.map(call => [call.name, call.args])).toEqual([["read", { path: "a.ts" }]]);
  const old = replay(["<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>bash\n```json\n{\"command\": \"ls\"}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>"]);
  expect(old.calls.map(call => [call.name, call.args])).toEqual([["bash", { command: "ls" }]]);
});

test("an unclosed block at the end of the answer is still a call if its JSON is complete", () => {
  const result = replay(["<tool_call>\n{\"name\": \"read\", \"arguments\": {\"path\": \"b.ts\"}}"]);
  expect(result.calls.map(call => call.name)).toEqual(["read"]);
  expect(result.finish).toBe("tool_calls");
});

test("text stays text: unknown tools, broken JSON, examples inside code blocks and ordinary angle brackets", () => {
  const unknown = "<tool_call>{\"name\": \"deploy\", \"arguments\": {}}</tool_call>";
  expect(replay([unknown])).toMatchObject({ text: unknown, calls: [], finish: "stop", converted: false });
  const broken = "<tool_call>{\"name\": \"read\", \"arguments\": {\"path\": </tool_call>";
  expect(replay([broken])).toMatchObject({ text: broken, calls: [] });
  const example = ["Формат такой:\n``", "`xml\n<tool_call>{\"name\": \"read\", \"arguments\": {\"path\": \"a\"}}</tool_call>\n```\nГотово."];
  expect(replay([example[0], example[1]])).toMatchObject({ text: example.join(""), calls: [], finish: "stop" });
  expect(replay(["if (a <", " b && c > d) return <tool"])).toMatchObject({ text: "if (a < b && c > d) return <tool", calls: [] });
});

test("finish_reason tool_calls without a single call becomes an ordinary stop", () => {
  expect(replay(["Готово."], "tool_calls")).toMatchObject({ text: "Готово.", calls: [], finish: "stop" });
});

test("an answer with real tool calls is passed through untouched", () => {
  const result = replay(["<tool_call>{\"name\": \"read\", \"arguments\": {\"path\": \"a\"}}</tool_call>"], "tool_calls", { native: true });
  expect(result.calls).toEqual([]);
  expect(result.converted).toBe(false);
});

async function upstream(handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  cleanups.push(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  return "http://127.0.0.1:" + address.port + "/v1";
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const part of req) chunks.push(part);
  return JSON.parse(Buffer.concat(chunks).toString());
}

async function cloudRouter(baseUrl: string) {
  const root = await mkdtemp(join(tmpdir(), "vsemkod-tools-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const keys = new KeyStore(join(root, "keys.json"));
  await keys.set("custom-ds4flash", "key", { baseUrl, models: [{ id: "deepseek-flash", name: "DeepSeek" }], name: "DeepSeek" });
  const service = new ConnectService(keys);
  const route = service.personalRoutes()[0];
  const router = new Router({
    catalog: () => catalogSchema.parse(bundled), key: id => service.key(id), personal: () => service.personalRoutes(),
    customIds: () => service.customProviders().map(provider => provider.id), health: new ProviderHealth(),
    personalRetryMs: [], localEndpoint: () => false
  });
  await router.start();
  cleanups.push(() => router.close());
  router.setTurn({ sessionId: "s", auto: false });
  const send = (messages: unknown[]) => fetch(router.baseUrl + "/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer " + router.token, "content-type": "application/json", "x-vsemkod-session": "s" },
    body: JSON.stringify({ model: route.model.id, stream: true, tools, messages })
  });
  return { router, send };
}

test("the router hands the engine a real tool call when the source wrote it as text", async () => {
  const baseUrl = await upstream((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(frame({ role: "assistant", content: "Прочитаю.\n<tool_call>\n{\"name\": \"read\"," }));
    res.write(frame({ content: " \"arguments\": {\"path\": \"README.md\"}}\n</tool_call>" }));
    res.end(frame({}, "stop") + "data: [DONE]\n\n");
  });
  const { send, router } = await cloudRouter(baseUrl);
  const response = await send([{ role: "user", content: "Прочитай README" }]);
  const text = await response.text();
  expect(text).not.toContain("<tool_call>");
  expect(text).toContain("\"tool_calls\":[{\"index\":0,\"id\":\"call_vsemkod_0\",\"type\":\"function\",\"function\":{\"name\":\"read\",\"arguments\":\"{\\\"path\\\":\\\"README.md\\\"}\"}}]");
  expect(text).toContain("\"finish_reason\":\"tool_calls\"");
  expect(router.turnError("s")).toBeUndefined();
});

test("DeepSeek's 'reasoning_content must be passed back' is answered with a placeholder, and remembered", async () => {
  const seen: unknown[] = [];
  const baseUrl = await upstream(async (req, res) => {
    const body = await readBody(req);
    const step = body.messages.findLast((message: { role: string; tool_calls?: unknown }) => message.role === "assistant" && message.tool_calls);
    seen.push(step?.reasoning_content);
    if (step && !step.reasoning_content) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "The `reasoning_content` in the thinking mode must be passed back to the API.", type: "invalid_request_error" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(frame({ role: "assistant", content: "Это тестовый проект." }, "stop") + "data: [DONE]\n\n");
  });
  const { send, router } = await cloudRouter(baseUrl);
  const history = [
    { role: "user", content: "Старый вопрос" },
    { role: "assistant", content: "", tool_calls: [{ id: "old", type: "function", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "old", content: "…" },
    { role: "user", content: "Прочитай README" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{\"path\":\"README.md\"}" } }] },
    { role: "tool", tool_call_id: "c1", content: "# Demo" }
  ];
  const first = await send(history);
  expect(await first.text()).toContain("Это тестовый проект.");
  expect(router.turnError("s")).toBeUndefined();
  // Первый ответ 400, повтор с заглушкой; второй запрос сразу идёт с заглушкой. Старый ход не трогаем.
  const second = await send(history);
  expect(await second.text()).toContain("Это тестовый проект.");
  expect(seen).toEqual([undefined, "(reasoning omitted)", "(reasoning omitted)"]);
  expect(history[4]).not.toHaveProperty("reasoning_content");
});
