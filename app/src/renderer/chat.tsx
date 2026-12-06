import type { ReactNode } from "react";
import { findLocalUrls } from "../shared/browser";
import { quoteText } from "../shared/panels";
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatPart, FileChange, FileInfo, Permission, PermissionDecision, Question, QuestionAnswer } from "../shared/api";
import { fileReference, linkedFiles, linkFileReference, textFileReferences, type FileReference } from "../shared/file-links";
import { FileChip, FileLink, LocalImage, TurnFiles, type ChatFiles } from "./chat-files";
import { Hippo } from "./hippo";
import { Icon } from "./icons";
import { HookOutput } from "./automations";
import type { ChatView, LocalProgress } from "./chat-state";
import { localProgressText } from "./local-progress";
import { modelWaitState } from "../shared/model-wait";
import { chatStatusLabel, commandLabel, duration, groupTurns, liveVisibleSteps, mergeRepeats, turnContent, type ChatStatus } from "./turns";

function external(event: React.MouseEvent<HTMLAnchorElement>, href?: string) {
  event.preventDefault();
  if (href && /^https?:\/\//i.test(href)) void window.vsemkod.openExternal(href).catch(() => {});
}

export function Diff({ change }: { change: FileChange }) {
  return <pre className="diff" aria-label={"Изменения в " + change.file}>
    {change.patch.split("\n").filter(line => line.trimEnd() !== "\\ No newline at end of file" &&
      !/^(Index:|===|--- |\+\+\+ )/.test(line)).slice(0, 1500).map((line, index) => {
      const sign = line[0];
      const tone = sign === "+" ? "add" : sign === "-" ? "remove" : "";
      return <span key={index} className={"diff-line" + (tone ? " diff-line--" + tone : "")}>
        <span className="diff-sign">{tone === "remove" ? "−" : tone === "add" ? "+" : " "}</span>{tone || sign === " " ? line.slice(1) : line}
      </span>;
    })}
  </pre>;
}

export function Delta({ change }: { change: FileChange }) {
  return <span className="delta">
    {change.additions > 0 && <span className="add">+{change.additions}</span>}
    {change.deletions > 0 && <span className="remove">−{change.deletions}</span>}
  </span>;
}

/** Что агент делает прямо сейчас — для строки с бегемотом: «Пишет index.html», «Читает game.js», «Запускает npm test». */
export function liveLabel(parts: ChatPart[]) {
  const running = parts.findLast((part): part is Extract<ChatPart, { kind: "tool" }> => part.kind === "tool" && part.status === "running");
  if (!running) return undefined;
  const command = ["shell", "bash"].includes(running.tool);
  const target = command ? commandLabel(running.target) : running.target.split(/[\\/]/).at(-1)?.slice(0, 60) ?? "";
  const verb = ["edit", "patch", "write", "apply_patch", "multiedit"].includes(running.tool) ? "Пишет"
    : command ? "Запускает" : ["read", "glob", "grep", "list"].includes(running.tool) ? "Читает" : "Выполняет";
  return target ? verb + " " + target : verb + "…";
}

const stepPlural = new Intl.PluralRules("ru");
function stepCount(count: number) {
  return ({ one: "шаг", few: "шага" } as Record<string, string>)[stepPlural.select(count)] ?? "шагов";
}

function Action({ part, repeats = 1 }: { part: Extract<ChatPart, { kind: "tool" }>; repeats?: number }) {
  const write = ["edit", "patch", "write", "apply_patch", "multiedit"].includes(part.tool);
  const command = ["shell", "bash"].includes(part.tool);
  const reading = ["read", "glob", "grep", "list"].includes(part.tool);
  const testSummary = part.status === "completed" && command && part.output
    ? /(?:^|\n)\s*(?:Tests\s*:?[ \t]*)?(\d+) passed\b/im.exec(part.output)?.[1]
      ?? /# pass (\d+)/.exec(part.output)?.[1] : undefined;
  const label = part.status === "error" ? "Действие не выполнено"
    : part.status === "running" ? (write ? "Вносит изменения" : command ? "Запускает" : reading ? "Читает" : "Выполняет")
    : write ? (part.diff?.status === "added" || part.output?.startsWith("Created file") ? "Создал" : part.diff?.status === "deleted" ? "Удалил" : "Изменил")
    : command ? "Запустил" : part.tool === "read" ? "Прочитал" : reading ? "Проверил" : "Выполнил";
  const content = <>
    <Icon name={write ? "file" : command ? "terminal" : "read"} />
    <span className="action-label">{label}
      {(part.target || (!write && !command && !reading)) && <> <code>{part.target || part.tool}</code></>}
      {part.status === "running" && <span className="action-spinner" aria-label="Выполняется" />}
      {repeats > 1 && <span className="action-repeats" title="Одно и то же действие подряд">×{repeats}</span>}
      {testSummary && <span>· {testSummary} пройдено</span>}
      {part.diff && <Delta change={part.diff} />}
    </span>
  </>;
  if (part.diff) return <details className="diff-toggle">
    <summary className="action">{content}<Icon name="chevron" className="diff-chevron" /></summary>
    {(part.diffs ?? [part.diff]).map(change => <Diff change={change} key={change.file} />)}
  </details>;
  if (part.output && (command || part.status === "error")) return <details className="diff-toggle">
    <summary className="action">{content}<Icon name="chevron" className="diff-chevron" /></summary>
    <pre className="diff tool-output">{part.output}</pre>
  </details>;
  return <div className="action">{content}</div>;
}

function Approval({ permission, answer }: { permission: Permission; answer: (id: string, decision: PermissionDecision) => Promise<void> }) {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  const title = permission.action === "edit" ? "Разрешить изменение файлов?"
    : permission.action === "shell" ? "Разрешить запуск команды?" : "Разрешить действие?";
  const decisions: [PermissionDecision, string][] = [
    ["once", "Разрешить"], ["always", "Разрешить всегда в этом чате"], ["reject", "Запретить"]
  ];
  return <section className="approval" aria-label="Запрос разрешения">
    <h2><Icon name="lock" />{title}</h2>
    {permission.resources.length > 0 && <pre>{permission.resources.join("\n")}</pre>}
    <div className="approval-actions">{decisions.map(([decision, label]) =>
      <button className={decision === "once" ? "small-button" : "composer-control"} key={decision} type="button" disabled={waiting} onClick={() => {
        setWaiting(true);
        void answer(permission.id, decision).catch(() => { setWaiting(false); setError(true); });
      }}>{label}</button>)}</div>
    {error && <p role="alert">Не удалось сохранить решение. Попробуйте ещё раз.</p>}
  </section>;
}

function QuestionCard({ question, answer }: { question: Question; answer: (answer?: QuestionAnswer) => Promise<void> }) {
  const [values, setValues] = useState<QuestionAnswer>(() => Object.fromEntries(question.fields.flatMap(field =>
    "default" in field && field.default !== undefined ? [[field.key, field.default]] : [])));
  const [custom, setCustom] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const set = (key: string, value: QuestionAnswer[string]) => setValues(current => ({ ...current, [key]: value }));
  async function reply(value?: QuestionAnswer) {
    setPending(true);
    setError("");
    try { await answer(value); }
    catch { setError("Не удалось отправить ответ."); }
    finally { setPending(false); }
  }
  return <form className="approval question" onSubmit={event => { event.preventDefault(); void reply(values); }}>
    <h2>{question.title}</h2>
    {question.fields.filter(field => !("hidden" in field && field.hidden)).map(field => {
      const title = field.title ?? field.key;
      const current = values[field.key];
      if (field.type === "external") return <button type="button" className="text-link" key={field.key}
        onClick={() => void window.vsemkod.openExternal(field.url).catch(() => setError("Не удалось открыть ссылку."))}>{title}</button>;
      const free = custom.includes(field.key);
      const options = "options" in field ? field.options : undefined;
      return <fieldset className="question-field" key={field.key}><legend>{title}</legend>
        {field.description && <p className="subtle">{field.description}</p>}
        {options?.map(option => {
          const checked = field.type === "multiselect" ? Array.isArray(current) && current.includes(option.value) : current === option.value && !free;
          return <label className="question-option" key={option.value}><input type={field.type === "multiselect" ? "checkbox" : "radio"}
            name={field.key} checked={checked} required={field.type !== "multiselect" && field.required && !free}
            onChange={event => {
              if (field.type === "multiselect") {
                const selected = Array.isArray(current) ? current : [];
                set(field.key, event.target.checked ? [...selected, option.value] : selected.filter(value => value !== option.value));
              } else { setCustom(list => list.filter(key => key !== field.key)); set(field.key, option.value); }
            }} /><span>{option.label}{option.description && <small>{option.description}</small>}</span></label>;
        })}
        {options?.length && "custom" in field && field.custom !== false ? <button className="composer-control" type="button" onClick={() => {
          setCustom(list => list.includes(field.key) ? list.filter(key => key !== field.key) : [...list, field.key]);
        }}>Свой ответ</button> : null}
        {(free || !options?.length) && (field.type === "boolean"
          ? <label className="question-option"><input type="checkbox" checked={current === true} onChange={event => set(field.key, event.target.checked)} />Да</label>
          : <input className="field-control" type={field.type === "number" || field.type === "integer" ? "number" : "text"}
            step={field.type === "integer" ? 1 : "any"} aria-label="Свой ответ" placeholder="Свой ответ" required={field.required}
            value={field.type === "multiselect" ? (Array.isArray(current) ? current.filter(v => !options?.some(o => o.value === v)).join(", ") : "") : (typeof current === "string" || typeof current === "number" ? current : "")}
            onChange={event => {
              const input = event.target;
              if (field.type === "multiselect") set(field.key, [...(Array.isArray(current) ? current.filter(v => options?.some(o => o.value === v)) : []), input.value].filter(Boolean));
              else if (field.type === "integer" || field.type === "number") set(field.key, input.value === "" ? "" : input.valueAsNumber);
              else set(field.key, input.value);
            }} />)}
      </fieldset>;
    })}
    <div className="approval-actions">
      <button type="submit" className="small-button" disabled={pending}>Ответить</button>
      <button type="button" className="composer-control" disabled={pending} onClick={() => void reply()}>Пропустить</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
}

type MarkdownNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: MarkdownNode[] };

