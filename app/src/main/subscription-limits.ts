// Fetches live subscription usage windows (ChatGPT 5-hour / weekly, GitHub Copilot monthly)
// using the user's own local OAuth tokens stored by OpenCode.
// Security: when vsemkod Cage is enabled, all requests are strictly tunnelled through the local
// fail-closed proxy (127.0.0.1) so the user's home IP never contacts upstream services.
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CageStatus, SubscriptionLimitSnapshot, SubscriptionLimitWindow } from "../shared/api";

type AuthTokenEntry = {
  type?: string;
  access?: string;
  token?: string;
  refresh?: string;
  accountId?: string;
  account_id?: string;
};

type AuthFile = Record<string, AuthTokenEntry | undefined>;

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

function planLabel(plan: unknown, fallback: string): string {
  const raw = String(plan ?? "").trim().toLowerCase();
  if (!raw) return fallback;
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
    name: planLabel(plan, "ChatGPT"),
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

function extractToken(entry: AuthTokenEntry | undefined): { token?: string; accountId?: string } {
  if (!entry || typeof entry !== "object") return {};
  const token = typeof entry.access === "string" && entry.access.trim()
    ? entry.access.trim()
    : typeof entry.token === "string" && entry.token.trim()
      ? entry.token.trim()
      : undefined;
  const accountId = typeof entry.accountId === "string" && entry.accountId.trim()
    ? entry.accountId.trim()
    : typeof entry.account_id === "string" && entry.account_id.trim()
      ? entry.account_id.trim()
      : undefined;
  return { token, accountId };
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

export class SubscriptionLimitsService {
  private cache: { at: number; items: SubscriptionLimitSnapshot[] } | null = null;
  private inflight: Promise<SubscriptionLimitSnapshot[]> | null = null;
  private readonly cacheTtlMs = 180_000;

  constructor(
    private readonly engineDataDir: string,
    private readonly getCageStatus: () => CageStatus | null,
    private readonly getJson?: (url: string, headers: Record<string, string>, proxyUrl?: string) => Promise<unknown>
  ) {}

  private async readAuthFile(): Promise<AuthFile> {
    const candidates = [
      join(this.engineDataDir, "data", "opencode", "auth.json"),
      join(this.engineDataDir, "auth.json")
    ];
    for (const file of candidates) {
      try {
        const raw = await readFile(file, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed as AuthFile;
      } catch { /* ignore missing */ }
    }
    return {};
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
    const auth = await this.readAuthFile();
    const cage = this.getCageStatus();
    const proxyUrl = cage?.running && cage.localProxyUrl ? cage.localProxyUrl : undefined;
    // Fail-closed: if user enabled Cage with a proxy, never bypass it to touch upstream directly.
    const cageBlocked = Boolean(cage?.enabled && cage?.proxyConfigured && !proxyUrl);

    const tasks: Promise<SubscriptionLimitSnapshot | null>[] = [];

    const openai = extractToken(auth["openai"]);
    if (openai.token && !cageBlocked) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${openai.token}`,
        Accept: "application/json",
        "User-Agent": "vsemkod/1.0"
      };
      if (openai.accountId) headers["ChatGPT-Account-Id"] = openai.accountId;
      tasks.push(
        this.fetchJson("https://chatgpt.com/backend-api/wham/usage", headers, proxyUrl)
          .then(data => parseChatGptUsage(data, now))
          .catch(() => null)
      );
    }

    const copilot = extractToken(auth["github-copilot"]);
    if (copilot.token) {
      const headers: Record<string, string> = {
        Authorization: `token ${copilot.token}`,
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
