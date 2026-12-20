import { useEffect, useState, type ReactNode } from "react";
import type { CatalogState, McpConfig, McpEntry, ModsState, Preferences, SkillSummary } from "../shared/api";
import { AccessPicker } from "./access-picker";
import { ModelSettings, PreferenceSwitch } from "./connections";
import { Icon } from "./icons";
import { panelTabs } from "../shared/panels";
import { macShortcuts } from "./panel-controls";
import { VoiceSettings } from "./voice-settings";
import { ConnectorCatalog, SkillCatalog } from "./catalog-settings";
import { AutomationSettings } from "./automations";
import { RemoteAccessSettings } from "./remote-access";
import { ModsPage } from "./mods";
import { CageSettings } from "./cage-settings";

const api = window.vsemkod;
const sections = ["Общие", "Модели и подключения", "Агент", "Коннекторы", "Навыки", "Моды", "Автоматизации", "Доступ с телефона", "Горячие клавиши", "Данные", "О программе", "Голос", "Клетка (Обход)"];
const hotkeys = [
  ["Ctrl+N", "Новый чат"], ["Ctrl+K", "Поиск чатов"], ["Ctrl+B", "Правая панель"],
  ...panelTabs.flatMap(tab => "key" in tab ? [[(macShortcuts ? "Cmd" : "Ctrl") + "+" + (tab.shift ? "Shift+" : "") + tab.key, tab.title]] : []),
  ["Ctrl+,", "Настройки"], ["Shift+Tab", "Режим доступа"], ["Esc Esc", "Остановить агента"], ["Ctrl+Enter", "Вмешаться"],
  ["Ctrl+Space", "Нажать для записи или удерживать для диктовки"],
  ["Enter", "Отправить сообщение"], ["Shift+Enter", "Новая строка"], ["↑ / ↓ / Tab", "Выбрать команду или упоминание"]
];

function Select<Value extends string>({ title, value, choices, change }: {
  title: string; value: Value; choices: Record<Value, string>; change: (value: Value) => void;
}) {
  return <label className="settings-row"><span>{title}</span><select className="field-control" aria-label={title} value={value} onChange={event => change(event.target.value as Value)}>
    {Object.entries<string>(choices).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
  </select></label>;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="settings-group"><h2>{title}</h2>{children}</section>;
}

function AgentSettings({ prefs, update, onError }: {
  prefs: Preferences; update: (patch: Partial<Preferences>) => void; onError: (error: unknown) => void;
}) {
  const [rules, setRules] = useState<string>();
  const [saved, setSaved] = useState("");
  const [steps, setSteps] = useState(prefs.agentSteps);
  const [localWait, setLocalWait] = useState(prefs.localWaitMinutes ?? 20);
  const [writing, setWriting] = useState(false);
  useEffect(() => {
    let current = true;
    void api.readInstructions().then(text => { if (current) { setRules(text); setSaved(text); } })
      .catch(error => { if (current) onError(error); });
    return () => { current = false; };
  }, [onError]);
  return <>
    <Group title="Правила для всех проектов">
      <p className="subtle settings-detail">OpenCode читает этот файл AGENTS.md перед запросом. Для правил одного проекта положите AGENTS.md в его папку.</p>
      <textarea className="field-control rules-editor" aria-label="Правила для всех проектов" placeholder="Добавьте правила для агента"
        disabled={rules === undefined} value={rules ?? ""} maxLength={200_000} onChange={event => setRules(event.target.value)} />
      <button className="small-button" type="button" disabled={rules === undefined || rules === saved || writing} onClick={() => {
        if (rules === undefined) return;
        setWriting(true);
        void api.saveInstructions(rules).then(() => setSaved(rules)).catch(onError).finally(() => setWriting(false));
      }}>{writing ? "Сохраняем…" : "Сохранить правила"}</button>
    </Group>
    <Group title="Инструменты агента">
      <PreferenceSwitch title="Веб-поиск" detail="Разрешить агенту искать в интернете через TinyFish"
        value={prefs.webSearch} toggle={webSearch => update({ webSearch })} />
      <label className="settings-row"><span>Макс. шагов агента <small className="subtle">· 0 — по умолчанию</small></span>
        <input type="number" className="field-control short-number" min={0} max={200} value={steps}
          onChange={event => setSteps(Number(event.target.value))}
          onBlur={() => { const valid = Math.max(0, Math.min(200, Math.floor(steps))); setSteps(valid); update({ agentSteps: valid }); }} />
      </label>
      <label className="settings-row"><span>Ждать локальную модель, минут <small className="subtle">· модель на этом компьютере или в локальной сети</small></span>
        <input type="number" className="field-control short-number" min={1} max={120} value={localWait}
          onChange={event => setLocalWait(Number(event.target.value))}
          onBlur={() => {
            const valid = Number.isFinite(localWait) ? Math.max(1, Math.min(120, Math.floor(localWait))) : 20;
            setLocalWait(valid);
            update({ localWaitMinutes: valid });
          }} />
      </label>
    </Group>
  </>;
}

const statuses = { connected: "Подключён", disabled: "Выключен", pending: "Подключается", failed: "Ошибка", needs_auth: "Нужен вход" };
function pairs(value: string) {
  return Object.fromEntries(value.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const at = line.indexOf("=");
    if (at < 1) throw new Error("Укажите каждую пару на отдельной строке в формате имя=значение.");
    return [line.slice(0, at).trim(), line.slice(at + 1)];
  }));
}

