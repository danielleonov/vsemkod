import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkTheme, loadMod, ModsService, parseCommand, writeModSkill } from "../src/main/mods";
import type { ModsState } from "../src/shared/api";

const roots: string[] = [];
async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), "vsemkod-mods-"));
  roots.push(root);
  return root;
}
async function put(path: string, content: string) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe("моды vsemkod", () => {
  it("читает мод целиком: оформление, правила, команды по-русски и навыки", async () => {
    const root = await sandbox();
    const mod = join(root, "night-theme");
    await put(join(mod, "mod.json"), JSON.stringify({ name: "Ночная тема", description: "Тёмно-синее оформление", version: "1.0.0" }));
    await put(join(mod, "theme.css"), ":root { --bg: #0b1424; }\n:root[data-theme=\"dark\"] { --mint: #6cf; }");
    await put(join(mod, "instructions.md"), "Отвечай коротко.\n");
    await put(join(mod, "commands", "деплой.md"), "---\ndescription: Опубликовать сайт\n---\nСобери и опубликуй. $ARGUMENTS\n");
    await put(join(mod, "skills", "release", "SKILL.md"), "---\nname: release\ndescription: релиз\n---\nШаги релиза");
    const loaded = await loadMod(root, "night-theme");
    expect(loaded.name).toBe("Ночная тема");
    expect(loaded.theme).toContain("--bg");
    expect(loaded.instructions).toBe("Отвечай коротко.");
    expect(loaded.commands).toEqual([{ name: "деплой", description: "Опубликовать сайт", template: "Собери и опубликуй. $ARGUMENTS" }]);
    expect(loaded.skills).toEqual(["release"]);
  });

  it("объясняет ошибки простыми словами", async () => {
    const root = await sandbox();
    await expect(loadMod(root, "Night Theme")).rejects.toThrow("латинские буквы");
    await put(join(root, "empty", "mod.json"), JSON.stringify({ name: "Пусто" }));
    await expect(loadMod(root, "empty")).rejects.toThrow("ничего не меняет");
    await put(join(root, "bad-json", "mod.json"), "{ name: 'x' }");
    await expect(loadMod(root, "bad-json")).rejects.toThrow("не JSON");
    await put(join(root, "taken", "mod.json"), JSON.stringify({ name: "Занято" }));
    await put(join(root, "taken", "commands", "new.md"), "Новый чат");
    await expect(loadMod(root, "taken")).rejects.toThrow("/new уже есть в vsemkod");
  });

  it("оформление: без ссылок наружу и @import, скобки должны сходиться", () => {
    expect(() => checkTheme("@import url(https://evil.example/x.css);")).toThrow("@import");
    expect(() => checkTheme("body { background: url(https://evil.example/a.png) }")).toThrow("data:");
    expect(() => checkTheme("body { background: url('file:///C:/secret.png') }")).toThrow("data:");
    expect(() => checkTheme(":root { --bg: #000;")).toThrow("закрывающей скобки");
    expect(() => checkTheme(":root { --bg: #000; } }")).toThrow("лишняя");
    expect(checkTheme(":root { --mark: url(\"data:image/svg+xml;utf8,<svg/>\"); content: '}'; }")).toContain("data:");
  });

  it("описание команды берётся из шапки, без шапки весь текст — шаблон", () => {
    expect(parseCommand("---\ndescription: \"Проверить сайт\"\n---\nПроверь $ARGUMENTS")).toEqual({ description: "Проверить сайт", template: "Проверь $ARGUMENTS" });
    expect(parseCommand("Просто сделай")).toEqual({ description: undefined, template: "Просто сделай" });
  });

  it("сломанный мод не ломает приложение: работает прежняя версия, видна ошибка; выключение убирает его", async () => {
    const data = await sandbox();
    const folder = join(data, "mods");
    const mod = join(folder, "blue");
    await put(join(mod, "mod.json"), JSON.stringify({ name: "Синяя" }));
    await put(join(mod, "theme.css"), ":root { --bg: #00f; }");
    await put(join(mod, "instructions.md"), "Пиши по-русски.");
    await put(join(mod, "commands", "проверь.md"), "Проверь проект");
    const events: [ModsState, boolean][] = [];
    const service = new ModsService(folder, join(data, "mods-state.json"), join(data, "out"), (state, engine) => events.push([state, engine]));
    await service.start();
    try {
      expect(service.state().theme).toContain("--bg: #00f");
      expect(service.engine()).toEqual({
        skills: [], instructions: [join(data, "out", "blue.md")], commands: { "проверь": { template: "Проверь проект" } }
      });
      expect(await readFile(join(data, "out", "blue.md"), "utf8")).toContain("Пиши по-русски.");
      expect(await readFile(join(folder, "AGENTS.md"), "utf8")).toContain("# Моды vsemkod");
      expect(events.at(-1)?.[1]).toBe(true);

      await put(join(mod, "theme.css"), ":root { --bg: #f00;");
      await service.reload();
      const broken = service.state();
      expect(broken.entries[0]).toMatchObject({ id: "blue", stale: true, enabled: true });
      expect(broken.entries[0].error).toContain("закрывающей скобки");
      expect(broken.theme).toContain("--bg: #00f");
      expect(events.at(-1)?.[1]).toBe(false);

      const off = await service.toggle("blue", false);
      expect(off.theme).toBe("");
      expect(service.engine().commands).toEqual({});
      expect(JSON.parse(await readFile(join(data, "mods-state.json"), "utf8"))).toEqual({ disabled: ["blue"] });

      await rm(mod, { recursive: true });
      await service.reload();
      expect(service.state().entries).toEqual([]);
    } finally {
      service.close();
    }
  });

  it("одинаковая команда в двух модах: работает первая по алфавиту, у второй предупреждение", async () => {
    const data = await sandbox();
    const folder = join(data, "mods");
    for (const id of ["alpha", "beta"]) {
      await put(join(folder, id, "mod.json"), JSON.stringify({ name: id }));
      await put(join(folder, id, "commands", "деплой.md"), "Деплой из " + id);
    }
    const service = new ModsService(folder, join(data, "state.json"), join(data, "out"));
    await service.start();
    try {
      expect(service.engine().commands["деплой"].template).toBe("Деплой из alpha");
      expect(service.state().entries.find(entry => entry.id === "beta")?.error).toContain("уже есть в моде «alpha»");
    } finally {
      service.close();
    }
  });

  it("движок получает навыки, правила и команды включённых модов", async () => {
    const { engineConfig } = await import("../src/main/engine/config");
    const catalog = { schemaVersion: 1 as const, generatedAt: "2026-12-01T00:00:00.000Z", providers: [], offers: [], candidates: [],
      models: [{ id: "m", vendor: "V", name: "M", tier: "top" as const, description: "M", rank: 1, contextWindow: 32_000, capabilities: ["tools" as const] }] };
    const mods = { skills: ["/mods/a/skills"], instructions: ["/out/a.md"], commands: { "деплой": { template: "Опубликуй $ARGUMENTS" } }, revision: 3 };
    const config = engineConfig(catalog, [], { baseUrl: "http://127.0.0.1:1/v1", token: "t" }, "/engine",
      () => ({ agentSteps: 0, webSearch: false, mcp: {}, mods }));
    expect(config.instructions).toEqual([join("/engine", "vsemkod", "agent-rules.md"), "AGENTS.md", "/out/a.md"]);
    expect(config.skills.slice(-2)).toEqual([join("/engine", "builtin-skills"), "/mods/a/skills"]);
    expect(config).toMatchObject({ commands: { "деплой": { template: "Опубликуй $ARGUMENTS" } } });
    const plain = engineConfig(catalog, [], { baseUrl: "http://127.0.0.1:1/v1", token: "t" }, "/engine", () => ({ agentSteps: 0, webSearch: false, mcp: {} }));
    expect("commands" in plain).toBe(false);
  });

  it("свой AGENTS.md пользователя в папке модов не перезаписывается, навык модов знает путь к папке", async () => {
    const data = await sandbox();
    const folder = join(data, "mods");
    await put(join(folder, "AGENTS.md"), "Мои правила");
    const service = new ModsService(folder, join(data, "state.json"), join(data, "out"));
    await service.start();
    service.close();
    expect(await readFile(join(folder, "AGENTS.md"), "utf8")).toBe("Мои правила");
    await writeModSkill(join(data, "engine"), folder);
    const skill = await readFile(join(data, "engine", "builtin-skills", "vsemkod-mods", "SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\nname: vsemkod-mods\ndescription: /);
    expect(skill).toContain(folder);
  });
});
