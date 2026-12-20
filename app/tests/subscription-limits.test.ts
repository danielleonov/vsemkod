import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChatGptUsage, parseCopilotUsage, SubscriptionLimitsService } from "../src/main/subscription-limits";

describe("subscription-limits", () => {
  it("parses ChatGPT 5-hour and weekly usage windows into remaining percent", () => {
    const now = 1_766_000_000_000;
    const snap = parseChatGptUsage({
      plan_type: "plus",
      rate_limit: {
        primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_after_seconds: 7200 },
        secondary_window: { used_percent: 70, limit_window_seconds: 604_800, reset_at: Math.floor(now / 1000) + 86_400 }
      }
    }, now);
    expect(snap).not.toBeNull();
    expect(snap?.name).toBe("ChatGPT Plus");
    expect(snap?.windows).toEqual([
      { label: "5 часов", remainingPercent: 88, resetAt: now + 7_200_000 },
      { label: "Неделя", remainingPercent: 30, resetAt: Math.floor(now / 1000) * 1000 + 86_400_000 }
    ]);
  });

  it("parses GitHub Copilot remaining premium quota", () => {
    const snap = parseCopilotUsage({
      copilot_plan: "individual",
      quota_reset_date_utc: "2027-01-01T00:00:00Z",
      quota_snapshots: { premium_interactions: { percent_remaining: 84.6 } }
    }, 1_766_000_000_000);
    expect(snap?.name).toBe("GitHub Copilot");
    expect(snap?.windows[0].label).toBe("Премиум");
    expect(snap?.windows[0].remainingPercent).toBe(85);
  });

  it("enforces fail-closed Cage proxy routing and never leaks direct IP when Cage is blocked", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vsemkod-sublimits-"));
    try {
      await mkdir(join(dir, "data", "opencode"), { recursive: true });
      await writeFile(join(dir, "data", "opencode", "auth.json"), JSON.stringify({
        openai: { access: "tok_test_openai" },
        "github-copilot": { access: "tok_test_copilot" }
      }));

      const seen: { url: string; proxy?: string }[] = [];
      const svc = new SubscriptionLimitsService(
        dir,
        () => ({ enabled: true, proxyConfigured: true, running: true, localProxyUrl: "http://127.0.0.1:41234", proxyMasked: "1.2.3.4:8080", timezone: "Europe/Amsterdam", locale: "en-US", profileId: "default", browserDetected: "Chrome" }),
        async (url, _headers, proxyUrl) => {
          seen.push({ url, proxy: proxyUrl });
          if (url.includes("chatgpt.com")) {
            return { plan_type: "pro", rate_limit: { primary_window: { used_percent: 25, limit_window_seconds: 18_000 } } };
          }
          return { quota_snapshots: { premium_interactions: { percent_remaining: 91 } } };
        }
      );

      const items = await svc.fetch(true);
      expect(items.length).toBe(2);
      expect(seen.every(req => req.proxy === "http://127.0.0.1:41234")).toBe(true);

      // When Cage is enabled & configured but stopped (no localProxy), OpenAI direct request is blocked.
      const blockedSeen: string[] = [];
      const blockedSvc = new SubscriptionLimitsService(
        dir,
        () => ({ enabled: true, proxyConfigured: true, running: false, localProxyUrl: null, proxyMasked: "1.2.3.4:8080", timezone: "Europe/Amsterdam", locale: "en-US", profileId: "default", browserDetected: "Chrome" }),
        async url => {
          blockedSeen.push(url);
          return { quota_snapshots: { premium_interactions: { percent_remaining: 50 } } };
        }
      );
      await blockedSvc.fetch(true);
      expect(blockedSeen.some(u => u.includes("chatgpt.com"))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
