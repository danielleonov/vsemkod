// Fetches live subscription usage windows:
// - ChatGPT Plus / Pro (5-hour & weekly) via ~/.codex/auth.json -> chatgpt.com/backend-api/wham/usage
// - Claude Pro / Max (5-hour & weekly) via ~/.claude/.credentials.json -> api.anthropic.com/api/oauth/usage
// - GitHub Copilot (monthly premium quota) via opencode.db credential -> api.github.com/copilot_internal/user
// Security: when vsemkod Cage is enabled, all requests are strictly tunnelled through the local
// fail-closed proxy (127.0.0.1) so the user's home IP never contacts upstream services.
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CageStatus, SubscriptionLimitSnapshot, SubscriptionLimitWindow } from "../shared/api";

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizeResetMs(resetAt: unknown, resetAfterSec: unknown, now: number): number | undefined {
  const rawAt = Number(resetAt);
  if (Number.isFinite(rawAt) && rawAt > 0) {
    return rawAt > 1e12 ? Math.round(rawAt) : Math.round(rawAt * 1000);
  }
  const after = Number(resetAfterSec);
  if (Number.isFinite(after) && after > 0) {
    return now + Math.round(after * 1000);
  }
  if (typeof resetAt === "string") {
    const parsed = Date.parse(resetAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function windowLabel(seconds: number | undefined, fallback: string): string {
  if (!seconds || !Number.isFinite(seconds)) return fallback;
  if (seconds <= 21_600) {
    const hours = Math.max(1, Math.round(seconds / 3600));
    return hours === 5 ? "5 часов" : hours + " ч";
  }
  if (seconds <= 90_000) return "Сутки";
  if (seconds <= 650_000) return "Неделя";
  return "Месяц";
}

function chatGptPlanLabel(plan: unknown, fallback: string): string {
  const raw = String(plan ?? "").trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === "prolite" || raw === "pro_lite") return "ChatGPT Pro Lite";
  if (raw.includes("pro")) return "ChatGPT Pro";
  if (raw.includes("plus")) return "ChatGPT Plus";
  if (raw.includes("team") || raw.includes("business")) return "ChatGPT Team";
  if (raw.includes("enterprise")) return "ChatGPT Enterprise";
  if (raw.includes("go")) return "ChatGPT Go";
  return fallback;
}

export function parseChatGptUsage(raw: unknown, now = Date.now()): SubscriptionLimitSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const rate = (data.rate_limit ?? data.rateLimit ?? data) as Record<string, unknown> | undefined;
  if (!rate || typeof rate !== "object") return null;
  const windows: SubscriptionLimitWindow[] = [];

  const readWin = (node: unknown, fallbackLabel: string) => {
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const used = Number(obj.used_percent ?? obj.usedPercent);
    const remainingRaw = Number(obj.remaining_percent ?? obj.remainingPercent);
    if (!Number.isFinite(used) && !Number.isFinite(remainingRaw)) return;
    const remainingPercent = Number.isFinite(remainingRaw) ? clampPercent(remainingRaw) : clampPercent(100 - used);
    const secs = Number(obj.limit_window_seconds ?? obj.limitWindowSeconds);
    const resetAt = normalizeResetMs(obj.reset_at ?? obj.resetAt, obj.reset_after_seconds ?? obj.resetAfterSeconds, now);
    windows.push({
      label: windowLabel(Number.isFinite(secs) ? secs : undefined, fallbackLabel),
      remainingPercent,
      ...(resetAt ? { resetAt } : {})
    });
  };

  readWin(rate.primary_window ?? rate.primaryWindow, "5 часов");
  readWin(rate.secondary_window ?? rate.secondaryWindow, "Неделя");
  if (!windows.length) return null;

  const plan = typeof data.plan_type === "string" ? data.plan_type : undefined;
  return {
    providerId: "openai",
    name: chatGptPlanLabel(plan, "ChatGPT"),
    ...(plan ? { plan } : {}),
    windows,
    checkedAt: now
  };
}

export function parseClaudeUsage(raw: unknown, plan?: string, now = Date.now()): SubscriptionLimitSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const windows: SubscriptionLimitWindow[] = [];

  const readBucket = (node: unknown, label: string) => {
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const util = Number(obj.utilization);
    if (!Number.isFinite(util)) return;
    // Anthropic returns utilization either as 0..100 or 0..1
    const usedPct = util <= 1 && util > 0 && !Number.isInteger(util) ? util * 100 : util;
    const resetAt = normalizeResetMs(obj.resets_at ?? obj.resetsAt, undefined, now);
    windows.push({
      label,
      remainingPercent: clampPercent(100 - usedPct),
      ...(resetAt ? { resetAt } : {})
    });
  };

  readBucket(data.five_hour ?? data.fiveHour, "5 часов");
  readBucket(data.seven_day ?? data.sevenDay, "Неделя");
  if (!windows.length) return null;

  const p = String(plan ?? "").toLowerCase();
  const name = p.includes("max") ? "Claude Max" : p.includes("pro") ? "Claude Pro" : "Claude";
  return {
    providerId: "claude",
    name,
    ...(plan ? { plan } : {}),
    windows,
    checkedAt: now
  };
}

