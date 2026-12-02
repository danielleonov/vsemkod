import type { Provider } from "./catalog-schema";

/**
 * Провайдеры с официальным входом OAuth PKCE, который выдаёт приложению ключ API пользователя.
 * Адреса зашиты в приложение: каталог может только включить вход, но не подменить, куда уйдёт код.
 * OpenRouter: https://openrouter.ai/docs/guides/overview/auth/oauth
 * BazaarLink: https://bazaarlink.ai/en/docs/oauth-pkce
 */
export const oauthEndpoints: Readonly<Partial<Record<string, { authorizeUrl: string; exchangeUrl: string }>>> = {
  openrouter: { authorizeUrl: "https://openrouter.ai/auth", exchangeUrl: "https://openrouter.ai/api/v1/auth/keys" },
  bazaarlink: { authorizeUrl: "https://bazaarlink.ai/auth", exchangeUrl: "https://bazaarlink.ai/api/v1/auth/keys" }
};

/** Адреса входа в браузере для провайдера каталога или undefined, если вход только по ключу. */
export function oauthFor(provider: Pick<Provider, "id" | "auth">) {
  const known = oauthEndpoints[provider.id];
  if (!known) return;
  if (provider.auth.type === "manual_key") return known;
  if (provider.auth.type === "oauth_pkce" && provider.auth.authorizeUrl === known.authorizeUrl &&
    provider.auth.exchangeUrl === known.exchangeUrl) return known;
}
