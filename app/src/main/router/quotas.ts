import { z } from "zod";
import type { QuotaPeriod, RequestQuota } from "../../shared/api";
import type { Provider } from "../../shared/catalog-schema";

const minute = 60_000;
const hour = 60 * minute;
export const day = 24 * hour;
const duration = { minute, hour, day };

const counter = z.object({ limit: z.number().positive().optional(), remaining: z.number().nonnegative().optional(), resetAt: z.number().optional() });
export const rateHeaders = z.object({ at: z.number(), requests: counter.optional(), tokens: counter.optional() });
export type RateHeaders = z.infer<typeof rateHeaders>;

function resetTime(value: string | null, now: number) {
  if (!value?.trim()) return;
  const raw = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (n >= 1e12) return n;
    if (n >= 1e9) return n * 1000;
    return now + n * 1000;
  }
  const parts = /(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?/.exec(raw);
  if (parts?.[0] === raw) {
    const [, d = "0", h = "0", m = "0", s = "0", ms = "0"] = parts;
    return now + +d * day + +h * hour + +m * minute + +s * 1000 + +ms;
  }
  const date = Date.parse(raw);
  return Number.isFinite(date) ? date : undefined;
}

export function parseRateHeaders(headers: Headers, at: number): RateHeaders | undefined {
  function read(metric: string, suffix: string) {
    return headers.get("x-ratelimit-" + metric + suffix);
  }
  function parse(suffix: string, fallback?: string) {
    const header = (metric: string) => read(metric, suffix) ?? (fallback === undefined ? null : read(metric, fallback));
    const count = (metric: string) => {
      const value = header(metric);
      return value && /^\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
    };
    const limit = count("limit") || undefined;
    const remaining = count("remaining");
    const resetAt = resetTime(header("reset"), at);
    if (limit !== undefined || remaining !== undefined || resetAt !== undefined) return { limit, remaining, resetAt };
  }
  const requests = parse("-requests", "");
  const tokens = parse("-tokens");
  return requests || tokens ? { at, requests, tokens } : undefined;
}

type RequestLimits = Pick<Provider["freeLimits"], "rph" | "rpd">;

export function localQuota(times: readonly number[], limits: RequestLimits, now: number): RequestQuota | undefined {
  const midnight = Math.floor(now / day) * day;
  const candidates: RequestQuota[] = [];
  if (limits.rph) {
    const recent = times.filter(at => at > now - hour && at <= now);
    candidates.push({ limit: limits.rph, remaining: Math.max(0, limits.rph - recent.length),
      resetAt: recent.length ? recent[Math.max(0, recent.length - limits.rph)] + hour : undefined, period: "hour", source: "local" });
  }
  if (limits.rpd) {
    const used = times.filter(at => at >= midnight && at <= now).length;
    candidates.push({ limit: limits.rpd, remaining: Math.max(0, limits.rpd - used),
      resetAt: midnight + day, period: "day", source: "local" });
  }
  return candidates.sort((a, b) => a.remaining / a.limit - b.remaining / b.limit)[0];
}

export function providerQuota(id: string, limits: Provider["freeLimits"], headers: RateHeaders | undefined,
  times: readonly number[], now: number): RequestQuota | undefined {
  const request = headers?.requests;
  if (headers && request?.limit && request.remaining !== undefined) {
    const period: QuotaPeriod | undefined = id === "groq" || id === "groq-api" || id === "openrouter" || limits.rpd === request.limit
      ? "day" : id === "kilo" || limits.rph === request.limit ? "hour" : limits.rpm === request.limit ? "minute" : undefined;
    if (now < (request.resetAt ?? headers.at + (period ? duration[period] : day))) {
      return { limit: request.limit, remaining: Math.min(request.remaining, request.limit), resetAt: request.resetAt, period, source: "headers" };
    }
  }
  return localQuota(times, limits, now);
}

const freeDaily = z.object({ used: z.int().nonnegative(), limit: z.int().positive(), remaining: z.int().nonnegative() });

