import { useEffect, useRef, useState } from "react";
import type { Conversation } from "../shared/api";
import { projectTemplates, type ProjectTemplate } from "../shared/templates";
import { folderName } from "../shared/workspace";
import { Hippo } from "./hippo";
import { Icon } from "./icons";
import { TemplateDialog } from "./templates";

const relative = new Intl.RelativeTimeFormat("ru", { numeric: "auto" });
function ago(time: number) {
  const minutes = Math.round((time - Date.now()) / 60_000);
  if (minutes > -60) return relative.format(Math.min(-1, minutes), "minute");
  const hours = Math.round(minutes / 60);
  if (hours > -24) return relative.format(hours, "hour");
  const days = Math.round(hours / 24);
  return days > -7 ? relative.format(days, "day") : new Date(time).toLocaleDateString("ru", { day: "numeric", month: "short" });
}

const examples = [
  "Сделай лендинг для кофейни с формой заявки",
  "Найди и исправь ошибки в проекте",
  "Объясни, как устроен этот код"
];
/** В папке модов агент меняет само приложение — и примеры про это. */
const modExamples = [
  "Сделай тёмно-синюю тему с голубым акцентом",
  "Добавь команду /деплой: собрать проект и опубликовать",
  "Пусть агент всегда отвечает коротко и пишет комментарии по-русски"
];

/**
 * Пустой экран нового чата: одна фраза с названием проекта, недавние чаты этого проекта
 * и «Начать с шаблона». Поле ввода стоит внизу — там же, где в чате.
 */
export function HomeStart({ directory, projects, sessions, selectProject, chooseProject, open, example, startTemplate, defaultFolder, modsFolder }: {
  directory: string; projects: string[]; sessions: Conversation[];
  selectProject: (path: string) => void; chooseProject: () => void; open: (chat: Conversation) => void;
  example: (text: string) => void; startTemplate: (template: ProjectTemplate, name: string) => Promise<void>; defaultFolder?: string;
  modsFolder?: string;
}) {
  const [menu, setMenu] = useState(false);
  const [templates, setTemplates] = useState(false);
  const [template, setTemplate] = useState<ProjectTemplate>();
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent) => { if (!anchor.current?.contains(event.target as Node)) setMenu(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(false); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [menu]);
  const recent = sessions.filter(chat => chat.directory === directory && !chat.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3);
  const name = folderName(directory);
  const mods = !!modsFolder && directory === modsFolder;

  return <div className="home-start">
    <div className="home-hippo-stage" aria-hidden="true">
      <div className="home-hippo-aura" />
      <svg className="home-hippo-orbits" viewBox="0 0 160 160" width="144" height="144" fill="none">
        <g className="orbit-ring orbit-ring--a">
          <ellipse cx="80" cy="80" rx="68" ry="26" transform="rotate(-24 80 80)" />
          <circle className="orbit-node" cx="142" cy="52" r="2.2" />
        </g>
        <g className="orbit-ring orbit-ring--b">
          <ellipse cx="80" cy="80" rx="64" ry="24" transform="rotate(34 80 80)" />
          <circle className="orbit-node" cx="27" cy="44" r="1.9" />
        </g>
      </svg>
      <Hippo className="home-mark" size={64} mood="idle" />
    </div>
    <h1>{mods ? "Какой мод сделаем?" : name ? <>Над чем поработаем в проекте «<span className="home-project-anchor" ref={anchor}>
      <button type="button" className="home-project" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(value => !value)}>{name}</button>
      {menu && <div className="model-panel home-project-menu" role="menu" aria-label="Проект">
        {projects.map(path => <button key={path} type="button" role="menuitemradio" aria-checked={path === directory} className="model-option" title={path}
          onClick={() => { setMenu(false); if (path !== directory) selectProject(path); }}>
          <Icon name="folder" /><span className="project-option-name">{folderName(path)}</span>{path === directory && <Icon name="check" />}
        </button>)}
        <button type="button" role="menuitem" className="model-option project-pick" onClick={() => { setMenu(false); chooseProject(); }}>
          <Icon name="plus" />Выбрать папку…
        </button>
      </div>}
    </span>»?</> : "Выберите папку проекта"}</h1>
    {!name && <button type="button" className="composer-control home-choose" onClick={chooseProject}><Icon name="folder" />Выбрать папку</button>}

    {name && <div className="home-list">
      <p className="home-list-title">{recent.length ? "Недавние" : "Например"}</p>
      {recent.length ? recent.map(chat => <button key={chat.id} type="button" className="home-row" onClick={() => open(chat)}>
        <span className="home-row-title">{chat.title}</span><span className="home-row-meta">{ago(chat.updatedAt)}</span>
      </button>) : (mods ? modExamples : examples).map(text => <button key={text} type="button" className="home-row" onClick={() => example(text)}>
        <span className="home-row-title">{text}</span>
      </button>)}
      {window.vsemkod.createFromTemplate && !mods && <>
        <button type="button" className="home-row home-row--more" aria-expanded={templates} onClick={() => setTemplates(value => !value)}>
          <span className="home-row-title">Начать новый проект с шаблона</span><Icon name="chevron" className="chevron" />
        </button>
        {templates && <div className="home-templates">
          {projectTemplates.map(item => <button key={item.id} type="button" className="home-row home-row--template" onClick={() => setTemplate(item)}>
            <span className="home-row-title">{item.title}</span><span className="home-row-meta">{item.description}</span>
          </button>)}
        </div>}
      </>}
    </div>}
    {template && <TemplateDialog template={template} defaultFolder={defaultFolder} close={() => setTemplate(undefined)} start={startTemplate} />}
  </div>;
}
