import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { BackgroundTask, Attachment, CageStatus, ChatAction, ChatPart, CatalogState, ChatEvent, ConnectionId, Conversation, DesktopApi, InitialState, Notice, Preferences, ProjectTools, UpdateProgress, UpdateReady, Worktree } from "../shared/api";
import type { RouterStats, SubscriptionLimitSnapshot, VsemkodWalletStatus } from "../shared/api";
import { Chat } from "./chat";
import { catalogConnection, ConnectDialog, ConnectionsPage, readableError, type Connection } from "./connections";
import { accessModes, slashCommand, type AccessMode } from "../shared/workspace";
import { automaticModels, defaultModel } from "../shared/catalog";
import { modelDisplayName } from "../shared/usage";
import { applyChatEvent, applyHistory, emptyView, isRunning, useChatViews, type ChatView, type PendingTurn } from "./chat-state";
import type { FileReference } from "../shared/file-links";
import { modelSpeed } from "./models";
import { ChatGroups } from "./chat-groups";
import { Composer } from "./composer";
import { ComposerStatus } from "./composer-status";
import { WorktreeMenu } from "./worktree-menu";
import { Settings } from "./settings";
import { browserStorageKey, WorkspacePanel } from "./workspace-panel";
import { HeaderTools, macShortcuts, PanelMenu, Summary, type PanelMenuAnchor } from "./panel-controls";
import { isBrowserTab, newBrowserTab, panelShortcut, readPanels, type BrowserTab, type PanelState, type PanelTab } from "../shared/panels";
import { ConnectWizard } from "./connect-wizard";
import { SideChat } from "./side-chat";
import notificationSound from "../../resources/notification.wav?url";
import { WindowControls } from "./window-controls";
import { Icon } from "./icons";
import { UpdateRow } from "./update-pill";
import { HomeStart } from "./home-start";
import { PublishMenu } from "./publish";
import type { ProjectTemplate } from "../shared/templates";
import { findSecrets, maskSecrets } from "../shared/secrets";
import { ModelPicker, modelOptions } from "./models";
import { SidebarLimits } from "./sidebar-limits";
import { useMods } from "./mods";
import logo from "./assets/logo.svg";

export const COMMUNITY_URL = "https://t.me/leonovlabs";

declare global {
  interface Window { vsemkod: DesktopApi }
}

const api = window.vsemkod as DesktopApi & { worktreeInitGit?: (origin: string) => Promise<void> };
type ActionNotice = Notice & { action?: { label: string; run: () => void } };
function catalogAge(date?: string) {
  if (!date) return "Загружаем каталог моделей";
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 60_000));
  if (minutes < 1) return "Каталог моделей обновлён только что";
  if (minutes < 60) return "Каталог моделей обновлён " + minutes + " мин назад";
  if (minutes < 24 * 60) return "Каталог моделей обновлён " + Math.floor(minutes / 60) + " ч назад";
  return "Каталог моделей обновлён " + new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" }).format(Date.parse(date));
}