export function parseCopilotUsage(raw: unknown, now = Date.now()): SubscriptionLimitSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const snapshots = (data.quota_snapshots ?? data.quotaSnapshots) as Record<string, unknown> | undefined;
  const premium = (snapshots?.premium_interactions ?? snapshots?.premiumInteractions) as Record<string, unknown> | undefined;
  const resetAt = normalizeResetMs(data.quota_reset_date_utc ?? data.quota_reset_date, undefined, now);
  const windows: SubscriptionLimitWindow[] = [];

  if (premium && typeof premium === "object") {
    const pct = Number(premium.percent_remaining ?? premium.percentRemaining);
    if (Number.isFinite(pct)) {
      windows.push({
        label: "Премиум",
        remainingPercent: clampPercent(pct),
        ...(resetAt ? { resetAt } : {})
      });
    }
  }
  const chat = (snapshots?.chat ?? snapshots?.completions) as Record<string, unknown> | undefined;
  if (!windows.length && chat && typeof chat === "object") {
    const pct = Number(chat.percent_remaining ?? chat.percentRemaining);
    if (Number.isFinite(pct)) {
      windows.push({
        label: "Лимит",
        remainingPercent: clampPercent(pct),
        ...(resetAt ? { resetAt } : {})
      });
    }
  }
  if (!windows.length) return null;

  const plan = typeof data.copilot_plan === "string" ? data.copilot_plan : undefined;
  return {
    providerId: "github-copilot",
    name: "GitHub Copilot",
    ...(plan ? { plan } : {}),
    windows,
    checkedAt: now
  };
}

function httpsGetJsonDirect(urlString: string, headers: Record<string, string>, timeoutMs = 9000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = https.request(urlString, { method: "GET", headers, timeout: timeoutMs }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { if (body.length < 200_000) body += chunk; });
      res.on("end", () => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`HTTP ${res.statusCode ?? 0}`));
          return;
        }
        try { resolve(JSON.parse(body)); }
        catch { reject(new Error("Invalid JSON")); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("Timeout")));
    req.on("error", reject);
    req.end();
  });
}

function httpsGetJsonViaProxy(urlString: string, proxyUrl: string, headers: Record<string, string>, timeoutMs = 10_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const target = new URL(urlString);
    const proxy = new URL(proxyUrl);
    const port = Number(target.port || 443);
    const connectReq = http.request({
      host: proxy.hostname,
      port: Number(proxy.port || 80),
      method: "CONNECT",
      path: `${target.hostname}:${port}`,
      timeout: timeoutMs
    });
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      connectReq.destroy();
      reject(err);
    };
    connectReq.on("timeout", () => fail(new Error("Proxy timeout")));
    connectReq.on("error", fail);
    connectReq.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`Proxy CONNECT ${res.statusCode}`));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: target.hostname });
      tlsSocket.setTimeout(timeoutMs);
      tlsSocket.on("timeout", () => { tlsSocket.destroy(); fail(new Error("TLS timeout")); });
      tlsSocket.on("error", fail);
      const req = https.request({
        host: target.hostname,
        port,
        path: target.pathname + target.search,
        method: "GET",
        headers: { Host: target.hostname, ...headers },
        createConnection: () => tlsSocket
      }, response => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { if (body.length < 200_000) body += chunk; });
        response.on("end", () => {
          if (settled) return;
          settled = true;
          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
            reject(new Error(`HTTP ${response.statusCode ?? 0}`));
            return;
          }
          try { resolve(JSON.parse(body)); }
          catch { reject(new Error("Invalid JSON")); }
        });
      });
      req.on("error", fail);
      req.end();
    });
    connectReq.end();
  });
}

