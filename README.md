<p align="center">
  <img src="brand/logo-wordmark.svg" alt="vsemkod" height="56">
</p>

<p align="center"><b>Бесплатный AI‑кодинг для всех.</b><br>
Топовые нейронки, которые прямо сейчас раздают бесплатно, — в одном приложении. Подключение в один клик.</p>

<p align="center"><a href="https://vsemkod.ru">vsemkod.ru</a></p>

---

## Что это

**vsemkod** — открытое десктоп-приложение для вайбкодинга: выбираешь папку, пишешь задачу — агент сам читает проект, пишет код и запускает его.

- Только бесплатные топовые модели: Kimi, GLM, DeepSeek, Nemotron, Qwen и другие.
- Бот-каталог круглосуточно ищет новые бесплатные раздачи — они сами появляются в приложении.
- Каждый пользователь работает на своих бесплатных квотах: подключение провайдера в один клик, без подписок.
- Модель упёрлась в лимит — vsemkod сам переключится на другого провайдера или на следующую лучшую модель.
- Чаты и ключи хранятся только на твоём компьютере.

## Установка

- **Windows (PowerShell):** `irm https://vsemkod.ru/install.ps1 | iex`
- **macOS и Linux:** `curl -fsSL https://vsemkod.ru/install.sh | sh`
- Или скачайте установщик со страницы [релизов](https://github.com/danielleonov1488-ship-it/vsemkod/releases/latest).

**Mac пишет «Приложение повреждено»?** Нажмите «Отменить» и посмотрите [короткую инструкцию для Mac](MACOS.md) — это две минуты.

## Состав репозитория

| Папка | Что внутри | Статус |
|---|---|---|
| [`catalog-bot/`](catalog-bot) | Бот, который собирает каталог бесплатных моделей → [`catalog-bot/data/catalog.json`](catalog-bot/data/catalog.json) | ✅ работает, обновляется каждые 30 минут через GitHub Actions |
| [`app/`](app) | Десктоп-приложение (Electron + движок OpenCode) | ✅ [релизы](https://github.com/danielleonov1488-ship-it/vsemkod/releases/latest) для Windows, macOS и Linux |
| [`site/`](site) | Лендинг [vsemkod.ru](https://vsemkod.ru) | ✅ GitHub Pages, пересобирается после каждого обновления каталога |
| [`brand/`](brand) | Логотип и аватар | ✅ |

## Каталог бесплатных моделей

Актуальный файл: [`catalog-bot/data/catalog.json`](catalog-bot/data/catalog.json), лента изменений — [`changes.json`](catalog-bot/data/changes.json). Как устроен бот и как запустить его у себя — в [`catalog-bot/README.md`](catalog-bot/README.md).

## Лицензия

[MIT](LICENSE).
