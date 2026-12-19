import { useEffect, useState } from "react";
import type { CageStatus } from "../shared/api";
import type { CageCliTool, CageTarget } from "../shared/cage";

const api = window.vsemkod;

export function CageSettings({
  directory,
  onError,
  onNotice,
  vsemkodConnected,
  vsemkodLoggingIn,
  onVsemkodLogin,
  openExternal,
  onStatusChange
}: {
  directory: string;
  onError: (error: unknown) => void;
  onNotice: (text: string) => void;
  vsemkodConnected?: boolean;
  vsemkodLoggingIn?: boolean;
  onVsemkodLogin?: () => void;
  openExternal?: (url: string) => void;
  onStatusChange?: (status: CageStatus) => void;
}) {
  const [status, setStatus] = useState<CageStatus | null>(null);
  const [proxyInput, setProxyInput] = useState("");
  const [timezone, setTimezone] = useState("Europe/Amsterdam");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void api.cage?.status().then(next => {
      if (!alive) return;
      setStatus(next);
      onStatusChange?.(next);
      setTimezone(next.timezone);
    }).catch(onError);
    return () => { alive = false; };
  }, [onError, onStatusChange]);

  if (!api.cage) {
    return <p className="subtle settings-detail">vsemkod Cage доступен только в десктопном приложении.</p>;
  }

  async function save(patch: Parameters<NonNullable<typeof api.cage>["save"]>[0], note?: string) {
    setBusy(true);
    try {
      const next = await api.cage!.save(patch);
      setStatus(next);
      onStatusChange?.(next);
      setTimezone(next.timezone);
      if (patch.proxyUrl !== undefined) setProxyInput("");
      if (note) onNotice(note);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  }

  async function checkProxy() {
    setBusy(true);
    try {
      const next = await api.cage!.check();
      setStatus(next);
      onStatusChange?.(next);
      setTimezone(next.timezone);
      if (next.lastCheck?.ok) {
        onNotice(`Прокси работает: ${next.lastCheck.ip ?? ""} (${next.lastCheck.country ?? ""}) · ${next.lastCheck.latencyMs ?? 0} мс`);
      } else {
        onError(new Error(next.lastCheck?.error || "Прокси не отвечает."));
      }
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  }

  async function openBrowser(target: CageTarget) {
    setBusy(true);
    try {
      const res = await api.cage!.openBrowser(target);
      onNotice(`Открыто в изолированном ${res.launcher} (Kill Switch активен)`);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  }

  async function launchCli(tool: CageCliTool) {
    setBusy(true);
    try {
      const res = await api.cage!.launchCli(tool, directory);
      onNotice(`Терминал клетки запущен (${res.command})`);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  }

  async function resetProfile() {
    if (!window.confirm("Сбросить профиль клетки? Куки браузера и сессии Claude/Codex внутри клетки будут удалены.")) return;
    setBusy(true);
    try {
      const next = await api.cage!.resetProfile();
      setStatus(next);
      onStatusChange?.(next);
      onNotice("Создан новый чистый профиль клетки.");
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  }

  const check = status?.lastCheck;
  const activeText = status?.running
    ? `Защита активна · локальный мост ${status.localProxyUrl}`
    : status?.proxyConfigured
      ? "Прокси сохранён, клетка выключена"
      : "Прокси не указан · прямой выход запрещён (Kill Switch)";

  return <>
    <section className="settings-group">
      <h2>Claude, ChatGPT и Antigravity без VPN — два простых пути</h2>
      <div className="settings-row">
        <span className="folder-path">
          <strong>1. Нет своего аккаунта (или не хотите возиться с прокси и KYC)</strong>
          <span className="subtle">Подключите «Токены vsemkod» в 1 клик — получите 1 000 000 токенов DeepSeek в неделю бесплатно и доступ к API Claude Sonnet 5.5 / Qwen прямо в vsemkod без VPN и риска банов.</span>
        </span>
        {vsemkodConnected
          ? <button type="button" className="composer-control" onClick={() => openExternal?.("https://t.me/vsemkod_bot?start=shop")}>Докупить токены</button>
          : onVsemkodLogin && <button type="button" className="small-button" disabled={vsemkodLoggingIn} onClick={onVsemkodLogin}>{vsemkodLoggingIn ? "Ждём Telegram…" : "Войти в 1 клик"}</button>}
      </div>
      <div className="settings-row">
        <span className="folder-path">
          <strong>2. Есть свой аккаунт (Claude Pro/Max, ChatGPT Plus, Google / Antigravity)</strong>
          <span className="subtle">Укажите личный статический ISP-прокси ниже (1 IP = 1 пользователь), включите Клетку и запускайте браузер или CLI только отсюда. Купить аккаунт или SMS можно в @vsemkod_bot.</span>
        </span>
        {openExternal && <button type="button" className="composer-control" onClick={() => openExternal("https://t.me/vsemkod_bot?start=shop")}>Магазин в боте</button>}
      </div>
    </section>

    <section className="settings-group">
      <h2>Изолированный контур (Fail-Closed Kill Switch)</h2>
      <p className="subtle settings-detail">
        Отдельный чистый профиль браузера ({status?.browserDetected ?? "Chrome/Edge"}) и терминала для Claude, ChatGPT и Gemini без системного VPN.
        При обрыве прокси весь трафик клетки блокируется — утечка IP РФ/РБ исключена. Поддерживается вход по email, 2FA и через Google.
      </p>

      <div className="settings-row">
        <span className="folder-path">
          <strong>{status?.running ? "🟢 Клетка включена" : "⚪ Клетка выключена"}</strong>
          <span className="subtle">{activeText}</span>
          {check && <span className="subtle">
            {check.ok
              ? `Внешний IP: ${check.ip ?? "—"} · ${[check.country, check.city].filter(Boolean).join(", ")} · ${check.isp ?? ""} · ${check.latencyMs ?? 0} мс`
              : `Ошибка проверки: ${check.error ?? "нет ответа"}`}
          </span>}
        </span>
        <button
          type="button"
          className={status?.enabled ? "composer-control" : "small-button"}
          disabled={busy || (!status?.enabled && !status?.proxyConfigured)}
          onClick={() => void save({ enabled: !status?.enabled }, status?.enabled ? "Клетка выключена" : "Клетка включена (Kill Switch активен)")}
        >
          {status?.enabled ? "Выключить" : "Включить клетку"}
        </button>
      </div>
    </section>

    <section className="settings-group">
      <h2>Статический ISP-прокси</h2>
      <p className="subtle settings-detail">
        Рекомендуется личный статический ISP-прокси с безлимитным трафиком (например IPRoyal или Decodo, ~220–280 ₽/мес) в стране аккаунта.
        Пароль шифруется локально и никогда не запрашивается браузером.
      </p>

      {status?.proxyMasked && (
        <div className="settings-row">
          <span className="folder-path">
            Сохранённый прокси
            <span className="subtle"><code>{status.proxyMasked}</code> · пароль скрыт</span>
          </span>
          <button
            type="button"
            className="composer-control danger-action"
            disabled={busy}
            onClick={() => void save({ enabled: false, proxyUrl: "" }, "Прокси удалён")}
          >
            Удалить
          </button>
        </div>
      )}

      <label className="manual-field">
        {status?.proxyConfigured ? "Заменить адрес прокси" : "Адрес прокси (http://user:pass@host:port)"}
        <input
          className="field-control"
          type="password"
          autoComplete="off"
          placeholder="http://user:pass@geo.iproyal.com:12321"
          value={proxyInput}
          onChange={e => setProxyInput(e.target.value)}
        />
      </label>

      <label className="manual-field">
        Часовой пояс клетки (TZ, подбирается автоматически при проверке IP)
        <input
          className="field-control"
          type="text"
          value={timezone}
          onChange={e => setTimezone(e.target.value)}
          placeholder="Europe/Amsterdam"
        />
      </label>

      <div className="settings-actions">
        <button
          type="button"
          className="small-button"
          disabled={busy || (!proxyInput.trim() && timezone === status?.timezone)}
          onClick={() => void save(
            {
              ...(proxyInput.trim() ? { proxyUrl: proxyInput.trim(), enabled: true } : {}),
              timezone
            },
            "Настройки клетки сохранены"
          )}
        >
          Сохранить и включить
        </button>
        <button
          type="button"
          className="composer-control"
          disabled={busy || !status?.proxyConfigured}
          onClick={() => void checkProxy()}
        >
          {busy ? "Проверяем…" : "Проверить IP и гео"}
        </button>
      </div>
    </section>

    <section className="settings-group">
      <h2>Запуск внутри клетки</h2>
      <p className="subtle settings-detail">
        Авторизуйтесь в Claude или ChatGPT только через чистый браузер клетки — обычный браузер, его куки и прошлые баны не затрагиваются.
      </p>
      <div className="data-actions">
        <button type="button" className="small-button" disabled={busy || !status?.running} onClick={() => void openBrowser("claude")}>
          Открыть Claude.ai в клетке
        </button>
        <button type="button" className="composer-control" disabled={busy || !status?.running} onClick={() => void openBrowser("chatgpt")}>
          Открыть ChatGPT в клетке
        </button>
        <button type="button" className="composer-control" disabled={busy || !status?.running} onClick={() => void openBrowser("gemini")}>
          Открыть Gemini в клетке
        </button>
        <button type="button" className="composer-control" disabled={busy || !status?.running} onClick={() => void openBrowser("antigravity")}>
          Вход Google / Antigravity
        </button>
        <button type="button" className="composer-control" disabled={busy || !status?.running} onClick={() => void openBrowser("ip")}>
          Проверить IP в браузере
        </button>
      </div>
      <div className="data-actions" style={{ marginTop: 10 }}>
        <button type="button" className="small-button" disabled={busy || !status?.running || !directory} onClick={() => void launchCli("claude")}>
          Запустить Claude Code CLI
        </button>
        <button type="button" className="composer-control" disabled={busy || !status?.running || !directory} onClick={() => void launchCli("codex")}>
          Запустить Codex CLI
        </button>
        <button type="button" className="composer-control danger-action" disabled={busy} onClick={() => void resetProfile()}>
          Новый чистый профиль
        </button>
      </div>
    </section>
  </>;
}
