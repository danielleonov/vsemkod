// vsemkod Cage — isolated network & environment perimeter for Claude / ChatGPT / Gemini.
// Features:
// - Fail-closed local HTTP/CONNECT proxy bridge on 127.0.0.1:<ephemeral> (zero direct fallback!)
// - Injects upstream Proxy-Authorization automatically (Chrome & CLI never prompt for password)
// - Launches real system Chrome/Edge/Brave (supports Google OAuth + Cloudflare Turnstile)
//   with isolated --user-data-dir, DNS isolation (--host-resolver-rules), WebRTC leak lock,
//   and TZ/locale matched to the proxy country; falls back to isolated Electron window.
// - Launches Claude Code CLI / Codex CLI in an isolated project terminal with CLAUDE_CONFIG_DIR,
//   CODEX_HOME, fail-closed proxy env, TZ, and nonessential telemetry disabled.
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { CageCheckResult, CageCliTool, CageSaveInput, CageStatus, CageTarget } from "../shared/cage";
import { CAGE_TARGET_URLS } from "../shared/cage";

export type ParsedUpstreamProxy = {
  protocol: "http:" | "https:";
  host: string;
  port: number;
  username?: string;
  password?: string;
  authHeader?: string;
  masked: string;
};

export function parseUpstreamProxy(raw: string): ParsedUpstreamProxy {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Укажите адрес прокси, например http://user:pass@host:port");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : "http://" + trimmed;
  let url: URL;
  try { url = new URL(withScheme); }
  catch { throw new Error("Неверный формат адреса прокси. Пример: http://user:pass@1.2.3.4:8080"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Поддерживаются HTTP/HTTPS-прокси (http://user:pass@host:port).");
  }
  if (!url.hostname || url.hostname.length > 253) {
    throw new Error("Укажите хост или IP прокси-сервера.");
  }
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Неверный порт прокси (1–65535).");
  }
  const username = url.username ? decodeURIComponent(url.username) : undefined;
  const password = url.password ? decodeURIComponent(url.password) : undefined;
  const authHeader = username !== undefined
    ? "Basic " + Buffer.from(username + ":" + (password ?? "")).toString("base64")
    : undefined;
  return {
    protocol: url.protocol,
    host: url.hostname,
    port,
    username,
    password,
    authHeader,
    masked: url.hostname + ":" + port
  };
}

/**
 * Localhost-only fail-closed HTTP & HTTPS (CONNECT) proxy bridge.
 * Never falls back to direct internet access if upstream is missing, disabled or unreachable.
 */
export class FailClosedProxyBridge {
  private server?: http.Server;
  private upstream: ParsedUpstreamProxy | null = null;
  private enabled = false;
  private port = 0;
  private readonly sockets = new Set<net.Socket>();

  configure(options: { enabled: boolean; upstream: ParsedUpstreamProxy | null }) {
    this.enabled = Boolean(options.enabled);
    this.upstream = options.upstream;
  }

  isActive() {
    return this.enabled && this.upstream !== null && this.port > 0;
  }

  localUrl(): string | null {
    return this.port > 0 ? `http://127.0.0.1:${this.port}` : null;
  }

  async start(): Promise<string> {
    if (this.server && this.port > 0) return `http://127.0.0.1:${this.port}`;
    const server = http.createServer((req, res) => this.handleHttp(req, res));
    server.on("connect", (req, clientSocket, head) => this.handleConnect(req, clientSocket as net.Socket, head));
    server.on("connection", socket => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const addr = server.address() as AddressInfo | null;
    if (!addr?.port) {
      server.close();
      throw new Error("Не удалось запустить локальный прокси-мост.");
    }
    this.server = server;
    this.port = addr.port;
    return `http://127.0.0.1:${this.port}`;
  }

  async stop(): Promise<void> {
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
    const srv = this.server;
    this.server = undefined;
    this.port = 0;
    if (!srv) return;
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }

  private handleHttp(req: http.IncomingMessage, res: http.ServerResponse) {
    if (!this.enabled || !this.upstream) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("vsemkod Cage Kill Switch: proxy is disabled or not configured.");
      return;
    }
    const targetUrl = req.url || "";
    if (!/^https?:\/\//i.test(targetUrl)) {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("Absolute URI required.");
      return;
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    delete headers["proxy-connection"];
    if (this.upstream.authHeader) {
      headers["proxy-authorization"] = this.upstream.authHeader;
    }
    const upstreamReq = http.request({
      host: this.upstream.host,
      port: this.upstream.port,
      method: req.method,
      path: targetUrl,
      headers,
      timeout: 20_000
    }, upstreamRes => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    });
    upstreamReq.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("vsemkod Cage Kill Switch: upstream proxy unreachable.");
      } else {
        res.destroy();
      }
    });
    upstreamReq.on("timeout", () => upstreamReq.destroy(new Error("timeout")));
    req.pipe(upstreamReq);
  }

  private handleConnect(req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer) {
    if (!this.enabled || !this.upstream) {
      clientSocket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    const target = req.url || "";
    if (!/^[A-Za-z0-9.\-:\[\]]+:\d{1,5}$/.test(target)) {
      clientSocket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    const upstream = net.connect(this.upstream.port, this.upstream.host);
    this.sockets.add(upstream);
    upstream.on("close", () => this.sockets.delete(upstream));
    upstream.setTimeout(25_000);

    let established = false;
    let responseBuf = Buffer.alloc(0);

    const fail = (status = "502 Bad Gateway") => {
      if (!clientSocket.destroyed) {
        clientSocket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
        clientSocket.destroy();
      }
      if (!upstream.destroyed) upstream.destroy();
    };

    upstream.once("connect", () => {
      const lines = [
        `CONNECT ${target} HTTP/1.1`,
        `Host: ${target}`,
        "Proxy-Connection: Keep-Alive"
      ];
      if (this.upstream?.authHeader) {
        lines.push(`Proxy-Authorization: ${this.upstream.authHeader}`);
      }
      upstream.write(lines.join("\r\n") + "\r\n\r\n");
    });

    const onData = (chunk: Buffer) => {
      if (established) return;
      responseBuf = Buffer.concat([responseBuf, chunk]);
      const headerEnd = responseBuf.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (responseBuf.length > 16_384) fail();
        return;
      }
      const headerText = responseBuf.subarray(0, headerEnd).toString("latin1");
      const firstLine = headerText.split("\r\n")[0] || "";
      if (!/^HTTP\/1\.[01]\s+200\b/i.test(firstLine)) {
        fail("502 Bad Gateway");
        return;
      }
      established = true;
      upstream.off("data", onData);
      upstream.setTimeout(0);
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const leftover = responseBuf.subarray(headerEnd + 4);
      if (leftover.length) clientSocket.write(leftover);
      if (head?.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    };

    upstream.on("data", onData);
    upstream.on("error", () => fail());
    upstream.on("timeout", () => fail("504 Gateway Timeout"));
    clientSocket.on("error", () => {
      if (!upstream.destroyed) upstream.destroy();
    });
  }
}

export type BrowserCandidate = { name: string; path: string };

export function findSystemBrowser(platform = process.platform, env = process.env): BrowserCandidate | null {
  const candidates: BrowserCandidate[] = [];
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean) as string[];
    for (const root of roots) {
      candidates.push(
        { name: "Google Chrome", path: join(root, "Google", "Chrome", "Application", "chrome.exe") },
        { name: "Microsoft Edge", path: join(root, "Microsoft", "Edge", "Application", "msedge.exe") },
        { name: "Brave", path: join(root, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") }
      );
    }
  } else if (platform === "darwin") {
    candidates.push(
      { name: "Google Chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { name: "Microsoft Edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { name: "Brave", path: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" }
    );
  } else {
    candidates.push(
      { name: "Google Chrome", path: "/usr/bin/google-chrome" },
      { name: "Chromium", path: "/usr/bin/chromium" },
      { name: "Chromium", path: "/usr/bin/chromium-browser" },
      { name: "Microsoft Edge", path: "/usr/bin/microsoft-edge" },
      { name: "Brave", path: "/usr/bin/brave-browser" }
    );
  }
  for (const item of candidates) {
    if (existsSync(item.path)) return item;
  }
  return null;
}

export function buildCageBrowserArgs(options: {
  profileDir: string;
  localProxyUrl: string;
  locale: string;
  targetUrl: string;
}): string[] {
  return [
    `--user-data-dir=${options.profileDir}`,
    `--proxy-server=${options.localProxyUrl}`,
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    `--lang=${options.locale || "en-US"}`,
    "--no-first-run",
    "--no-default-browser-check",
    options.targetUrl
  ];
}

export function buildCageEnv(options: {
  localProxyUrl: string;
  claudeConfigDir: string;
  codexHomeDir: string;
  timezone: string;
  locale: string;
  baseEnv?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const base = { ...(options.baseEnv ?? process.env) };
  const lang = options.locale.replace("-", "_") + ".UTF-8";
  return {
    ...base,
    HTTP_PROXY: options.localProxyUrl,
    HTTPS_PROXY: options.localProxyUrl,
    ALL_PROXY: options.localProxyUrl,
    http_proxy: options.localProxyUrl,
    https_proxy: options.localProxyUrl,
    all_proxy: options.localProxyUrl,
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    CLAUDE_CONFIG_DIR: options.claudeConfigDir,
    CODEX_HOME: options.codexHomeDir,
    TZ: options.timezone || "Europe/Amsterdam",
    LANG: lang,
    LC_ALL: lang,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1"
  };
}

type StoredCageState = {
  enabled: boolean;
  proxyEncrypted?: string;
  proxyPlain?: string;
  timezone: string;
  locale: string;
  profileId: string;
  lastCheck?: CageCheckResult;
};

export type SecretCodec = {
  encrypt(plain: string): string | null;
  decrypt(encoded: string): string | null;
};

export class CageService {
  private readonly bridge = new FailClosedProxyBridge();
  private readonly statePath: string;
  private readonly cagesRoot: string;
  private state: StoredCageState = {
    enabled: false,
    timezone: "Europe/Amsterdam",
    locale: "en-US",
    profileId: "default"
  };
  private proxyRaw = "";
  private upstream: ParsedUpstreamProxy | null = null;

  constructor(
    userDataDir: string,
    private readonly secretCodec?: SecretCodec,
    private readonly fallbackWindowOpener?: (opts: {
      partition: string;
      localProxyUrl: string;
      targetUrl: string;
      locale: string;
    }) => Promise<void>
  ) {
    this.cagesRoot = join(userDataDir, "cages");
    this.statePath = join(this.cagesRoot, "cage-state.json");
  }

  private profileRoot() {
    return join(this.cagesRoot, this.state.profileId);
  }

  private profileDirs() {
    const root = this.profileRoot();
    return {
      root,
      browser: join(root, "chrome-profile"),
      claude: join(root, "claude-config"),
      codex: join(root, "codex-home")
    };
  }

  async load(): Promise<CageStatus> {
    await mkdir(this.cagesRoot, { recursive: true });
    try {
      const text = await readFile(this.statePath, "utf8");
      const parsed = JSON.parse(text) as Partial<StoredCageState>;
      this.state = {
        enabled: Boolean(parsed.enabled),
        proxyEncrypted: typeof parsed.proxyEncrypted === "string" ? parsed.proxyEncrypted : undefined,
        proxyPlain: typeof parsed.proxyPlain === "string" ? parsed.proxyPlain : undefined,
        timezone: typeof parsed.timezone === "string" && parsed.timezone ? parsed.timezone : "Europe/Amsterdam",
        locale: typeof parsed.locale === "string" && parsed.locale ? parsed.locale : "en-US",
        profileId: typeof parsed.profileId === "string" && /^[a-z0-9_-]{2,32}$/i.test(parsed.profileId) ? parsed.profileId : "default",
        lastCheck: parsed.lastCheck
      };
      const decoded = this.state.proxyEncrypted && this.secretCodec
        ? this.secretCodec.decrypt(this.state.proxyEncrypted)
        : this.state.proxyPlain ?? "";
      if (decoded) {
        try {
          this.upstream = parseUpstreamProxy(decoded);
          this.proxyRaw = decoded;
        } catch {
          this.upstream = null;
          this.proxyRaw = "";
        }
      }
    } catch { /* fresh setup */ }

    if (this.state.enabled && this.upstream) {
      await this.bridge.start();
    }
    this.bridge.configure({ enabled: this.state.enabled, upstream: this.upstream });
    return this.status();
  }

  private async persist() {
    await mkdir(this.cagesRoot, { recursive: true });
    const next: StoredCageState = {
      enabled: this.state.enabled,
      timezone: this.state.timezone,
      locale: this.state.locale,
      profileId: this.state.profileId,
      lastCheck: this.state.lastCheck
    };
    if (this.proxyRaw) {
      const enc = this.secretCodec?.encrypt(this.proxyRaw) ?? null;
      if (enc) next.proxyEncrypted = enc;
      else next.proxyPlain = this.proxyRaw;
    }
    await writeFile(this.statePath, JSON.stringify(next, null, 2), "utf8");
  }

  status(): CageStatus {
    const browser = findSystemBrowser();
    return {
      enabled: this.state.enabled,
      running: this.bridge.isActive(),
      localProxyUrl: this.bridge.localUrl(),
      proxyConfigured: Boolean(this.upstream),
      proxyMasked: this.upstream?.masked ?? null,
      timezone: this.state.timezone,
      locale: this.state.locale,
      profileId: this.state.profileId,
      browserDetected: browser ? browser.name : "Встроенный Chromium (Electron)",
      lastCheck: this.state.lastCheck
    };
  }

  async save(input: CageSaveInput): Promise<CageStatus> {
    if (typeof input.proxyUrl === "string") {
      if (!input.proxyUrl.trim()) {
        this.proxyRaw = "";
        this.upstream = null;
        this.state.lastCheck = undefined;
      } else {
        this.upstream = parseUpstreamProxy(input.proxyUrl);
        this.proxyRaw = input.proxyUrl.trim();
        this.state.lastCheck = undefined;
      }
    }
    if (typeof input.timezone === "string" && input.timezone.trim()) {
      this.state.timezone = input.timezone.trim();
    }
    if (typeof input.locale === "string" && input.locale.trim()) {
      this.state.locale = input.locale.trim();
    }
    if (typeof input.enabled === "boolean") {
      if (input.enabled && !this.upstream) {
        throw new Error("Сначала укажите адрес статического прокси (http://user:pass@host:port).");
      }
      this.state.enabled = input.enabled;
    }
    if (this.state.enabled && this.upstream) {
      await this.bridge.start();
    } else if (!this.state.enabled) {
      await this.bridge.stop();
    }
    this.bridge.configure({ enabled: this.state.enabled, upstream: this.upstream });
    await this.persist();
    return this.status();
  }

  async check(): Promise<CageStatus> {
    if (!this.upstream) {
      throw new Error("Прокси не настроен. Вставьте адрес http://user:pass@host:port и сохраните.");
    }
    const wasEnabled = this.state.enabled;
    await this.bridge.start();
    this.bridge.configure({ enabled: true, upstream: this.upstream });
    const started = Date.now();
    try {
      const localUrl = this.bridge.localUrl();
      if (!localUrl) throw new Error("Мост прокси не запущен.");
      const data = await this.probeViaBridge(localUrl);
      const latencyMs = Date.now() - started;
      const check: CageCheckResult = {
        ok: true,
        ip: data.ip,
        country: data.country,
        city: data.city,
        timezone: data.timezone,
        isp: data.isp,
        latencyMs,
        checkedAt: Date.now()
      };
      this.state.lastCheck = check;
      if (data.timezone) this.state.timezone = data.timezone;
    } catch (error) {
      this.state.lastCheck = {
        ok: false,
        error: error instanceof Error ? error.message : "Прокси не отвечает",
        latencyMs: Date.now() - started,
        checkedAt: Date.now()
      };
    } finally {
      if (!wasEnabled) {
        this.bridge.configure({ enabled: false, upstream: this.upstream });
        await this.bridge.stop();
      }
    }
    await this.persist();
    return this.status();
  }

  private probeViaBridge(localProxyUrl: string): Promise<{ ip?: string; country?: string; city?: string; timezone?: string; isp?: string }> {
    const proxy = new URL(localProxyUrl);
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: proxy.hostname,
        port: Number(proxy.port),
        method: "GET",
        path: "http://ip-api.com/json/?fields=status,message,countryCode,city,timezone,isp,query",
        headers: { Host: "ip-api.com", Accept: "application/json" },
        timeout: 12_000
      }, res => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", chunk => { body += chunk; });
        res.on("end", () => {
          if (res.statusCode !== 200) {
            reject(new Error(`Прокси вернул HTTP ${res.statusCode}`));
            return;
          }
          try {
            const json = JSON.parse(body) as Record<string, string>;
            if (json.status === "fail") {
              reject(new Error(json.message || "Не удалось определить гео IP"));
              return;
            }
            resolve({
              ip: json.query,
              country: json.countryCode,
              city: json.city,
              timezone: json.timezone,
              isp: json.isp
            });
          } catch {
            reject(new Error("Некорректный ответ проверки IP"));
          }
        });
      });
      req.on("error", err => reject(err));
      req.on("timeout", () => req.destroy(new Error("Таймаут проверки прокси (12 с)")));
      req.end();
    });
  }

  async openBrowser(target: CageTarget): Promise<{ launcher: string }> {
    if (!this.state.enabled || !this.upstream) {
      throw new Error("Сначала включите vsemkod Cage и укажите прокси.");
    }
    const localProxyUrl = await this.bridge.start();
    this.bridge.configure({ enabled: true, upstream: this.upstream });
    const dirs = this.profileDirs();
    mkdirSync(dirs.browser, { recursive: true });
    const targetUrl = CAGE_TARGET_URLS[target];
    const browser = findSystemBrowser();

    if (browser) {
      const args = buildCageBrowserArgs({
        profileDir: dirs.browser,
        localProxyUrl,
        locale: this.state.locale,
        targetUrl
      });
      const env = buildCageEnv({
        localProxyUrl,
        claudeConfigDir: dirs.claude,
        codexHomeDir: dirs.codex,
        timezone: this.state.timezone,
        locale: this.state.locale
      });
      const child = spawn(browser.path, args, { detached: true, stdio: "ignore", env });
      child.unref();
      return { launcher: browser.name };
    }

    if (this.fallbackWindowOpener) {
      await this.fallbackWindowOpener({
        partition: "persist:cage-" + this.state.profileId,
        localProxyUrl,
        targetUrl,
        locale: this.state.locale
      });
      return { launcher: "Встроенный Chromium (Electron)" };
    }

    throw new Error("Не найден Chrome/Edge для запуска изолированного браузера.");
  }

  async launchCli(tool: CageCliTool, directory: string): Promise<{ launched: boolean; command: string }> {
    if (!this.state.enabled || !this.upstream) {
      throw new Error("Сначала включите vsemkod Cage и укажите прокси.");
    }
    const localProxyUrl = await this.bridge.start();
    this.bridge.configure({ enabled: true, upstream: this.upstream });
    const dirs = this.profileDirs();
    mkdirSync(dirs.claude, { recursive: true });
    mkdirSync(dirs.codex, { recursive: true });
    const env = buildCageEnv({
      localProxyUrl,
      claudeConfigDir: dirs.claude,
      codexHomeDir: dirs.codex,
      timezone: this.state.timezone,
      locale: this.state.locale
    });
    const command = tool === "claude" ? "claude" : "codex";
    const installHint = tool === "claude" ? "npm i -g @anthropic-ai/claude-code" : "npm i -g @openai/codex";

    if (process.platform === "win32") {
      const psScript = [
        `Write-Host 'vsemkod Cage ACTIVE | Proxy: ${localProxyUrl} | TZ: ${this.state.timezone} | Fail-Closed Kill Switch ON' -ForegroundColor Green`,
        `if (Get-Command ${command} -ErrorAction SilentlyContinue) { ${command} } else { Write-Host '${command} CLI не установлен. Установите командой: ${installHint}' -ForegroundColor Yellow }`
      ].join("; ");
      const child = spawn("cmd.exe", ["/c", "start", `vsemkod Cage (${command})`, "powershell.exe", "-NoExit", "-Command", psScript], {
        cwd: directory,
        env,
        detached: true,
        stdio: "ignore"
      });
      child.unref();
      return { launched: true, command };
    }

    if (process.platform === "darwin") {
      const exportsCmd = [
        `export HTTP_PROXY=${JSON.stringify(localProxyUrl)}`,
        `export HTTPS_PROXY=${JSON.stringify(localProxyUrl)}`,
        `export ALL_PROXY=${JSON.stringify(localProxyUrl)}`,
        `export NO_PROXY="127.0.0.1,localhost"`,
        `export CLAUDE_CONFIG_DIR=${JSON.stringify(dirs.claude)}`,
        `export CODEX_HOME=${JSON.stringify(dirs.codex)}`,
        `export TZ=${JSON.stringify(this.state.timezone)}`,
        `export LANG="en_US.UTF-8"`,
        `export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`,
        `cd ${JSON.stringify(directory)}`,
        `echo "vsemkod Cage ACTIVE | Proxy: ${localProxyUrl} | TZ: ${this.state.timezone}"`,
        `command -v ${command} >/dev/null 2>&1 && ${command} || echo "Установите CLI: ${installHint}"`
      ].join(" && ");
      const appleScript = `tell application "Terminal" to do script ${JSON.stringify(exportsCmd)}`;
      const child = spawn("osascript", ["-e", appleScript], { detached: true, stdio: "ignore" });
      child.unref();
      return { launched: true, command };
    }

    const child = spawn("x-terminal-emulator", ["-e", "bash", "-lc", `${command} || (echo "Установите CLI: ${installHint}"; exec bash)`], {
      cwd: directory,
      env,
      detached: true,
      stdio: "ignore"
    });
    child.unref();
    return { launched: true, command };
  }

  async resetProfile(): Promise<CageStatus> {
    const oldDir = this.profileRoot();
    this.state.profileId = "cage-" + randomBytes(4).toString("hex");
    await this.persist();
    await rm(oldDir, { recursive: true, force: true }).catch(() => {
      try { rmSync(oldDir, { recursive: true, force: true }); } catch { /* locked by open browser */ }
    });
    return this.status();
  }

  async close(): Promise<void> {
    await this.bridge.stop();
  }
}