type DiscoveredTokens = {
  codex?: { access: string; accountId?: string };
  claude?: { access: string; plan?: string };
  copilot?: { access: string };
};

export class SubscriptionLimitsService {
  private cache: { at: number; items: SubscriptionLimitSnapshot[] } | null = null;
  private inflight: Promise<SubscriptionLimitSnapshot[]> | null = null;
  private readonly cacheTtlMs = 120_000;

  constructor(
    private readonly engineDataDir: string,
    private readonly getCageStatus: () => CageStatus | null,
    private readonly getJson?: (url: string, headers: Record<string, string>, proxyUrl?: string) => Promise<unknown>,
    private readonly homeDir = homedir()
  ) {}

  private async readJsonSafe(path: string): Promise<Record<string, unknown> | null> {
    try {
      const parsed = JSON.parse(await readFile(path, "utf8"));
      return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }

  private readOpenCodeDbCredentials(): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    const dbPath = join(this.engineDataDir, "data", "opencode", "opencode.db");
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db.prepare(
        "SELECT integration_id, value FROM credential WHERE active = 1 ORDER BY time_updated DESC"
      ).all() as { integration_id?: string; value?: string }[];
      for (const row of rows) {
        if (!row.integration_id || !row.value || out[row.integration_id]) continue;
        try {
          const parsed = JSON.parse(row.value);
          if (parsed && typeof parsed === "object") out[row.integration_id] = parsed as Record<string, unknown>;
        } catch { /* ignore */ }
      }
    } catch {
      /* opencode.db may not exist yet */
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
    return out;
  }

  private async discoverTokens(): Promise<DiscoveredTokens> {
    const found: DiscoveredTokens = {};

    // 1. Codex CLI (~/.codex/auth.json) — official ChatGPT Plus/Pro wham/usage token
    const codexFile = await this.readJsonSafe(join(this.homeDir, ".codex", "auth.json"));
    if (codexFile) {
      const tokens = (codexFile.tokens && typeof codexFile.tokens === "object" ? codexFile.tokens : codexFile) as Record<string, unknown>;
      const access = typeof tokens.access_token === "string" ? tokens.access_token.trim()
        : typeof tokens.access === "string" ? tokens.access.trim() : "";
      const accountId = typeof tokens.account_id === "string" ? tokens.account_id.trim()
        : typeof tokens.accountId === "string" ? tokens.accountId.trim() : undefined;
      if (access) found.codex = { access, ...(accountId ? { accountId } : {}) };
    }

    // 2. Claude Code (~/.claude/.credentials.json) — official Claude Pro/Max oauth/usage token
    const claudeFile = await this.readJsonSafe(join(this.homeDir, ".claude", ".credentials.json"));
    if (claudeFile) {
      const oauth = (claudeFile.claudeAiOauth && typeof claudeFile.claudeAiOauth === "object"
        ? claudeFile.claudeAiOauth : claudeFile) as Record<string, unknown>;
      const access = typeof oauth.accessToken === "string" ? oauth.accessToken.trim()
        : typeof oauth.access_token === "string" ? oauth.access_token.trim() : "";
      const plan = typeof oauth.subscriptionType === "string" ? oauth.subscriptionType : undefined;
      if (access) found.claude = { access, ...(plan ? { plan } : {}) };
    }

    // 3. OpenCode SQLite credentials (opencode.db) + legacy auth.json fallback
    const dbCreds = this.readOpenCodeDbCredentials();
    const legacyAuth = await this.readJsonSafe(join(this.engineDataDir, "data", "opencode", "auth.json"));
    const copilotCred = (dbCreds["github-copilot"] ?? (legacyAuth?.["github-copilot"] as Record<string, unknown> | undefined));
    if (copilotCred && typeof copilotCred === "object") {
      const access = typeof copilotCred.access === "string" ? copilotCred.access.trim()
        : typeof copilotCred.token === "string" ? copilotCred.token.trim() : "";
      if (access) found.copilot = { access };
    }
    if (!found.codex) {
      const openaiLegacy = legacyAuth?.["openai"] as Record<string, unknown> | undefined;
      if (openaiLegacy && typeof openaiLegacy === "object") {
        const access = typeof openaiLegacy.access === "string" ? openaiLegacy.access.trim()
          : typeof openaiLegacy.token === "string" ? openaiLegacy.token.trim() : "";
        const accountId = typeof openaiLegacy.accountId === "string" ? openaiLegacy.accountId.trim()
          : typeof openaiLegacy.account_id === "string" ? openaiLegacy.account_id.trim() : undefined;
        if (access) found.codex = { access, ...(accountId ? { accountId } : {}) };
      }
    }

    return found;
  }

