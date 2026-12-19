import { useEffect, useRef } from "react";
import type { CatalogState } from "../shared/api";
import { availableStrong, providerPlan } from "../shared/provider-plan";
import { personalProviders } from "../shared/providers";
import { catalogConnection, ProviderValueRow, type Connection } from "./connections";
import { Icon } from "./icons";
import { WindowControls } from "./window-controls";

/** run — подключить по очереди: мастер сам откроет следующий источник, как только подключится предыдущий. */
export function ConnectWizard({ state, first, connect, run, close, vsemkodConnected, vsemkodLoggingIn, onVsemkodLogin }: {
  state: CatalogState; first: boolean; connect: (connection: Connection) => void; close: () => void;
  run: (queue: Connection[]) => void;
  vsemkodConnected?: boolean; vsemkodLoggingIn?: boolean; onVsemkodLogin?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const plan = providerPlan(state.catalog, state.benchmarks);
  const progress = availableStrong(state.catalog, state.connected);
  const done = plan.recommended.filter(({ provider }) => state.connected.includes(provider.id)).length;
  const queue = plan.recommended.filter(({ provider }) => !state.connected.includes(provider.id)).map(({ provider }) => catalogConnection(provider));
  const openRouter = state.catalog.providers.find(provider => provider.id === "openrouter" && provider.auth.type === "oauth_pkce");
  const openRouterConnected = Boolean(openRouter && state.connected.includes(openRouter.id));
  const nvidiaNim = personalProviders.find(provider => provider.id === "nvidia-nim");
  const nvidiaConnected = Boolean(nvidiaNim && state.personal.includes(nvidiaNim.id));
  return <dialog ref={dialog} className="connect-dialog connect-wizard" aria-labelledby="wizard-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <WindowControls floating />
    <button className="composer-control attach dialog-close" type="button" aria-label="Закрыть" onClick={close}><Icon name="close" /></button>
    <h1 id="wizard-title">Бесплатный стек токенов (0 ₽)</h1>
    <p className="connect-intro">Kilo Gateway (200 запр./ч) уже работает без входа. Добавьте ещё 2–3 бесплатных пула без карты — vsemkod сам переключится между ними, если у одного кончится лимит.</p>
    {(onVsemkodLogin || openRouter || nvidiaNim) && <div className="wizard-quick">
      <strong>Быстрый старт (бесплатно, без карты)</strong>
      <div className="wizard-quick-actions">
        {onVsemkodLogin && (vsemkodConnected
          ? <span className="connection-label"><span className="status-dot" />1 млн DeepSeek подключён</span>
          : <button type="button" className="small-button" autoFocus disabled={vsemkodLoggingIn} onClick={() => { close(); onVsemkodLogin(); }}>
              {vsemkodLoggingIn ? "Ждём Telegram…" : "1 млн DeepSeek · Telegram (1 клик)"}
            </button>)}
        {openRouter && (openRouterConnected
          ? <span className="connection-label"><span className="status-dot" />OpenRouter подключён</span>
          : <button type="button" className="composer-control" onClick={() => connect(catalogConnection(openRouter))}>
              Войти в OpenRouter (1 клик)
            </button>)}
        {nvidiaNim && (nvidiaConnected
          ? <span className="connection-label"><span className="status-dot" />NVIDIA NIM подключён</span>
          : <button type="button" className="composer-control" onClick={() => connect({ ...nvidiaNim, kind: "manual" })}>
              NVIDIA NIM · 40 RPM (без карты)
            </button>)}
      </div>
    </div>}
    {queue.length > 0 && <div className="wizard-run">
      <button type="button" className="composer-control" onClick={() => run(queue)}>
        {queue.length === plan.recommended.length ? "Подключить остальные по очереди" : "Подключить ещё источники · " + queue.length}</button>
      <p className="subtle">Дополнительные пулы по ключам API — увеличивают общий бесплатный лимит.</p>
    </div>}
    <ol className="provider-values">{plan.recommended.map((value, position) => <ProviderValueRow key={value.provider.id} value={value} index={position + 1}
      connected={state.connected.includes(value.provider.id)} connect={connect} />)}</ol>
    {plan.others.length > 0 && <details className="provider-values-more">
      <summary>Ещё источники · дополнительные лимиты ({plan.others.length})<Icon name="chevron" className="chevron" /></summary>
      <ul className="provider-values">{plan.others.map(value => <ProviderValueRow key={value.provider.id} value={value}
        connected={state.connected.includes(value.provider.id)} connect={connect} />)}</ul>
    </details>}
    <footer className="wizard-footer">
      <span className="subtle">Подключено {done} из {plan.recommended.length} · доступно {progress.ready} из {progress.total} сильных моделей</span>
      {first && <button type="button" className="composer-control" onClick={close}>Позже</button>}
      <button type="button" className={queue.length ? "composer-control" : "small-button"} onClick={close}>Готово</button>
    </footer>
  </dialog>;
}
