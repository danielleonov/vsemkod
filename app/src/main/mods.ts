import { watch, type FSWatcher } from "node:fs";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ModEntry, ModsState } from "../shared/api";
import { readJson } from "./storage";

/**
 * Моды vsemkod: папка `mods/<id>/` меняет приложение под пользователя без программирования.
 * - `mod.json` — название и описание;
 * - `theme.css` — оформление поверх стилей приложения;
 * - `instructions.md` — правила для агента во всех проектах;
 * - `commands/<имя>.md` — свои команды «/имя» (шаблон запроса, `$ARGUMENTS` — текст после команды);
 * - `skills/<навык>/SKILL.md` — навыки агента.
 * Моды не запускают программы. Папка отслеживается: правка подхватывается сразу, а сломанный мод
 * не ломает приложение — работает его прежняя проверенная версия, рядом понятная ошибка.
 */

export const modId = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(48);
const manifestSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).optional(),
  version: z.string().trim().max(20).optional()
});
const stateSchema = z.object({ disabled: z.array(modId).max(500) });
const commandName = /^[\p{L}\p{N}_-]{1,32}$/u;
/** Команды приложения: мод не может их подменить. */
const reservedCommands = new Set(["new", "plan", "model", "export", "compact", "init", "review", "help"]);
const limits = { theme: 200_000, instructions: 50_000, command: 20_000, commands: 40, skills: 40 };

export type LoadedMod = {
  id: string; name: string; description?: string; version?: string; path: string;
  theme?: string; instructions?: string; commands: { name: string; description?: string; template: string }[]; skills: string[];
};

class ModError extends Error {}

async function entry(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function text(path: string, limit: number, label: string) {
  const info = await entry(path);
  if (!info) return undefined;
  if (!info.isFile()) throw new ModError(label + " должен быть обычным файлом.");
  if (info.size > limit) throw new ModError(label + " больше " + Math.round(limit / 1000) + " КБ.");
  const content = await readFile(path);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(content).replace(/^﻿/, ""); }
  catch { throw new ModError(label + " сохранён не в UTF-8."); }
}

