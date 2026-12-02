---
name: vsemkod
description: Free Russian-first desktop AI coding agent; native-feeling shell, one living status capsule, mint hippo.
colors:
  mint-fill: "#3ddc97"
  on-mint-fill: "#08331f"
  mint-text-dark: "#3ddc97"
  mint-text-light: "#0b7d4e"
  mint-hover-light: "#e3f6ec"
  window-dark: "#1c1c1e"
  window-light: "#ffffff"
  sidebar-dark: "#161917"
  sidebar-light: "#f1f5f3"
  composer-dark: "#242426"
  menu-dark: "#2a2a2c"
  bubble-dark: "#2c2c2e"
  bubble-light: "#f2f2f7"
  ink-dark: "#f5f5f7"
  ink-light: "#1d1d1f"
  secondary-dark: "#a1a1a6"
  secondary-light: "#6e6e73"
  muted-dark: "#8e8e93"
  muted-light: "#737378"
  line-light: "#e3e3e8"
  strong-line-light: "#c7c7cc"
  capsule-dark: "#3a3a3c"
  capsule-light: "#1d1d1f"
  error-dark: "#ef9c9b"
  error-light: "#a53441"
  amber-dark: "#d5a45a"
  amber-light: "#935e14"
  hippo-ink: "#0f1112"
typography:
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 500
    lineHeight: "30px"
    letterSpacing: "-0.02em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: "24px"
  reading:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: "24px"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  ui:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "20px"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
  section-label:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: "16px"
  mono:
    fontFamily: "Cascadia Code, SF Mono, Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "18px"
rounded:
  xs: "4px"
  sm: "6px"
  row: "7px"
  md: "8px"
  card: "10px"
  menu: "12px"
  bubble: "16px"
  composer: "22px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  column: "760px"
  sidebar: "248px"
components:
  button-primary:
    backgroundColor: "{colors.mint-fill}"
    textColor: "{colors.on-mint-fill}"
    typography: "{typography.ui}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "30px"
  button-send:
    backgroundColor: "{colors.mint-fill}"
    textColor: "{colors.on-mint-fill}"
    rounded: "{rounded.pill}"
    size: "32px"
  composer-control:
    textColor: "{colors.secondary-light}"
    typography: "{typography.ui}"
    rounded: "{rounded.md}"
    padding: "0 8px"
    height: "32px"
  sidebar-row:
    backgroundColor: "{colors.sidebar-light}"
    textColor: "{colors.secondary-light}"
    typography: "{typography.ui}"
    rounded: "{rounded.row}"
    padding: "0 10px"
    height: "32px"
  composer:
    backgroundColor: "{colors.window-light}"
    rounded: "{rounded.composer}"
    padding: "12px 12px 10px"
  user-bubble:
    backgroundColor: "{colors.bubble-light}"
    typography: "{typography.body}"
    padding: "12px 16px"
  live-capsule:
    backgroundColor: "{colors.capsule-light}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.pill}"
    padding: "5px 6px 5px 10px"
    height: "32px"
  result-card:
    rounded: "{rounded.md}"
    padding: "8px"
  menu:
    backgroundColor: "{colors.window-light}"
    rounded: "{rounded.menu}"
    padding: "8px"
---

# Design System: vsemkod

## Overview

**Creative North Star: "The Native Workbench"**

vsemkod should read as a native app of the OS it runs on: system type, calm near-white (or near-black) ground, a mint-grey sidebar, hairline separators, and nothing that looks like a web page or a terminal. The agent's activity is not a scrolling transcript. It is one living graphite capsule in the chat header (hippo, current action, timer, stop), and the finished work arrives as a result card with a page preview.

Density is desktop-normal: 13px controls, 15px reading text, a 760px chat column, 32px hit rows. Personality comes from the hippo mascot and the mint accent; the chrome stays quiet. Light and dark are both first-class: every color is a theme variable, and both themes are reviewed.

Native window material (Mica / vibrancy) is deliberately deferred: it could not be verified on the owner's Windows 10 machine, so a solid mint-grey sidebar ships. Do not add it without testing on Windows 11 and macOS.

**Key Characteristics:**
- System font stacks only; no bundled or web fonts.
- One mint fill for primary action, selection tint and live state.
- Graphite capsule for live agent state; result card with page thumbnail for output.
- Flat surfaces with hairlines; soft shadows only on floating layers.
- All sizes multiplied by `--font-scale`; all motion stops under reduced motion.
- CSS and inline SVG only; the client stays light.

