import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { activeOffers, rankedModels, topFreeModels, uncensoredModel, visibleFreeModel } from "../shared/catalog";
import { compareByBenchmark, type Benchmarks } from "../shared/benchmarks";
import type { CatalogState, ModelLatency, ModelSpeed, VsemkodWalletStatus } from "../shared/api";
import type { Model, Provider } from "../shared/catalog-schema";
import { isUncensored, modelSlug, newestFirst, personalKind, topModels } from "../shared/model-tags";
import type { PersonalKind, PersonalModel } from "../shared/providers";
import { modelDisplayName } from "../shared/usage";
import { catalogConnection, type Connection } from "./connections";
import { Icon } from "./icons";

const levels: Record<string, [string, string]> = {
  "": ["По умолчанию", "по умолчанию"], minimal: ["Минимум", "минимум"], low: ["Низкий", "низко"],
  medium: ["Средний", "средне"], high: ["Высокий", "высоко"], xhigh: ["Очень высокий", "очень высоко"], max: ["Максимум", "максимум"]
};
const byName = new Intl.Collator("ru", { sensitivity: "base" });
const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const intFmt = new Intl.NumberFormat("ru-RU");
const plural = new Intl.PluralRules("ru");
const sourceWord = (count: number) => ({ one: "источник", few: "источника" } as Record<string, string>)[plural.select(count)] ?? "источников";

const pinnedStorage = "vsemkod.pinnedModels";
const kindLabels: Record<PersonalKind, string> = {
  subscription: "подписка", plan: "кодинг-план", api: "ключ API", custom: "свой сервер", zen: "бесплатно"
};
const kindOrder: PersonalKind[] = ["plan", "subscription", "api", "custom"];
const shortList = 5;

