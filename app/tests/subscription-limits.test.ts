import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseChatGptUsage, parseClaudeUsage, parseCopilotUsage, SubscriptionLimitsService } from "../src/main/subscription-limits";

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
    expect(snap?.name).toBe("ChatGPT Plus");
    expect(snap?.windows).toEqual([
      { label: "5 часов", remainingPercent: 88, resetAt: now + 7_200_000 },
      { label: "Неделя", remainingPercent: 30, resetAt: Math.floor(now / 1000) * 1000 + 86_400_000 }
    ]);

    const prolite = parseChatGptUsage({
      plan_type: "prolite",
      rate_limit: { primary_window: { used_percent: 15, limit_window_seconds: 604_800, reset_after_seconds: 536505 } }
    }, now);
    expect(prolite?.name).toBe("ChatGPT Pro Lite");
    expect(prolite?.windows[0].label).toBe("Неделя");
    expect(prolite?.windows[0].remainingPercent).toBe(85);
  });

  it("parses Claude 5-hour and weekly usage windows", () => {
    const snap = parseClaudeUsage({
      five_hour: { utilization: 12, resets_at: "2026-12-20T22:00:00Z" },
      seven_day: { utilization: 70, resets_at: "2026-12-27T00:00:00Z" }
    }, "max", 1_766_000_000_000);
    expect(snap?.name).toBe("Claude Max");
    expect(snap?.windows.map(w => [w.label, w.remainingPercent])).toEqual([
      ["5 часов", 88],
      ["Неделя", 30]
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

  it("discovers ~/.codex/auth.json & ~/.claude/.credentials.json and enforces fail-closed Cage proxy routing", async () => {
    const engineDir = await mkdtemp(join(tmpdir(), "vsemkod-sublimits-engine-"));
    const homeDir = await mkdtemp(join(tmpdir(), "vsemkod-sublimits-home-"));
    try {
      await mkdir(join(homeDir, ".codex"), { recursive: true });
      await mkdir(join(homeDir, ".claude"), { recursive: true });
      await writeFile(join(homeDir, ".codex", "auth.json"), JSON.stringify({
        tokens: { access_token: "tok_codex", account_id: "acct_123" }
      }));
      await writeFile(join(homeDir, ".claude", ".credentials.json"), JSON.stringify({
        claudeAiOauth: { accessToken: "tok_claude", subscriptionType: "pro" }
      }));

      const seen: { url: string; proxy?: string; accountId?: string }[] = [];
      const svc = new SubscriptionLimitsService(
        engineDir,
        () => ({ enabled: true, proxyConfigured: true, running: true, localProxyUrl: "http://127.0.0.1:41234", proxyMasked: "1.2.3.4:8080", timezone: "Europe/Amsterdam", locale: "en-US", profileId: "default", browserDetected: "Chrome" }),
        async (url, headers, proxyUrl) => {
          seen.push({ url, proxy: proxyUrl, accountId: headers["ChatGPT-Account-Id"] });
          if (url.includes("chatgpt.com")) {
            return { plan_type: "prolite", rate_limit: { primary_window: { used_percent: 15, limit_window_seconds: 604_800 } } };
          }
          return { five_hour: { utilization: 20 }, seven_day: { utilization: 40 } };
        },
        homeDir
      );

      const items = await svc.fetch(true);
      expect(items.length).toBe(2);
      expect(seen.every(req => req.proxy === "http://127.0.0.1:41234")).toBe(true);
      expect(seen.find(req => req.url.includes("chatgpt.com"))?.accountId).toBe("acct_123");

      // Fail-closed: when Cage is enabled & configured but stopped, no direct requests leave the machine.
      const blockedSeen: string[] = [];
      const blockedSvc = new SubscriptionLimitsService(
        engineDir,
        () => ({ enabled: true, proxyConfigured: true, running: false, localProxyUrl: null, proxyMasked: "1.2.3.4:8080", timezone: "Europe/Amsterdam", locale: "en-US", profileId: "default", browserDetected: "Chrome" }),
        async url => {
          blockedSeen.push(url);
          return {};
        },
        homeDir
      );
      await blockedSvc.fetch(true);
      expect(blockedSeen.length).toBe(0);
    } finally {
      await rm(engineDir, { recursive: true, force: true });
      await rm(homeDir, { recursive: true, force: true });
    }
  });
});