export const keyCredits = z.object({
  usage: z.number().nonnegative(), limit: z.number().nonnegative().nullable(),
  remaining: z.number().nullable().optional(), isFreeTier: z.boolean(),
  /** OpenRouter: бесплатные запросы за текущие сутки UTC — точные числа от провайдера. */
  freeDaily: freeDaily.optional()
});

const openRouterKey = z.object({ data: z.object({
  usage: z.number().nonnegative(), limit: z.number().nonnegative().nullable(),
  limit_remaining: z.number().nullable().optional(), is_free_tier: z.boolean(),
  free_model_daily_requests: freeDaily.optional().catch(undefined)
}) });

export function parseKeyCredits(value: unknown) {
  const parsed = openRouterKey.safeParse(value);
  if (!parsed.success) return;
  const { usage, limit, limit_remaining, is_free_tier, free_model_daily_requests } = parsed.data.data;
  return { usage, limit, remaining: limit_remaining, isFreeTier: is_free_tier, freeDaily: free_model_daily_requests };
}

/** Остаток бесплатных запросов OpenRouter: снимок /key минус запросы, отправленные после него в те же сутки UTC. */
export function openRouterDaily(credits: z.infer<typeof keyCredits> | undefined, checkedAt: number | undefined,
  times: readonly number[], now: number): RequestQuota | undefined {
  const snapshot = credits?.freeDaily;
  const midnight = Math.floor(now / day) * day;
  if (!snapshot || checkedAt === undefined || checkedAt < midnight) return;
  const since = times.filter(at => at > checkedAt && at <= now).length;
  return { limit: snapshot.limit, remaining: Math.max(0, Math.min(snapshot.limit, snapshot.remaining - since)),
    resetAt: midnight + day, period: "day", source: "headers" };
}

/** Когда у провайдера обнуляются суточные лимиты, если он сам не сказал. */
const dailyZones: Partial<Record<string, string>> = {
  gemini: "America/Los_Angeles", "google-api": "America/Los_Angeles", modelscope: "Asia/Shanghai",
  cloudflare: "UTC", openrouter: "UTC", orcarouter: "UTC"
};

function zoneOffset(at: number, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric"
  }).formatToParts(at).map(part => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(at / 1000) * 1000;
}

/** Ближайшая полночь в часовом поясе (с учётом перехода на летнее время). */
export function nextMidnight(now: number, timeZone: string) {
  const offset = zoneOffset(now, timeZone);
  const local = new Date(now + offset);
  const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1);
  const guess = wall - offset;
  return wall - zoneOffset(guess, timeZone);
}

export type QuotaReset = { until?: number; period?: QuotaPeriod };

/**
 * Когда закончившийся лимит вернётся: Retry-After, retryDelay/«retry in 43s» из тела ошибки,
 * а для суточных лимитов известных провайдеров — их полночь. Период — из текста ошибки.
 */
export function quotaReset(providerId: string, body: string, retryAfter: string | null | undefined, now: number): QuotaReset {
  const text = body.slice(0, 4096);
  const period: QuotaPeriod | undefined = /per ?day|perday|daily|\bRPD\b|\bTPD\b|в сутки|в день/i.test(text) ? "day"
    : /per ?hour|perhour|hourly|\bRPH\b|в час/i.test(text) ? "hour"
    : /per ?minute|perminute|\bRPM\b|\bTPM\b|в минуту/i.test(text) ? "minute" : undefined;
  let until: number | undefined;
  const header = retryAfter?.trim();
  if (header) {
    const value = /^\d+(\.\d+)?$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
    if (Number.isFinite(value) && value > now) until = value;
  }
  const delay = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(text) ?? /retry (?:in|after) (\d+(?:\.\d+)?) ?s/i.exec(text);
  if (until === undefined && delay) until = now + Number(delay[1]) * 1000;
  const zone = dailyZones[providerId];
  if (until === undefined && period === "day" && zone) until = nextMidnight(now, zone);
  if (until === undefined && period === "minute") until = now + 60_000;
  return { until, period };
}
