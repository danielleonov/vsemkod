import { BrowserWindow, session } from "electron";
import { pathToFileURL } from "node:url";

/**
 * Превью страницы для карточки результата: скрытое окно в песочнице рисует HTML из проекта, снимок уменьшается до JPEG.
 * Без Node, без звука, без переходов и новых окон; одно окно за раз, кеш по пути и времени изменения.
 */
const cache = new Map<string, string>();
let queue: Promise<unknown> = Promise.resolve();

export function pageThumbnail(path: string, modified: number): Promise<string | null> {
  const key = path + "\u0000" + modified;
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  const job = queue.then(() => render(path)).then(image => {
    if (image) {
      cache.set(key, image);
      if (cache.size > 40) cache.delete(cache.keys().next().value!);
    }
    return image;
  }, () => null);
  queue = job.catch(() => undefined);
  return job;
}

async function render(path: string): Promise<string | null> {
  const window = new BrowserWindow({
    show: false, width: 1280, height: 800, paintWhenInitiallyHidden: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, offscreen: false,
      session: session.fromPartition("vsemkod-thumbnails"), backgroundThrottling: false, spellcheck: false
    }
  });
  const contents = window.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const target = pathToFileURL(path).href;
  contents.on("will-navigate", event => { if (event.url !== target) event.preventDefault(); });
  const timeout = setTimeout(() => { if (!window.isDestroyed()) window.destroy(); }, 10_000);
  try {
    await contents.loadURL(target);
    // Игры и анимации рисуют первый кадр не сразу.
    await new Promise(resolve => setTimeout(resolve, 900));
    if (window.isDestroyed()) return null;
    const image = await contents.capturePage();
    if (image.isEmpty()) return null;
    return "data:image/jpeg;base64," + image.resize({ width: 480, quality: "good" }).toJPEG(72).toString("base64");
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    if (!window.isDestroyed()) window.destroy();
  }
}
