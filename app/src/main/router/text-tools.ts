/**
 * Вызовы инструментов, которые модель написала текстом вместо tool_calls. Так бывает, когда у источника или у локального
 * сервера не настроен разбор вызовов: Qwen и Hermes пишут <tool_call>{"name": …}</tool_call> или
 * <tool_call><function=…><parameter=…>…</parameter></function></tool_call>, DeepSeek — свои служебные токены.
 * Движок такой текст не исполняет, и ход заканчивается ничем. Маршрутизатор превращает его в настоящие tool_calls.
 *
 * Превращаем, только если все вызовы в блоке названы инструментами из запроса и аргументы разобрались в объект;
 * иначе текст остаётся как был. Блок внутри ``` — это пример в ответе, его не трогаем.
 */

const DS_CALLS_BEGIN = "<｜tool▁calls▁begin｜>";
const DS_CALLS_END = "<｜tool▁calls▁end｜>";
const DS_CALL_BEGIN = "<｜tool▁call▁begin｜>";
const DS_CALL_END = "<｜tool▁call▁end｜>";
const DS_SEP = "<｜tool▁sep｜>";

const PAIRS: readonly (readonly [string, string])[] = [
  ["<tool_call>", "</tool_call>"],
  [DS_CALLS_BEGIN, DS_CALLS_END],
  ["<function=", "</function>"]
];
const OPENERS = PAIRS.map(([open]) => open);
/** Дольше держать незакрытый блок не будем: это уже не вызов, а текст. */
const HOLD_LIMIT = 1024 * 1024;

export type ToolSpec = { name: string; types: Record<string, string | undefined> };
type Call = { name: string; arguments: Record<string, unknown> };
type Piece = { text: string } | { calls: Call[] };