  private async fetchJson(url: string, headers: Record<string, string>, proxyUrl?: string): Promise<unknown> {
    if (this.getJson) return this.getJson(url, headers, proxyUrl);
    if (proxyUrl) return httpsGetJsonViaProxy(url, proxyUrl, headers);
    return httpsGetJsonDirect(url, headers);
  }

  async fetch(force = false): Promise<SubscriptionLimitSnapshot[]> {
    const now = Date.now();
    if (!force && this.cache && now - this.cache.at < this.cacheTtlMs) {
      return this.cache.items;
    }
    if (this.inflight) return this.inflight;
    this.inflight = this.poll(now).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async poll(now: number): Promise<SubscriptionLimitSnapshot[]> {
    const tokens = await this.discoverTokens();
    const cage = this.getCageStatus();
    const proxyUrl = cage?.running && cage.localProxyUrl ? cage.localProxyUrl : undefined;
    // Fail-closed: if user enabled Cage with a proxy, never bypass it to touch upstream directly.
    const cageBlocked = Boolean(cage?.enabled && cage?.proxyConfigured && !proxyUrl);

    const tasks: Promise<SubscriptionLimitSnapshot | null>[] = [];

    if (tokens.codex && !cageBlocked) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${tokens.codex.access}`,
        Accept: "application/json",
        "User-Agent": "codex-cli/1.0",
        ...(tokens.codex.accountId ? { "ChatGPT-Account-Id": tokens.codex.accountId } : {})
      };
      tasks.push(
        this.fetchJson("https://chatgpt.com/backend-api/wham/usage", headers, proxyUrl)
          .then(data => parseChatGptUsage(data, now))
          .catch(() => null)
      );
    }

    if (tokens.claude && !cageBlocked) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${tokens.claude.access}`,
        Accept: "application/json",
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "claude-code/2.0"
      };
      tasks.push(
        this.fetchJson("https://api.anthropic.com/api/oauth/usage", headers, proxyUrl)
          .then(data => parseClaudeUsage(data, tokens.claude?.plan, now))
          .catch(() => null)
      );
    }

    if (tokens.copilot) {
      const headers: Record<string, string> = {
        Authorization: `token ${tokens.copilot.access}`,
        Accept: "application/json",
        "User-Agent": "vsemkod/1.0"
      };
      tasks.push(
        this.fetchJson("https://api.github.com/copilot_internal/user", headers, proxyUrl)
          .then(data => parseCopilotUsage(data, now))
          .catch(() => null)
      );
    }

    const settled = await Promise.all(tasks);
    const items = settled.filter((item): item is SubscriptionLimitSnapshot => item !== null);
    this.cache = { at: now, items };
    return items;
  }
}
