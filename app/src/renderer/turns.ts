import type { ChatPart } from "../shared/api";

type UserPart = Extract<ChatPart, { kind: "user" | "text" }>;
type TurnEnd = Extract<ChatPart, { kind: "turn" }>;
type AgentPart = Exclude<ChatPart, TurnEnd>;

export type ChatStatus = "working" | "queued" | "permission" | "question" | "ready" | "error";
export const chatStatusLabel: Record<ChatStatus, string> = {
  working: "Агент работает", queued: "В очереди", permission: "Ждёт ответа", question: "Ждёт ответа", ready: "Готово", error: "Ошибка"
};

export function groupTurns(parts: ChatPart[]) {
  const turns: { user?: UserPart; agent: AgentPart[]; end?: TurnEnd }[] = [];
  for (const part of parts) {
    if (part.kind === "user") turns.push({ user: part, agent: [] });
    else {
      if (!turns.length) turns.push({ agent: [] });
      const current = turns.at(-1)!;
      if (part.kind === "turn") current.end = part;
      else current.agent.push(part);
    }
  }
  return turns;
}

export function turnContent(parts: AgentPart[], live: boolean, end?: TurnEnd) {
  const lastAction = parts.findLastIndex(part => part.kind === "tool" || part.kind === "note");
  const work = parts.filter((part, index) => part.kind !== "text" || index <= lastAction);
  const answer = parts.filter((part, index): part is UserPart => part.kind === "text" && index > lastAction);
  return { work, answer, actions: work.filter(part => part.kind === "tool").length, collapsed: !live,
    seconds: end?.seconds ?? work.reduce((total, part) => total + (part.kind === "reasoning" ? part.seconds ?? 0 : 0), 0) };
}

type ToolPart = Extract<AgentPart, { kind: "tool" }>;

/**
 * Подряд идущие одинаковые проверки («Проверил *.html» десять раз) — одна строка со счётчиком.
 * Правки не склеиваются: у каждой свой дифф.
 */
export function mergeRepeats(parts: AgentPart[]): (AgentPart | (ToolPart & { repeats: number }))[] {
  const merged: (AgentPart | (ToolPart & { repeats: number }))[] = [];
  for (const part of parts) {
    const previous = merged.at(-1);
    if (part.kind === "tool" && !part.diff && part.status !== "running" && previous?.kind === "tool" && !previous.diff &&
        previous.tool === part.tool && previous.target === part.target && previous.status === part.status) {
      merged[merged.length - 1] = { ...previous, repeats: ("repeats" in previous ? previous.repeats : 1) + 1 };
    } else merged.push(part);
  }
  return merged;
}

/** Пока агент работает, видны последние шаги; ранние свёрнуты в одну строку. */
export const liveVisibleSteps = 4;

export function duration(seconds: number) {
  const total = Math.floor(Math.max(0, seconds));
  const minutes = Math.floor(total / 60);
  return (minutes ? minutes + " мин " : "") + total % 60 + " с";
}

/**
 * Команда для строки «Запускает …»: без обёрток оболочки и кавычек вокруг неё.
 * «cmd /c "npm -v"; pip --version» → «npm -v; pip --version». Путь к файлу резать по «/» нельзя — это команда.
 */
export function commandLabel(command: string) {
  const text = command.replace(/\s+/g, " ").trim()
    .replace(/^(?:cmd(?:\.exe)?\s+\/[cs]|(?:pwsh|powershell)(?:\.exe)?(?:\s+-\w+)*\s+-c(?:ommand)?|(?:ba|z)?sh\s+-l?c)\s+/i, "")
    .replace(/^(["'])(.*?)\1(?=;|&&|\s|$)/, "$2");
  return text.length > 48 ? text.slice(0, 47).trimEnd() + "…" : text;
}