function readPinned(): string[] {
  try {
    const raw = localStorage.getItem(pinnedStorage);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}

function savePinned(ids: string[]) {
  try { localStorage.setItem(pinnedStorage, JSON.stringify(ids)); } catch { /* ignore */ }
}

export function modelOptions(state: CatalogState) {
  const top = new Set(topFreeModels(state.catalog).map(model => model.id));
  return rankedModels(state.catalog).filter(model =>
    visibleFreeModel(state.catalog, model) && (top.has(model.id) || uncensoredModel(state.catalog, model))).flatMap(model => {
    const offers = activeOffers(state.catalog, model.id).filter(({ offer }) => offer.supportsTools);
    const available = offers.filter(({ provider }) => state.connected.includes(provider.id));
    const locked = offers.filter(({ provider }) => !state.connected.includes(provider.id));
    return available.length || locked.length || model.tier === "new" ? [{ model, available, locked }] : [];
  });
}

export function modelSpeed(modelId: string, providerId: string, speeds?: ModelSpeed[], benchmarks?: Benchmarks) {
  const measured = speeds?.find(item => item.modelId === modelId && item.providerId === providerId)?.tokensPerSecond;
  const value = measured ?? benchmarks?.models[modelId]?.speed;
  return value === undefined ? undefined : { value, estimated: measured === undefined };
}

export function AutoSwitch({ auto, onAuto }: { auto: boolean; onAuto: (auto: boolean) => void }) {
  return <label className="auto-model">
    <span className="model-copy"><span className="model-name">Автопереключение</span>
      <span className="model-description">При сбое бесплатной модели ответит другая</span></span>
    <input className="switch" type="checkbox" role="switch" aria-label="Автовыбор модели" checked={auto}
      onChange={event => onAuto(event.currentTarget.checked)} />
  </label>;
}

type Entry = {
  id: string; name: string; vendor: string; rank: number; model?: Model;
  providers: { id: string; name: string }[]; connect?: Provider; upstreamId?: string;
  sources?: { connected: Provider[]; locked: Provider[] };
  uncensored: boolean; kind: PersonalKind | "free"; context?: number; released?: number;
};

export function ModelPicker({ selected, catalog, options, personal, zen, auto, latencies, speeds, benchmarks, openSignal, routed,
  variant, variants, onVariant, onSelect, onAuto, onConnect, onSubscriptions, vsemkodWallet, vsemkodLoggingIn, onVsemkodLogin }: {
  selected?: string; catalog?: CatalogState["catalog"]; options: ReturnType<typeof modelOptions>;
  personal: PersonalModel[]; zen: PersonalModel[]; auto: boolean; latencies?: ModelLatency[]; speeds?: ModelSpeed[];
  benchmarks?: Benchmarks; openSignal: number; variant: string; variants: string[];
  routed?: string;
  vsemkodWallet?: VsemkodWalletStatus | null;
  vsemkodLoggingIn?: boolean;
  onVsemkodLogin?: () => void;
  onVariant: (id: string) => void; onSelect: (id: string) => void; onAuto: (auto: boolean) => void;
  onConnect: (connection: Connection) => void; onSubscriptions: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const seenSignal = useRef(openSignal);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [reasoning, setReasoning] = useState(false);
  const [showUncensored, setShowUncensored] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [pinned, setPinned] = useState<string[]>(readPinned);
  const [height, setHeight] = useState(600);

  function close(focus = true) {
    setOpen(false);
    setQuery("");
    setReasoning(false);
    if (focus) trigger.current?.focus();
  }

  function togglePin(id: string) {
    setPinned(current => {
      const next = current.includes(id) ? current.filter(item => item !== id) : [id, ...current].slice(0, 8);
      savePinned(next);
      return next;
    });
  }

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => setHeight(Math.max(0, Math.min(600, (trigger.current?.getBoundingClientRect().top ?? 616) - 16)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [open]);

  useEffect(() => {
    if (open) (reasoning ? back.current : search.current)?.focus();
  }, [open, reasoning]);

  useEffect(() => {
    if (seenSignal.current !== openSignal) { seenSignal.current = openSignal; setOpen(value => !value); }
  }, [openSignal]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => { if (!wrapper.current?.contains(event.target as Node)) close(false); };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  const catalogProviders = catalog?.providers.map(provider => provider.id) ?? [];
  const free: Entry[] = options.filter(item => item.available.length || item.locked.length).map(({ model, available, locked }) => ({
    id: model.id, name: modelDisplayName(model.name), vendor: model.vendor, rank: model.rank, model,
    providers: (available.length ? available : locked).map(({ provider }) => provider),
    sources: { connected: available.map(({ provider }) => provider), locked: locked.map(({ provider }) => provider) },
    connect: available.length ? undefined : locked[0]?.provider,
    uncensored: catalog ? uncensoredModel(catalog, model) : isUncensored(model.name, model.id),
    kind: "free" as const
  }));
  const personalEntry = (model: PersonalModel): Entry => ({
    id: model.id, name: modelDisplayName(model.name), vendor: model.upstreamId?.split("/")[0] ?? model.providerName,
    rank: Number.MAX_SAFE_INTEGER, providers: [{ id: model.providerId, name: model.providerName }], upstreamId: model.upstreamId,
    uncensored: isUncensored(model.name, model.upstreamId, model.id), kind: personalKind(model, catalogProviders),
    context: model.context, released: model.released
  });
  const personalEntries = personal.map(personalEntry);
  const listed = personalEntries.filter(entry => entry.kind === "free" && entry.uncensored);
  const own = personalEntries.filter(entry => entry.kind !== "free" && entry.kind !== "zen");
  const zenEntries = [...zen.map(personalEntry), ...personalEntries.filter(entry => entry.kind === "zen")];
  const sort = (a: Entry, b: Entry) => compareByBenchmark(a, b, benchmarks) || byName.compare(a.name, b.name);
  const connected = [...free.filter(entry => !entry.connect), ...listed].sort(sort);
  const lockable = free.filter(entry => entry.connect).sort(sort);
  const regularConnected = connected.filter(entry => !entry.uncensored);
  const regularLockable = lockable.filter(entry => !entry.uncensored);
  const uncensoredConnected = [...connected, ...zenEntries, ...own].filter(entry => entry.uncensored).sort(sort);
  const all = [...own, ...connected, ...zenEntries, ...lockable];
  const selectable = [...own, ...connected, ...zenEntries];
  const hasVsemkodCloud = own.some(entry => entry.providers[0]?.id === "vsemkod-cloud");

  const selectedEntry = all.find(entry => entry.id === selected);
  const selectedName = selectedEntry?.name ?? (selected && catalog?.models.find(model => model.id === selected)?.name) ?? "Модель";
  const routedName = auto && routed && routed !== selected
    ? all.find(entry => entry.id === routed)?.name ?? catalog?.models.find(model => model.id === routed)?.name : undefined;
  const label = modelDisplayName(routedName ?? selectedName);

  const term = query.trim().toLocaleLowerCase("ru");
  const matches = (entry: Entry) => [entry.name, entry.id, entry.upstreamId, entry.vendor, ...entry.providers.map(provider => provider.name), ...entry.sources?.locked.map(provider => provider.name) ?? []]
    .some(value => value?.toLocaleLowerCase("ru").includes(term));

  type Section = { key: string; title?: string; kind?: string; rows: Entry[]; note?: string; total?: number; open?: boolean };
  let sections: Section[] = [];

  if (term) {
    sections = [
      { key: "own", title: "Мои и подписки", rows: [...own, ...zenEntries].filter(matches) },
      { key: "free", title: "Бесплатные", rows: regularConnected.filter(matches) },
      { key: "uncensored", title: "Без цензуры", rows: uncensoredConnected.filter(matches) },
      { key: "locked", title: "Доступно после подключения", rows: regularLockable.filter(matches) }
    ];
  } else {
    const pinnedEntries = pinned.map(id => selectable.find(entry => entry.id === id)).filter((entry): entry is Entry => !!entry);
    const pinnedIds = new Set(pinnedEntries.map(entry => entry.id));
    if (pinnedEntries.length) {
      sections.push({ key: "pinned", title: "Избранные", rows: pinnedEntries });
    }

    // Group connected subscriptions/plans/keys cleanly by provider (vsemkod Cloud first).
    const groups = new Map<string, Section & { personal: PersonalKind }>();
    for (const kind of kindOrder) for (const entry of own.filter(item => item.kind === kind && !item.uncensored && !pinnedIds.has(item.id))) {
      const provider = entry.providers[0];
      const key = kind + "/" + provider.id;
      const balanceLabel = provider.id === "vsemkod-cloud" && vsemkodWallet
        ? intFmt.format(vsemkodWallet.totalTokens) + " ток."
        : kindLabels[kind];
      if (!groups.has(key)) groups.set(key, { key, title: provider.name, kind: balanceLabel, personal: kind, rows: [] });
      groups.get(key)!.rows.push(entry);
    }
    const catalogIds = new Map<string, string>();
    const strong = new Set(catalog?.models.filter(model => model.tier === "top" || model.tier === "good").map(model => model.id));
    for (const model of catalog?.models ?? []) catalogIds.set(model.id.toLowerCase(), model.id);
    for (const offer of [...catalog?.offers ?? [], ...catalog?.candidates ?? []]) catalogIds.set(modelSlug(offer.providerModelId), offer.modelId);
    const score = (entry: Entry) => {
      const id = catalogIds.get(modelSlug(entry.upstreamId ?? entry.id));
      return id !== undefined && strong.has(id) ? benchmarks?.models[id]?.index : undefined;
    };
    for (const { personal: pKind, ...group } of groups.values()) {
      const newest = pKind === "subscription" || pKind === "plan";
      const ordered = newest ? newestFirst(group.rows) : group.rows.sort((a, b) => byName.compare(a.name, b.name));
      if (pKind === "custom" || ordered.length <= shortList + 1) {
        sections.push({ ...group, rows: ordered });
        continue;
      }
      const short = topModels(ordered, newest ? { newest, limit: shortList } : { score, limit: shortList });
      const current = ordered.find(entry => entry.id === selected);
      const isOpen = expanded.has(group.key);
      const rows = newest ? ordered.filter(entry => isOpen || short.includes(entry) || entry === current)
        : isOpen ? [...short, ...ordered.filter(entry => !short.includes(entry))]
        : current && !short.includes(current) ? [current, ...short] : short;
      sections.push({ ...group, rows, total: ordered.length, open: isOpen });
    }

    const freeRows = regularConnected.filter(entry => !pinnedIds.has(entry.id));
    if (freeRows.length) {
      const isOpen = expanded.has("free-all");
      const topFree = freeRows.filter(entry => entry.model?.tier === "top" || entry.model?.tier === "good");
      const shortFree = (topFree.length ? topFree : freeRows).slice(0, 6);
      const rows = isOpen || freeRows.length <= 6 ? freeRows : shortFree;
      sections.push({
        key: "free-all", title: "Бесплатные сейчас", rows,
        total: freeRows.length > 6 ? freeRows.length : undefined,
        open: isOpen
      });
    }

    if (zenEntries.length) {
      sections.push({ key: "zen", title: "OpenCode Zen", kind: "бесплатно", rows: zenEntries.filter(entry => !pinnedIds.has(entry.id)) });
    }
    if (showUncensored && uncensoredConnected.length) {
      sections.push({ key: "uncensored", title: "Без цензуры", rows: uncensoredConnected.filter(entry => !pinnedIds.has(entry.id)) });
    }
  }
  sections = sections.filter(section => section.rows.length);
  const first = sections[0]?.rows[0];

  function toggleGroup(key: string) {
    const isOpen = expanded.has(key);
    setExpanded(keys => {
      const next = new Set(keys);
      if (isOpen) next.delete(key); else next.add(key);
      return next;
    });
    if (isOpen) requestAnimationFrame(() => body.current?.querySelector(`[data-group="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" }));
  }

  function select(entry: Entry) {
    close();
    if (entry.connect) onConnect(catalogConnection(entry.connect, entry.model));
    else onSelect(entry.id);
  }

  function row(entry: Entry, sectionKey: string) {
    const provider = entry.providers[0];
    const result = benchmarks?.models[entry.id];
    const speed = modelSpeed(entry.id, provider.id, speeds, benchmarks);
    const latency = latencies?.find(item => item.modelId === entry.id && item.providerId === provider.id)?.averageMs;
    const ttft = latency === undefined ? result?.ttft : latency / 1000;
    const sources = entry.sources;
    const ownRow = entry.kind !== "free" && entry.kind !== "zen";
    const isPinned = pinned.includes(entry.id);
    const context = ownRow && entry.context ? "Контекст " + (entry.context >= 1000 ? Math.round(entry.context / 1000) + "K" : entry.context) + " токенов" : "";
    const detail = (ownRow ? [
      entry.upstreamId && entry.upstreamId !== entry.name ? entry.upstreamId : ""
    ] : [
      result?.index === undefined ? "" : "Индекс " + number.format(result.index),
      speed ? (speed.estimated ? "~" : "") + Math.round(speed.value) + " ток/с" : "",
      entry.connect ? entry.connect.name
        : sources ? sources.connected.length + " " + sourceWord(sources.connected.length) : provider.name
    ]).filter(Boolean).join(" · ");
    const tip = [entry.model?.description, context, ttft === undefined ? "" : "~" + number.format(ttft) + " с до первого ответа"].filter(Boolean).join("\n");
    return <li key={sectionKey + entry.id} className="model-source-row picker-row-wrap"><button className="model-option" type="button"
      aria-label={entry.connect ? "Подключить " + entry.name : undefined}
      aria-pressed={entry.connect ? undefined : entry.id === selected} title={tip || undefined} onClick={() => select(entry)}>
      <span className="model-copy">
        <span className="model-name picker-model-name">{entry.name}</span>
        {detail && <span className="model-description">{detail}</span>}
      </span>
      {entry.uncensored && sectionKey !== "uncensored" && <span className="picker-tag">без цензуры</span>}
      {entry.id === routed && routed !== selected && auto && <span className="picker-tag picker-tag--live">отвечает</span>}
      {entry.connect ? <span className="connect-label">Подключить</span> : entry.id === selected && <span className="model-check"><Icon name="check" /></span>}
    </button>
    {!entry.connect && <button type="button" className={"picker-pin" + (isPinned ? " picker-pin--active" : "")}
      title={isPinned ? "Убрать из избранных" : "Закрепить сверху"} aria-label={isPinned ? "Убрать из избранных" : "Закрепить сверху"}
      onClick={event => { event.stopPropagation(); togglePin(entry.id); }}>{isPinned ? "★" : "☆"}</button>}</li>;
  }

  return <div className="model-picker" ref={wrapper} onKeyDown={event => {
    if (open && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    <button ref={trigger} type="button" className="composer-control model-trigger" aria-label={"Модель · " + label}
      title={routedName ? "Выбрана " + modelDisplayName(selectedName) + ". Сейчас отвечает " + modelDisplayName(routedName) +
        ": выбранная была недоступна." : "Выбрать модель (Ctrl+Shift+M)"}
      aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
      {routedName && <span className="model-trigger-auto" aria-hidden="true">авто</span>}
      <span>{label}</span><Icon name="chevron" className="chevron" />
    </button>
    {open && <div className="model-panel stage-g-models" style={{ maxHeight: height }} role="region"
      aria-label={reasoning ? "Уровень рассуждений" : "Выбор модели"}>
      {reasoning ? <>
        <button ref={back} className="model-option reasoning-option" type="button" onClick={() => setReasoning(false)}>
          <Icon name="chevron" className="back-chevron" />Рассуждения
        </button>
        <ul className="model-list">{["", ...variants].map(id => <li key={id}>
          <button className="model-option reasoning-option" type="button" aria-pressed={id === variant}
            onClick={() => { onVariant(id); setReasoning(false); }}>
            {levels[id]?.[0] ?? id}{id === variant && <Icon name="check" />}
          </button></li>)}</ul>
      </> : <>
        <div className="picker-header">
          <div className="picker-search">
            <input className="field-control" ref={search} type="search" placeholder="Поиск модели… (Ctrl+Shift+M)" aria-label="Найти модель"
              value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
                if (event.key === "Enter" && first) { event.preventDefault(); select(first); }
              }} />
            {variants.length > 0 && <button className="model-option reasoning-option" type="button" onClick={() => setReasoning(true)}>
              Рассуждения: {levels[variant]?.[1] ?? variant}<Icon name="chevron" className="forward-chevron" />
            </button>}
          </div>
        </div>
        <div className="picker-body" ref={body}>
          {!term && !hasVsemkodCloud && onVsemkodLogin && <button type="button" className="picker-telegram-cta" disabled={vsemkodLoggingIn}
            onClick={() => { close(false); onVsemkodLogin(); }}>
            <Icon name="telegram" />
            <span className="model-copy">
              <span className="model-name">{vsemkodLoggingIn ? "Ждём подтверждения в Telegram…" : "Войти через Telegram · 1 млн DeepSeek"}</span>
              <span className="model-description">Бесплатно каждую неделю, подключение в 1 клик</span>
            </span>
          </button>}
          {sections.map(section => <section className="model-section" key={section.key} data-group={section.key}>
            {section.title && <h2 data-open={section.open || undefined}>
              <span>{section.title}{section.kind && <span className="picker-kind">{section.kind}</span>}</span>
              {section.open && <button type="button" className="picker-collapse" onClick={() => toggleGroup(section.key)}>Свернуть</button>}
            </h2>}
            {section.note && <p className="picker-note">{section.note}</p>}
            <ul className="model-list">{section.rows.map(entry => row(entry, section.key))}</ul>
            {section.total !== undefined && <button type="button" className="picker-more" aria-expanded={section.open}
              onClick={() => toggleGroup(section.key)}>
              {section.open ? "Свернуть" : "Показать все · " + section.total}<Icon name="chevron" className="chevron" />
            </button>}
          </section>)}
          {!first && <p className="model-empty">{term ? "Модели не найдены" : "Нет доступных моделей"}</p>}
          {!term && uncensoredConnected.length > 0 && <button type="button" className="picker-more"
            onClick={() => setShowUncensored(v => !v)}>
            {showUncensored ? "Скрыть модели без цензуры" : "Без цензуры · " + uncensoredConnected.length}
          </button>}
        </div>
        <div className="picker-footer">
          <AutoSwitch auto={auto} onAuto={onAuto} />
          <div>
            <button type="button" className="subtle picker-link" onClick={() => { close(); onSubscriptions(); }}>+ Подключить провайдера</button>
          </div>
        </div>
      </>}
    </div>}
  </div>;
}

