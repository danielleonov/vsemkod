/**
 * Адрес на этом компьютере или в домашней, офисной или Tailscale-сети: там работают локальные модели
 * (llama.cpp, Ollama, LM Studio, vLLM). Для них можно HTTP, и ждать первого токена нужно дольше —
 * на ноутбуке длинный запрос агента читается минутами.
 */
export function isLocalEndpoint(value: string): boolean {
  let host: string;
  try { host = new URL(value).hostname.toLowerCase(); }
  catch { return false; }
  if (host.startsWith("[") && host.endsWith("]")) {
    const ip = host.slice(1, -1);
    return ip === "::1" || /^f[cd][0-9a-f]{0,2}:/.test(ip) || /^fe[89ab][0-9a-f]?:/.test(ip);
  }
  if (host === "localhost" || /\.(?:localhost|local|lan|home\.arpa|internal)$/.test(host)) return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)?.slice(1).map(Number);
  if (!octets || octets.some(octet => octet > 255)) return false;
  const [a, b] = octets;
  return a === 127 || a === 10 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31 ||
    a === 169 && b === 254 || a === 100 && b >= 64 && b <= 127;
}