## Colors

A neutral Apple-grey palette in two themes, with a single mint voice and quiet semantic tints. Tokens live in `design/free-ai.css`: `:root` is the dark theme, `[data-theme="light"]` overrides it. Always use the variables (`--window`, `--text`, `--mint-fill`...), never the hex.

### Primary
- **Hippo Mint** (mint-fill): the only fill color. Primary buttons, the send button, selection tint (`--selected`, 15% dark / 24% light), text `::selection` (30%), caret, the hippo's skin. Text on it is always **Deep Mint Ink** (on-mint-fill), never white.
- **Readable Mint** (mint-text-dark / mint-text-light): `--mint` is the accessible text-green per theme. Use it for green text and thin strokes: wordmark suffix «kod», «Бесплатно» labels, «Подключить», «Показать ещё» links, focus outlines, the working spinner ring, the project drop line.

### Neutral
- **Window** (window-dark / window-light): chat and panel ground.
- **Mint-Grey Sidebar** (sidebar-dark / sidebar-light): sidebar and titlebar, the stand-in for native material.
- **Composer / Menu / Bubble / Raised**: `--composer`, `--menu`, `--bubble`, `--raised`, `--chip`, `--subtle-surface` step the ground up for inputs, popovers, the user's message and small chips.
- **Ink** (ink-light #1d1d1f-family): primary text. **Secondary** for controls and metadata, **Muted** for hints, placeholders-adjacent notes and counts.
- **Hairline** (`--line`; 9% white in dark, line-light in light): every separator and card border. `--strong-line` only for a focused composer.
- **Graphite Capsule** (capsule-dark / capsule-light): live-state capsule. Text is `--capsule-text` in both themes.

### Semantic
- **Error** (error-dark / error-light): errors and danger actions, including the «Полный доступ» access chip, on `--danger-tint`.
- **Amber** (amber-dark / amber-light): a chat waiting for permission or an answer.
- **Diff** (`--add`, `--remove`, `--diff-add`, `--diff-remove`...): desaturated green/rose, deliberately quieter than mint so diffs never compete with actions.

### Named Rules
**The One Mint Fill Rule.** `--mint-fill` with `--on-mint-fill` is the single filled accent: primary action, selection, live state. Secondary actions are neutral chips (`--chip`), never a second green button.

**The Two Mints Rule.** Fill with `--mint-fill`; write with `--mint`. In light theme they differ (bright fill, dark readable green); swapping them breaks contrast.

## Typography

**Body Font:** system stack `-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif` (`--font`). SF on macOS, Segoe UI Variable on Windows 11, Segoe UI on Windows 10.
**Mono Font:** `"Cascadia Code", "SF Mono", Menlo, Consolas, monospace` (`--mono`).

**Character:** the OS's own voice. Apple fonts cannot be bundled into a Windows/Linux build by license, so the Apple feel comes from the stack, tight tracking on the one headline, and restrained weights (400/500/600).

### Hierarchy
- **Headline** (500, 22px, 30px, -0.02em): the home question «Над чем поработаем в проекте «…»?». The only negative tracking in the app.
- **Title** (600, 15px, 24px): dialog titles, wordmark. Chat header title is 500 at 14px.
- **Reading** (400, 15px, 24px): agent replies, composer input.
- **Body** (400, 14px, 1.5): base `body` size, user bubble (20px line).
- **UI** (400-500, 13px, 20px): sidebar rows, composer controls, menus, buttons.
- **Label** (400, 12px, 16px): status line, model descriptions, notes. Section labels («Проекты», «Файлы») are 12px at 600 (sidebar) or 500 (in-chat), sentence case, `--secondary`.
- **Mono** (12px, 18px): code, diffs, command lines.

### Named Rules
**The Font Scale Rule.** Every font size is written `calc(Npx * var(--font-scale, 1))`. A raw px size ignores the user's scale setting and is a bug.

**The System Face Rule.** No `@font-face`, no web fonts, no bundled Apple fonts. Numbers that tick (timer, tokens/s, counts) use `font-variant-numeric: tabular-nums`.

## Layout

A fixed desktop grid: 36px titlebar across the top, 248px sidebar (224px under 1000px), workspace to the right. Chat thread and composer share one centred column, `min(760px, 100% - 48px)` (32px gutters under 760px). The composer is pinned at the bottom with the status line under it (speed «~182 ток/с» left, source and limit «Kilo · 200 из 200 в час» right). Home centres the hippo, the headline and a 420px list of hairline-divided suggestion rows («Например»).

Spacing runs on a 4px base: 4 / 8 / 12 / 16 / 24 are the common steps; 24px between messages, 8px between controls. Breakpoints: 1080 and 860 adjust panels, 760 hides the sidebar, 720 stacks the result card (thumbnail goes full width above the name), 540 tightens the status line.

## Elevation & Depth

Flat at rest. Depth comes from tonal steps (window, sidebar, composer, menu) and hairlines. Shadows are soft, theme-scaled (`--shadow-soft`, `--shadow`, `--shadow-strong` are about 3x stronger in dark) and only appear on things that float.

### Shadow Vocabulary
- **Composer lift** (`box-shadow: 0 1px 2px var(--shadow-soft), 0 8px 24px var(--shadow-soft)`): the pinned composer capsule.
- **Popover** (`box-shadow: 0 12px 32px var(--shadow)`): model picker, menus.
- **Dialog** (`box-shadow: 0 16px 48px var(--shadow-strong)`): modal dialogs over `--scrim`.
- **Toast** (`box-shadow: 0 4px 16px var(--shadow-soft)`).
- **Capsule** (`box-shadow: 0 2px 6px var(--shadow-soft), 0 10px 28px var(--shadow)`): the live capsule.
- **Card hover** (`box-shadow: 0 6px 18px var(--shadow-soft)` with `translateY(-1px)`): result-card page thumbnail.

### Named Rules
**The Float-Only Shadow Rule.** If it does not float above the page (composer, popover, dialog, toast, capsule) or respond to hover, it has no shadow.

## Shapes

Soft, OS-like rounding that grows with the object: 4px for tiny tags and summaries, 6px for code blocks and previews, 7px for sidebar rows, 8px for controls, buttons, chips and cards (the default), 10px for the approval box and page thumbnail, 12px for menus and dialogs, 16px for the user bubble (with a 4px bottom-right tail corner), 22px for the composer, full pills for the send button, the live capsule and status dots. Borders are 1px hairlines. Icons are 16px inline SVG, 1.5px round strokes, `currentColor`.

## Components

### Buttons
- **Primary** (button-primary): mint fill, deep mint ink, 13px/500, 30px tall (28px inside result cards), 8px radius. Hover: `filter: brightness(1.06)`. Example: «Открыть страницу».
- **Send** (button-send): 32px mint circle with an arrow. While the agent works it becomes a neutral stop square.
- **Neutral control** (composer-control): transparent, `--secondary` text, `--hover` background and `--text` on hover. Chips («Горная гонка», «Показать в проводнике») add `--chip` background.
- **Danger**: neutral shape with `--error` text («Полный доступ»), `--danger-tint` for warnings.
- **Focus**: 1px `--mint` outline, 2px offset (global).

### Sidebar navigation
Rows 32px, 7px radius, 13px `--secondary` text; hover `--hover`. The current chat gets the mint selection tint (`--selected`) with `--text` at 500. Projects keep the user's order: drag a project header to reorder (a 2px `--mint` line shows the drop spot, the dragged group fades to .45), or Alt+↑/↓ from its menu (shown as a `kbd` hint). Chat status dots: spinning mint ring for working, amber for waiting, muted for queued.

### Composer
The signature input: a 22px-radius capsule on `--composer` with a hairline border and composer lift; border goes `--strong-line` on focus, `--mint` while dragging files in. Placeholders are plain instructions («Опиши задачу — агент сам напишет код», «Что сделать дальше?»). Toolbar inside: attach, project chip, access mode, model picker (`--text`, 500), mic, send.

### Live status (signature)
While the agent works, the hippo sits at the end of the thread, right under the latest work-log step, like the next row of the log: a 24px hippo centred on the log's icon column (working: hop; waiting for permission or answer: tilt), the current action in `--text` aligned with the step text («Запускает npm test», shell wrappers like `cmd /c` stripped), and a muted tabular timer. In place it is a quiet line with no surface. It is `position: sticky; bottom: 10px`: when the user scrolls up, it sticks above the composer and, via a `scroll-state(stuck: bottom)` container query, becomes a `--menu` pill with a hairline ring and popover shadow. Enters with a 6px rise (.28s). No stop button here: the composer's send button already turns into stop. Speed never goes in this line; it stays in the status line.

### Mods page
«Настройки → Моды»: a hint, a primary «Создать мод с агентом» plus a neutral «Открыть папку модов», then one row per mod (14px/600 name, muted version, switch on the right, 13px `--secondary` description, part tags in the catalog-tag style: «Оформление», «/деплой», «Навык …»). Errors are one `--error` line in plain Russian; when the previous version keeps working it says so. Removal asks inline («Удалить мод в корзину?»). A closing note says mods run no programs and to trust a mod's author. Mod themes load as the last stylesheet and should only override tokens; scoping variables under `.sidebar` recolours just the sidebar.

### Model sources and limits
The «Подписки и лимиты» popover opens with «Источники · <модель>» when the selected model has two or more free sources. Connected sources are listed in the order the router will try them (working, then spent, then without agent tools): 7px tone dot, 13px/600 name with a mint «первый» tag when pinned, a 12px `--secondary` tabular line «~140 ток/с · ответ через 0,9 с», and a third line for the limit («Осталось 198 из 200 в час»; spent limits in `--text`: «Лимит исчерпан, вернётся в 11:00»). Limit text never truncates. The pin action is a quiet text button («Первым» / «Открепить», hover fill), never a bordered pill per row. Unconnected sources collapse into one line «Ещё у модели: OpenRouter, CrowLLM» of mint text links. In the provider list a spent limit shows as a red-dot line plus «Хватило примерно на N запросов»; providers that report nothing say «Остаток не сообщает». The composer pill turns red and reads «лимит вернётся в 11:00» when the current source is spent.

### Source order (settings)
«Порядок источников» in «Модели и подключения»: hint, a «Свой порядок» switch (off = fastest first per model), and when on a hairline-separated list: grip, numbered disc (provider-value index style), name, and 28px «выше/ниже» chevron buttons for the keyboard. Rows drag; the drop point is a 2px mint line.

### Connect queue
The connect wizard leads with a primary «Подключить по очереди» and one muted line on what to do on each site. The queue reuses the connect dialog with a 12.5px tabular «Шаг 2 из 5» eyebrow, three numbered steps with mint markers, and a quiet «Пропустить» link. A copied key is caught and checked, then the next source opens by itself; one toast sums up at the end.

### Work log
Agent actions are quiet 13px `--secondary` rows with muted icons. Repeated actions collapse into one row with a ×N counter (11px, `--hover` tag); while live, only the latest steps show and earlier ones fold under «Ещё N шагов» (12.5px muted, 12px chevron); when the turn ends the whole log folds into one «Работал 2 с · 1 действие» line. Diffs are mono 12px blocks on `--code-surface`.

### Result card (signature)
Files changed in a turn are listed under «Файлы» as cards: `--subtle-surface`, hairline border, 8px radius, 8px padding. For an HTML page the card becomes a grid with a 148px 16:10 page thumbnail (10px radius, top-anchored crop, globe icon if no thumbnail yet) left of the name, +/- counts and actions; clicking it opens the page in the app's browser. Under 720px the thumbnail stacks on top.

### Hippo
Inline SVG mascot (`hippo.tsx`), skin `#3DDC97`, eyes and nostrils hippo-ink. Moods: **idle** breathes and blinks (home, 46px), **working** hops and sways, **waiting** tilts its head. All pure CSS keyframes; reduced motion freezes it.

### Menus and dialogs
Popovers on `--menu`, 12px radius, 8px padding, popover shadow; options 8px radius with `--mint-hover` highlight. Long lists end in a mint «Показать ещё» text link. Dialogs: 420px, 24px padding, 12px radius, over a scrim.

## Do's and Don'ts

### Do:
- **Do** use theme variables for every color and check both light and dark.
- **Do** write sizes as `calc(Npx * var(--font-scale, 1))`.
- **Do** keep mint fills to primary action, selection and live state; use `--mint` for green text and strokes.
- **Do** show live agent state in the graphite capsule and results as cards; keep the log collapsed and quiet.
- **Do** add motion only in CSS/SVG and give every animation a `prefers-reduced-motion` off switch.
- **Do** write UI copy in plain Russian, sentence case, with «ёлочки» quotes.

### Don't:
- **Don't** bundle fonts or load web fonts; SF and SF Symbols cannot ship on Windows/Linux.
- **Don't** add a second filled accent color or put white text on mint.
- **Don't** add Mica/vibrancy/translucent window material until it is verified on real Windows 11 and macOS.
- **Don't** add heavy UI frameworks, icon fonts, raster icon sets or large assets; icons are inline SVG.
- **Don't** shadow flat in-page surfaces; shadows are for floating layers only.
- **Don't** put speed, token counts or model names in the live capsule; they live in the status line.