function McpSettings({ directory, onError }: { directory: string; onError: (error: unknown) => void }) {
  const [items, setItems] = useState<McpEntry[]>();
  const [adding, setAdding] = useState(false);
  const [type, setType] = useState<"local" | "remote">("local");
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let current = true;
    void api.mcpList(directory).then(next => { if (current) setItems(next); })
      .catch(error => { if (current) { setItems([]); onError(error); } });
    return () => { current = false; };
  }, [directory, onError]);
  function change(name: string, action: "put" | "delete" | "enable" | "disable" | "check", config?: McpConfig) {
    setWorking(true);
    void api.mcpChange(directory, name, action, config).then(next => { setItems(next); if (config) setAdding(false); })
      .catch(onError).finally(() => setWorking(false));
  }
  return <>
    <p className="subtle settings-detail">{!items ? "Получаем список серверов…" : !items.length ? "MCP-серверы ещё не добавлены." : "Серверы, доступные в текущем проекте."}</p>
    {items?.map(item => <div key={item.name} className="mcp-item">
      <strong>{item.name}</strong><span className={"mcp-status " + item.status}>{statuses[item.status]}</span>
      {item.error && <p className="subtle">{item.error}</p>}
      <div className="settings-actions">
        <button className="composer-control" type="button" disabled={working || item.status === "disabled"} onClick={() => change(item.name, "check")}>Проверить</button>
        {item.managed && <>
          <button className="composer-control" type="button" disabled={working} onClick={() => change(item.name, item.status === "disabled" ? "enable" : "disable")}>
            {item.status === "disabled" ? "Включить" : "Выключить"}</button>
          <button className="composer-control danger-action" type="button" disabled={working} onClick={() => {
            if (window.confirm("Удалить MCP-сервер «" + item.name + "» из настроек?")) change(item.name, "delete");
          }}>Удалить</button>
        </>}
      </div>
    </div>)}
    {!adding ? <button className="small-button" type="button" onClick={() => setAdding(true)}>Добавить сервер</button> :
      <form className="mcp-form" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const value = (key: string) => String(fields.get(key) ?? "").trim();
        try {
          const config: McpConfig = type === "local" ? { type, command: [value("address"), ...value("args").split(/\r?\n/).filter(Boolean)], environment: pairs(value("pairs")) }
            : { type, url: value("address"), headers: pairs(value("pairs")) };
          change(value("name"), "put", config);
        } catch (error) { onError(error); }
      }}>
        <Select title="Тип сервера" value={type} choices={{ local: "Локальный", remote: "Удалённый" }} change={setType} />
        <label className="manual-field">Имя<input className="field-control" name="name" pattern="[A-Za-z0-9_\-]{1,64}" required placeholder="project-tools" /></label>
        <label className="manual-field" key={type}>{type === "local" ? "Команда" : "URL"}<input className="field-control" name="address"
          type={type === "remote" ? "url" : "text"} required placeholder={type === "remote" ? "https://example.com/mcp" : "node"} /></label>
        {type === "local" && <label className="manual-field">Аргументы по одному на строку<textarea className="field-control" name="args" rows={2} /></label>}
        <label className="manual-field">{type === "local" ? "Переменные среды" : "Заголовки"}<textarea className="field-control" name="pairs"
          rows={2} placeholder="ИМЯ=значение" /></label>
        <div className="settings-actions"><button className="small-button" type="submit" disabled={working}>Сохранить</button>
          <button className="composer-control" type="button" disabled={working} onClick={() => setAdding(false)}>Отмена</button></div>
      </form>}
  </>;
}

