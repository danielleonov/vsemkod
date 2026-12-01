import { useEffect, useState } from "react";
import type { ModEntry, ModsState } from "../shared/api";
import { Icon } from "./icons";

const api = window.vsemkod;
const styleId = "vsemkod-mods";

/** Оформление включённых модов — последней таблицей стилей, поверх стилей приложения. */
function applyTheme(css: string) {
  let style = document.getElementById(styleId) as HTMLStyleElement | null;
  if (!css) { style?.remove(); return; }
  if (!style) {
    style = document.createElement("style");
    style.id = styleId;
  }
  // Всегда в самом конце head: стили приложения, подгруженные позже, не должны перебить мод.
  document.head.append(style);
  if (style.textContent !== css) style.textContent = css;
}

/** Состояние модов для всего приложения: подключает оформление и сообщает о каждой правке в папке модов. */
export function useMods(onChange?: (state: ModsState) => void) {
  const [state, setState] = useState<ModsState>();
  useEffect(() => {
    if (!api.mods) return;
    let current = true;
    const apply = (next: ModsState) => {
      if (!current) return;
      setState(next);
      applyTheme(next.theme);
      onChange?.(next);
    };
    void api.mods().then(apply).catch(() => {});
    const stop = api.onMods?.(apply);
    return () => { current = false; stop?.(); };
  // onChange читается при событии; подписка одна на всё время работы.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return [state, setState] as const;
}

function parts(mod: ModEntry) {
  return [
    mod.theme && "Оформление",
    mod.instructions && "Правила агента",
    ...mod.commands.map(name => "/" + name),
    ...mod.skills.map(name => "Навык " + name)
  ].filter((value): value is string => !!value);
}

export function ModsPage({ state, update, createMod, onError }: {
  state?: ModsState; update: (state: ModsState) => void; createMod: (folder: string) => void; onError: (error: unknown) => void;
}) {
  const [working, setWorking] = useState<string>();
  const [confirm, setConfirm] = useState<string>();
  if (!api.mods) return <p className="subtle settings-detail">Моды работают в приложении для компьютера.</p>;
  const run = (id: string, task: () => Promise<ModsState> | undefined) => {
    const promise = task();
    if (!promise) return;
    setWorking(id);
    void promise.then(update).catch(onError).finally(() => { setWorking(undefined); setConfirm(undefined); });
  };
  const entries = state?.entries ?? [];
  return <>
    <section className="settings-group mods-intro">
      <p className="settings-hint">Моды меняют vsemkod под вас: цвета и шрифт, свои команды «/…», постоянные правила и навыки агента.
        Опишите агенту, что хотите, — он соберёт мод, и приложение подхватит его сразу, без перезапуска.</p>
      <div className="settings-actions">
        <button className="small-button" type="button" disabled={!state} onClick={() => state && createMod(state.folder)}>
          <Icon name="plus" />Создать мод с агентом
        </button>
        <button className="composer-control" type="button" onClick={() => void api.openFolder("mods").catch(onError)}>Открыть папку модов</button>
      </div>
    </section>
    <section className="settings-group">
      <h2>Установленные моды</h2>
      {!state ? <p className="subtle settings-detail">Читаем папку модов…</p>
        : !entries.length ? <p className="subtle settings-detail">Модов пока нет. Например, попросите агента: «Сделай тёмно-синюю тему» или «Добавь команду /деплой, которая собирает и публикует сайт».</p>
        : <ul className="mods-list">{entries.map(mod => {
          const broken = !!mod.error && !mod.stale && !mod.enabled;
          return <li className="mod-item" key={mod.id} data-off={!mod.enabled || undefined}>
            <div className="mod-head">
              <div className="mod-title">
                <h3>{mod.name}</h3>
                {mod.version && <span className="subtle">{mod.version}</span>}
              </div>
              {!broken && <input className="switch" type="checkbox" role="switch" aria-label={"Мод «" + mod.name + "»"} checked={mod.enabled}
                disabled={working === mod.id} onChange={event => run(mod.id, () => api.toggleMod?.(mod.id, event.currentTarget.checked))} />}
            </div>
            {mod.description && <p className="mod-description">{mod.description}</p>}
            {parts(mod).length > 0 && <div className="catalog-tags mod-parts">{parts(mod).map(part => <span key={part}>{part}</span>)}</div>}
            {mod.error && <p className="mod-error" role="status"><Icon name="close" />
              <span>{mod.error}{mod.stale && " Пока работает прежняя версия мода."}</span></p>}
            <div className="mod-actions">
              {confirm === mod.id ? <>
                <span className="subtle">Удалить мод в корзину?</span>
                <button className="composer-control" type="button" disabled={working === mod.id} onClick={() => run(mod.id, () => api.removeMod?.(mod.id))}>Удалить</button>
                <button className="text-link" type="button" onClick={() => setConfirm(undefined)}>Отмена</button>
              </> : <button className="text-link" type="button" onClick={() => setConfirm(mod.id)}>Удалить</button>}
            </div>
          </li>;
        })}</ul>}
    </section>
    <p className="settings-hint mods-note">Моды не запускают программы и не ходят в интернет: они меняют только вид приложения, команды и подсказки агенту.
      Чужие моды ставьте, только если доверяете автору — правила и навыки мода говорят агенту, что делать.</p>
  </>;
}