function markFilePaths() {
  return (tree: MarkdownNode) => {
    function visit(node: MarkdownNode) {
      if (!node.children || ["a", "code", "pre"].includes(node.tagName ?? "")) return;
      node.children = node.children.flatMap(child => {
        if (child.type !== "text" || !child.value) { visit(child); return [child]; }
        const text = child.value;
        const matches = textFileReferences(text);
        if (!matches.length) return [child];
        let cursor = 0;
        const parts: MarkdownNode[] = [];
        for (const match of matches) {
          parts.push({ type: "text", value: text.slice(cursor, match.start) }, {
            type: "element", tagName: "span", properties: { dataFilePath: match.path, dataFileLine: match.line },
            children: [{ type: "text", value: text.slice(match.start, match.end) }]
          });
          cursor = match.end;
        }
        parts.push({ type: "text", value: text.slice(cursor) });
        return parts;
      });
    }
    visit(tree);
  };
}

const CodeBlock = createContext(false);

function CodeText({ children, className, files }: { children: ReactNode; className?: string; files: ChatFiles }) {
  const block = useContext(CodeBlock);
  const address = !block && typeof children === "string" ? URL.parse(children) : null;
  const local = address && findLocalUrls(address.href).includes(address.href) ? address.href : undefined;
  const reference = !block && typeof children === "string" ? fileReference(children) : undefined;
  const fallback = <code className={className}>{children}</code>;
  if (local && files.openBrowser) return <>{fallback}
    <button type="button" className="local-open" onClick={() => files.openBrowser?.(local)}>Открыть в приложении</button></>;
  return reference ? <FileChip files={files} reference={reference}>{fallback}</FileChip> : fallback;
}