function Skills({ directory, onError }: { directory: string; onError: (error: unknown) => void }) {
  const [skills, setSkills] = useState<SkillSummary[]>();
  useEffect(() => {
    let current = true;
    void api.tools(directory).then(value => { if (current) setSkills(value.skills); })
      .catch(error => { if (current) { setSkills([]); onError(error); } });
    return () => { current = false; };
  }, [directory, onError]);
  return <>
    <button className="small-button" type="button" onClick={() => void api.openFolder("skills").catch(onError)}>Открыть папку навыков</button>
    {!skills?.length && <p className="subtle settings-detail">{skills ? "В текущем проекте пока нет навыков." : "Получаем список навыков…"}</p>}
    {skills?.map(item => <section className="skill-item" key={item.id}><h2>{item.name}</h2>
      {item.description && <p>{item.description}</p>}<code className="subtle">{item.path}</code>
    </section>)}
  </>;
}

function SkillsPage({ directory, onError }: { directory: string; onError: (error: unknown) => void }) {
  const [revision, setRevision] = useState(0);
  return <>
    {/* Движок перечитывает навыки при перезапуске (пара секунд): обновляем список сразу и ещё раз чуть позже. */}
    <SkillCatalog onError={onError} onChange={() => { setRevision(value => value + 1); setTimeout(() => setRevision(value => value + 1), 6000); }} />
    <Group title="Установленные навыки"><Skills key={directory + revision} directory={directory} onError={onError} /></Group>
  </>;
}

type SettingsProps = Omit<Parameters<typeof ModelSettings>[0], "prefs"> & {
  prefs?: Preferences; version?: string; directory: string; projects: string[]; choose: () => void; open: (url: string) => void;
  checkUpdates: () => void; checkingUpdates: boolean; updateStatus?: string; restartUpdate?: () => void; testNotification?: () => void; exportAll: () => void; state?: CatalogState;
  onError: (error: unknown) => void; onNotice: (text: string) => void;
  vsemkodConnected?: boolean; vsemkodLoggingIn?: boolean; onVsemkodLogin?: () => void;
  onCageChange?: (status: import("../shared/api").CageStatus) => void;
  mods?: ModsState; updateMods: (state: ModsState) => void; createMod: (folder: string) => void;
};

const mac = /Mac/i.test(navigator.platform);
const windows = /Win/i.test(navigator.platform);

