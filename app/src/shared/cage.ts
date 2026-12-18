import { z } from "zod";

export const cageTargetSchema = z.enum(["claude", "chatgpt", "gemini", "antigravity", "ip"]);
export type CageTarget = z.infer<typeof cageTargetSchema>;

export const cageCliSchema = z.enum(["claude", "codex"]);
export type CageCliTool = z.infer<typeof cageCliSchema>;

export const cageSaveSchema = z.object({
  enabled: z.boolean().optional(),
  /** Empty string clears the proxy; omit to keep existing saved proxy. */
  proxyUrl: z.string().trim().max(1024).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  locale: z.string().trim().min(2).max(16).optional()
});
export type CageSaveInput = z.infer<typeof cageSaveSchema>;

export type CageCheckResult = {
  ok: boolean;
  ip?: string;
  country?: string;
  city?: string;
  timezone?: string;
  isp?: string;
  latencyMs?: number;
  error?: string;
  checkedAt: number;
};

export type CageStatus = {
  enabled: boolean;
  running: boolean;
  localProxyUrl: string | null;
  proxyConfigured: boolean;
  proxyMasked: string | null;
  timezone: string;
  locale: string;
  profileId: string;
  browserDetected: string;
  lastCheck?: CageCheckResult;
};

export interface CageApi {
  status(): Promise<CageStatus>;
  save(input: CageSaveInput): Promise<CageStatus>;
  check(): Promise<CageStatus>;
  openBrowser(target: CageTarget): Promise<{ launcher: string }>;
  launchCli(tool: CageCliTool, directory: string): Promise<{ launched: boolean; command: string }>;
  resetProfile(): Promise<CageStatus>;
}

export const CAGE_TARGET_URLS: Record<CageTarget, string> = {
  claude: "https://claude.ai/login",
  chatgpt: "https://chatgpt.com/",
  gemini: "https://gemini.google.com/",
  antigravity: "https://accounts.google.com/",
  ip: "https://ipinfo.io/json"
};