function App() {
  const [initial, setInitial] = useState<InitialState>();
  const [catalog, setCatalog] = useState<CatalogState>();
  const [prefs, setPrefs] = useState<Preferences>();
  const [directory, setDirectory] = useState("");
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const [sessions, setSessions] = useState<Conversation[]>([]);
  const sessionsRef = useRef<Conversation[]>([]);
  sessionsRef.current = sessions;
  const openChatRef = useRef<(session: Conversation) => Promise<void>>(undefined);
  const startChatRef = useRef<() => void>(undefined);
  const pendingPrompt = useRef<string | undefined>(undefined);
  const [publishOpen, setPublishOpen] = useState(false);
  const [chat, setChat] = useState<Conversation>();
  const [copyChoices, setCopyChoices] = useState<Record<string, boolean>>({});
  const [copyInfo, setCopyInfo] = useState<{ path: string; value: Worktree | null }>();
  const [copyRevision, refreshCopy] = useState(0);
  const [copyOperation, setCopyOperation] = useState<string>();
  const copyPath = chat?.worktree ? chat.directory : undefined;
  const currentCopy = copyInfo?.path === copyPath ? copyInfo?.value : undefined;
  const historyOnly = Boolean(copyPath && !currentCopy);
  const separateCopy = !chat && directory && api.worktreeCreate
    ? copyChoices[directory] ?? localStorage.getItem("vsemkod-worktree:" + directory) === "on"
    : undefined;

  function toggleSeparateCopy() {
    const enabled = !separateCopy;
    localStorage.setItem("vsemkod-worktree:" + directory, enabled ? "on" : "off");
    setCopyChoices(choices => ({ ...choices, [directory]: enabled }));
  }
  const [settings, setSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState(0);
  const [subscriptions, setSubscriptions] = useState(false);
  const [query, setQuery] = useState("");
  const [visibleProject, setVisibleProject] = useState("");
  const [hiddenProjects, setHiddenProjects] = useState<string[]>([]);
  const [expandProject, setExpandProject] = useState<{ directory: string }>();
  const chatViews = useChatViews();
  const { current: cached, update: updateView, running, statuses, status: setStatus } = chatViews;
  const homeId = "home";
  const viewId = chat?.id ?? homeId;
  const view = chatViews.views[viewId] ?? emptyView;
  const { draft, files, parts, permissions, changes, questions, usage, reverted, planReady, progress, failure: failed,
    model, provider: routeProvider, variant, loading: loadingChat } = view;
  const access = view.access ?? prefs?.defaultAccess ?? "ask";
  const status = chat && running[chat.id];
  const busy = isRunning(status) || !!view.loading && !chat;
  function editView(patch: Partial<ChatView>) { updateView(viewId, () => patch); }
  const setDraft = (draft: string) => editView({ draft });
  const setFiles = (apply: Attachment[] | ((files: Attachment[]) => Attachment[])) =>
    updateView(viewId, state => ({ files: typeof apply === "function" ? apply(state.files) : apply }));
  const setAccess = (access: AccessMode) => {
    editView({ access });
    if (chat && isRunning(status)) void api.setAccess(chat.id, access).catch(() => {});
  };
  const setVariant = (variant: string) => editView({ variant });
  const setModel = (nextModel?: string) => {
    if (nextModel) {
      try { localStorage.setItem("vsemkod.lastModel", nextModel); } catch { /* ignore */ }
    }
    editView({ model: nextModel, provider: undefined });
  };
  const setRouteProvider = (provider?: string) => editView({ provider });
  const [accessMenu, setAccessMenu] = useState(0);
  const [vsemkodWallet, setVsemkodWallet] = useState<VsemkodWalletStatus | null>(null);
  const [vsemkodLoggingIn, setVsemkodLoggingIn] = useState(false);
  const vsemkodConnected = Boolean(catalog?.personal.includes("vsemkod-cloud"));
  const [cageStatus, setCageStatus] = useState<CageStatus | null>(null);
  const [subLimits, setSubLimits] = useState<SubscriptionLimitSnapshot[]>([]);
  const [refreshingLimits, setRefreshingLimits] = useState(false);

  const subKey = (catalog?.subscriptions ?? []).join(",");
  useEffect(() => {
    if (!api.subscriptionLimits) return;
    let alive = true;
    const pull = () => {
      void api.subscriptionLimits!(false).then(next => { if (alive) setSubLimits(next); }).catch(() => {});
    };
    pull();
    const timer = setInterval(() => { if (!document.hidden) pull(); }, 180_000);
    window.addEventListener("focus", pull);
    return () => { alive = false; clearInterval(timer); window.removeEventListener("focus", pull); };
  }, [subKey, busy]);

  function refreshAllLimits() {
    setRefreshingLimits(true);
    const jobs: Promise<unknown>[] = [];
    if (api.subscriptionLimits) {
      jobs.push(api.subscriptionLimits(true).then(setSubLimits).catch(() => {}));
    }
    if (api.vsemkodBalance && vsemkodConnected) {
      jobs.push(api.vsemkodBalance().then(value => { if (value) setVsemkodWallet(value); }).catch(() => {}));
    }
    void Promise.all(jobs).finally(() => setRefreshingLimits(false));
  }

  useEffect(() => {
    if (!api.cage) return;
    let alive = true;
    const syncStatus = () => { void api.cage!.status().then(next => { if (alive) setCageStatus(next); }).catch(() => {}); };
    syncStatus();
    window.addEventListener("focus", syncStatus);
    return () => { alive = false; window.removeEventListener("focus", syncStatus); };
  }, []);

  useEffect(() => {
    if (!api.cage || !cageStatus?.running) return;
    let alive = true;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void api.cage!.check().then(next => { if (alive) setCageStatus(next); }).catch(() => {});
    }, 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, [cageStatus?.running]);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === "KeyM") {
        event.preventDefault();
        setModelMenu(value => value + 1);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  useEffect(() => {
    if (!vsemkodConnected || !api.vsemkodBalance) { setVsemkodWallet(null); return; }
    let current = true;
    const refresh = () => { void api.vsemkodBalance!().then(value => { if (current && value) setVsemkodWallet(value); }).catch(() => {}); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { current = false; window.removeEventListener("focus", refresh); };
  }, [api, vsemkodConnected, busy]);

  async function startVsemkodLogin() {
    if (!api.vsemkodLogin || vsemkodLoggingIn) return;
    setVsemkodLoggingIn(true);
    try {
      const result = await api.vsemkodLogin();
      setCatalog(result.state);
      if (result.wallet) setVsemkodWallet(result.wallet);
      setModel(result.modelId);
      notify({ text: "Подключён DeepSeek 1214 · 1 000 000 токенов в неделю" });
    } catch (error) {
      const message = readableError(error);
      if (!/отменён/i.test(message)) showError(message);
    } finally {
      setVsemkodLoggingIn(false);
    }
  }
  const [variants, setVariants] = useState<string[]>([]);
  const [tools, setTools] = useState<ProjectTools>();
  // Правка модов перезапускает движок (пара секунд): команды и навыки перечитываем сразу и ещё раз чуть позже.
  const [toolsRevision, setToolsRevision] = useState(0);
  const [mods, setMods] = useMods(() => {
    setToolsRevision(value => value + 1);
    setTimeout(() => setToolsRevision(value => value + 1), 6000);
  });
  const [routerStats, setRouterStats] = useState<RouterStats>();
  const [demoRemaining, setDemoRemaining] = useState<number>();
  const [preview, setPreview] = useState<FileReference>();
  const [panel, setPanel] = useState(false);
  const [projectPanels, setProjectPanels] = useState<Record<string, PanelState>>({});
  const panelState = projectPanels[directory] ?? readPanels(localStorage.getItem("vsemkod-panels:" + directory));
  const [panelMenu, setPanelMenu] = useState<PanelMenuAnchor>();
  const [summary, setSummary] = useState(false);
  const [contextSignal, setContextSignal] = useState(0);
  const [tasks, setTasks] = useState<BackgroundTask[]>([]);
  /** Адреса, которые надо открыть во вкладках браузера: ключ — папка проекта и вкладка. */
  const [browserRequests, setBrowserRequests] = useState<Record<string, Partial<Record<BrowserTab, { url: string }>>>>({});
  const projectTasks = tasks.filter(task => task.directory === directory);
  const runningTasks = projectTasks.filter(task => task.ended === undefined).length;
  const [panelWidth, setPanelWidth] = useState<number>();
  const [modelMenu, setModelMenu] = useState(0);
  useEffect(() => {
    if (!settings && !subscriptions && chat && statuses.current[chat.id] === "ready") setStatus(chat.id);
  }, [chat?.id, settings, subscriptions]);
  const [systemTheme, setSystemTheme] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const searchInput = useRef<HTMLInputElement>(null);
  const lastEscape = useRef(0);
  const stopping = useRef(new Set<string>());
  const navigation = useRef(0);
  const [notice, setNotice] = useState<ActionNotice>();
  const [updateReady, setUpdateReady] = useState<UpdateReady>();
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress>();
  const [applyAfterReply, setApplyAfterReply] = useState(false);
  const [secretWarning, setSecretWarning] = useState(false);
  const secretBypass = useRef(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [connection, setConnection] = useState<Connection>();
  const [updateStatus, setUpdateStatus] = useState("");
  const [wizard, setWizard] = useState(false);
  const [firstWizard, setFirstWizard] = useState(false);
  /** Мастер «по очереди»: какие источники подключаем, на каком шаге и сколько уже подключено. */
  const [connectQueue, setConnectQueue] = useState<{ items: Connection[]; index: number; connected: number }>();
  function nextInQueue(added: number) {
    if (!connectQueue) return;
    const connected = connectQueue.connected + added;
    const index = connectQueue.index + 1;
    if (index < connectQueue.items.length) {
      setConnectQueue({ ...connectQueue, index, connected });
      setConnection(connectQueue.items[index]);
      return;
    }
    setConnectQueue(undefined);
    setConnection(undefined);
    const word = new Intl.PluralRules("ru-RU").select(connected);
    notify({ text: connected ? "Готово: подключено " + connected + " " + (word === "one" ? "источник" : word === "few" ? "источника" : "источников")
      : "Источники не подключены. Вернуться можно в любой момент" });
  }
  const promptedWizard = useRef(false);
  const draftInput = useRef<HTMLTextAreaElement>(null);
  const currentDirectory = useRef(directory);
  currentDirectory.current = directory;
  const activeChat = useRef<string | undefined>(undefined);
  const preferenceRevision = useRef(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const liveCatalog = useRef(catalog);
  const chatVisible = useRef(false);
  chatVisible.current = !settings && !subscriptions;
  liveCatalog.current = catalog;

  const notify = useCallback((next: ActionNotice) => {
    setNotice(next);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(undefined), next.connect || next.action ? 12_000 : 6500);
  }, []);
  const notifyDownload = useCallback((name: string, path: string) => notify({ text: "Файл скачан · " + name, download: path }), [notify]);
  const showError = useCallback((error: unknown) => notify({ text: readableError(error), tone: "error" }), [notify]);

  useEffect(() => {
    let mounted = true;
    let live = false;
    let liveUpdate = false;
    const stopCatalog = api.onCatalog(state => { live = true; setCatalog(state); });
    const stopNotice = api.onNotice(notify);
    const stopUpdate = api.onUpdate(update => { liveUpdate = true; setUpdateReady(update); });
    const stopProgress = api.onUpdateProgress?.(setUpdateProgress);
    const stopFocus = api.onChatFocus?.(id => {
      const target = sessionsRef.current.find(item => item.id === id);
      if (target) { void openChatRef.current?.(target); return; }
      // Чат создан без окна (задача по расписанию, Telegram): обновляем список и открываем.
      void api.sessions().then(list => {
        setSessions(previous => [...new Map([...list, ...previous].map(item => [item.id, item])).values()]);
        const found = list.find(item => item.id === id);
        if (found) void openChatRef.current?.(found);
      }).catch(() => {});
    });
    const stopNewChat = api.onNewChat?.(() => startChatRef.current?.());
    const stopInstalling = api.onUpdateInstalling?.(version => notify({ text: "Устанавливаем vsemkod " + version + " — приложение перезапустится через пару секунд." }));
    void api.initial().then(info => {
      if (!mounted) return;
      setInitial(info);
      if (!live) setCatalog(info);
      if (!liveUpdate) setUpdateReady(info.update);
      setPrefs(info.preferences);
      setDirectory(info.preferences.directory);
      setVisibleProject(info.preferences.directory);
      setHiddenProjects(info.hiddenProjects ?? []);
      setRecentProjects(info.projects ?? []);
    }).catch(showError);
    return () => { mounted = false; stopCatalog(); stopNotice(); stopUpdate(); stopProgress?.(); stopFocus?.(); stopNewChat?.(); stopInstalling?.(); clearTimeout(noticeTimer.current); };
  }, [notify, showError]);

  useEffect(() => {
    let active = true;
    let received = false;
    const stopTasks = api.onTasks?.(next => { received = true; setTasks(next); });
    void api.tasks?.().then(next => { if (active && !received) setTasks(next); }).catch(() => {});
    const stopSound = api.onNotificationSound?.(() => {
      const audio = new Audio(notificationSound);
      audio.volume = .3;
      void audio.play().catch(() => {});
    });
    return () => { active = false; stopTasks?.(); stopSound?.(); };
  }, []);
  useEffect(() => {
    void api.setVisibleChat?.(!settings && !subscriptions ? chat?.id : undefined).catch(() => {});
    setPanelMenu(undefined);
    setSummary(false);
    setContextSignal(0);
  }, [directory, viewId, settings, subscriptions]);
  useEffect(() => {
    if (!panelMenu && !summary) return;
    const pointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-panel-anchor]")) {
        setPanelMenu(undefined);
        setSummary(false);
      }
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setPanelMenu(undefined);
      setSummary(false);
    };
    document.addEventListener("pointerdown", pointer);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", pointer); document.removeEventListener("keydown", key); };
  }, [panelMenu, summary]);

  useEffect(() => api.onChat((event: ChatEvent) => {
    const session = event.sessionId;
    const previous = cached.current[session];
    updateView(session, value => applyChatEvent(value, event));
    const updated = cached.current[session];
    if (event.type === "turn-status") setStatus(session, event.status);
    if (event.type === "permission" || event.type === "permission-resolved" || event.type === "question" || event.type === "question-resolved") {
      setStatus(session, updated.permissions.length ? "permission" : updated.questions.length ? "question" : "working");
    }
    if (event.type === "reply-speed" && event.modelSpeed) {
      const speed = event.modelSpeed;
      setCatalog(state => state && { ...state, speeds: [
        ...(state.speeds ?? []).filter(item => item.modelId !== speed.modelId || item.providerId !== speed.providerId), speed
      ] });
    }
    if (event.type === "route") {
      if (event.previousModelId && (previous?.provider !== event.providerId || previous?.routedModel !== event.modelId) &&
          activeChat.current === session && chatVisible.current) {
        const names = liveCatalog.current?.catalog;
        const modelName = (id: string) => modelDisplayName(names?.models.find(model => model.id === id)?.name ?? id);
        const providerName = (id: string) => names?.providers.find(provider => provider.id === id)?.name ?? id;
        const sameModel = event.previousModelId === event.modelId && event.previousProviderId;
        const next = sameModel ? providerName(event.providerId) : modelName(event.modelId);
        const prior = sameModel ? providerName(sameModel) : modelName(event.previousModelId);
        notify({ text: event.midStream
          ? (sameModel ? prior + " оборвал ответ — продолжаю через " + next : prior + " оборвала ответ — продолжает " + next)
          : sameModel ? "Переключился на " + next + (event.reason === "quota" ? ": у " + prior + " кончилась квота" : ": " + prior + " не отвечает")
          : "Отвечает " + next + (event.reason === "quota" ? ": у " + prior + " кончилась квота" : event.reason === "substituted" ? ": " + prior + " сейчас занята" : ": " + prior + " сейчас недоступна") });
      }
      setCatalog(state => state && { ...state,
        latencies: [...(state.latencies ?? []).filter(item => item.modelId !== event.modelId || item.providerId !== event.providerId),
          { modelId: event.modelId, providerId: event.providerId, averageMs: event.averageMs }]
      });
    }
  }), [notify]);

  const connectionsKey = catalog && [...catalog.connected, ...catalog.personal].join("/");
  useEffect(() => {
    const load = api.routerStats;
    if (!load || connectionsKey === undefined) return;
    let revision = 0;
    let current = true;
    const stop = api.onRouterStats?.(stats => { revision++; setRouterStats(stats); });
    const refresh = () => {
      const read = ++revision;
      void load().then(stats => { if (current && read === revision) setRouterStats(stats); }).catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => { current = false; stop?.(); clearInterval(timer); };
  }, [connectionsKey]);
  useEffect(() => api.onDemoQuota?.(setDemoRemaining), []);

  useEffect(() => {
    if (!initial) return;
    let current = true;
    void api.sessions().then(list => {
      if (current) setSessions(previous => [...new Map([...list, ...previous].map(item => [item.id, item])).values()]);
    }).catch(error => { if (current) showError(error); });
    return () => { current = false; };
  }, [initial, showError]);

  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemTheme(media.matches ? "dark" : "light");
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const theme = prefs?.theme && prefs.theme !== "system" ? prefs.theme : systemTheme;
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.fontSize = prefs?.fontSize ?? "normal";
    document.documentElement.dataset.ambient = prefs?.ambientBg ?? "calm";
  }, [theme, prefs?.fontSize, prefs?.ambientBg]);
  useEffect(() => {
    const load = api.worktreeInfo;
    if (!copyPath || !load) return;
    let revision = 0;
    const read = () => {
      const request = ++revision;
      void load(copyPath).then(value => {
        if (request === revision) setCopyInfo({ path: copyPath, value });
      }).catch(() => {});
    };
    read();
    const timer = setInterval(read, 5000);
    window.addEventListener("focus", read);
    return () => { revision++; clearInterval(timer); window.removeEventListener("focus", read); };
  }, [copyPath, busy, copyRevision]);

  useEffect(() => {
    setTools(undefined);
    if (!directory || historyOnly) return;
    let current = true;
    void api.tools(directory).then(value => { if (current) setTools(value); }).catch(() => {});
    return () => { current = false; };
  }, [directory, historyOnly, toolsRevision]);

  useEffect(() => {
    if (!initial || !prefs || !api.clipboardKey || promptedWizard.current) return;
    promptedWizard.current = true;
    if (prefs.connectionWizardSeen || initial.personal.length || initial.subscriptions.length ||
      initial.connected.length !== 1 || initial.connected[0] !== "kilo") return;
    updatePrefs({ connectionWizardSeen: true });
    setFirstWizard(true);
    setWizard(true);
  }, [initial, prefs]);

  const options = catalog ? modelOptions(catalog) : [];
  const personal = catalog?.personalModels ?? [];
  const zen = catalog?.zenModels ?? [];
  const ownModels = [...personal, ...zen];
  const available = options.filter(item => item.available.length);
  const savedLastModel = (() => {
    try { return localStorage.getItem("vsemkod.lastModel") || undefined; }
    catch { return undefined; }
  })();
  const effectiveModel = model ?? savedLastModel;
  const ownModel = ownModels.find(item => item.id === effectiveModel) ??
    (!effectiveModel ? ownModels.find(item => item.providerId === "vsemkod-cloud") : undefined);
  const preferred = catalog && defaultModel(catalog.catalog, undefined, catalog.benchmarks);
  const candidates = catalog ? automaticModels(catalog.catalog, undefined, catalog.benchmarks) : [];
  const selected = available.find(item => item.model.id === effectiveModel) ?? available.find(item => item.model.id === preferred?.id) ??
    candidates.map(candidate => available.find(item => item.model.id === candidate.id)).find(Boolean);
  const modelId = ownModel?.id ?? selected?.model.id;
  const currentProviderId = routeProvider ?? ownModel?.providerId ?? selected?.available[0]?.provider.id;

  const vision = ownModel?.vision ?? selected?.model.capabilities.includes("vision") ?? false;
  const contextWindow = ownModel?.context ?? selected?.model.contextWindow;
  useEffect(() => {
    let current = true;
    setVariants([]);
    if (directory && modelId && !historyOnly) void api.modelVariants(directory, modelId).then(items => {
      if (current) { setVariants(items); updateView(viewId, old => ({ variant: items.includes(old.variant) ? old.variant : "" })); }
    }).catch(() => {});
    return () => { current = false; };
  }, [directory, modelId, viewId, historyOnly]);

  function revealChat(session: Conversation) {
    activeChat.current = session.id;
    chatVisible.current = true;
    setChat(session);
    setDirectory(session.directory);
    setVisibleProject(session.worktree?.origin ?? session.directory);
    if (session.worktree) setExpandProject({ directory: session.worktree.origin });
    setSettings(false);
    setSubscriptions(false);
    setPreview(undefined);
    if (statuses.current[session.id] === "ready") setStatus(session.id);
  }

  /** «Создать мод с агентом»: новый чат в папке модов — агент читает там AGENTS.md с форматом и пишет мод без лишних разрешений. */
  function createMod(folder: string) {
    showHome(folder);
    setDraft("Сделай мод: ");
    requestAnimationFrame(() => draftInput.current?.focus());
  }

  function showHome(folder = directory) {
    navigation.current++;
    activeChat.current = undefined;
    setChat(undefined);
    setSettings(false);
    setSubscriptions(false);
    setPreview(undefined);
    setDirectory(folder);
    setVisibleProject(folder);
    chatViews.reset(homeId);
  }

  // Порядок задаёт пользователь (перетаскиванием); выбранный проект не прыгает наверх.
  const projectDirectories = [...new Set([...recentProjects, chat?.worktree?.origin ?? directory,
    ...sessions.map(item => item.worktree?.origin ?? item.directory), prefs?.directory]
    .filter((path): path is string => !!path && !hiddenProjects.includes(path)))];

  async function chooseDirectory(asDefault = false, openForComposer = false) {
    try {
      const chosen = await api.chooseDirectory();
      if (!chosen) return;
      setRecentProjects(list => [chosen, ...list.filter(path => path !== chosen)]);
      setHiddenProjects(list => list.filter(path => path !== chosen));
      setExpandProject({ directory: chosen });
      if (asDefault) {
        setPrefs(await api.preferences({ directory: chosen }));
        if (!chat) {
          setDirectory(chosen);
          setFiles([]);
        }
      } else if (openForComposer && chosen !== currentDirectory.current) {
        void startChat(chosen);
      } else {
        setQuery("");
        setVisibleProject(chosen);
        if (!chat && !cached.current[homeId]?.loading) {
          navigation.current++;
          setDirectory(chosen);
          setFiles([]);
        }
      }
    } catch (error) { showError(error); }
  }

  function acceptAttachments(added: Attachment[], target: string) {
    if (currentDirectory.current !== target || (activeChat.current ?? homeId) !== viewId) return;
    if (!vision && added.some(file => file.image)) showError("Выбранная модель не принимает изображения.");
    setFiles(current => [...current, ...added.filter(file => vision || !file.image)].slice(0, 10));
  }

  async function chooseFiles() {
    try { acceptAttachments(await api.chooseFiles(directory), directory); }
    catch (error) { showError(error); }
  }

  async function captureFiles(added: File[]) {
    try {
      const data = await Promise.all(added.slice(0, 10).map(async file => {
        if (file.size > 2 * 1024 * 1024) throw new Error("Можно прикрепить файлы размером до 2 МБ.");
        const path = api.filePath(file);
        return { path: path || undefined, data: path ? undefined : new Uint8Array(await file.arrayBuffer()), name: file.name, mime: file.type };
      }));
      acceptAttachments(await api.captureFiles(directory, data), directory);
    } catch (error) { showError(error); }
  }

  async function checkUpdates() {
    setCheckingUpdates(true);
    setUpdateStatus("");
    try {
      const result = await api.checkUpdates();
      if (typeof result === "object") {
        setNotice(undefined);
        setUpdateReady(result);
        setUpdateStatus("Найдена " + result.version);
      } else {
        const messages = {
          disabled: "Проверка обновлений доступна в установленном приложении.",
          current: "Это последняя версия · проверено в " + new Date().toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" }),
          downloading: "Обновление загружается в фоне."
        };
        setUpdateStatus(messages[result]);
      }
    } catch { setUpdateStatus("Не удалось проверить обновления."); }
    finally { setCheckingUpdates(false); }
  }

  openChatRef.current = session => openChat(session);
  startChatRef.current = () => void startChat();
  async function openChat(session: Conversation) {
    navigation.current++;
    revealChat(session);
    const id = session.id;
    const existing = cached.current[id];
    if (existing?.loaded || existing?.loading || isRunning(statuses.current[id])) return;
    updateView(id, () => ({ loading: true, access: session.access, model: session.modelId, variant: session.variant ?? "" }));
    try {
      const history = await api.history(id);
      updateView(id, () => ({ ...applyHistory(history),
        planReady: session.access === "read" && history.parts.findLast(part => part.kind !== "turn")?.kind === "text" }));
    } catch (error) { if (activeChat.current === id) showError(error); }
    finally { updateView(id, () => ({ loading: false })); }
  }

  async function runTurn(turn: PendingTurn, target = chat) {
    let session = target;
    if (session && isRunning(statuses.current[session.id])) return;
    if (!session && cached.current[homeId]?.loading) return;
    const nav = navigation.current;
    const started = Date.now();
    const localId = "local:" + crypto.randomUUID();
    try {
      if (!session) {
        updateView(homeId, () => ({ loading: true }));
        const title = turn.text.replace(/\s+/g, " ").split(/(?<=[.!?])\s/, 1)[0].slice(0, 72) || turn.files[0]?.name.slice(0, 72) || "Новый чат";
        let copyDirectory: string | undefined;
        try {
          if (separateCopy && api.worktreeCreate) {
            const result = await api.worktreeCreate(directory, title) as { directory: string; worktree: Worktree; warning?: string };
            copyDirectory = result.directory;
            if (navigation.current === nav) setCopyInfo({ path: copyDirectory, value: result.worktree });
            if (result.warning) notify({ text: result.warning });
          }
          session = await api.create(copyDirectory ?? directory, title);
        } catch (error) {
          if (copyDirectory) await api.worktreeRemove?.(copyDirectory).catch(() => {});
          throw error;
        } finally {
          if (navigation.current === nav) updateView(homeId, () => ({ loading: false }));
        }
        updateView(session.id, () => ({ loaded: true, model: turn.modelId, variant: turn.options.variant ?? "", access: turn.options.access }));
        if (navigation.current === nav) revealChat(session);
      }
      const sessionId = session.id;
      const current = { ...session, access: turn.options.access, variant: turn.options.variant, modelId: turn.modelId, updatedAt: Date.now() };
      if (activeChat.current === sessionId) setChat(current);
      setSessions(list => [current, ...list.filter(item => item.id !== sessionId)]);
      setStatus(sessionId, "working");
      updateView(sessionId, value => ({ loaded: true, failure: undefined, progress: { started, since: started },
        planReady: false, routeIssue: undefined, routedModel: undefined, liveSpeed: undefined, parts: turn.options.compact ? value.parts : [...value.parts, {
          id: localId, kind: "user", text: turn.text, files: turn.files.map(file => file.name)
        }] }));
      const result = await api.send(sessionId, turn.text, turn.modelId, turn.files.map(file => file.id), turn.options);
      const history = await api.history(sessionId).catch(() => undefined);
      const cachedParts = cached.current[sessionId]?.parts ?? [];
      const visibleParts = !history || result.stopped && cachedParts.at(-1)?.id === localId && history.parts.length < cachedParts.length
        ? cachedParts : history.parts;
      const ended = visibleParts.at(-1)?.kind === "turn" ? visibleParts : [...visibleParts, {
        id: "work:" + localId, kind: "turn" as const, seconds: (Date.now() - (cached.current[sessionId]?.progress?.started ?? started)) / 1000, stopped: result.stopped
      }];
      updateView(sessionId, () => ({ ...(history && applyHistory(history)), parts: ended, changes: result.changes,
        planReady: !result.stopped && !turn.options.compact && turn.options.access === "read" &&
          ended.findLast(part => part.kind !== "turn")?.kind === "text" }));
      const visible = activeChat.current === sessionId && chatVisible.current;
      setStatus(sessionId, !result.stopped && !visible ? "ready" : undefined);
      if (visible && result.stopped) notify({ text: "Ответ остановлен" });
      if (!visible && !result.stopped && prefs?.notifications && document.hasFocus()) {
        const title = (session?.title ?? turn.text).slice(0, 60);
        notify({ text: "«" + title + "» — готово", open: sessionId });
      }
    } catch (error) {
      const message = readableError(error);
      const exhausted = session && cached.current[session.id]?.routeIssue;
      const hasConnectionCard = exhausted && liveCatalog.current &&
        modelOptions(liveCatalog.current).some(entry => entry.model.id === exhausted.modelId && entry.locked.length > 0);
      if (!hasConnectionCard && (!session || activeChat.current === session.id && chatVisible.current)) {
        const initGit = api.worktreeInitGit;
        if (!session && initGit && message.startsWith("not-a-repo: ")) {
          notify({ text: message.slice("not-a-repo: ".length), tone: "error", action: { label: "Включить git", run: () => {
            void initGit(directory).then(() => notify({ text: "Git включён. Отправьте задачу ещё раз." })).catch(showError);
          } } });
        } else showError(error);
      }
      if (session) {
        const id = session.id;
        const history = await api.history(id).catch(() => undefined);
        updateView(id, () => ({ ...(history && applyHistory(history)), failure: { message, turn } }));
        setStatus(id, "error");
      }
      if (!turn.options.compact && (session || navigation.current === nav)) updateView(session?.id ?? homeId, value => ({
        draft: value.draft || turn.text, files: value.files.length ? value.files : turn.files
      }));
    } finally {
      if (session) updateView(session.id, () => ({ progress: undefined, permissions: [], questions: [], liveSpeed: undefined }));
    }
  }

  function retryFailed(nextModel = modelId) {
    if (!failed || !nextModel || busy || loadingChat || historyOnly) return;
    const acceptsImages = nextModel === modelId ? vision : available.find(entry => entry.model.id === nextModel)?.model.capabilities.includes("vision");
    if (!acceptsImages && failed.turn.files.some(file => file.image)) {
      showError("Выбранная модель не принимает изображения.");
      return;
    }
    if (draft === failed.turn.text) setDraft("");
    if (files === failed.turn.files) setFiles([]);
    void runTurn({ ...failed.turn, modelId: nextModel, options: { ...failed.turn.options, variant: nextModel === modelId ? variant || undefined : undefined } });
  }

  function stop() {
    const id = activeChat.current;
    if (!id || !isRunning(statuses.current[id]) || stopping.current.has(id)) return;
    stopping.current.add(id);
    void api.stop(id).catch(showError).finally(() => stopping.current.delete(id));
  }

  async function exportChats(sessionId?: string) {
    try {
      const saved = await api.exportChats(sessionId);
      if (saved) notify({ text: sessionId ? "Чат экспортирован" : "Сохранено чатов: " + saved });
    } catch (error) { showError(error); }
  }

  async function startChat(folder?: string, title?: string) {
    const next = folder || visibleProject || directory || prefs?.directory;
    if (!next) return;
    setExpandProject({ directory: next });
    if (api.worktreeCreate && !title && !pendingPrompt.current) {
      showHome(next);
      requestAnimationFrame(() => draftInput.current?.focus());
      return;
    }
    const nav = ++navigation.current;
    try {
      const session = await api.create(next, title ?? "Новый чат");
      chatViews.reset(session.id, { loaded: true, model, variant });
      setSessions(list => [session, ...list.filter(item => item.id !== session.id)]);
      if (nav !== navigation.current) return;
      revealChat(session);
      requestAnimationFrame(() => draftInput.current?.focus());
    } catch (error) { showError(error); }
  }

  async function startFromTemplate(template: ProjectTemplate, name: string) {
    if (!api.createFromTemplate) return;
    const folder = await api.createFromTemplate(template.id, name);
    setRecentProjects(list => [folder, ...list.filter(path => path !== folder)]);
    setHiddenProjects(list => list.filter(path => path !== folder));
    if (template.skills?.length && api.installSkill) await Promise.allSettled(template.skills.map(id => api.installSkill!(id)));
    pendingPrompt.current = template.prompt || undefined;
    await startChat(folder, template.title);
  }

  function publish(prompt: string) {
    if (busy) { notify({ text: "Агент ещё работает. Опубликую, когда он закончит: нажмите ещё раз после ответа." }); return; }
    if (chat) { submit(prompt, [], access, null); return; }
    pendingPrompt.current = prompt;
    void startChat(directory || undefined);
  }

  async function removeProject(path: string) {
    try {
      await api.projectRemove?.(path);
      setRecentProjects(list => list.filter(item => item !== path));
      setHiddenProjects(list => [...list, path]);
      const fallback = projectDirectories.find(item => item !== path) ?? "";
      if ((chat?.worktree?.origin ?? directory) === path) showHome(fallback);
      else if (visibleProject === path) setVisibleProject(fallback);
    } catch (error) { showError(error); }
  }

  function quickCommand(name: string) {
    if (name === "new") {
      void startChat(chat?.worktree?.origin ?? directory);
    } else if (name === "plan") setAccess("read");
    else if (name === "model") setModelMenu(value => value + 1);
    else if (name === "export") {
      if (chat) void exportChats(chat.id);
      else showError("Сначала откройте чат.");
    } else return false;
    setDraft("");
    return true;
  }

  function submit(text = draft, readyFiles = files, mode = access, replayMessageId: string | null | undefined = view.replayId) {
    if ((!text.trim() && !readyFiles.length && !replayMessageId) || !directory || loadingChat || historyOnly) return;
    const message = text.trim();
    const command = slashCommand(message);
    if (command && quickCommand(command.name)) return;
    if (busy) return;
    if (command?.name === "compact") {
      if (compactContext(mode)) setDraft("");
      return;
    }
    if (!modelId) return;
    if (!secretBypass.current && findSecrets(message).length) { setSecretWarning(true); return; }
    secretBypass.current = false;
    setSecretWarning(false);
    if (!vision && readyFiles.some(file => file.image)) {
      showError("Выбранная модель не принимает изображения.");
      return;
    }
    const skill = command && tools?.skills.find(item => command.name === "skill." + item.name);
    const custom = command && tools?.commands.find(item => item.name === command.name);
    const turn: PendingTurn = {
      modelId, files: readyFiles,
      text: skill ? command?.args.trim() || "Примени навык «" + skill.name + "» к текущей задаче." : message,
      options: { access: mode, replayMessageId: replayMessageId ?? undefined, variant: variant || undefined,
        command: command && custom ? { name: command.name, args: command.args } : undefined,
        skill: skill ? skill.id : undefined }
    };
    setDraft("");
    setFiles([]);
    editView({ replayId: undefined });
    void runTurn(turn);
  }

  function compactContext(mode = access) {
    if (!chat) { showError("Сначала откройте чат."); return false; }
    if (!modelId || !directory || loadingChat || busy || historyOnly) return false;
    void runTurn({ modelId, files: [], text: "/compact", options: { compact: true, access: mode, variant: variant || undefined } });
    return true;
  }

  function selectAccess(next: AccessMode, confirmed = false) {
    if (!confirmed) { setAccess(next); return; }
    void api.preferences({ fullAccessConfirmed: true }).then(saved => {
      setPrefs(value => value ? { ...value, fullAccessConfirmed: saved.fullAccessConfirmed } : saved);
      setAccess(next);
    }).catch(showError);
  }

  function cycleAccess() {
    const next = accessModes[(accessModes.indexOf(access) + 1) % accessModes.length];
    if (next === "full" && !prefs?.fullAccessConfirmed) {
      setAccess(accessModes[0]);
      setAccessMenu(value => value + 1);
    } else setAccess(next);
  }

  async function changeChat(session: Conversation, action: ChatAction) {
    try {
      const next = await api.chatAction(session.id, action);
      setSessions(list => next ? [next, ...list.filter(item => item.id !== next.id)] : list.filter(item => item.id !== session.id));
      if (action.type === "fork" && next) await openChat(next);
      else if (activeChat.current === session.id) {
        if (!next || next.archived) showHome(session.worktree?.origin ?? session.directory);
        else setChat(next);
      }
    } catch (error) { showError(error); }
  }

  async function restoreHistory(load: (id: string) => ReturnType<DesktopApi["history"]>, draft?: Extract<ChatPart, { kind: "user" | "text" }>) {
    if (!chat || busy || loadingChat || historyOnly) return;
    const id = chat.id;
    updateView(id, () => ({ loading: true }));
    try {
      const history = await load(id);
      updateView(id, () => ({ ...applyHistory(history), planReady: false, ...(draft && {
        draft: draft.text, replayId: draft.files?.length ? draft.id : undefined
      }) }));
      if (draft && activeChat.current === id) requestAnimationFrame(() => draftInput.current?.focus());
    } catch (error) { showError(error); }
    finally { updateView(id, () => ({ loading: false })); }
  }

  function revertMessage(message?: string) {
    if (!busy && (!message || window.confirm("Откатить чат и вернуть файлы к состоянию перед этим сообщением?"))) {
      void restoreHistory(id => api.revert(id, message));
    }
  }

  function editMessage(part: Extract<ChatPart, { kind: "user" | "text" }>) {
    if (!busy && window.confirm("Вернуть историю и файлы к этому сообщению, чтобы отредактировать его?")) {
      void restoreHistory(id => api.revert(id, part.id), part);
    }
  }

  function revertFile(file: string) {
    if (!busy && window.confirm("Отменить изменения файла «" + file + "»?")) void restoreHistory(id => api.revertFile(id, file));
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      const shortcut = panelShortcut(event, macShortcuts);
      if (shortcut && directory && !settings && !subscriptions && !historyOnly) {
        event.preventDefault();
        if (shortcut === "browser") {
          if (panel && isBrowserTab(panelState.active)) hidePanel();
          else selectPanel(currentBrowserTab() ?? "browser");
        } else if (panel && panelState.active === shortcut) hidePanel();
        else selectPanel(shortcut);
        return;
      }
      if (event.key === "Escape" && panel && !settings && !subscriptions && innerWidth < 1000) {
        event.preventDefault();
        hidePanel();
        return;
      }
      if (event.key === "Escape" && busy) {
        const time = Date.now();
        if (time - lastEscape.current < 900) { stop(); lastEscape.current = 0; }
        else lastEscape.current = time;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.code;
      if (!["KeyN", "KeyK", "KeyB", "KeyJ", "Comma"].includes(key)) return;
      event.preventDefault();
      if (key === "KeyN") void startChat();
      if (key === "KeyK") searchInput.current?.focus();
      if (key === "KeyB" && !historyOnly) { if (panel) hidePanel(); else selectPanel(panelState.active ?? "changes"); }
      if (key === "KeyJ" && !historyOnly) { setSettings(false); setSubscriptions(false); selectPanel("terminal"); }
      if (key === "Comma") { setSettingsSection(0); setSettings(value => subscriptions || !value); setSubscriptions(false); }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });

  function updatePrefs(patch: Partial<Preferences>) {
    const revision = ++preferenceRevision.current;
    setPrefs(current => current && { ...current, ...patch });
    void api.preferences(patch).then(saved => {
      if (revision === preferenceRevision.current) setPrefs(saved);
    }).catch(error => {
      showError(error);
      void api.initial().then(info => {
        if (revision === preferenceRevision.current) setPrefs(info.preferences);
      }).catch(() => {});
    });
  }

  async function disconnect(id: ConnectionId) {
    try {
      setCatalog(await api.disconnect(id));
      if (id === "groq-api") setPrefs(current => current && { ...current, voiceGroq: false });
      setRouteProvider(undefined);
    } catch (error) { showError(error); }
  }

  function connectFromNotice() {
    if (!notice?.connect || !catalog) return;
    const { modelId, providerId } = notice.connect;
    const model = catalog.catalog.models.find(model => model.id === modelId);
    const provider = catalog.catalog.providers.find(provider => provider.id === providerId);
    if (model && provider) {
      if (catalog.connected.includes(provider.id)) {
        setModel(model.id);
        setRouteProvider(undefined);
      }
      else setConnection(catalogConnection(provider, model));
      setNotice(undefined);
    }
  }

  function openPreview(ref: FileReference) {
    setPreview(ref);
    selectPanel("preview");
  }

  function savePanels(next: PanelState) {
    setProjectPanels(value => ({ ...value, [directory]: next }));
    localStorage.setItem("vsemkod-panels:" + directory, JSON.stringify(next));
  }

  function hidePanel() {
    setPanel(false);
    setPanelMenu(undefined);
  }

  function selectPanel(tab: PanelTab) {
    const tabs = panelState.tabs.includes(tab) ? panelState.tabs : [...panelState.tabs, tab];
    savePanels({ tabs, active: tab });
    setPanel(true);
    setPanelMenu(undefined);
    setSummary(false);
  }

  function closeTab(tab: PanelTab) {
    const tabs = panelState.tabs.filter(value => value !== tab);
    const active = panelState.active === tab ? tabs[Math.max(0, panelState.tabs.indexOf(tab) - 1)] ?? tabs.at(-1) : panelState.active;
    savePanels({ tabs, active });
    if (!tabs.length) hidePanel();
    if (isBrowserTab(tab)) {
      // Закрытая вкладка забывает свою страницу: при следующем открытии браузер начнётся с чистого листа.
      localStorage.removeItem(browserStorageKey(directory, tab));
      setBrowserRequests(value => {
        const { [tab]: _closed, ...rest } = value[directory] ?? {};
        return { ...value, [directory]: rest };
      });
    }
  }

  /** Вкладка браузера, в которой открывать ссылки: текущая, иначе последняя открытая. */
  function currentBrowserTab() {
    return isBrowserTab(panelState.active) ? panelState.active : panelState.tabs.filter(isBrowserTab).at(-1);
  }

  function requestBrowser(tab: BrowserTab, url: string) {
    setBrowserRequests(value => ({ ...value, [directory]: { ...value[directory], [tab]: { url } } }));
    selectPanel(tab);
  }

  function openBrowser(url: string) {
    requestBrowser(currentBrowserTab() ?? "browser", url);
  }

  /** Меню «+»: если браузер уже открыт, пункт «Браузер» открывает ещё одну вкладку. */
  function pickPanel(tab: PanelTab) {
    if (tab === "browser" && panelState.tabs.some(isBrowserTab)) selectPanel(newBrowserTab());
    else selectPanel(tab);
  }

  function insertDraft(text: string) {
    setDraft((draft.trim() ? draft.trimEnd() + "\n\n" : "") + text);
    requestAnimationFrame(() => draftInput.current?.focus());
  }

  const sideContext = !historyOnly && panelState.tabs.includes("side") ? JSON.stringify([directory, chat?.id]) : undefined;
  const [activeSide, setActiveSide] = useState<{ context: string; id: string }>();
  useEffect(() => {
    if (!sideContext) { setActiveSide(undefined); return; }
    const entry = { context: sideContext, id: crypto.randomUUID() };
    setActiveSide(entry);
    return () => {
      void api.closeSide?.(entry.id).catch(() => {});
    };
  }, [sideContext]);

  const anyRunning = Object.values(running).some(isRunning);
  useEffect(() => {
    if (applyAfterReply && updateReady && !anyRunning) { setApplyAfterReply(false); void api.applyUpdate().catch(showError); }
  }, [applyAfterReply, updateReady, anyRunning, showError]);
  const panelShown = Boolean(directory && panel && panelState.active && !settings && !subscriptions && !historyOnly);
  const panelSize = panelWidth ?? prefs?.panelWidth ?? 360;
  useEffect(() => {
    const style = document.documentElement.style;
    const element = document.querySelector<HTMLElement>(".workspace-panel");
    if (!element || !panelShown) { style.setProperty("--panel-offset", "0px"); return; }
    const measure = () => style.setProperty("--panel-offset", element.getBoundingClientRect().width + "px");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [panelShown, directory]);
  const capacity = usage?.context ?? contextWindow;
  const used = usage ? usage.input + usage.output + usage.reasoning + usage.cache.read + usage.cache.write : 0;
  const contextPercent = capacity ? Math.min(100, Math.round(used / capacity * 100)) : 0;
  const panelChoices = <PanelMenu select={pickPanel} changes={changes} running={runningTasks} browserOpen={panelState.tabs.some(isBrowserTab)} />;
  useEffect(() => {
    const text = pendingPrompt.current;
    if (!text || !chat || directory !== chat.directory || loadingChat) return;
    pendingPrompt.current = undefined;
    submit(text, [], access, null);
  }, [chat?.id, directory, loadingChat]);
  const copyBusy = sessions.some(item => item.directory === copyPath && isRunning(running[item.id])) ||
    tasks.some(task => task.directory === copyPath && task.ended === undefined);

  async function removeCopy(target: Conversation) {
    if (!target.worktree || !api.worktreeRemove || !window.confirm(
      "Удалить копию и ветку " + target.worktree.branch + "? Невлитые изменения пропадут."
    )) return;
    setCopyOperation(target.directory);
    try {
      await api.worktreeRemove(target.directory);
      if (currentDirectory.current === target.directory) setCopyInfo({ path: target.directory, value: null });
      notify({ text: "Копия удалена" });
    } catch (error) { showError(error); }
    finally { setCopyOperation(path => path === target.directory ? undefined : path); }
  }

  async function mergeCopy(target: Conversation) {
    if (!api.worktreeMerge || !currentCopy?.changed || copyBusy || copyOperation === target.directory) return;
    setCopyOperation(target.directory);
    try {
      const result = await api.worktreeMerge(target.directory, target.title) as
        Awaited<ReturnType<NonNullable<DesktopApi["worktreeMerge"]>>> & { baseBranch?: string };
      if (result.merged) {
        notify({ text: "Влито в основную папку", action: { label: "Удалить копию", run: () => void removeCopy(target) } });
      } else {
        const base = result.baseBranch ?? currentCopy.base;
        const text = "Влей в эту ветку текущую основную ветку (git merge " + base + "), разреши конфликты в файлах: " +
          result.conflicts.join(", ") + " и проверь, что всё работает";
        notify({ text: result.message, tone: "error", action: modelId ? { label: "Попросить агента разобраться", run: () => {
          void openChat(target).then(() => runTurn({ text, files: [], modelId,
            options: { access, variant: variant || undefined } }, target));
        } } : undefined });
      }
    } catch (error) { showError(error); }
    finally {
      refreshCopy(revision => revision + 1);
      setCopyOperation(path => path === target.directory ? undefined : path);
    }
  }

  const worktreeMenu = chat?.worktree && currentCopy && <WorktreeMenu key={chat.id} branch={chat.worktree.branch}
    changed={currentCopy.changed} disabled={busy || copyBusy || copyOperation === directory}
    onOpen={() => { setPanelMenu(undefined); setSummary(false); setPublishOpen(false); refreshCopy(revision => revision + 1); }}
    merge={() => void mergeCopy(chat)} openFolder={() => void api.projectOpen?.(directory).catch(showError)}
    remove={() => void removeCopy(chat)} />;
  const headerTools = historyOnly ? null : <HeaderTools leading={worktreeMenu} summary={summary} panelMenu={panelMenu === "header"}
    showSummary={() => { setPanelMenu(undefined); setPublishOpen(false); setSummary(value => !value); }}
    showPanels={() => { setSummary(false); setPublishOpen(false); setPanelMenu(value => value === "header" ? undefined : "header"); }}>
    {directory && <PublishMenu open={publishOpen} close={() => setPublishOpen(false)} publish={publish} disabled={!!loadingChat}
      toggle={() => { setSummary(false); setPanelMenu(undefined); setPublishOpen(value => !value); }} />}
    {panelMenu === "header" && panelChoices}
    {summary && <Summary key={directory} directory={directory} percent={contextPercent} changes={changes} running={runningTasks}
      openContext={() => { setSummary(false); setContextSignal(value => value + 1); }}
      openSettings={() => { setSummary(false); setSettingsSection(3); setSettings(true); }}
      openPreview={openPreview} openTasks={() => selectPanel("tasks")} onError={showError} />}
  </HeaderTools>;
  const typical = modelId && currentProviderId ? modelSpeed(modelId, ownModel?.providerId ?? selected?.available[0]?.provider.id ?? currentProviderId, catalog?.speeds, catalog?.benchmarks) : undefined;
  const demo = !!api.onDemoQuota;
  const issue = view.routeIssue;
  const issueModel = options.find(entry => entry.model.id === issue?.modelId);
  const otherSources = issueModel?.locked.map(source => source.provider) ?? [];
  const firstSource = otherSources[0];
  const providerName = (id: string) => catalog?.catalog.providers.find(provider => provider.id === id)?.name ?? id;
  const answeredModel = !busy && !failed && issue && view.routedModel !== issue.modelId ? options.find(entry => entry.model.id === view.routedModel)?.model : undefined;
  const nextModel = candidates.find(candidate =>
    candidate.id !== issue?.modelId && available.some(entry => entry.model.id === candidate.id));
  const switchInfo = view.routeSwitch;
  const [routeVisible, setRouteVisible] = useState(false);
  useEffect(() => {
    if (!switchInfo) { setRouteVisible(false); return; }
    const remaining = 10_000 - (Date.now() - switchInfo.at);
    setRouteVisible(remaining > 0);
    const timer = setTimeout(() => setRouteVisible(false), remaining);
    return () => clearTimeout(timer);
  }, [switchInfo]);
  const composer = <>
    {issue && issueModel && (answeredModel || failed && firstSource) && <section role="status" className="route-card" data-info={!!answeredModel || undefined}>
      <p>{answeredModel ? "Ответила " + answeredModel.name + ", потому что " + providerName(issue.providerId) + " не отвечал." :
        providerName(issue.providerId) + " сейчас не отвечает. " + issueModel.model.name + " есть ещё у " +
        new Intl.ListFormat("ru").format(otherSources.map(source => source.name)) + " — подключите, и модель продолжит работать."}</p>
      {failed && firstSource && <div className="approval-actions">
        <button type="button" className="small-button" onClick={() => setConnection(catalogConnection(firstSource, issueModel.model))}>Подключить {firstSource.name}</button>
        {nextModel && <button type="button" className="composer-control" onClick={() => retryFailed(nextModel.id)}>Переключиться на {nextModel.name}</button>}
        <button type="button" className="composer-control" onClick={() => retryFailed()}>Повторить</button>
      </div>}
    </section>}
    {secretWarning && <div className="secret-warning" role="alert">
      <span>Похоже, в сообщении ключ или пароль. Бесплатные провайдеры могут хранить запросы.</span>
      <button type="button" className="small-button" onClick={() => { setSecretWarning(false); setDraft(maskSecrets(draft)); }}>Заменить на ***</button>
      <button type="button" className="composer-control" onClick={() => { secretBypass.current = true; setSecretWarning(false); submit(); }}>Отправить как есть</button>
    </div>}
    <Composer key={chat?.id ?? directory} preferences={prefs} updatePreferences={updatePrefs} active={!!chat} input={draftInput} draft={draft} change={setDraft} directory={directory} busy={busy}
      separateCopy={separateCopy} toggleSeparateCopy={toggleSeparateCopy}
      projects={projectDirectories} switchProject={path => {
        if (busy || path === directory) return;
        if (!chat && api.worktreeCreate) {
          setDirectory(path);
          setVisibleProject(path);
          setFiles([]);
        } else void startChat(path);
      }}
      canSend={!!modelId && !!directory && !loadingChat} attachments={files} remove={id => setFiles(items => items.filter(file => file.id !== id))}
      add={value => void captureFiles(value)} pick={() => void chooseFiles()} choose={() => void chooseDirectory(false, true)}
      access={access} accessMenu={accessMenu} selectAccess={selectAccess} cycle={cycleAccess} submit={submit} stop={stop} selectCommand={quickCommand} tools={tools} vision={vision} onError={showError}
      modelControls={<ModelPicker selected={modelId} catalog={catalog?.catalog} options={options} personal={personal} zen={zen} auto={prefs?.auto ?? true} latencies={catalog?.latencies} speeds={catalog?.speeds} benchmarks={catalog?.benchmarks}
          routed={chat ? view.routedModel : undefined}
          variant={variant} variants={variants} onVariant={setVariant}
          openSignal={modelMenu} onSelect={id => {
            try { localStorage.setItem("vsemkod.lastModel", id); } catch { /* ignore */ }
            editView({ model: id, variant: "", provider: undefined });
          }}
          vsemkodWallet={vsemkodWallet} vsemkodLoggingIn={vsemkodLoggingIn}
          onVsemkodLogin={api.vsemkodLogin ? () => void startVsemkodLogin() : undefined}
          onAuto={auto => updatePrefs({ auto })} onConnect={setConnection} onSubscriptions={() => setSubscriptions(true)} />} />
    <ComposerStatus key={"stats:" + (chat?.id ?? directory)} state={catalog} providerId={currentProviderId} usage={usage}
      modelId={ownModel ? undefined : selected?.model.id} priority={prefs && {
        pins: prefs.modelSources ?? {}, order: prefs.sourceOrder ?? [],
        pin: (model, provider) => {
          const pins = { ...prefs.modelSources };
          if (provider) pins[model] = provider; else delete pins[model];
          updatePrefs({ modelSources: pins });
        }
      }}
      contextSignal={contextSignal} routeSwitch={routeVisible && switchInfo ? providerName(switchInfo.from) + " → " + providerName(switchInfo.to) : undefined}
      onWizard={api.clipboardKey && (() => setWizard(true))} capacity={capacity} speed={view.liveSpeed ?? view.speed} typical={!demo ? typical : undefined} cache={view.cache} stats={routerStats} demo={demo} demoRemaining={demoRemaining}
      onCompact={chat && !demo && !loadingChat && !busy ? () => compactContext() : undefined} onConnect={setConnection} onDisconnect={disconnect}
      onOpen={url => void api.openExternal(url).catch(showError)} onSettings={() => { setSettingsSection(1); setSettings(true); }} />
  </>;

  return <>
    <div className="app">
      <div className="ambient-backdrop" aria-hidden="true"><i /><i /></div>
      <header className="titlebar" onDoubleClick={() => void api.windowAction("maximize")}>
        <span className="window-name"><img src={logo} width="14" height="14" alt="" />vsemkod</span>
        <WindowControls />
      </header>
      <aside className="sidebar" aria-label="Чаты и настройки">
        <button type="button" className="wordmark" onClick={() => showHome(visibleProject || directory)}>
          <img src={logo} width="18" height="18" alt="" /><span>vsem<span className="wordmark-suffix">kod</span></span>
        </button>
        <button className="sidebar-row sidebar-row--new" type="button" onClick={() => void startChat()}><Icon name="newChat" />Новый чат</button>
        <label className="sidebar-row search">
          <Icon name="search" /><input ref={searchInput} type="search" value={query} aria-label="Поиск чатов" placeholder="Поиск чатов" onChange={event => setQuery(event.target.value)} />
        </label>
        <ChatGroups sessions={sessions} projects={projectDirectories} selectedProject={visibleProject} query={query}
          active={!settings && !subscriptions ? chat?.id : undefined} running={running}
          tasks={tasks.flatMap(task => task.ended === undefined && task.sessionId ? [task.sessionId] : [])} expand={expandProject}
          addProject={() => void chooseDirectory()} selectProject={path => {
            setVisibleProject(path);
            if (!activeChat.current && !cached.current[homeId]?.loading) {
              setDirectory(path);
              setFiles([]);
            }
          }} start={path => void startChat(path)}
          openProject={api.projectOpen ? path => void api.projectOpen?.(path).catch(showError) : undefined}
          removeProject={api.projectRemove ? path => void removeProject(path) : undefined}
          reorderProjects={api.projectReorder ? order => {
            setRecentProjects(order);
            void api.projectReorder!(order).then(setRecentProjects).catch(showError);
          } : undefined}
          open={session => void openChat(session)} perform={changeChat} />
        <div className="sidebar-end">
          <UpdateRow ready={updateReady} downloading={updateProgress} busy={anyRunning}
            apply={() => void api.applyUpdate().catch(showError)} applyAfterReply={() => setApplyAfterReply(true)} />
          {api.cage && (() => {
            const running = Boolean(cageStatus?.running);
            const failed = running && cageStatus?.lastCheck?.ok === false;
            const check = cageStatus?.lastCheck;
            const cls = "sidebar-cage" + (failed ? " sidebar-cage--blocked" : running ? " sidebar-cage--safe" : "");
            const title = failed ? "Клетка: Обрыв · блок" : running ? "Клетка: Защищено" : "Клетка: Выкл";
            const sub = failed
              ? "Трафик заблокирован · утечки IP нет"
              : running
                ? (check?.ok && check.ip ? `${check.country ?? "OK"} · ${check.ip} · Kill Switch` : "Kill Switch активен · без утечек")
                : "Claude / Antigravity / GPT без VPN";
            return <button type="button" className={cls}
              title="Настройка изолированной Клетки и статического ISP-прокси"
              onClick={() => { setSettingsSection(12); setSettings(true); setSubscriptions(false); }}>
              <span className="sidebar-cage-dot" aria-hidden="true" />
              <span className="sidebar-vsemkod-copy">
                <strong>{title}</strong>
                <span>{sub}</span>
              </span>
            </button>;
          })()}
          {api.vsemkodLogin && (vsemkodConnected ? <button type="button" className="sidebar-vsemkod sidebar-vsemkod--connected"
            title="Открыть @vsemkod_bot: баланс токенов, пополнение и API-ключ"
            onClick={() => void api.openExternal("https://t.me/vsemkod_bot?start=bonus").catch(showError)}>
            <Icon name="telegram" />
            <span className="sidebar-vsemkod-copy">
              <strong>Токены vsemkod</strong>
              <span>{vsemkodWallet ? (vsemkodWallet.channelOk || vsemkodWallet.paidTokens > 0 ? new Intl.NumberFormat("ru-RU").format(vsemkodWallet.totalTokens) + " ток. · Работает" : "На паузе · подпишись на @leonovlabs") : "Работает · баланс в боте"}</span>
            </span>
          </button> : vsemkodLoggingIn ? <button type="button" className="sidebar-vsemkod sidebar-vsemkod--waiting"
            onClick={() => void api.vsemkodCancelLogin?.()}>
            <span className="action-spinner" aria-hidden="true" />
            <span className="sidebar-vsemkod-copy">
              <strong>Ждём Telegram…</strong>
              <span>Нажмите Start в боте · Отмена</span>
            </span>
          </button> : <button type="button" className="sidebar-vsemkod"
            onClick={() => void startVsemkodLogin()}>
            <Icon name="telegram" />
            <span className="sidebar-vsemkod-copy">
              <strong>1 млн DeepSeek</strong>
              <span>Войти через Telegram в 1 клик</span>
            </span>
          </button>)}
          <SidebarLimits limits={subLimits} wallet={vsemkodWallet} subscriptions={catalog?.subscriptions} refreshing={refreshingLimits} onRefresh={refreshAllLimits} onOpenExternal={url => void api.openExternal(url).catch(showError)} />
          <button type="button" className="sidebar-row community-row" title="Telegram-канал сообщества: раздачи моделей, промпты и помощь"
            onClick={() => void api.openExternal(COMMUNITY_URL).catch(showError)}><Icon name="telegram" />Сообщество вайб‑кодеров</button>
          <button type="button" className="sidebar-row" aria-current={settings || subscriptions ? "page" : undefined}
            onClick={() => { setSettingsSection(0); setSettings(subscriptions || !settings); setSubscriptions(false); }}><Icon name="settings" />Настройки</button>
          <p className="catalog-note">{catalogAge(catalog?.catalog.generatedAt)}</p>
        </div>
      </aside>
      <div className="workspace-layout">
        {subscriptions ? <ConnectionsPage state={catalog} close={() => setSubscriptions(false)} connect={setConnection} openWizard={api.clipboardKey && (() => setWizard(true))} onCatalog={setCatalog} onError={showError}
            onVsemkodLogin={api.vsemkodLogin ? () => void startVsemkodLogin() : undefined} vsemkodLoggingIn={vsemkodLoggingIn} />
          : settings ? <Settings state={catalog} prefs={prefs} version={initial?.version} directory={directory} projects={projectDirectories} choose={() => void chooseDirectory(true)} initialSection={settingsSection} mods={mods} updateMods={setMods} createMod={createMod}
            vsemkodConnected={vsemkodConnected} vsemkodLoggingIn={vsemkodLoggingIn}
            onVsemkodLogin={api.vsemkodLogin ? () => void startVsemkodLogin() : undefined}
            onCageChange={setCageStatus}
            update={updatePrefs} subscriptionsPage={() => setSubscriptions(true)} connect={setConnection} disconnect={disconnect}
            checkUpdates={() => void checkUpdates()} checkingUpdates={checkingUpdates}
            restartUpdate={updateReady?.action === "restart" ? () => void api.applyUpdate().catch(showError) : undefined}
            updateStatus={updateProgress ? "Загружаем версию " + updateProgress.version + (updateProgress.percent ? " · " + Math.floor(updateProgress.percent) + "%" : "…")
              : updateReady?.action === "restart" ? "Готова версия " + updateReady.version + (prefs?.autoUpdate === false ? "" : " — установится сама, когда вы закроете окно")
              : updateReady ? "Доступна версия " + updateReady.version : updateStatus}
            testNotification={api.testNotification && (() => void api.testNotification?.().catch(showError))}
            openWizard={api.clipboardKey && (() => setWizard(true))}
            open={url => void api.openExternal(url).catch(showError)} onError={showError} onNotice={text => notify({ text })}
            onCatalog={setCatalog} exportAll={() => void exportChats()} />
          : chat ? <Chat key={chat.id} hook={view.hook} title={chat.title} parts={parts} permissions={permissions} questions={questions} headerTools={headerTools} openBrowser={openBrowser} insertDraft={insertDraft}
            busy={busy || !!loadingChat || historyOnly} status={status} progress={progress} failure={failed && !(issueModel && firstSource) ? failed.message : undefined}
             directory={directory} preview={openPreview} onError={showError}
            retryFailed={() => retryFailed()} chooseModel={() => setModelMenu(value => value + 1)}
            answer={(id, decision) => api.answer(chat.id, id, decision)} answerQuestion={(id, value) => api.answerQuestion(chat.id, id, value)}
            copy={text => void api.copyText(text).then(() => notify({ text: "Скопировано" })).catch(showError)}
            edit={part => void editMessage(part)} revert={message => void revertMessage(message)} retry={part => submit(part.text, [], access, part.files?.length ? part.id : null)}
            reverted={!!reverted} executePlan={planReady && !historyOnly ? () => {
              const mode = prefs?.defaultAccess === "edit" ? "edit" : "ask";
              setAccess(mode);
              submit("Выполни план", [], mode, null);
            } : undefined}>
            {historyOnly ? currentCopy === null && <p className="subtle worktree-history" role="status">
              Папка копии недоступна. Чат открыт только для чтения.
            </p> : composer}
          </Chat> : <main className="workspace workspace--home">
            <div className="home-panel-toggle">{headerTools}</div>
            <div className="home">
              <HomeStart directory={directory} projects={projectDirectories} sessions={sessions} modsFolder={mods?.folder}
                selectProject={path => {
                  setVisibleProject(path);
                  if (!activeChat.current && !cached.current[homeId]?.loading) { setDirectory(path); setFiles([]); }
                }}
                chooseProject={() => void chooseDirectory()} open={session => void openChat(session)}
                example={text => { setDraft(text); draftInput.current?.focus(); }}
                startTemplate={startFromTemplate} defaultFolder={prefs?.directory} />
              <div className="home-compose">{composer}</div>
            </div>
          </main>}
        {directory && !historyOnly && <WorkspacePanel key={directory} directory={directory} tab={panelState.active} tabs={panelState.tabs} setTab={selectPanel} closeTab={closeTab} preview={preview}
          menuOpen={panelMenu === "tabs"} toggleMenu={() => { setSummary(false); setPanelMenu(value => value === "tabs" ? undefined : "tabs"); }} menu={panelChoices}
          tasks={projectTasks} openBrowser={openBrowser} openBrowserTab={url => requestBrowser(newBrowserTab(), url)} browserRequests={browserRequests[directory] ?? {}} sessionId={chat?.id}
          side={activeSide?.context === sideContext && activeSide && <SideChat key={activeSide.id} id={activeSide.id} directory={directory}
            parent={chat?.id} model={modelId} variant={variant} insert={insertDraft} />} openPreview={openPreview} visible={panelShown}
          width={panelSize} resize={(width, final) => {
            const next = Math.max(260, Math.min(700, window.innerWidth < 1000 ? window.innerWidth : window.innerWidth - 490, Math.round(width)));
            if (final) { updatePrefs({ panelWidth: next }); setPanelWidth(undefined); }
            else setPanelWidth(next);
          }} close={hidePanel} parts={parts} changes={changes} revert={file => void revertFile(file)} busy={busy || !!loadingChat}
          theme={theme} onError={showError}
          insertDraft={insertDraft}
          notify={text => notify({ text })} notifyDownload={notifyDownload} />}
      </div>
    </div>
    {wizard && catalog && <ConnectWizard state={catalog} first={firstWizard} connect={setConnection}
      vsemkodConnected={vsemkodConnected} vsemkodLoggingIn={vsemkodLoggingIn}
      onVsemkodLogin={api.vsemkodLogin ? () => void startVsemkodLogin() : undefined}
      run={queue => { setConnectQueue({ items: queue, index: 0, connected: 0 }); setConnection(queue[0]); }}
      close={() => { setWizard(false); setFirstWizard(false); }} />}
    {connection && <ConnectDialog guided={wizard} key={connection.id + "/" + (connection.model?.id ?? "")} connection={connection}
      onVsemkodLogin={api.vsemkodLogin ? () => void startVsemkodLogin() : undefined} vsemkodLoggingIn={vsemkodLoggingIn}
      step={connectQueue && { index: connectQueue.index, total: connectQueue.items.length }}
      skip={connectQueue && (() => nextInQueue(0))}
      clipboard={prefs?.clipboard ?? false} close={() => { setConnection(undefined); setConnectQueue(undefined); }} connected={state => {
        setCatalog(state);
        if (connection.model) setModel(connection.model.id);
        setRouteProvider(undefined);
        if (connectQueue) { nextInQueue(1); return; }
        setConnection(undefined);
        notify({ text: "Подключено: " + connection.name });
      }} />}
    {notice && <div className={"toast" + (notice.open ? " toast--background" : "") + (notice.tone === "error" ? " toast--error" : "")}
      role={notice.tone === "error" ? "alert" : "status"}><span className="status-dot" />
      <span>{notice.text}</span>
      {notice.action && <button type="button" className="connect-label worktree-toast-action" onClick={() => {
        setNotice(undefined);
        notice.action?.run();
      }}>{notice.action.label}</button>}
      {notice.connect && <button type="button" className="connect-label" onClick={connectFromNotice}>Подключить</button>}
      {notice.download && <button type="button" className="connect-label" onClick={() => {
        if (notice.download) void api.browser?.reveal(notice.download).catch(showError);
      }}>Показать</button>}
      {notice.open && <button type="button" className="connect-label" onClick={() => {
        const target = sessions.find(item => item.id === notice.open);
        setNotice(undefined);
        if (target) void openChat(target);
      }}>Открыть</button>}
      <button className="composer-control attach" type="button" aria-label="Закрыть уведомление" onClick={() => setNotice(undefined)}><Icon name="close" /></button>
    </div>}
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);
