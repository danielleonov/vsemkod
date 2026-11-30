import { personalProviders, type PersonalKind, type PersonalModel } from "./providers";

export { isUncensored } from "./uncensored";

const subscriptionIds = new Set(["github-copilot", "openai", "xai"]);

/** Своя модель — подписка, кодинг-план, платный ключ или свой поставщик. «free» — бесплатная модель из списка провайдера (до объединения с каталогом). */
/** Семейства сильных моделей для кода: из сотен моделей агрегатора сначала показываем эти, по одной-две на семейство. */
const featuredFamilies = [
  /claude-(?:opus|sonnet)/, /gpt-5(?!.*(?:nano|mini|chat|image|audio))/, /gemini-(?:[3-9]|\d{2})[\w.-]*-(?:pro|flash)(?!.*(?:image|tts|lite))/,
  /deepseek-(?:v[4-9]|r[2-9])/, /qwen[\d.]*-?(?:\d+b-)?(?:a\d+b-)?coder|qwen3\.[5-9]/, /kimi-k[2-9]/, /glm-[5-9]/, /grok-(?:code|[4-9])/,
  /minimax-m[2-9]/, /devstral|codestral/, /gpt-oss-120b/, /mimo|longcat|ernie-5/
];

export function featuredModels<T extends { name: string; upstreamId?: string; id: string }>(models: T[], limit = 8): T[] {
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
