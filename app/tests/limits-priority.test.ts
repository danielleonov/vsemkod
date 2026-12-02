import { afterEach, describe, expect, it, vi } from "vitest";
import bundled from "../resources/catalog.json";
import { catalogSchema } from "../src/shared/catalog-schema";
import { ClipboardWatch, genericKeyPattern } from "../src/main/clipboard-watch";
import { ProviderHealth } from "../src/main/router/health";
import { nextMidnight, openRouterDaily, parseKeyCredits, quotaReset } from "../src/main/router/quotas";
import { describeRejection, upstreamReason } from "../src/main/router/rejection";
import { oauthFor } from "../src/shared/provider-oauth";

const sample = catalogSchema.parse(bundled);
const catalog = { ...sample, providers: [...sample.providers, { ...sample.providers[0], id: "gemini" as const, name: "Google Gemini" }] };
const hour = 3_600_000;

afterEach(() => { vi.useRealTimers(); });

describe("quota resets", () => {
  it("finds the next midnight in a time zone, across daylight saving changes", () => {
    // 2 декабря 2026, 14:00 UTC → полночь в Лос-Анджелесе (UTC−8) = 3 декабря, 08:00 UTC.
    expect(new Date(nextMidnight(Date.UTC(2026, 11, 2, 14), "America/Los_Angeles")).toISOString()).toBe("2026-12-03T08:00:00.000Z");
    // Летом там UTC−7.
    expect(new Date(nextMidnight(Date.UTC(2026, 6, 10, 3), "America/Los_Angeles")).toISOString()).toBe("2026-07-10T07:00:00.000Z");
    expect(new Date(nextMidnight(Date.UTC(2026, 11, 2, 14), "Asia/Shanghai")).toISOString()).toBe("2026-12-02T16:00:00.000Z");
    expect(new Date(nextMidnight(Date.UTC(2026, 11, 2, 23, 59), "UTC")).toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });

  it("reads when a spent limit returns from the error itself", () => {
    const now = Date.UTC(2026, 11, 2, 14);
    const gemini = JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota.",
      details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] } });
    expect(quotaReset("gemini", gemini, null, now)).toEqual({ until: Date.UTC(2026, 11, 3, 8), period: "day" });
    const perMinute = "{\"error\":{\"message\":\"Quota exceeded for GenerateRequestsPerMinute. Please retry in 43.5s.\"}}";
    expect(quotaReset("gemini", perMinute, null, now)).toEqual({ until: now + 43_500, period: "minute" });
    expect(quotaReset("groq", "Rate limit reached for requests per day (RPD)", "120", now)).toEqual({ until: now + 120_000, period: "day" });
    expect(quotaReset("cheapllm", "Too many requests", null, now)).toEqual({ until: undefined, period: undefined });
  });

  it("parses OpenRouter free daily requests and counts requests sent after the snapshot", () => {
    const credits = parseKeyCredits({ data: { usage: 0, limit: null, limit_remaining: null, is_free_tier: true,
      free_model_daily_requests: { used: 10, limit: 50, remaining: 40 } } })!;
    expect(credits.freeDaily).toEqual({ used: 10, limit: 50, remaining: 40 });
    const checked = Date.UTC(2026, 11, 2, 10);
    const quota = openRouterDaily(credits, checked, [checked - 1000, checked + 1000, checked + 2000], checked + hour);
    expect(quota).toMatchObject({ limit: 50, remaining: 38, period: "day", resetAt: Date.UTC(2026, 11, 3) });
    expect(openRouterDaily(credits, checked, [], Date.UTC(2026, 11, 3, 1))).toBeUndefined();
    expect(parseKeyCredits({ data: { usage: 0, limit: null, is_free_tier: true, free_model_daily_requests: "broken" } })?.freeDaily).toBeUndefined();
  });
});

describe("spent limits in provider health", () => {
  it("remembers a per-model daily limit until it returns and clears it after a success", () => {
    let now = Date.UTC(2026, 11, 2, 14);
    const health = new ProviderHealth(undefined, () => now);
    for (let index = 0; index < 21; index++) health.request("gemini", "gemini-pro");
    health.error("gemini", "gemini-pro", "quota", null, "{\"error\":{\"message\":\"GenerateRequestsPerDayPerProjectPerModel-FreeTier\"}}");
    const spent = health.stats(catalog).gemini?.exhausted;
    expect(spent).toEqual({ at: now, until: Date.UTC(2026, 11, 3, 8), period: "day", model: "gemini-pro", used: 20 });
    expect(health.routePause("gemini", "gemini-pro").remaining).toBe(18 * hour);
    expect(health.routePause("gemini", "gemini-flash").remaining).toBe(0);
    health.success("gemini", "gemini-flash");
    expect(health.stats(catalog).gemini?.exhausted).toBeDefined();
    now = Date.UTC(2026, 11, 3, 9);
    expect(health.stats(catalog).gemini?.exhausted).toBeUndefined();
    now = Date.UTC(2026, 11, 2, 15);
    health.success("gemini", "gemini-pro");
    expect(health.stats(catalog).gemini?.exhausted).toBeUndefined();
  });
});

describe("rejection reasons", () => {
  it("finds the real reason, hides keys and classifies it", () => {
    expect(upstreamReason("<html>502</html>")).toBeUndefined();
    expect(upstreamReason("{\"detail\":[{\"msg\":\"field required\"}]}")).toBe("field required");
    const result = describeRejection("CheapLLM", 400, "{\"error\":{\"message\":\"model deepseek-v4.1-flash-1017 does not exist\"}}");
    expect(result.kind).toBe("model");
    expect(result.message).toBe("CheapLLM отклонил запрос (HTTP 400): модель у этого источника сейчас недоступна. Ответ источника: «model deepseek-v4.1-flash-1017 does not exist».");
    expect(describeRejection("X", 400, "").message).toBe("X отклонил запрос (HTTP 400) и не объяснил причину.");
  });
});

describe("browser sign-in allow-list", () => {
  it("enables only known endpoints and ignores catalog-supplied addresses", () => {
    expect(oauthFor({ id: "bazaarlink", auth: { type: "manual_key" } })?.authorizeUrl).toBe("https://bazaarlink.ai/auth");
    expect(oauthFor({ id: "openrouter", auth: { type: "oauth_pkce", authorizeUrl: "https://openrouter.ai/auth", exchangeUrl: "https://openrouter.ai/api/v1/auth/keys" } })).toBeDefined();
    expect(oauthFor({ id: "openrouter", auth: { type: "oauth_pkce", authorizeUrl: "https://evil.example/auth", exchangeUrl: "https://evil.example/keys" } })).toBeUndefined();
    expect(oauthFor({ id: "groq", auth: { type: "manual_key" } })).toBeUndefined();
  });
});

describe("clipboard key capture", () => {
  it("catches an unknown-format key only when it is copied after the watch starts", async () => {
    vi.useFakeTimers();
    let value = "4f9c2b7e1d3a5c8b9e0f1a2b3c4d5e6f7a8b9c0d";
    const watch = new ClipboardWatch(() => value);
    const found = vi.fn();
    watch.enable(genericKeyPattern, found, vi.fn(), true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(found).not.toHaveBeenCalled();
    value = "my password";
    await vi.advanceTimersByTimeAsync(1000);
    expect(found).not.toHaveBeenCalled();
    value = "sk-cheap-9Xq2LmT7vB4nR8wZ1kP5";
    await vi.advanceTimersByTimeAsync(1000);
    expect(found).toHaveBeenCalledExactlyOnceWith("sk-cheap-9Xq2LmT7vB4nR8wZ1kP5");
    watch.close();
  });
});
