import { performance } from "node:perf_hooks";

/** Столько по умолчанию ждём первый токен от локальной модели: ноутбук читает длинный запрос агента минутами. */
export const LOCAL_FIRST_TOKEN_MS = 20 * 60_000;
/** Если сервер сообщает прогресс, а число прочитанных токенов столько не растёт, — сервер завис. */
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
  report: (event: { since: number | null; processed?: number; total?: number }) => void;
  now?: () => number;
};

/**
 * Ожидание первого токена от локальной модели. Связь, чтение запроса и генерация — разные состояния:
 * сердцебиение сервера подтверждает только связь, рост prompt_progress — что запрос читается,
 * а ответ начался с первого содержательного события. Ждём не дольше firstTokenMs; если сервер шлёт прогресс,
 * а он перестал расти, сдаёмся раньше.
 */
export class LocalWait {
  reason?: string;
  done = false;
  private readonly now: () => number;
  private readonly started: number;
  private readonly since = Date.now();
  private processed = -1;
  private total?: number;
  private grownAt: number;
  private tick?: ReturnType<typeof setInterval>;
  private beat?: ReturnType<typeof setInterval>;

  constructor(private readonly options: LocalWaitOptions) {
    this.now = options.now ?? (() => performance.now());
    this.started = this.grownAt = this.now();
  }

  start() {
    this.options.report({ since: this.since });
    this.options.activity();
    this.tick = setInterval(() => this.check(), 1000);
    this.beat = setInterval(() => {
      this.options.activity();
      this.options.heartbeat();
    }, this.options.heartbeatMs);
  }

  progress({ processed, total }: PromptProgress) {
    if (this.done) return;
    if (processed > this.processed) {
      this.processed = processed;
      this.grownAt = this.now();
    }
    this.total = total ?? this.total;
    this.options.report({ since: this.since, processed: this.processed, total: this.total });
  }

  /** Пришёл первый содержательный кусок ответа или запрос закончился. */
  finish() {
    if (this.done) return;
    this.done = true;
    clearInterval(this.tick);
    clearInterval(this.beat);
    this.options.report({ since: null });
  }

  private check() {
    const now = this.now();
    if (now - this.started >= this.options.firstTokenMs) {
      this.fail("нет первого токена за " + duration(this.options.firstTokenMs));
    } else if (this.processed >= 0 && (this.total === undefined || this.processed < this.total) &&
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
