export const clipboardLimit = 5 * 60_000;

/**
 * Ключ провайдера без известного формата: 24–200 символов без пробелов, есть и буквы, и цифры.
 * Такой ловим только в мастере подключения и только если буфер изменился после открытия страницы ключа.
 */
export const genericKeyPattern = "(?=\\S*[0-9])(?=\\S*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_.:-]{23,199}";

export function keyFromClipboard(value: string, pattern: RegExp): string | undefined {
  if (value.length > 4096) return;
  const key = value.trim();
  if (key && pattern.test(key)) return key;
}

export class ClipboardWatch {
  private timer?: ReturnType<typeof setInterval>;
  private expires = 0;

  constructor(private readonly read: () => string | Promise<string>, private readonly now = Date.now) {}

  /** fresh — пропускать то, что лежало в буфере при включении: ловим только новое копирование. */
  enable(pattern: string, found: (key: string) => void, expired: () => void, fresh = false) {
    this.pause();
    const regex = new RegExp("^(?:" + pattern + ")$");
    this.expires ||= this.now() + clipboardLimit;
    if (this.now() >= this.expires) { expired(); return; }
    let reading = false;
    let baseline: string | null | undefined = fresh ? null : undefined;
    const interval = setInterval(async () => {
      if (this.now() >= this.expires) {
        this.pause();
        expired();
        return;
      }
      if (reading) return;
      reading = true;
      let key: string | undefined;
      try {
        const value = await this.read();
        if (baseline === null) { baseline = value; return; }
        if (baseline !== undefined && value === baseline) return;
        key = keyFromClipboard(value, regex);
      }
      catch { return; }
      finally { reading = false; }
      if (key && this.timer === interval && this.now() < this.expires) {
        this.pause();
        found(key);
      }
    }, 1000);
    this.timer = interval;
  }

  pause() { clearInterval(this.timer); this.timer = undefined; }
  close() { this.pause(); this.expires = 0; }
}