export function Settings({ prefs, version, directory, projects, choose, update, open, checkUpdates, checkingUpdates, exportAll, onError, onNotice, initialSection = 0, updateStatus, restartUpdate, testNotification, mods, updateMods, createMod, vsemkodConnected, vsemkodLoggingIn, onVsemkodLogin, onCageChange, ...models }: SettingsProps & { initialSection?: number }) {
  const [section, setSection] = useState(initialSection);
  return <main className="workspace settings-workspace">
    <header className="chat-header"><h1>Настройки</h1></header>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Разделы настроек">{sections.map((title, index) =>
        <button className="sidebar-row" aria-current={section === index ? "page" : undefined} type="button" key={title}
          onClick={() => setSection(index)}>{title}</button>)}</nav>
      <div className="settings-panel settings-content" key={section}>
        <h1>{sections[section]}</h1>
        {section === 0 && prefs && <>
          <Group title="Внешний вид">
            <Select title="Тема" value={prefs.theme} choices={{ system: "Как в системе", dark: "Тёмная", light: "Светлая" }} change={theme => update({ theme })} />
            <Select title="Размер шрифта" value={prefs.fontSize} choices={{ small: "Мелкий", normal: "Обычный", large: "Крупный" }} change={fontSize => update({ fontSize })} />
            <Select title="Фон и сияние" value={prefs.ambientBg ?? "calm"} choices={{ off: "Выкл", calm: "Тихо", normal: "Обычно" }} change={ambientBg => update({ ambientBg })} />
          </Group>
          <Group title="Рабочая папка и доступ">
            <div className="settings-row"><span className="folder-path" title={prefs.directory}>Папка по умолчанию<span className="subtle">{prefs.directory}</span></span>
              <button type="button" className="composer-control folder-chip" onClick={choose}><Icon name="folder" />Выбрать</button></div>
            <div className="setting-row"><span>Режим доступа по умолчанию</span>
              <AccessPicker value={prefs.defaultAccess} confirmed={prefs.fullAccessConfirmed} settings
                select={(defaultAccess, confirmed) => update(confirmed ? { defaultAccess, fullAccessConfirmed: true } : { defaultAccess })} />
            </div>
          </Group>
          <Group title="Уведомления и питание">
            <PreferenceSwitch title="Уведомлять, когда агент закончил" detail="Также при ожидании разрешения или ответа"
              value={prefs.notifications} toggle={notifications => update({ notifications })} />
            <PreferenceSwitch title="Звук" detail="" value={prefs.notificationSound} toggle={notificationSound => update({ notificationSound })} />
            {testNotification && <button type="button" className="composer-control" onClick={testNotification}>Проверить уведомление</button>}
            <PreferenceSwitch title="Не давать компьютеру уснуть, пока агент работает" detail="" value={prefs.keepAwake} toggle={keepAwake => update({ keepAwake })} />
          </Group>
          {!mac && <Group title="Окно и запуск">
            <PreferenceSwitch title="Оставлять vsemkod в трее после закрытия окна" detail="Агент и фоновые задачи продолжат работать. Выйти — через значок в трее рядом с часами"
              value={prefs.closeToTray ?? windows} toggle={closeToTray => update({ closeToTray })} />
            {windows && <PreferenceSwitch title="Запускать вместе с Windows" detail="Свёрнутым в трей, без окна"
              value={prefs.openAtLogin ?? false} toggle={openAtLogin => update({ openAtLogin })} />}
          </Group>}
          <Group title="Обновления">
            <div className="settings-row"><span className="folder-path">Версия {version ?? ""}<span className="subtle">{updateStatus || "Проверяем при запуске и раз в 6 часов"}</span></span>
              {restartUpdate ? <button type="button" className="small-button" onClick={restartUpdate}>Перезапустить и обновить</button>
                : <button type="button" className="composer-control connect-label" disabled={checkingUpdates} onClick={checkUpdates}>{checkingUpdates ? "Проверяем…" : "Проверить обновления"}</button>}
            </div>
            {!mac && <PreferenceSwitch title="Устанавливать обновления автоматически" detail="Когда агент ничего не делает: сразу при запуске или пока vsemkod свёрнут в трей"
              value={prefs.autoUpdate ?? true} toggle={autoUpdate => update({ autoUpdate })} />}
          </Group>
        </>}
        {section === 1 && <ModelSettings {...models} prefs={prefs} update={update} onError={onError} />}
        {section === 2 && prefs && <AgentSettings prefs={prefs} update={update} onError={onError} />}
        {section === 3 && <>
          <ConnectorCatalog key={directory} directory={directory} onError={onError} />
          <Group title="Свои MCP-серверы"><McpSettings key={directory} directory={directory} onError={onError} /></Group>
        </>}
        {section === 4 && <SkillsPage directory={directory} onError={onError} />}
        {section === 5 && <ModsPage state={mods} update={updateMods} createMod={createMod} onError={onError} />}
        {section === 6 && <AutomationSettings directory={directory} projects={projects} onError={onError} />}
        {section === 7 && <RemoteAccessSettings projects={projects} onError={onError} />}
        {section === 8 && <dl className="hotkey-list">{hotkeys.map(([key, action]) => <div key={key}><dt>{action}</dt><dd><kbd>{key}</kbd></dd></div>)}</dl>}
        {section === 9 && <>
          <p className="subtle settings-detail">Телеметрии нет: vsemkod ничего не отправляет, кроме запросов к выбранным вами моделям.</p>
          <div className="data-actions">
            <button className="composer-control folder-chip" type="button" onClick={() => void api.openFolder("data").catch(onError)}>Открыть папку данных</button>
            <button className="composer-control folder-chip" type="button" onClick={() => void api.openFolder("logs").catch(onError)}>Открыть логи</button>
            <button className="composer-control folder-chip" type="button" onClick={exportAll}>Экспортировать все чаты</button>
            <button className="composer-control folder-chip" type="button" onClick={() => void api.clearCatalog().then(() => onNotice("Кэш каталога очищен")).catch(onError)}>Очистить кэш каталога</button>
          </div>
        </>}
        {section === 11 && prefs && <VoiceSettings prefs={prefs} update={update} onError={onError} connected={models.state?.personal.includes("groq-api") ?? false} />}
        {section === 12 && <CageSettings directory={directory} onError={onError} onNotice={onNotice}
          vsemkodConnected={vsemkodConnected} vsemkodLoggingIn={vsemkodLoggingIn}
          onVsemkodLogin={onVsemkodLogin} openExternal={open} onStatusChange={onCageChange} />}
        {section === 10 && <><Group title="vsemkod"><p className="subtle settings-detail">Версия {version} · лицензия MIT</p>
          <div className="settings-actions">
            <button className="text-link" type="button" onClick={() => open("https://github.com/danielleonov/vsemkod")}>GitHub</button>
            <button className="text-link" type="button" onClick={() => open("https://vsemkod.ru")}>vsemkod.ru</button>
            <button className="text-link" type="button" onClick={() => open("https://t.me/leonovlabs")}>Сообщество в Telegram</button>
          </div></Group></>}
      </div>
    </div>
  </main>;
}
