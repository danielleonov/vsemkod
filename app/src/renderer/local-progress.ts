import type { LocalProgress } from "./chat-state";

/**
 * «Локальная модель читает запрос: 42 тыс. из 118 тыс. токенов (36%) · 2:31»; если сервер занят соседним запросом —
 * что этот ждёт очереди; если сервер прогресс не сообщает — просто время.
 */
export function localProgressText(local: LocalProgress, now: number) {
  const seconds = Math.max(0, Math.floor((now - local.since) / 1000));
  const elapsed = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  const tokens = (value: number) => value >= 10_000 ? Math.round(value / 1000) + " тыс." : value.toLocaleString("ru-RU");
  if (local.processed !== undefined && local.total) {
    const percent = Math.min(100, Math.floor(local.processed / local.total * 100));
    return "Локальная модель читает запрос: " + tokens(local.processed) + " из " + tokens(local.total) + " токенов (" + percent + "%) · " + elapsed;
  }
  if (local.others) {
    return "Локальная модель занята " + (local.others === 1 ? "другим запросом vsemkod" : "другими запросами vsemkod (" + local.others + ")") +
      ", этот ждёт очереди · " + elapsed;
  }
  return "Локальная модель читает запрос · " + elapsed + ". На ноутбуке длинный запрос может читаться несколько минут.";
}
