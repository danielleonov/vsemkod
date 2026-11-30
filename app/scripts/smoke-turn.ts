// Живая проверка хода на настоящем OpenCode и подставной модели:
// 1) модель ответила «Смотрю файл.» без действий — ход продолжается сам и работа делается;
// 2) режим доступа переключили на «Полный доступ» посреди ответа — вопрос о записи закрывается сам;
// 3) модель зациклилась на одном glob — после третьего повтора получает подсказку и выходит из петли.
// Папка проекта со скобками, как «Новая папка (2)»: поиск файлов должен находить их и там.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { activeOffers, rankedModels } from "../src/shared/catalog";
import { CatalogService } from "../src/main/catalog-service";
import { EngineService, engineBinary } from "../src/main/engine/service";
import { continueNudge, repeatNudge } from "../src/main/engine/lazy-stop";
import { Router } from "../src/main/router";
import { ProviderHealth } from "../src/main/router/health";

const root = fileURLToPath(new URL("../", import.meta.url));
const local = join(root, ".vsemkod-dev");
await mkdir(local, { recursive: true });
const data = await mkdtemp(join(local, "turn-"));
const project = join(data, "Новая папка (2)");
await mkdir(project);
await writeFile(join(project, "game.html"), "<!doctype html><title>Гонка</title>");
const catalog = new CatalogService(data, join(root, "resources", "catalog.json"));
await catalog.loadInitial();
const model = rankedModels(catalog.current).find(candidate =>
  activeOffers(catalog.current, candidate.id).some(({ offer, provider }) => provider.id === "kilo" && provider.auth.type === "none" && offer.supportsTools));
assert(model, "Нет модели Kilo с инструментами.");

let phase: "lazy" | "access" | "loop" = "lazy";
let globs = 0;
let globOutput = "";
let sawRepeatNudge = false;
let sawNudge = false;
const requests: string[] = [];
const server = createServer(async (request, response) => {
  const pieces: Buffer[] = [];
  for await (const piece of request) pieces.push(Buffer.from(piece));
  const input = JSON.parse(Buffer.concat(pieces).toString("utf8"));
  const conversation = JSON.stringify(input.messages);
  const toolResult = input.messages.some((message: { role: string }) => message.role === "tool");
  const write = input.tools?.find((tool: { function?: { name: string } }) => /(?:^|_)write$/.test(tool.function?.name ?? ""));
  if (phase === "loop") {
    const glob = input.tools?.find((tool: { function?: { name: string } }) => /(?:^|_)glob$/.test(tool.function?.name ?? ""));
    const results = input.messages.filter((message: { role: string }) => message.role === "tool");
    if (results.length) globOutput = JSON.stringify(results.at(-1).content);
    sawRepeatNudge ||= conversation.includes(repeatNudge("glob", "").slice(0, 20));
    const again = glob && !sawRepeatNudge && globs < 8;
    if (again) globs++;
    requests.push("loop:" + (again ? "glob" : "done"));
    const delta = again ? { tool_calls: [{ index: 0, id: "call-loop-" + globs, type: "function", function: {
      name: glob.function.name, arguments: JSON.stringify({ pattern: "*.html" }) } }] } : { content: "Нашёл game.html, дальше работаю с ним." };
    const frame = (payload: object, finish = null as string | null) => ({ id: "chatcmpl-test", object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000), model: input.model, choices: [{ index: 0, delta: payload, finish_reason: finish }] });
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end([frame({ role: "assistant" }), frame(delta), frame({}, again ? "tool_calls" : "stop")]
      .map(payload => "data: " + JSON.stringify(payload) + "\n\n").join("") + "data: [DONE]\n\n");
    return;
  }
  const nudged = conversation.includes(continueNudge.slice(0, 40));
  sawNudge ||= nudged;
  const file = phase === "lazy" ? "lazy.txt" : "full.txt";
  // Ход заканчивается, когда в разговоре уже есть результат инструмента для текущего файла.
  const done = toolResult && conversation.includes("call-" + phase);
  const call = !done && write && (phase === "access" || nudged);
  requests.push(phase + (call ? ":write" : done ? ":done" : ":lazy"));
  const delta = call ? { tool_calls: [{ index: 0, id: "call-" + phase, type: "function", function: {
    name: write.function.name, arguments: JSON.stringify({ path: file, content: "ok\n" }) } }] }
    : { content: done ? "Готово." : "Смотрю файл." };
  const chunk = (payload: object, finish = null as string | null) => ({ id: "chatcmpl-test", object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000), model: input.model, choices: [{ index: 0, delta: payload, finish_reason: finish }] });
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end([chunk({ role: "assistant" }), chunk(delta), chunk({}, call ? "tool_calls" : "stop"),
    { ...chunk({}), choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }]
    .map(payload => "data: " + JSON.stringify(payload) + "\n\n").join("") + "data: [DONE]\n\n");
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");
const activeCatalog = () => ({ ...catalog.current,
  providers: catalog.current.providers.map(item => item.id === "kilo" ? { ...item, baseUrl: "http://127.0.0.1:" + address.port + "/v1" } : item) });
