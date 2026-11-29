// Сквозная проверка встроенного браузера в собранном приложении (out/).
// Запуск: npm run build && node scripts/e2e-browser.mjs [--no-external]
// Проект лежит в папке с кириллицей и пробелом, как у пользователей («Новая папка»).
// Проверки «во внешнем браузере» открывают три вкладки в системном браузере: страница
// сама стучится на локальный сервер теста, так видно, что она действительно открылась.
import { _electron as electron } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const external = !process.argv.includes("--no-external");
const root = mkdtempSync(join(tmpdir(), "vsemkod-e2e-"));
const data = join(root, "data");
const project = join(root, "Новая папка", "игра");
const downloads = join(root, "загрузки");
for (const dir of [data, project, downloads]) mkdirSync(dir, { recursive: true });

const hits = [];
const counts = {};
const page = (title, body = "") => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:18px sans-serif"><h1>${title}</h1>${body}</body>`;
const ping = from => `<script>if (!navigator.userAgent.includes("Electron")) new Image().src = "/ping?from=${from}&t=" + Date.now();</script>`;
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  counts[url.pathname] = (counts[url.pathname] ?? 0) + 1;
  const html = text => { response.writeHead(200, { "content-type": "text/html; charset=utf-8" }); response.end(text); };
  if (url.pathname === "/ping") { hits.push(url.searchParams.get("from")); response.writeHead(204); response.end(); return; }
  if (url.pathname === "/a") return html(page("Страница A"));
  if (url.pathname === "/b") return html(page("Страница B"));
  if (url.pathname === "/err") return html(page("Ошибки", `<script>console.error("Тестовая ошибка страницы")</script>`));
  if (url.pathname === "/store") return html(page("Хранилище"));
  if (url.pathname === "/dl") return html(page("Скачивание", `<a id="dl" href="/report.txt">скачать</a>`));
  if (url.pathname === "/report.txt") {
    response.writeHead(200, { "content-type": "text/plain", "content-disposition": 'attachment; filename="report.txt"' });
    response.end("отчёт"); return;
  }
  if (url.pathname === "/ext") return html(page("Внешняя", ping("http")));
  response.writeHead(404); response.end();
}).listen(0, "127.0.0.1");
await new Promise(done => server.once("listening", done));
const origin = "127.0.0.1:" + server.address().port;
// Внешний браузер открывает файл проекта по file:// — картинка-«пинг» должна идти на абсолютный адрес.
const filePing = from => `<script>if (!navigator.userAgent.includes("Electron")) new Image().src = "http://${origin}/ping?from=${from}&t=" + Date.now();</script>`;
writeFileSync(join(project, "index.html"), page("Горная гонка",
  `<a id="blank" href="page2.html" target="_blank">в новой вкладке</a> <button id="open" onclick="window.open('page2.html')">window.open</button>${filePing("file")}`));
writeFileSync(join(project, "page2.html"), page("Вторая страница"));
writeFileSync(join(root, "outside.html"), page("Снаружи проекта"));
writeFileSync(join(data, "preferences.json"), JSON.stringify({ directory: project, connectionWizardSeen: true, theme: "dark" }));
writeFileSync(join(data, "projects.json"), JSON.stringify({ recent: [project] }));
const indexUrl = pathToFileURL(join(project, "index.html")).href;

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log((ok ? "  ✓ " : "  ✗ ") + name + (!ok && detail ? " — " + detail : ""));
}
const sleep = ms => new Promise(done => setTimeout(done, ms));
async function until(probe, timeout = 8000) {
  const end = Date.now() + timeout;
  let value;
  while (Date.now() < end) {
    value = await probe().catch(() => undefined);
    if (value) return value;
    await sleep(150);
  }
  return value;
}

let app, win;
async function launch() {
  app = await electron.launch({
    executablePath: createRequire(join(appDir, "package.json"))("electron"), args: [join(appDir, "out/main/index.js")], cwd: appDir, timeout: 60000,
    env: { ...process.env, VSEMKOD_DEV_DATA: data }
  });
  win = await app.firstWindow();
  win.on("pageerror", error => console.log("    [ошибка страницы] " + error.message));
  await win.locator(".composer textarea, textarea").first().waitFor({ timeout: 30000 });
  await app.evaluate(({ app, BrowserWindow }, dir) => {
    app.setPath("downloads", dir);
    const window = BrowserWindow.getAllWindows()[0]; window.setSize(1440, 900); window.center();
  }, downloads);
  await sleep(800);
}
const views = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children
  .filter(view => view.webContents).map(view => ({ visible: view.getVisible(), url: view.webContents.getURL(), bounds: view.getBounds(), devtools: view.webContents.isDevToolsOpened() })));
