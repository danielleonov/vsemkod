# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: Russian-speaking newcomers with no programming experience ("вайбкодеры"). They describe a task in words — a game, a landing page, a bot — and expect the agent to write and run the code. They rarely read code or diffs; they judge the result in the built-in browser. Most work on Windows laptops and PCs; macOS and Linux are secondary. Many are in Russia, so availability of a source from Russia matters; the app also serves users outside Russia.

## Product Purpose

vsemkod is a free, open-source desktop AI coding agent (Electron app plus a CLI) that works on free models. A user downloads it and starts working without paying; the app routes requests across free sources and connects more of them in a few clicks. Success: a newcomer gets a working result from a plain-language request, without registering anywhere at the start and without hitting a dead end when one source runs out.

## Positioning

Free coding agent in the class of Claude Code / Codex desktop apps, built on the OpenCode engine and its own router over free model sources. The difference: zero cost, zero login on first launch (anonymous free sources), automatic switching between free sources, and a Russian-first interface for people who do not code.

## Operating Context

- Main loop: pick a project folder, describe the task in chat, the agent edits files and runs commands, the user checks the result in the built-in browser and asks for fixes.
- Access modes for agent actions: «Только чтение», «Спрашивать», «Правки без вопросов», «Полный доступ».
- Model picker with free models, uncensored models, and the user's own keys/subscriptions; automatic model/source switching.
- Side panels: built-in browser with tabs, files, terminal, changes; templates for new projects; publishing; worktrees; remote access from a phone; schedules; Telegram bot; voice input.
- Free-source limits are small and vary; status of the current source, speed (tokens/s) and limits are shown under the composer.

## Capabilities and Constraints

- Electron 45 + React 19 renderer, plain CSS (styles.css, panels.css); light and dark themes; font scale setting.
- The client must stay light: no heavy UI frameworks or large asset bundles.
- Apple system fonts (SF Pro) and SF Symbols may not be bundled into a Windows/Linux app by license; the Apple look must come from system font stacks and open-licensed equivalents.
- Free-source facts in the UI (limits, regions, data use) must stay truthful; unknown limits are shown as unknown.

## Brand Commitments

- The hippo mascot is the app's main sign (logo in brand/logo.svg; animated in the app).
- Mint green #3DDC97 stays the brand accent.
- The whole interface is in Russian, in plain words.
- Visual reference volunteered by the owner: Apple-level typography and polish ("эпловские шрифты и дизайны").

## Evidence on Hand

- Logo and wordmark: brand/logo.svg, brand/logo-wordmark.svg, brand/avatar.png.
- Earlier screen previews: design-preview/*.png.
- No user testimonials, usage numbers or press to cite; do not invent them.

## Product Principles

1. A newcomer must never need to understand models, keys or tokens to get a first result.
2. Never a dead end: when a source fails, the app switches or says plainly what to do next.
3. Honest about free sources: limits, regions and data use are shown as they are.
4. Light and fast on an ordinary Windows laptop.
5. Calm, friendly tone; the hippo carries personality, the interface stays out of the way.
