/** Отказ источника (HTTP 4xx): причина из тела ошибки — короткий текст для чата и тип для решений маршрутизатора. */
export type RejectionKind = "context" | "output" | "tools" | "images" | "model" | "other";

const secrets = /\b(?:sk|gsk|pk|rk|tr|hf|key|AIza)[-_][A-Za-z0-9_-]{12,}|\b[A-Za-z0-9_-]{40,}\b/g;

function pick(value: unknown, depth = 0): string | undefined {
  if (depth > 4) return;
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) return value.map(item => pick(item, depth + 1)).filter(Boolean).join("; ") || undefined;
  const record = value as Record<string, unknown>;
  const metadata = record.metadata && typeof record.metadata === "object" ? record.metadata as Record<string, unknown> : undefined;
  const raw = pick(metadata?.raw, depth + 1);
  const message = pick(record.message, depth + 1) ?? pick(record.msg, depth + 1) ?? pick(record.detail, depth + 1) ??
    pick(record.error, depth + 1) ?? pick(record.error_msg, depth + 1);
  // OpenRouter-подобные шлюзы пишут общий message («Provider returned error»), а настоящую причину кладут в metadata.raw.
  return raw && (!message || /provider returned error|upstream error/i.test(message)) ? raw : message;
}

function parse(text: string) {
  try { return pick(JSON.parse(text)); } catch { return undefined; }
}

/** Человекочитаемая причина из тела ошибки, без ключей и не длиннее 220 символов. */
export function upstreamReason(body: string): string | undefined {
  const text = body.trim();
  if (!text) return;
  let reason = text.startsWith("{") || text.startsWith("[") ? parse(text) : text.startsWith("<") ? undefined : text;
  if (reason?.trim().startsWith("{")) reason = parse(reason.trim()) ?? reason;
  reason = reason?.replace(/\s+/g, " ").replace(secrets, "…").trim();
  if (!reason) return;
  return reason.length > 220 ? reason.slice(0, 219).trimEnd() + "…" : reason;
}

export function rejectionKind(reason = ""): RejectionKind {
  if (/context.{0,20}(length|window|limit|size)|maximum context|prompt is too long|(input|prompt|request|message)s?.{0,30}too (long|large)|too many (input |prompt )?tokens|exceed.{0,40}(context|token|limit)|payload too large/i.test(reason)) return "context";
  if (/max_(completion_)?tokens|max(imum)? output|output tokens/i.test(reason)) return "output";
  if (/\b(tools?|function)[_ ]?(calls?|calling|choice)?\b.{0,60}(not support|unsupported|invalid|not enabled|not allowed)|(not support|unsupported|does not support).{0,40}\b(tools?|function)/i.test(reason)) return "tools";
  if (/image|vision|multimodal/i.test(reason) && /support|invalid|allowed|accept/i.test(reason)) return "images";
  if (/model.{0,40}(not found|does not exist|not available|unavailable|not supported|is not a valid|invalid|deprecated|retired|decommission)|no such model|unknown model|invalid model/i.test(reason)) return "model";
  return "other";
}

const explanations: Record<Exclude<RejectionKind, "other">, string> = {
  context: "чат длиннее, чем принимает этот источник",
  output: "источник не принял лимит длины ответа",
  tools: "источник не поддерживает инструменты агента для этой модели",
  images: "источник не принимает картинки для этой модели",
  model: "модель у этого источника сейчас недоступна"
};

export function describeRejection(provider: string, status: number, body: string) {
  const reason = upstreamReason(body);
  const kind = rejectionKind(reason);
  const head = provider + " отклонил запрос (HTTP " + status + ")";
  const quoted = reason ? "«" + reason.replace(/[.。]+$/, "") + "»" : undefined;
  const message = kind !== "other" ? head + ": " + explanations[kind] + "." + (quoted ? " Ответ источника: " + quoted + "." : "")
    : quoted ? head + ": " + quoted + "." : head + " и не объяснил причину.";
  return { message, kind, reason };
}
