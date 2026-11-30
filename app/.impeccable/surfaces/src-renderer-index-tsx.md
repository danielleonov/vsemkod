---
version: 1
slug: "src-renderer-index-tsx"
primary_target: "src/renderer/index.tsx"
related_targets: ["src/renderer/styles.css","src/renderer/chat.tsx"]
---

## Scope

Whole desktop app shell (sidebar, chat, composer, panels, menus). Mode: Operate. Audience: Russian-speaking newcomers on Windows who describe tasks in words and judge results in the built-in browser.

## Direction contract

THESIS: vsemkod feels like a native app of the system it runs on — Windows 11 / macOS quality of type, material and calm — while the agent's work is shown as one living status capsule instead of a scrolling log. It refuses the category default of a grey web page with a terminal-like transcript.

OWN-WORLD: system faces (Segoe UI Variable on Windows, SF via -apple-system on macOS), 13px UI, 15px reading text; near-white ground, mint-tinted sidebar material (Mica/vibrancy where the OS offers it, a solid mint-grey tint elsewhere); hairline separators; mint #3DDC97 only for selection, primary action and live state; dark ink #1d1d1f; graphite capsule for live activity; large-radius capsule composer.

STORY: the user picks a project, types a plain request, watches the hippo capsule say what the agent is doing, then opens the result card with a preview of the page it built.

FIRST VIEWPORT: left sidebar (projects in user order, chats under each); centre chat column 760px max; graphite capsule in the chat header centre while working (hippo, current action, timer, stop); speed stays in the status line under the composer; composer capsule pinned bottom; status line under it.

FORM: user-pinned direction "А + карточка из Б" (Apple-native shell plus result preview card); the concept roll was skipped because a user-pinned direction beats the roll. Native window material (Mica/vibrancy) deferred: not verifiable on the owner's Windows 10 machine; solid mint-grey sidebar ships.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
