import { performance } from "node:perf_hooks";

/** Столько по умолчанию ждём первый токен от локальной модели: ноутбук читает длинный запрос агента минутами. */
export const LOCAL_FIRST_TOKEN_MS = 20 * 60_000;
/** Если сервер сообщает прогресс именно этого запроса, а число прочитанных токенов столько не растёт, — сервер завис. */
export const LOCAL_PROGRESS_STALL_MS = 3 * 60_000;
/** Пауза в уже идущей генерации, после которой считаем поток оборванным. */
export const LOCAL_STALL_MS = 120_000;
/** Как часто подтверждаем движку, что запрос жив, пока модель читает запрос. */
export const LOCAL_HEARTBEAT_MS = 15_000;

export type PromptProgress = { processed: number; total?: number };

/** Прогресс чтения запроса из события llama.cpp с return_progress: {"prompt_progress": {"processed", "total", …}}. */
export function promptProgress(frame: string): PromptProgress | undefined {
  if (!frame.includes("prompt_progress")) return;
  const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
  let value: unknown;
  try { value = JSON.parse(data); } catch { return; }
  const progress = (value as { prompt_progress?: { processed?: unknown; total?: unknown } } | null)?.prompt_progress;
  if (typeof progress?.processed !== "number" || !Number.isFinite(progress.processed)) return;
  return { processed: progress.processed, total: typeof progress.total === "number" && progress.total > 0 ? progress.total : undefined };
}

/** Грубая оценка числа токенов запроса по размеру JSON: 3,5 символа на токен у кода и русского текста вместе. */
export function estimateTokens(body: unknown) {
  return Math.round(JSON.stringify(body).length / 3.5);
}

export type LocalWaitReport = { since: number | null; processed?: number; total?: number; others?: number };

type LocalWaitOptions = {
  firstTokenMs: number;
  progressStallMs: number;
  heartbeatMs: number;
  /** Прервать запрос к серверу. */
  abort: () => void;
  /** Сказать движку, что модель жива: иначе его сторож оборвёт ход через 2 минуты без токенов. */
  activity: () => void;
  /** Подтвердить движку связь по самому потоку (заголовки и SSE-комментарий). */
  heartbeat: () => void;
  report: (event: LocalWaitReport) => void;
  /** Сколько ещё запросов vsemkod сейчас идёт на этот же сервер. */
  others?: () => number;
  /** Оценка размера запроса в токенах: прогресс с совсем другим total — чужой. */
  expectedTokens?: number;
  now?: () => number;
};

/**
 * Ожидание первого токена от локальной модели. Очередь, чтение запроса и генерация — разные состояния:
 * сердцебиение сервера подтверждает только связь, рост prompt_progress — что запрос читается,
 * а ответ начался с первого содержательного события. Ждём не дольше firstTokenMs.
 *
 * Раньше срока сдаёмся, только если прогресс достоверно наш и перестал расти. Сервер может прислать
 * в ожидающий поток прогресс соседнего запроса, поэтому прогресс не принимаем, пока на тот же сервер идут
 * другие запросы, если total меняется посреди чтения или не похож на размер нашего запроса.
 */
export class LocalWait {
  reason?: string;
  done = false;
  private readonly now: () => number;
  private readonly started: number;
  private readonly since = Date.now();
  private processed = -1;
  private total?: number;
  private grownAt = 0;
  /** Сервер мешает прогресс разных запросов: таймер зависания для этого запроса больше не включаем. */
  private unreliable = false;
  private crowded = false;
  private lastOthers = 0;
  private tick?: ReturnType<typeof setInterval>;
  private beat?: ReturnType<typeof setInterval>;

  constructor(private readonly options: LocalWaitOptions) {
    this.now = options.now ?? (() => performance.now());
    this.started = this.now();
  }

  start() {
    this.lastOthers = this.others();
    if (this.lastOthers) this.crowded = true;
    this.report();
    this.options.activity();
    this.tick = setInterval(() => this.check(), 1000);
    this.beat = setInterval(() => {
      this.options.activity();
      this.options.heartbeat();
    }, this.options.heartbeatMs);
  }

  progress({ processed, total }: PromptProgress) {
    if (this.done) return;
    // Пока на сервере есть соседние запросы, чей это прогресс — не понять; прежний sync уже забыл.
    this.sync();
    if (this.lastOthers || this.unreliable) return;
    const expected = this.options.expectedTokens;
    const foreign = total !== undefined && expected !== undefined && (total < expected / 3 || total > expected * 3 + 2048);
    const mixed = this.processed >= 0 && (total !== undefined && this.total !== undefined && total !== this.total ||
      processed < this.processed);
    if (foreign || mixed) {
      this.unreliable = true;
      this.forget();
      this.report();
      return;
    }
    if (processed > this.processed) {
      this.processed = processed;
      this.grownAt = this.now();
    }
    this.total = total ?? this.total;
    this.report();
  }

  /** Пришёл первый содержательный кусок ответа или запрос закончился. */
  finish() {
    if (this.done) return;
    this.done = true;
    clearInterval(this.tick);
    clearInterval(this.beat);
    this.options.report({ since: null });
  }

  private others() {
    return this.options.others?.() ?? 0;
  }

  private forget() {
    this.processed = -1;
    this.total = undefined;
  }

  /** Сообщить в чат, если число соседних запросов изменилось. */
  private sync() {
    const others = this.others();
    if (others) this.crowded = true;
    if (others === this.lastOthers) return;
    this.lastOthers = others;
    // Прежний прогресс забываем: дальше его не проверить, и таймер зависания не должен сработать в очереди.
    if (others) this.forget();
    this.report();
  }

  private report() {
    this.options.report({
      since: this.since,
      ...(this.processed >= 0 ? { processed: this.processed, total: this.total } : {}),
      ...(this.lastOthers ? { others: this.lastOthers } : {})
    });
  }

  private check() {
    this.sync();
    const now = this.now();
    if (now - this.started >= this.options.firstTokenMs) {
      this.fail("нет первого токена за " + duration(this.options.firstTokenMs) +
        (this.crowded ? "; сервер был занят другими запросами vsemkod" : ""));
    } else if (this.processed >= 0 && !this.lastOthers && (this.total === undefined || this.processed < this.total) &&
      now - this.grownAt >= this.options.progressStallMs) {
      this.fail("сервер перестал читать запрос на " + this.processed + (this.total ? " из " + this.total : "") +
        " токенах за " + duration(this.options.progressStallMs));
    }
  }

  private fail(reason: string) {
    if (this.reason || this.done) return;
    this.reason = reason;
    this.options.abort();
  }
}

function duration(ms: number) {
  return ms >= 60_000 ? Math.round(ms / 60_000) + " мин" : Math.round(ms / 1000) + " с";
}
