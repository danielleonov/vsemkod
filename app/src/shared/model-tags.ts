import { personalProviders, type PersonalKind, type PersonalModel } from "./providers";

export { isUncensored } from "./uncensored";

const subscriptionIds = new Set(["github-copilot", "openai", "xai"]);

/** Своя модель — подписка, кодинг-план, платный ключ или свой поставщик. «free» — бесплатная модель из списка провайдера (до объединения с каталогом). */
/** Семейства сильных моделей для кода: из сотен моделей агрегатора сначала показываем эти, по одной-две на семейство. */
const featuredFamilies = [
  /claude-(?:opus|sonnet)/, /gpt-(?:[5-9]|\d{2})(?!.*(?:nano|mini|chat|image|audio|oss))/, /gemini-(?:[3-9]|\d{2})[\w.-]*-(?:pro|flash)(?!.*(?:image|tts|lite))/,
  /deepseek-(?:v[4-9]|r[2-9])/, /qwen[\d.]*-?(?:\d+b-)?(?:a\d+b-)?coder|qwen3\.[5-9]/, /kimi-k[2-9]/, /glm-[5-9]/, /grok-(?:code|[4-9])/,
  /minimax-m[2-9]/, /devstral|codestral/, /gpt-oss-120b/, /mimo|longcat|ernie-5/
];

type Pickable = { name: string; upstreamId?: string; id: string; released?: number };

export function featuredModels<T extends Pickable>(models: T[], limit = 8): T[] {
  const picked: T[] = [];
  const key = (model: T) => (model.upstreamId ?? model.id).toLowerCase();
  for (const family of featuredFamilies) {
    const members = models.filter(model => family.test(key(model)) && !picked.includes(model))
      .sort((a, b) => key(b).localeCompare(key(a), "en", { numeric: true }));
    picked.push(...members.slice(0, 2));
    if (picked.length >= limit) break;
  }
  return picked.slice(0, limit);
}

const fastSuffix = /(?:\s+|-)fast$/i;
const baseName = (name: string) => name.replace(fastSuffix, "").trim().toLowerCase();
const numeric = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** «GPT-6.2 Sol Fast» — та же GPT-6.2 Sol в быстром режиме. В коротком списке двойник не нужен, как и в Codex. */
export function isFastTwin(model: Pickable, models: readonly Pickable[]) {
  if (!fastSuffix.test(model.name)) return false;
  const base = baseName(model.name);
  return models.some(other => other !== model && other.name.trim().toLowerCase() === base);
}

/** Новее — выше: по дате выхода, без неё — по номеру версии в названии. Быстрый двойник стоит сразу под основной моделью. */
export function newestFirst<T extends Pickable>(models: readonly T[]): T[] {
  const released = new Map<string, number>();
  for (const model of models) {
    const base = baseName(model.name);
    released.set(base, Math.max(released.get(base) ?? 0, model.released ?? 0));
  }
  return [...models].sort((a, b) => {
    const left = baseName(a.name), right = baseName(b.name);
    return released.get(right)! - released.get(left)! || numeric.compare(right, left)
      || Number(fastSuffix.test(a.name)) - Number(fastSuffix.test(b.name));
  });
}

/**
 * Короткий список группы «Мои». Подписка и кодинг-план — самые новые модели без быстрых двойников, как в Codex.
 * Ключ агрегатора на сотни моделей — сначала модели из каталога vsemkod с лучшей оценкой, затем сильные семейства для кода.
 */
export function topModels<T extends Pickable>(models: readonly T[], options: { limit?: number; newest?: boolean; score?: (model: T) => number | undefined } = {}): T[] {
  const limit = options.limit ?? 7;
  const pool = models.filter(model => !isFastTwin(model, models));
  const picked: T[] = [];
  const add = (list: readonly T[], cap = limit) => {
    for (const model of list) if (picked.length < cap && !picked.includes(model)) picked.push(model);
  };
  if (options.newest) {
    add(newestFirst(pool));
    return picked;
  }
  const score = options.score;
  if (score) add(pool.flatMap(model => {
    const value = score(model);
    return value === undefined ? [] : [{ model, value }];
  }).sort((a, b) => b.value - a.value).map(({ model }) => model), Math.ceil(limit / 2));
  add(featuredModels(pool, limit));
  add(newestFirst(pool));
  return picked;
}

/** «deepseek/deepseek-v4.1-flash:free» → «deepseek-v4.1-flash»: так модель ключа узнаётся в каталоге. */
export function modelSlug(id: string) {
  return id.toLowerCase().replace(/:[^/]*$/, "").split("/").pop() ?? "";
}

export function personalKind(model: PersonalModel, catalogProviders: readonly string[]): PersonalKind | "free" {
  if (model.kind) return model.kind;
  if (subscriptionIds.has(model.providerId)) return "subscription";
  if (model.providerId === "opencode") return "zen";
  if (catalogProviders.includes(model.providerId)) return "free";
  if (model.providerId === "custom-api" || model.providerId.startsWith("custom-")) return "custom";
  return personalProviders.find(provider => provider.id === model.providerId)?.kind ?? "api";
}

/** Адрес из документации часто вставляют целиком: …/v1/chat/completions. Оставляем базу. */
export function customBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "").replace(/\/(?:chat\/completions|completions|models)$/i, "").replace(/\/+$/, "");
}
