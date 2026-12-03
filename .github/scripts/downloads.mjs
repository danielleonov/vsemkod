// Вписывает в собранный сайт, сколько раз скачали vsemkod: установщики Windows, macOS, Linux
// и терминальную версию из всех релизов. Файлы автообновления (latest*.yml, .blockmap, .zip)
// и контрольные суммы не считаются. Если GitHub не ответил, счётчик на сайте просто не показывается,
// а сборка сайта продолжается.
import { readFile, writeFile } from "node:fs/promises";

const page = process.argv[2] ?? "_site/index.html";
const repo = process.env.GITHUB_REPOSITORY || "danielleonov1488-ship-it/vsemkod";
const token = process.env.GITHUB_TOKEN;
const PLACEHOLDER = 'data-downloads=""';
const COUNTED = /\.(exe|dmg|AppImage)$|^vsemkod-cli-[a-z]+-[a-z0-9]+$/;

async function totalDownloads() {
  let total = 0;
  for (let number = 1; number <= 20; number++) {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${number}`, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "vsemkod-pages",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`GitHub ответил ${response.status}`);
    const releases = await response.json();
    for (const release of releases) {
      if (release.draft) continue;
      for (const asset of release.assets ?? []) {
        if (COUNTED.test(asset.name)) total += asset.download_count ?? 0;
      }
    }
    if (releases.length < 100) return total;
  }
  return total;
}

try {
  const html = await readFile(page, "utf8");
  if (!html.includes(PLACEHOLDER)) throw new Error(`в ${page} нет ${PLACEHOLDER}`);
  const total = await totalDownloads();
  await writeFile(page, html.replaceAll(PLACEHOLDER, `data-downloads="${total}"`));
  console.log(`Скачиваний: ${total}`);
} catch (error) {
  console.warn(`Счётчик скачиваний пропущен: ${error.message}`);
}
