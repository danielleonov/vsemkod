import type { SubscriptionId, SubscriptionLimitSnapshot, VsemkodWalletStatus } from "../shared/api";

function formatReset(resetAt?: number | null): string {
  if (!resetAt || !Number.isFinite(resetAt)) return "";
  const diff = resetAt - Date.now();
  if (diff <= 0) return "скоро сбросится";
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `сброс через ${mins} мин`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return `сброс через ${hours}ч ${remMins ? remMins + "м" : ""}`.trim();
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return `сброс через ${days}д ${remHours ? remHours + "ч" : ""}`.trim();
}

function toneFor(pct: number): "ok" | "warn" | "low" {
  if (pct <= 10) return "low";
  if (pct <= 25) return "warn";
  return "ok";
}

export function SidebarLimits({ limits, wallet, subscriptions, refreshing, onRefresh, onOpenExternal }: {
  limits: SubscriptionLimitSnapshot[];
  wallet?: VsemkodWalletStatus | null;
  subscriptions?: SubscriptionId[];
  refreshing?: boolean;
  onRefresh?: () => void;
  onOpenExternal?: (url: string) => void;
}) {
  const cards: SubscriptionLimitSnapshot[] = [...limits];

  if (wallet && (wallet.channelOk || wallet.paidTokens > 0) && wallet.weeklyLimit > 0) {
    const weeklyPct = Math.max(0, Math.min(100, Math.round((wallet.freeTokens / wallet.weeklyLimit) * 100)));
    cards.push({
      providerId: "vsemkod-cloud",
      name: "Токены vsemkod",
      windows: [{
        label: wallet.paidTokens > 0 ? "1M/нед + API" : "Неделя",
        remainingPercent: weeklyPct,
        ...(wallet.resetAt ? { resetAt: wallet.resetAt } : {})
      }],
      checkedAt: Date.now()
    });
  }

  const hasOpenAiConnected = Boolean(subscriptions?.includes("openai"));
  const hasOpenAiCard = cards.some(c => c.providerId === "openai");

  if (!cards.length && !hasOpenAiConnected) return null;

  return <div className="sidebar-limits" aria-label="Лимиты подписок">
    {cards.map(card => <div key={card.providerId} className="sidebar-limit-card">
      <div className="sidebar-limit-head">
        <strong>{card.name}</strong>
        <button type="button" className="sidebar-limit-meta" disabled={refreshing}
          title="Нажмите, чтобы обновить остатки лимитов"
          onClick={onRefresh}>
          {refreshing ? "…" : "осталось"}
        </button>
      </div>
      <div className="sidebar-limit-rows">
        {card.windows.map(win => {
          const pct = Math.max(0, Math.min(100, Math.round(win.remainingPercent)));
          const resetText = formatReset(win.resetAt);
          return <div key={win.label} className="sidebar-limit-row" title={resetText || undefined}>
            <span className="sidebar-limit-label">{win.label}</span>
            <span className="sidebar-limit-track" aria-hidden="true">
              <span className="sidebar-limit-bar" data-tone={toneFor(pct)} style={{ width: `${pct}%` }} />
            </span>
            <span className="sidebar-limit-pct">{pct}%</span>
          </div>;
        })}
      </div>
    </div>)}
    {hasOpenAiConnected && !hasOpenAiCard && <div className="sidebar-limit-card">
      <div className="sidebar-limit-head">
        <strong>ChatGPT Plus / Pro</strong>
        {onOpenExternal && <button type="button" className="sidebar-limit-meta"
          title="Открыть страницу остатков ChatGPT"
          onClick={() => onOpenExternal("https://chatgpt.com/#settings/Usage")}>
          лимиты ↗
        </button>}
      </div>
    </div>}
  </div>;
}