// Как стандартный фильтр адресов react-markdown, но пропускает ссылки на файлы проекта (file:///…, G:\…, src/a.ts).
// Свой, а не defaultUrlTransform: веб-копия подгружает react-markdown лениво и не может импортировать из него напрямую.
function keepFileUrls(url: string) {
  if (window.vsemkod.fileStat && linkFileReference(url)) return url;
  const colon = url.indexOf(":");
  const boundary = url.search(/[/?#]/);
  return colon === -1 || (boundary !== -1 && colon > boundary) || /^(?:https?|ircs?|mailto|xmpp)$/i.test(url.slice(0, colon)) ? url : "";
}

/*
 * Компоненты Markdown — на уровне модуля, файлы проекта приходят через контекст.
 * Объявленные внутри рендера, они получали новую ссылку при каждой перерисовке чата (часы хода тикают 4 раза в секунду),
 * и React пересоздавал плашки файлов и картинки: название документа мигало и сдвигало текст.
 */
const MarkdownFiles = createContext<ChatFiles | null>(null);
const markdownComponents: Components = {
  img: function MarkdownImage({ src, alt }) {
    const files = useContext(MarkdownFiles);
    const reference = files && typeof src === "string" && window.vsemkod.fileStat ? linkFileReference(src) : undefined;
    return files && reference ? <LocalImage files={files} reference={reference} alt={alt} /> : null;
  },
  a: function MarkdownLink({ href, children }) {
    const files = useContext(MarkdownFiles);
    const reference = files && href && window.vsemkod.fileStat ? linkFileReference(href) : undefined;
    if (files && reference) return <FileLink files={files} reference={reference}>{children}</FileLink>;
    const address = href && URL.parse(href);
    const local = address && findLocalUrls(address.href).includes(address.href) ? address.href : undefined;
    return <><a className="text-link" href={href} onClick={event => external(event, href)}>{children}</a>
      {local && files?.openBrowser && <button type="button" className="local-open" onClick={() => files.openBrowser?.(local)}>Открыть в приложении</button>}</>;
  },
  pre: function MarkdownPre({ children }) { return <CodeBlock.Provider value={true}><pre>{children}</pre></CodeBlock.Provider>; },
  code: function MarkdownCode({ children, className }) {
    const files = useContext(MarkdownFiles);
    return files ? <CodeText files={files} className={className}>{children}</CodeText> : <code className={className}>{children}</code>;
  },
  span: function MarkdownSpan({ children, node }) {
    const files = useContext(MarkdownFiles);
    const path = node?.properties.dataFilePath;
    const line = node?.properties.dataFileLine;
    return files && typeof path === "string" ? <FileChip files={files} reference={{ path, line: typeof line === "number" ? line : undefined }}>
      {children}</FileChip> : <span>{children}</span>;
  }
};
const filePlugins = [markFilePaths];
const markdownPlugins = [remarkGfm];

const AgentText = memo(function AgentText({ text, files }: { text: string; files: ChatFiles }) {
  return <div className="agent-text"><MarkdownFiles.Provider value={files}>
    <Markdown remarkPlugins={markdownPlugins} rehypePlugins={window.vsemkod.fileStat ? filePlugins : []}
      urlTransform={keepFileUrls} components={markdownComponents}>{text}</Markdown>
  </MarkdownFiles.Provider></div>;
});

function turnChanges(parts: ChatPart[], native: FileChange[] = []) {
  const changes = new Map<string, FileChange>();
  for (const part of parts) {
    if (part.kind !== "tool") continue;
    for (const change of part.diffs ?? (part.diff ? [part.diff] : [])) {
      const key = change.file.replaceAll("\\", "/");
      const previous = changes.get(key);
      changes.set(key, previous ? { ...change, additions: previous.additions + change.additions, deletions: previous.deletions + change.deletions } : change);
    }
  }
  for (const change of native) changes.set(change.file.replaceAll("\\", "/"), change);
  return [...changes.values()].filter(change => change.status !== "deleted");
}

function Reasoning({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return <div className="turn-reasoning">
    <button type="button" className="composer-control reasoning-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      Рассуждения <Icon name="chevron" />
    </button>
    <p className={open ? "" : "reasoning-preview"}>{text}</p>
  </div>;
}

export function Chat({ title, parts, permissions, questions, busy, answer, answerQuestion, children, headerTools, openBrowser, insertDraft,
  copy, edit, revert, retry, reverted, executePlan, status, progress, failure, retryFailed, chooseModel, directory, preview, onError, hook }: {
  title: string; parts: ChatPart[]; permissions: Permission[]; questions: Question[];
  busy: boolean; answer: (id: string, decision: PermissionDecision) => Promise<void>;
  answerQuestion: (id: string, answer?: QuestionAnswer) => Promise<void>; children: ReactNode;
  headerTools: ReactNode; openBrowser: (url: string) => void; insertDraft: (text: string) => void; copy: (text: string) => void;
  edit: (part: UserPart) => void; revert: (id?: string) => void; retry: (part: UserPart) => void;
  reverted: boolean; executePlan?: () => void;
  status?: ChatStatus; progress?: { started: number; since: number | null; routeWait?: number; local?: LocalProgress }; failure?: string;
  retryFailed: () => void; chooseModel: () => void;
  directory: string; preview: (ref: FileReference) => void; onError: (error: unknown) => void; hook?: ChatView["hook"];
}) {
  const lookup = useRef(new Map<string, Promise<FileInfo | null>>());
  const finishedWrites = parts.filter(part => part.kind === "tool" && (part.diffs?.length || part.diff)).length;
  const stat = useCallback((path: string) => {
    const key = JSON.stringify([directory, busy, finishedWrites, path]);
    const cached = lookup.current.get(key);
    if (cached) return cached;
    const requested = window.vsemkod.fileStat?.(directory, path);
    if (requested) {
      if (lookup.current.size >= 512) lookup.current.clear();
      lookup.current.set(key, requested);
    }
    return requested;
  }, [directory, busy, finishedWrites]);
  // Один объект на чат: функции читают свежие обработчики через ссылку, поэтому ответы не перерисовываются от каждого тика часов.
  const handlers = useRef({ preview, onError, openBrowser });
  handlers.current = { preview, onError, openBrowser };
  const fileLinks = useMemo<ChatFiles>(() => ({
    directory, stat, preview: reference => handlers.current.preview(reference), onError: error => handlers.current.onError(error),
    openBrowser: url => handlers.current.openBrowser(url)
  }), [directory, stat]);
  const scroll = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [quote, setQuote] = useState<{ text: string; x: number; y: number }>();
  useEffect(() => {
    const track = () => {
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      const answer = selection?.anchorNode?.parentElement?.closest(".agent-text");
      if (!selection || !text || !answer || !scroll.current?.contains(answer) || !answer.contains(selection.focusNode)) {
        setQuote(undefined);
        return;
      }
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      setQuote({ text, x: (rect.left + rect.right) / 2, y: Math.max(34, rect.top) });
    };
    const clear = () => setQuote(undefined);
    document.addEventListener("selectionchange", track);
    window.addEventListener("resize", clear);
    return () => { document.removeEventListener("selectionchange", track); window.removeEventListener("resize", clear); };
  }, []);
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (!progress) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 250);
    return () => clearInterval(timer);
  }, [progress?.started]);

  const wait = modelWaitState(progress?.since ?? null, clock);
  const routeWait = progress?.routeWait && progress.routeWait > clock ? Math.ceil((progress.routeWait - clock) / 1000) : undefined;
  useEffect(() => {
    if (atBottom.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [parts, permissions, questions, failure, progress?.started, wait, hook]);
  const messages = groupTurns(parts);
  if (progress && !messages.length) messages.push({ agent: [] });
  const lastTodo = parts.findLast(part => part.kind === "tool" && part.todos !== undefined);
  const todos = lastTodo?.kind === "tool" ? lastTodo.todos ?? [] : [];
  return <main className="workspace">
    <header className="chat-header">
      <div className="chat-heading"><h1>{title}</h1>
        {status && !progress && <span className="chat-status" data-status={status} role="status">
          <span className="chat-status-dot" />{chatStatusLabel[status]}
        </span>}
      </div>
      {headerTools}
    </header>
    {quote && <button type="button" className="model-panel selection-quote" data-overlay style={{ left: quote.x, top: quote.y }}
      onPointerDown={event => event.preventDefault()} onClick={() => { insertDraft(quoteText(quote.text)); window.getSelection()?.removeAllRanges(); setQuote(undefined); }}>Цитировать</button>}
    <div ref={scroll} className="chat-scroll" onScroll={event => {
      setQuote(undefined);
      const element = event.currentTarget;
      atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 96;
    }}>
      <section className="chat-thread" aria-label="Диалог с агентом">
        {messages.map(({ user, agent, end }, index) => {
          const last = index === messages.length - 1;
          const live = last ? progress : undefined;
          const content = turnContent(agent, !!live, end);
          const response = content.answer.map(part => part.text).join("\n\n");
          const work = mergeRepeats(content.work).map(part => {
            if (part.kind === "tool") return <Action key={part.id} part={part} repeats={"repeats" in part ? part.repeats : 1} />;
            if (part.kind === "reasoning") return <Reasoning key={part.id} text={part.text} />;
            if (part.kind === "note") return <p className="subtle context-note" key={part.id}>{part.text}</p>;
            if (part.kind === "text") return <AgentText key={part.id} text={part.text} files={fileLinks} />;
            return null;
          });
          return <div className="turn" key={user?.id ?? index}>
            {user && <div className="user-turn">
              <div className="user-message" aria-label="Сообщение пользователя">{user.text}
                {user.files?.length ? <span className="message-files">{user.files.join(" · ")}</span> : null}
              </div>
              {!user.id.startsWith("local:") && <div className="message-actions">
                <button type="button" className="composer-control" onClick={() => copy(user.text)}>Копировать</button>
                {last && <button type="button" className="composer-control" disabled={busy} onClick={() => edit(user)}>Изменить и отправить заново</button>}
                <button type="button" className="composer-control" disabled={busy} onClick={() => revert(user.id)}>Откатить сюда</button>
              </div>}
            </div>}
            {(live || end || agent.length > 0) && <article className="agent-message" aria-label="Ответ агента">
              {live ? <section className="turn-work" aria-label="Ход агента">
                {work.length > liveVisibleSteps && <details className="turn-earlier">
                  <summary><Icon name="chevron" />Ещё {work.length - liveVisibleSteps} {stepCount(work.length - liveVisibleSteps)}</summary>
                  {work.slice(0, -liveVisibleSteps)}
                </details>}
                {work.slice(-liveVisibleSteps)}
              </section> : content.collapsed && (work.length > 0 || end) && <details className="turn-work turn-summary">
                <summary className="turn-line"><Icon name="chevron" />
                  {end?.stopped ? "Остановлен" : "Работал"} {duration(content.seconds)} · {content.actions} {actionCount(content.actions)}
                </summary>
                {work.length ? work : <p className="subtle">Без вызовов инструментов.</p>}
              </details>}
              {live && status === "working" && (progress?.local ? <div className="model-wait" role="status">
                <span>{localProgressText(progress.local, clock)}</span>
              </div> : routeWait ? <div className="model-wait" role="status">
                <span>Все бесплатные источники на паузе. Продолжу сам через {routeWait} с.</span>
                <button type="button" className="text-link" onClick={chooseModel}>Сменить модель</button>
              </div> : (wait === "slow" || wait === "timeout") && <div className="model-wait" role="status">
                <span>Модель думает дольше обычного. Бесплатные модели иногда отвечают до минуты.</span>
                <button type="button" className="text-link" onClick={chooseModel}>Сменить модель</button>
              </div>)}
              {content.answer.map(part => <AgentText key={part.id} text={part.text} files={fileLinks} />)}
              {(!busy || !last) && <TurnFiles changes={turnChanges(agent, end?.files)} linked={linkedFiles(response)} files={fileLinks} />}
              {last && hook && <div className={"auto-chat-hook auto-" + hook.status}>
                <div className="auto-result" role="status">
                  <Icon name={hook.status === "running" ? "clock" : hook.status === "passed" ? "check" : "close"} />
                  <span>Хук «{hook.name}»: <code className="auto-code">{hook.command}</code> — {hook.status === "running" ? "выполняется…" :
                    hook.status === "passed" ? "прошёл" : "упал, код " + hook.exitCode}</span>
                </div>
                <HookOutput output={hook.output} />
              </div>}
              {response && (!busy || !last) && <div className="message-actions">
                <button type="button" className="composer-control" onClick={() => copy(response)}>Копировать</button>
                {user && <button type="button" className="composer-control" disabled={busy} onClick={() => retry(user)}>Повторить</button>}
              </div>}
            </article>}
          </div>;
        })}
        {!busy && executePlan && messages.at(-1)?.agent.some(part => part.kind === "text") && <section className="approval plan-card">
          <span>План готов</span><button type="button" className="small-button" onClick={executePlan}>Выполнить план</button>
        </section>}
        {reverted && <div className="approval plan-card"><span>Чат откачен</span><button className="composer-control" type="button"
          disabled={busy} onClick={() => revert()}>Вернуть</button></div>}
        {permissions.map(permission => <Approval permission={permission} answer={answer} key={permission.id} />)}
        {questions.map(question => <QuestionCard question={question} answer={value => answerQuestion(question.id, value)} key={question.id} />)}
        {failure && <section className="turn-failure">
          <p>{failure}</p>
          <div className="approval-actions">
            <button type="button" className="small-button" onClick={retryFailed} disabled={busy}>Повторить</button>
            <button type="button" className="composer-control" onClick={chooseModel}>Сменить модель</button>
          </div>
        </section>}
        {/* Бегемот работает внизу ленты, у поля ввода — как краб у Claude. Пролистали вверх — строка прилипает к низу. */}
        {progress && <div className="live-status"><div className="live-status-chip">
          <Hippo size={24} mood={status === "permission" || status === "question" ? "waiting" : "working"} />
          <span className="live-status-label" role="status">{status === "permission" || status === "question" ? chatStatusLabel[status]
            : liveLabel(messages.at(-1)?.agent ?? []) ?? (progress.since === null ? "Выполняет действия…" : "Думает…")}</span>
          <time aria-hidden="true">{duration((clock - progress.started) / 1000)}</time>
        </div></div>}
      </section>
    </div>
    <div className="compose-area">
      {todos.length > 0 && <details className="todo-card" open>
        <summary>Задачи агента <span className="subtle">{todos.filter(item => item.status === "completed").length}/{todos.length}</span></summary>
        <ul>{todos.map((item, index) => <li className={"todo-" + item.status} key={index}>
          {item.status === "completed" ? <Icon name="check" /> : <span className="todo-mark" />}{item.content}
        </li>)}</ul>
      </details>}
      {children}
    </div>
  </main>;
}

function actionCount(count: number) {
  const lastTwo = count % 100;
  if (lastTwo >= 11 && lastTwo <= 14) return "действий";
  const last = count % 10;
  return last === 1 ? "действие" : last >= 2 && last <= 4 ? "действия" : "действий";
}

type UserPart = Extract<ChatPart, { kind: "user" | "text" }>;