/** Проверяет оформление: внешние адреса и подключение чужих файлов запрещены, скобки должны сходиться. */
export function checkTheme(css: string) {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
  if (/@import/i.test(plain)) throw new ModError("В theme.css нельзя подключать другие файлы через @import.");
  for (const match of plain.matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi)) {
    if (!/^data:/i.test(match[2].trim())) throw new ModError("В theme.css картинки и шрифты можно вставлять только как data:-адрес, без ссылок на интернет и файлы.");
  }
  if (/expression\s*\(|javascript:|<\/?style/i.test(plain)) throw new ModError("В theme.css есть недопустимый код.");
  let depth = 0;
  for (const char of plain.replace(/(["'])(?:\\.|(?!\1).)*\1/g, "")) {
    if (char === "{") depth++;
    if (char === "}" && --depth < 0) break;
  }
  if (depth !== 0) throw new ModError(depth > 0 ? "В theme.css не хватает закрывающей скобки «}»." : "В theme.css лишняя закрывающая скобка «}».");
  return css;
}

/** «---\ndescription: …\n---\nтекст» → описание и шаблон команды. */
export function parseCommand(source: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  const description = match && /^description:\s*(.+)$/m.exec(match[1])?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
  const template = (match ? source.slice(match[0].length) : source).trim();
  return { description: description || undefined, template };
}

export async function loadMod(root: string, id: string): Promise<LoadedMod> {
  if (!modId.safeParse(id).success) throw new ModError("Имя папки мода — латинские буквы, цифры и дефис, например night-theme.");
  const path = join(root, id);
  const raw = await text(join(path, "mod.json"), 20_000, "mod.json");
  if (raw === undefined) throw new ModError("Нет файла mod.json с названием мода.");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new ModError("mod.json — не JSON: проверьте кавычки и запятые."); }
  const manifest = manifestSchema.safeParse(parsed);
  if (!manifest.success) throw new ModError("В mod.json нужно поле name — название мода до 60 символов.");
  const themeSource = await text(join(path, "theme.css"), limits.theme, "theme.css");
  const theme = themeSource === undefined ? undefined : checkTheme(themeSource);
  const instructions = (await text(join(path, "instructions.md"), limits.instructions, "instructions.md"))?.trim() || undefined;
  const commands: LoadedMod["commands"] = [];
  const commandFolder = join(path, "commands");
  if ((await entry(commandFolder))?.isDirectory()) {
    const files = (await readdir(commandFolder)).filter(name => name.toLowerCase().endsWith(".md")).sort();
    if (files.length > limits.commands) throw new ModError("В моде больше " + limits.commands + " команд.");
    for (const file of files) {
      const name = file.slice(0, -3);
      if (!commandName.test(name)) throw new ModError("Команда «" + file + "»: имя — буквы, цифры, дефис, до 32 символов.");
      if (reservedCommands.has(name.toLowerCase())) throw new ModError("Команда /" + name + " уже есть в vsemkod — выберите другое имя.");
      const command = parseCommand(await text(join(commandFolder, file), limits.command, "Команда " + file) ?? "");
      if (!command.template) throw new ModError("Команда /" + name + " пустая: напишите, что должен сделать агент.");
      commands.push({ name, ...command });
    }
  }
  const skills: string[] = [];
  const skillFolder = join(path, "skills");
  if ((await entry(skillFolder))?.isDirectory()) {
    for (const name of (await readdir(skillFolder)).sort()) {
      if (!(await entry(join(skillFolder, name)))?.isDirectory()) continue;
      if (!(await entry(join(skillFolder, name, "SKILL.md")))?.isFile()) throw new ModError("В навыке «" + name + "» нет файла SKILL.md.");
      skills.push(name);
    }
    if (skills.length > limits.skills) throw new ModError("В моде больше " + limits.skills + " навыков.");
  }
  if (!theme && !instructions && !commands.length && !skills.length) {
    throw new ModError("Мод пока ничего не меняет: добавьте theme.css, instructions.md, папку commands или skills.");
  }
  return { id, ...manifest.data, path, theme, instructions, commands, skills };
}

export type ModsEngine = { skills: string[]; instructions: string[]; commands: Record<string, { template: string; description?: string }> };

export class ModsService {
  private good = new Map<string, LoadedMod>();
  private entries: ModEntry[] = [];
  private disabled = new Set<string>();
  private watcher?: FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  private loading = Promise.resolve();
  private snapshot = "";

  constructor(
    readonly folder: string,
    private readonly stateFile: string,
    /** Сюда пишутся проверенные копии правил агента: движок читает их, даже если файл мода сейчас сломан. */
    private readonly output: string,
    private readonly changed: (state: ModsState, engineChanged: boolean) => void = () => {}
  ) {}

  async start() {
    await mkdir(this.folder, { recursive: true });
    await writeGuide(this.folder);
    this.disabled = new Set((await readJson(this.stateFile, stateSchema))?.disabled ?? []);
    await this.reload();
    try {
      this.watcher = watch(this.folder, { recursive: true }, () => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.reload(), 250);
      });
      this.watcher.on("error", () => {});
    } catch { /* Без слежения: изменения подхватятся при следующем запуске или по кнопке. */ }
  }

  close() {
    clearTimeout(this.timer);
    this.watcher?.close();
  }

  reload(): Promise<void> {
    this.loading = this.loading.then(() => this.load(), () => this.load());
    return this.loading;
  }

  state(): ModsState {
    const theme = this.active().filter(mod => mod.theme).map(mod => "/* Мод «" + mod.name.replace(/\*\//g, "") + "» */\n" + mod.theme).join("\n\n");
    return { folder: this.folder, entries: this.entries, theme };
  }

  /** Что из модов отдать движку: навыки, правила и команды включённых модов. */
  engine(): ModsEngine {
    const commands: ModsEngine["commands"] = {};
    for (const mod of this.active()) for (const command of mod.commands) {
      if (!(command.name in commands)) commands[command.name] = { template: command.template, ...(command.description ? { description: command.description } : {}) };
    }
    return {
      skills: this.active().filter(mod => mod.skills.length).map(mod => join(mod.path, "skills")),
      instructions: this.active().filter(mod => mod.instructions).map(mod => join(this.output, mod.id + ".md")),
      commands
    };
  }

  async toggle(id: string, enabled: boolean) {
    if (enabled) this.disabled.delete(id); else this.disabled.add(id);
    await mkdir(join(this.stateFile, ".."), { recursive: true });
    await writeFile(this.stateFile, JSON.stringify({ disabled: [...this.disabled].sort() }, null, 2));
    await this.reload();
    return this.state();
  }

  private active() {
    return [...this.good.values()].filter(mod => !this.disabled.has(mod.id)).sort((a, b) => a.id.localeCompare(b.id));
  }

  private async load() {
    const names = (await readdir(this.folder, { withFileTypes: true }).catch(() => []))
      .filter(item => item.isDirectory() && !item.name.startsWith(".")).map(item => item.name).sort();
    const entries: ModEntry[] = [];
    for (const id of [...this.good.keys()]) if (!names.includes(id)) this.good.delete(id);
    for (const id of names) {
      try {
        this.good.set(id, await loadMod(this.folder, id));
      } catch (error) {
        const message = error instanceof ModError ? error.message : "Не удалось прочитать мод: " + (error instanceof Error ? error.message : String(error));
        const previous = this.good.get(id);
        entries.push(previous ? { ...describe(previous, !this.disabled.has(id)), error: message, stale: true }
          : { id, name: id, path: join(this.folder, id), enabled: false, theme: false, instructions: false, commands: [], skills: [], error: message });
        continue;
      }
      entries.push(describe(this.good.get(id)!, !this.disabled.has(id)));
    }
    // Одинаковая команда в двух модах: работает первая по алфавиту, у второго — предупреждение.
    const owners = new Map<string, string>();
    for (const mod of this.active()) for (const command of mod.commands) {
      const owner = owners.get(command.name);
      if (owner === undefined) { owners.set(command.name, mod.name); continue; }
      const item = entries.find(value => value.id === mod.id);
      if (item && !item.error) item.error = "Команда /" + command.name + " уже есть в моде «" + owner + "» — работает та.";
    }
    await mkdir(this.output, { recursive: true });
    for (const mod of this.active()) if (mod.instructions) {
      await writeFile(join(this.output, mod.id + ".md"), "<!-- Мод vsemkod «" + mod.name + "» -->\n" + mod.instructions + "\n");
    }
    this.entries = entries;
    const snapshot = JSON.stringify([this.engine(), this.active().map(mod => mod.instructions ?? "")]);
    const engineChanged = snapshot !== this.snapshot;
    this.snapshot = snapshot;
    this.changed(this.state(), engineChanged);
  }
}

function describe(mod: LoadedMod, enabled: boolean): ModEntry {
  return {
    id: mod.id, name: mod.name, description: mod.description, version: mod.version, path: mod.path, enabled,
    theme: !!mod.theme, instructions: !!mod.instructions, commands: mod.commands.map(command => command.name), skills: mod.skills
  };
}

/** Навык vsemkod «как собрать мод»: агент в любом проекте понимает просьбу «поменяй цвета приложения» или «добавь команду». */
export async function writeModSkill(configDirectory: string, folder: string) {
  const directory = join(configDirectory, "builtin-skills", "vsemkod-mods");
  const path = join(directory, "SKILL.md");
  const content = "---\nname: vsemkod-mods\ndescription: Применяй, когда пользователь хочет изменить само приложение vsemkod: цвета, тему, шрифт, " +
    "свои команды «/…», постоянные правила или навыки агента. Собирает мод в папке модов vsemkod.\n---\n\n" + modGuide(folder);
  await mkdir(directory, { recursive: true });
  if (await readFile(path, "utf8").catch(() => undefined) !== content) await writeFile(path, content);
}

const guideMarker = "<!-- vsemkod: инструкция для модов, файл обновляется приложением -->";

/** AGENTS.md в папке модов: агент, открытый в этой папке, сразу знает формат. Свой файл пользователя не трогаем. */
async function writeGuide(folder: string) {
  const path = join(folder, "AGENTS.md");
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current !== undefined && !current.startsWith(guideMarker)) return;
  const guide = guideMarker + "\n\n" + modGuide(folder);
  if (current !== guide) await writeFile(path, guide);
}

export function modGuide(folder: string) {
  return `# Моды vsemkod

Эта папка — моды приложения vsemkod: ${folder}
Каждый мод — отдельная папка внутри неё. Имя папки — латиница, цифры и дефис: \`night-theme\`, \`deploy-command\`.
vsemkod следит за папкой и подхватывает изменения сразу, без перезапуска. Если мод сломан, работает его прежняя версия, а в «Настройки → Моды» видна ошибка.

## Из чего состоит мод

- \`mod.json\` — обязателен: \`{ "name": "Ночная тема", "description": "Тёмно-синее оформление", "version": "1.0.0" }\`. name — до 60 символов, description — до 300.
- \`theme.css\` — оформление. Меняйте CSS-переменные для светлой темы в \`:root\`, для тёмной — в \`:root[data-theme="dark"]\`. Главные переменные: \`--bg\` (фон), \`--sidebar\` (боковая панель), \`--text\`, \`--secondary\`, \`--muted\` (текст), \`--line\` (линии), \`--menu\` (меню и карточки), \`--mint\` (акцент: ссылки, выделение), \`--mint-fill\` и \`--on-mint-fill\` (кнопка «Отправить» и главные кнопки), \`--font\` (шрифт). Нельзя: \`@import\` и \`url()\` с адресами в интернете или на файлы — только \`data:\`.
  Перекрашиваете фон — перекрасьте и текст на нём. Тёмная боковая панель в светлой теме: \`:root { --sidebar: #12233f; }\` и \`.sidebar { --text: #eef3fb; --secondary: #b9c6dc; --muted: #8a9ab5; --hover: rgb(255 255 255 / 8%); --selected: rgb(255 255 255 / 12%); }\` — переменные внутри \`.sidebar\` действуют только на панель.
- \`instructions.md\` — правила для агента во всех проектах, обычным текстом: «Отвечай коротко», «Пиши комментарии на русском».
- \`commands/<имя>.md\` — своя команда «/имя» в поле ввода. Имя файла = имя команды, можно по-русски: \`commands/деплой.md\`. Внутри — что должен сделать агент; \`$ARGUMENTS\` заменяется текстом после команды. Описание для меню — в начале файла:
  \`\`\`
  ---
  description: Опубликовать сайт
  ---
  Собери проект и опубликуй его. Учти: $ARGUMENTS
  \`\`\`
  Имена new, plan, model, export, compact, init, review, help заняты.
- \`skills/<навык>/SKILL.md\` — навык агента: в начале файла \`---\\nname: …\\ndescription: когда применять\\n---\`, дальше инструкция.

В моде должно быть хотя бы одно из: theme.css, instructions.md, commands, skills. Моды не запускают программы и не ходят в интернет.

## Как делать мод по просьбе пользователя

1. Придумай короткое имя папки, создай \`mod.json\` и только нужные файлы.
2. Для оформления меняй переменные, а не переписывай вёрстку: так мод переживёт обновления приложения. Проверь контраст текста на фоне в обеих темах.
3. После записи скажи пользователю, что мод уже работает, и где его выключить: «Настройки → Моды».
`;
}
