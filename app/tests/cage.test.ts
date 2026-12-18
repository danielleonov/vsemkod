import http from "node:http";
import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  buildCageBrowserArgs,
  buildCageEnv,
  CageService,
  FailClosedProxyBridge,
  parseUpstreamProxy
} from "../src/main/cage";

describe("vsemkod Cage", () => {
  it("parses upstream proxies, masks passwords and rejects invalid inputs", () => {
    const parsed = parseUpstreamProxy("http://alice:s3cr3t@geo.iproyal.com:12321");
    expect(parsed.host).toBe("geo.iproyal.com");
    expect(parsed.port).toBe(12321);
    expect(parsed.masked).toBe("geo.iproyal.com:12321");
    expect(parsed.authHeader).toBe("Basic " + Buffer.from("alice:s3cr3t").toString("base64"));

    const noScheme = parseUpstreamProxy("1.2.3.4:8080");
    expect(noScheme.protocol).toBe("http:");
    expect(noScheme.masked).toBe("1.2.3.4:8080");

    expect(() => parseUpstreamProxy("socks5://1.2.3.4:1080")).toThrow(/HTTP\/HTTPS/);
    expect(() => parseUpstreamProxy("http://1.2.3.4:99999")).toThrow();
    expect(() => parseUpstreamProxy("")).toThrow();
  });

  it("enforces fail-closed Kill Switch and injects Proxy-Authorization on HTTP & CONNECT", async () => {
    let seenAuth = "";
    let seenConnectAuth = "";
    let seenConnectTarget = "";

    // Mock TCP echo server behind CONNECT tunnel
    const echoServer = net.createServer(sock => {
      sock.on("data", data => sock.write(Buffer.concat([Buffer.from("ECHO:"), data])));
    });
    await new Promise<void>(r => echoServer.listen(0, "127.0.0.1", () => r()));
    const echoPort = (echoServer.address() as AddressInfo).port;

    // Mock upstream HTTP/CONNECT proxy
    const upstream = http.createServer((req, res) => {
      seenAuth = String(req.headers["proxy-authorization"] || "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, via: "mock-upstream", url: req.url }));
    });
    upstream.on("connect", (req, clientSocket, head) => {
      seenConnectAuth = String(req.headers["proxy-authorization"] || "");
      seenConnectTarget = String(req.url || "");
      const [h, p] = seenConnectTarget.split(":");
      const target = net.connect(Number(p), h, () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) target.write(head);
        target.pipe(clientSocket);
        clientSocket.pipe(target);
      });
      target.on("error", () => clientSocket.destroy());
    });
    await new Promise<void>(r => upstream.listen(0, "127.0.0.1", () => r()));
    const upstreamPort = (upstream.address() as AddressInfo).port;

    const bridge = new FailClosedProxyBridge();
    try {
      const localUrl = await bridge.start();
      const localPort = Number(new URL(localUrl).port);

      // 1. Fail-closed when disabled -> HTTP 503
      const blocked = await new Promise<number>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: localPort, path: "http://example.com/" }, res => {
          res.resume();
          resolve(res.statusCode || 0);
        });
        req.on("error", reject);
        req.end();
      });
      expect(blocked).toBe(503);

      // 2. Active with upstream -> injects Proxy-Authorization on HTTP
      const parsed = parseUpstreamProxy(`http://user1:pass2@127.0.0.1:${upstreamPort}`);
      bridge.configure({ enabled: true, upstream: parsed });

      const httpBody = await new Promise<string>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: localPort, path: "http://example.com/check" }, res => {
          let buf = "";
          res.setEncoding("utf8");
          res.on("data", c => { buf += c; });
          res.on("end", () => resolve(buf));
        });
        req.on("error", reject);
        req.end();
      });
      expect(JSON.parse(httpBody).via).toBe("mock-upstream");
      expect(seenAuth).toBe(parsed.authHeader);

      // 3. Active with upstream -> CONNECT tunnel pipes data and injects Proxy-Authorization
      const tunnelReply = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(localPort, "127.0.0.1", () => {
          sock.write(`CONNECT 127.0.0.1:${echoPort} HTTP/1.1\r\nHost: 127.0.0.1:${echoPort}\r\n\r\n`);
        });
        let phase = 0;
        let data = "";
        sock.on("data", chunk => {
          data += chunk.toString("utf8");
          if (phase === 0 && data.includes("\r\n\r\n")) {
            phase = 1;
            data = "";
            sock.write("PING");
          } else if (phase === 1 && data.includes("ECHO:PING")) {
            sock.destroy();
            resolve(data);
          }
        });
        sock.on("error", reject);
      });
      expect(tunnelReply).toBe("ECHO:PING");
      expect(seenConnectAuth).toBe(parsed.authHeader);
      expect(seenConnectTarget).toBe(`127.0.0.1:${echoPort}`);
    } finally {
      await bridge.stop();
      await new Promise<void>(r => upstream.close(() => r()));
      await new Promise<void>(r => echoServer.close(() => r()));
    }
  });

  it("builds leak-proof browser flags and isolated CLI environment variables", () => {
    const args = buildCageBrowserArgs({
      profileDir: "/tmp/cage/chrome-profile",
      localProxyUrl: "http://127.0.0.1:45678",
      locale: "en-US",
      targetUrl: "https://claude.ai/login"
    });
    expect(args).toContain("--user-data-dir=/tmp/cage/chrome-profile");
    expect(args).toContain("--proxy-server=http://127.0.0.1:45678");
    expect(args).toContain("--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1");
    expect(args).toContain("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
    expect(args.at(-1)).toBe("https://claude.ai/login");

    const env = buildCageEnv({
      localProxyUrl: "http://127.0.0.1:45678",
      claudeConfigDir: "/tmp/cage/claude",
      codexHomeDir: "/tmp/cage/codex",
      timezone: "Europe/Amsterdam",
      locale: "en-US",
      baseEnv: {}
    });
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:45678");
    expect(env.CLAUDE_CONFIG_DIR).toBe("/tmp/cage/claude");
    expect(env.CODEX_HOME).toBe("/tmp/cage/codex");
    expect(env.TZ).toBe("Europe/Amsterdam");
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe("1");
  });

  it("encrypts stored proxy credentials, probes IP through bridge and resets profile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vsemkod-cage-"));
    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        status: "success",
        query: "185.10.20.30",
        countryCode: "NL",
        city: "Amsterdam",
        timezone: "Europe/Amsterdam",
        isp: "Clean ISP"
      }));
    });
    await new Promise<void>(r => upstream.listen(0, "127.0.0.1", () => r()));
    const upstreamPort = (upstream.address() as AddressInfo).port;

    const codec = {
      encrypt: (p: string) => "ENC:" + Buffer.from(p).toString("base64"),
      decrypt: (e: string) => e.startsWith("ENC:") ? Buffer.from(e.slice(4), "base64").toString("utf8") : null
    };
    const cage = new CageService(dir, codec);
    try {
      await cage.load();
      expect(cage.status().enabled).toBe(false);

      const saved = await cage.save({ enabled: true, proxyUrl: `http://u:secret@127.0.0.1:${upstreamPort}` });
      expect(saved.running).toBe(true);
      expect(saved.proxyMasked).toBe(`127.0.0.1:${upstreamPort}`);
      expect(JSON.stringify(saved)).not.toContain("secret");

      const checked = await cage.check();
      expect(checked.lastCheck?.ok).toBe(true);
      expect(checked.lastCheck?.ip).toBe("185.10.20.30");
      expect(checked.lastCheck?.country).toBe("NL");
      expect(checked.timezone).toBe("Europe/Amsterdam");

      const oldId = checked.profileId;
      const reset = await cage.resetProfile();
      expect(reset.profileId).not.toBe(oldId);
    } finally {
      await cage.close();
      await new Promise<void>(r => upstream.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