const router = new Router({ catalog: activeCatalog, key: () => undefined, health: new ProviderHealth(join(data, "usage.json")) });
await router.start();
const permissions: string[] = [];
let switched: Promise<void> | undefined;
const engine = new EngineService(engineBinary(join(root, "resources")), join(data, "engine"), activeCatalog, router, event => {
  if (event.type === "permission") {
    permissions.push(event.permission.action);
    switched ??= engine.setAccess(event.sessionId, "full");
  }
});
const timeout = setTimeout(() => {
  console.error("Время проверки истекло. Запросы:", requests.join(" "));
  void engine.close().then(() => router.close()).finally(() => process.exit(1));
}, 150_000);
try {
  const client = await engine.ready();
  const { id } = await client.create(project, "Проверка хода");

  await engine.send(id, project, "Создай файл lazy.txt со словом ok.", model.id, false, [], undefined, { access: "full" });
  assert(sawNudge, "Ход «Смотрю файл.» не был продолжен. Запросы: " + requests.join(" "));
  assert.equal(await readFile(join(project, "lazy.txt"), "utf8"), "ok\n", "Работа после продолжения не сделана.");
  const history = await engine.history(id, project);
  const users = history.parts.filter(part => part.kind === "user");
  assert.equal(users.length, 1, "Скрытое продолжение не должно появляться сообщением пользователя.");
  console.log("Ленивый ход продолжен сам, файл создан. Запросы:", requests.join(" "));

  phase = "access";
  requests.length = 0;
  await engine.send(id, project, "Создай файл full.txt со словом ok.", model.id, false, [], undefined, { access: "ask" });
  await switched;
  assert.deepEqual(permissions, ["edit"], "Ожидался один вопрос о записи. Получено: " + permissions.join(", ") +
    ". Запросы: " + requests.join(" ") + ". Файл: " + await access(join(project, "full.txt")).then(() => "есть", () => "нет"));
  await access(join(project, "full.txt"));
  console.log("Переключение на полный доступ посреди ответа закрыло вопрос, файл создан. Запросы:", requests.join(" "));
  phase = "loop";
  requests.length = 0;
  await engine.send(id, project, "Найди html-файл игры.", model.id, false, [], undefined, { access: "full" });
  assert(sawRepeatNudge, "Подсказка о повторе не дошла до модели. Запросы: " + requests.join(" "));
  assert(globs >= 3 && globs < 8, "Петля glob не прервалась вовремя: " + globs);
  assert(globOutput.includes("game.html"), "glob не нашёл файл в папке со скобками: " + globOutput.slice(0, 300));
  console.log("Петля glob прервана после " + globs + " повторов; в папке со скобками файл найден.");
  console.log("Проверка хода прошла.");
} finally {
  clearTimeout(timeout);
  await engine.close();
  await router.close();
  server.close();
}