const visibleView = async () => (await views()).find(view => view.visible);
const inPage = (suffix, code) => app.evaluate(({ BrowserWindow }, [suffix, code]) => {
  const view = BrowserWindow.getAllWindows()[0].contentView.children.find(item => item.webContents?.getURL().endsWith(suffix));
  return view?.webContents.executeJavaScript(code, true);
}, [suffix, code]);
const panel = () => win.locator(".panel-body--browser:not([hidden])");
const tabs = () => win.locator(".panel-tab [role=tab]");
const tabTitles = async () => (await win.locator(".panel-tab [role=tab]").evaluateAll(items => items.map(item => item.getAttribute("aria-label"))));
const activeTitle = () => win.locator(".panel-tab[data-active] [role=tab]").getAttribute("aria-label");
const panelOpen = async () => (await win.locator(".workspace-panel").getAttribute("hidden")) === null;
async function go(address) {
  const input = panel().locator(".browser-address input");
  await input.fill(address);
  await input.press("Enter");
}
const shownUrl = suffix => until(async () => (await visibleView())?.url.endsWith(suffix));

try {
  console.log("Проект: " + project);
  await launch();

  console.log("Открытие");
  await win.keyboard.press("Control+Shift+KeyB");
  check("Ctrl+Shift+B открывает вкладку «Браузер» с пустой страницей", await until(async () => await panelOpen() && await panel().locator(".browser-empty").isVisible()));
  await panel().locator(".browser-chip", { hasText: "index.html" }).click();
  check("index.html из папки с кириллицей открывается", await shownUrl("/index.html"));
  check("вкладка подписана заголовком страницы", await until(async () => await activeTitle() === "Горная гонка"), await activeTitle());
  const host = await panel().locator(".browser-host").boundingBox();
  const shown = await visibleView();
  check("страница стоит ровно в области вкладки", host && shown && Math.abs(shown.bounds.x - host.x) <= 2 && Math.abs(shown.bounds.width - host.width) <= 2,
    JSON.stringify({ host, bounds: shown?.bounds }));

  console.log("Адресная строка и навигация");
  await go(origin + "/a");
  check("адрес без http:// открывается", await shownUrl("/a"));
  await go("http://" + origin + "/b");
  await shownUrl("/b");
  await panel().locator("[aria-label='Назад']").click();
  check("«Назад»", await shownUrl("/a"));
  await panel().locator("[aria-label='Вперёд']").click();
  check("«Вперёд»", await shownUrl("/b"));
  const before = counts["/b"];
  await panel().locator("[aria-label='Обновить']").click();
  check("«Обновить» перезагружает страницу", await until(async () => counts["/b"] > before));
  await go("file:///C:/Windows/win.ini");
  check("файл вне проекта не открывается", await until(async () => /нельзя открыть/.test(await panel().locator(".browser-failure").innerText({ timeout: 300 }))));
  const failure = () => panel().locator(".browser-failure").isVisible();
  await go(origin + "/a");
  check("ошибка пропадает после обычного перехода", await shownUrl("/a") && await until(async () => !(await failure())));
  await go(pathToFileURL(join(root, "outside.html")).href);
  check("соседняя папка тоже закрыта", await until(failure) && (await visibleView())?.url.endsWith("/a"));
  await go(origin + "/b");
  await until(async () => await shownUrl("/b") && !(await failure()));
  await go("javascript:alert(1)");
  check("javascript: не выполняется", await until(async () => /нельзя открыть/.test(await panel().locator(".browser-failure").innerText({ timeout: 300 }))));

  console.log("Ошибки консоли");
  await go(origin + "/err");
  const errors = panel().locator(".browser-errors");
  check("счётчик ошибок появляется", await until(async () => /1 ошибка/.test(await errors.innerText({ timeout: 300 }))));
  await errors.click();
  check("список ошибок закрывает страницу поверх (нативный слой прячется)", await until(async () => !(await visibleView())));
  check("в списке текст ошибки", /Тестовая ошибка страницы/.test(await panel().locator(".browser-popover--errors").innerText()));
  await panel().locator(".browser-popover--errors button", { hasText: "Отправить агенту" }).click();
  check("«Отправить агенту» вставляет ошибки в поле ввода", /Ошибки в браузере[\s\S]*Тестовая ошибка страницы/.test(await win.locator("textarea").first().inputValue()));
  await win.locator("textarea").first().fill("");
  check("после закрытия списка страница снова видна", await shownUrl("/err"));

  console.log("Меню «Ещё»");
  await panel().locator("[aria-label='Ещё']").click();
  check("меню «Ещё» не перекрыто страницей", await until(async () => !(await visibleView())));
  await win.keyboard.press("Escape");
  check("Esc закрывает меню и возвращает страницу", await shownUrl("/err"));
  await panel().locator("[aria-label='Ещё']").click();
  await panel().locator(".browser-popover button", { hasText: "Инструменты разработчика" }).click();
  check("«Инструменты разработчика» открываются", await until(async () => (await views()).some(view => view.devtools)));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.forEach(view => view.webContents?.closeDevTools()));
  await go(origin + "/store");
  await shownUrl("/store");
  await inPage("/store", "localStorage.setItem('x', '1')");
  await panel().locator("[aria-label='Ещё']").click();
  await panel().locator(".browser-popover button", { hasText: "Очистить данные сайта" }).click();
  check("«Очистить данные сайта» стирает localStorage", await until(async () => await inPage("/store", "localStorage.getItem('x') === null")));

  console.log("Скачивание");
  await go(origin + "/dl");
  await shownUrl("/dl");
  await inPage("/dl", "document.getElementById('dl').click()");
  check("файл скачивается в «Загрузки»", await until(() => Promise.resolve(existsSync(join(downloads, "report.txt")))));
  check("появляется уведомление «Файл скачан»", await until(() => win.getByText("Файл скачан · report.txt").first().isVisible()));

  console.log("Вкладки");
  await go(indexUrl);
  await shownUrl("/index.html");
  await win.locator("[aria-label='Добавить вкладку']").click();
  const pick = win.locator(".panel-picker .panel-pick", { hasText: "Новая вкладка браузера" });
  check("в меню «+» есть «Новая вкладка браузера»", await pick.isVisible());
  check("меню «+» не перекрыто страницей", await until(async () => !(await visibleView())));
  await pick.click();
  check("«+» открывает новую пустую вкладку", await until(async () => await tabs().count() === 2 && await panel().locator(".browser-empty").isVisible()));
  await tabs().first().click();
  await shownUrl("/index.html");
  await inPage("/index.html", "document.getElementById('open').click()");
  check("window.open открывает новую вкладку", await until(async () => await tabs().count() === 3 && await activeTitle() === "Вторая страница"), (await tabTitles()).join(", "));
  check("в новой вкладке нужная страница", await shownUrl("/page2.html"));
  await tabs().first().click();
  await shownUrl("/index.html");
  await inPage("/index.html", "document.getElementById('blank').click()");
  check("ссылка target=_blank открывает новую вкладку", await until(async () => await tabs().count() === 4), (await tabTitles()).join(", "));
  const loaded = (await views()).length;
  await win.locator(".panel-tab[data-active] .panel-tab-close").click({ force: true });
  check("«×» закрывает вкладку", await until(async () => await tabs().count() === 3));
  check("закрытая вкладка выгружает страницу", await until(async () => (await views()).length === loaded - 1), String((await views()).length));
  await win.keyboard.press("Control+Shift+KeyB");
  check("Ctrl+Shift+B на вкладке браузера сворачивает панель", await until(async () => !(await panelOpen())));
  await win.keyboard.press("Control+Shift+KeyB");
  check("повторный Ctrl+Shift+B возвращает ту же вкладку, не создавая новую", await until(async () => await panelOpen() && await tabs().count() === 3));

  console.log("После перезапуска");
  const saved = await tabTitles();
  await Promise.race([app.close(), sleep(8000)]);
  await launch();
  await win.keyboard.press("Control+Shift+KeyB");
  check("вкладки браузера восстанавливаются", await until(async () => await tabs().count() === saved.length), (await tabTitles()).join(", ") + " vs " + saved.join(", "));
  check("активная вкладка снова загружает свою страницу", await until(async () => Boolean(await visibleView())));

  console.log("Закрытие всех вкладок");
  for (let index = 0; index < 8 && await win.locator(".panel-tab[data-browser]").count(); index++) {
    await win.locator(".panel-tab[data-browser] .panel-tab-close").last().click({ force: true });
    await sleep(250);
  }
  check("все страницы выгружены", await until(async () => (await views()).length === 0));
  check("панель свернулась", await until(async () => !(await panelOpen())));
  await win.keyboard.press("Control+Shift+KeyB");
  check("браузер открывается заново пустым, без старой страницы", await until(async () => await tabs().count() === 1 && await panel().locator(".browser-empty").isVisible()));
  await sleep(1500);
  check("старая страница не загружается снова", (await views()).length === 0);

  if (external) {
    console.log("Во внешнем браузере (откроются три вкладки системного браузера)");
    await go(origin + "/ext");
    await shownUrl("/ext");
    await panel().locator("[aria-label='Открыть во внешнем браузере']").click();
    check("страница localhost открывается во внешнем браузере", await until(async () => hits.includes("http"), 20000), JSON.stringify(hits));
    await go(indexUrl);
    await shownUrl("/index.html");
    await panel().locator("[aria-label='Открыть во внешнем браузере']").click();
    check("файл из папки с кириллицей открывается во внешнем браузере", await until(async () => hits.includes("file"), 20000), JSON.stringify(hits));
    await win.locator("[aria-label='Добавить вкладку']").click();
    await win.locator(".panel-picker .panel-pick", { hasText: "Файлы" }).click();
    await win.locator(".file-tree .tree-row", { hasText: "index.html" }).click({ button: "right" });
    await win.locator(".file-menu [role=menuitem]", { hasText: "Открыть во внешнем браузере" }).click();
    check("«Открыть во внешнем браузере» из меню файла", await until(async () => hits.filter(item => item === "file").length >= 2, 20000), JSON.stringify(hits));
  }
} catch (error) {
  check("сценарий дошёл до конца", false, error instanceof Error ? error.message.split("\n")[0] : String(error));
} finally {
  if (app) await Promise.race([app.close(), sleep(8000)]);
  server.close();
}
const failed = results.filter(result => !result.ok);
console.log("\n" + (results.length - failed.length) + " из " + results.length + " проверок прошли" + (failed.length ? "; не прошли: " + failed.map(result => result.name).join("; ") : ""));
process.exit(failed.length ? 1 : 0);