/** Инструменты из запроса: имя и тип каждого параметра (для XML-формата, где значения приходят строками). */
export function requestTools(body: Record<string, unknown>): Map<string, ToolSpec> {
  const tools = new Map<string, ToolSpec>();
  if (!Array.isArray(body.tools)) return tools;
  for (const tool of body.tools as { function?: { name?: unknown; parameters?: { properties?: Record<string, { type?: unknown }> } } }[]) {
    const name = tool?.function?.name;
    if (typeof name !== "string") continue;
    const properties = tool.function?.parameters?.properties ?? {};
    tools.set(name, { name, types: Object.fromEntries(Object.entries(properties).map(([key, value]) =>
      [key, typeof value?.type === "string" ? value.type : undefined])) });
  }
  return tools;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function stripFence(text: string) {
  const fenced = /^\s*```[a-z]*\s*\n?([\s\S]*?)\n?\s*```\s*$/i.exec(text);
  return (fenced ? fenced[1] : text).trim();
}

function jsonCall(text: string): Call | undefined {
  const value = object(parseJson(stripFence(text)));
  const name = value?.name;
  if (typeof name !== "string") return;
  let args: unknown = value?.arguments ?? value?.parameters ?? {};
  if (typeof args === "string") args = parseJson(args);
  const parsed = object(args);
  return parsed && { name, arguments: parsed };
}

function xmlCalls(text: string, tools: Map<string, ToolSpec>): Call[] {
  const calls: Call[] = [];
  for (const match of text.matchAll(/<function=([^>\s]+)>([\s\S]*?)<\/function>/g)) {
    const name = match[1];
    const types = tools.get(name)?.types ?? {};
    const args: Record<string, unknown> = {};
    for (const parameter of match[2].matchAll(/<parameter=([^>\s]+)>([\s\S]*?)<\/parameter>/g)) {
      const raw = parameter[2].replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      const type = types[parameter[1]];
      const parsed = type && type !== "string" ? parseJson(raw.trim()) : undefined;
      args[parameter[1]] = parsed === undefined ? raw : parsed;
    }
    calls.push({ name, arguments: args });
  }
  return calls;
}

function deepSeekCalls(text: string): Call[] | undefined {
  const calls: Call[] = [];
  const parts = text.split(DS_CALL_BEGIN).slice(1);
  for (const part of parts) {
    const body = part.split(DS_CALL_END)[0];
    const sep = body.indexOf(DS_SEP);
    if (sep < 0) return;
    let name = body.slice(0, sep).trim();
    let rest = body.slice(sep + DS_SEP.length);
    // Старый формат: function<sep>имя\n```json …```; новый: имя<sep>{…}.
    if (name === "function") {
      const line = rest.indexOf("\n");
      name = (line < 0 ? rest : rest.slice(0, line)).trim();
      rest = line < 0 ? "" : rest.slice(line + 1);
    }
    const args = object(parseJson(stripFence(rest)));
    if (!name || !args) return;
    calls.push({ name, arguments: args });
  }
  return calls.length ? calls : undefined;
}

/** Разбор одного блока от открывающей метки до закрывающей (или до конца ответа). */
export function parseBlock(open: string, inner: string, tools: Map<string, ToolSpec>): Call[] | undefined {
  let calls: Call[] | undefined;
  if (open === DS_CALLS_BEGIN) calls = deepSeekCalls(inner);
  else if (open === "<function=") calls = xmlCalls("<function=" + inner + "</function>", tools);
  else if (inner.includes("<function=")) calls = xmlCalls(inner, tools);
  else {
    const call = jsonCall(inner);
    calls = call && [call];
  }
  return calls?.length && calls.every(call => tools.has(call.name)) ? calls : undefined;
}

/** Самый длинный хвост text, который может оказаться началом метки: его придерживаем до следующего куска. */
function partialTail(text: string) {
  for (let size = Math.min(text.length, Math.max(...OPENERS.map(open => open.length)) - 1); size > 0; size--) {
    const tail = text.slice(-size);
    if (OPENERS.some(open => open.startsWith(tail))) return size;
  }
  return 0;
}

const fences = (text: string) => text.split("```").length - 1;

type Chunk = { choices?: { index?: number; delta?: Record<string, unknown>; finish_reason?: string | null }[]; [key: string]: unknown };

/** Поток SSE-кадров одного ответа: кадр на входе — ноль или несколько кадров на выходе. */
export class TextToolCalls {
  converted = false;
  private pending = "";
  private inFence = false;
  private native = false;
  private count = 0;
  private template: Chunk = {};

  constructor(private readonly tools: Map<string, ToolSpec>) {}

  push(frame: string): string {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n").trim();
    if (data === "[DONE]") return this.frames(this.drain(true)) + frame;
    if (!data) return frame;
    const event = parseJson(data) as Chunk | undefined;
    const choice = Array.isArray(event?.choices) && event.choices.length === 1 && (event.choices[0]?.index ?? 0) === 0
      ? event.choices[0] : undefined;
    if (!event || !choice) return frame;
    const delta = object(choice.delta);
    const finish = choice.finish_reason ?? null;
    if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length) {
      // Источник умеет настоящие вызовы: дальше ничего не превращаем.
      this.native = true;
      return this.frames(this.drain(true)) + frame;
    }
    const content = typeof delta?.content === "string" ? delta.content : "";
    if (!content && finish === null) return frame;
    this.template = event;
    if (this.native) return frame;
    this.pending += content;
    const pieces = this.drain(finish !== null);
    const rest = { ...delta };
    delete rest.content;
    const keep = Object.keys(rest).length > 0;
    let out = keep ? this.chunk(rest, null) : "";
    out += this.frames(pieces);
    // «tool_calls» без единого вызова (бывает у слабых источников) движок принял бы за шаг с инструментами — это обычная остановка.
    if (finish !== null) out += this.chunk({}, this.converted && finish === "stop" ? "tool_calls"
      : !this.converted && finish === "tool_calls" ? "stop" : finish, event);
    return out;
  }

  private drain(final: boolean): Piece[] {
    const pieces: Piece[] = [];
    const text = (value: string) => {
      if (!value) return;
      if (fences(value) % 2) this.inFence = !this.inFence;
      pieces.push({ text: value });
    };
    for (;;) {
      let at = -1;
      let pair: readonly [string, string] | undefined;
      for (const candidate of PAIRS) {
        const index = this.pending.indexOf(candidate[0]);
        if (index >= 0 && (at < 0 || index < at)) { at = index; pair = candidate; }
      }
      if (!pair) {
        // Придерживаем и обрывок ``` — иначе собьётся счёт блоков кода.
        const hold = final ? 0 : Math.max(partialTail(this.pending), /`{1,2}$/.exec(this.pending)?.[0].length ?? 0);
        text(this.pending.slice(0, this.pending.length - hold));
        this.pending = this.pending.slice(this.pending.length - hold);
        return pieces;
      }
      const [open, close] = pair;
      // Метка внутри блока кода — это пример, а не вызов.
      if (this.inFence !== (fences(this.pending.slice(0, at)) % 2 === 1)) {
        text(this.pending.slice(0, at + open.length));
        this.pending = this.pending.slice(at + open.length);
        continue;
      }
      text(this.pending.slice(0, at));
      this.pending = this.pending.slice(at);
      const end = this.pending.indexOf(close, open.length);
      if (end < 0 && !final) {
        if (this.pending.length <= HOLD_LIMIT) return pieces;
        text(this.pending);
        this.pending = "";
        return pieces;
      }
      const block = end < 0 ? this.pending : this.pending.slice(0, end + close.length);
      const inner = end < 0 ? this.pending.slice(open.length) : this.pending.slice(open.length, end);
      const calls = parseBlock(open, inner, this.tools);
      if (calls) {
        this.converted = true;
        pieces.push({ calls });
      } else text(block);
      this.pending = this.pending.slice(block.length);
      if (end < 0) return pieces;
    }
  }

  private frames(pieces: Piece[]) {
    let out = "";
    for (const piece of pieces) {
      if ("text" in piece) out += this.chunk({ content: piece.text }, null);
      else for (const call of piece.calls) {
        out += this.chunk({ tool_calls: [{ index: this.count, id: "call_vsemkod_" + this.count, type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }, null);
        this.count++;
      }
    }
    return out;
  }

  private chunk(delta: Record<string, unknown>, finish: string | null, source: Chunk = this.template) {
    const { choices, ...envelope } = source;
    const choice = { ...choices?.[0], index: 0, delta, finish_reason: finish };
    return "data: " + JSON.stringify({ ...envelope, ...(finish === null ? { usage: undefined } : {}), choices: [choice] }) + "\n\n";
  }
}
