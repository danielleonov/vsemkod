import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, test, vi } from "vitest";
import bundled from "../resources/catalog.json";
import { FileKeys } from "../src/cli/file-keys";
import { ConnectService } from "../src/main/connect-service";
import type { KeyStore } from "../src/main/key-store";
import { Router } from "../src/main/router";
import { ProviderHealth } from "../src/main/router/health";
import { automaticModels, defaultModel, topFreeModels } from "../src/shared/catalog";
import { catalogSchema, type Catalog } from "../src/shared/catalog-schema";
import type { Benchmarks } from "../src/shared/benchmarks";
import { modelOptions } from "../src/renderer/models";

vi.mock("../src/renderer/window-controls", () => ({ WindowControls: () => null }));

test("показывает найденные и basic модели только по признаку «без цензуры»", () => {
  const base = catalogSchema.parse(bundled);
  const model = base.models[0];
  const offer = base.offers.find(entry => entry.providerId === "kilo")!;
  const catalog: Catalog = {
    ...base, models: [
      { ...model, id: "x-ordinary", origin: "discovered" },
      { ...model, id: "x-model-heretic", origin: "discovered" },
      { ...model, id: "weak", tier: "basic" },
      { ...model, id: "uncensored-weak", tier: "basic" },
      { ...model, id: "standard", tier: "good" },
    ],
    offers: [],
  };
  catalog.offers = catalog.models.map(item => ({
    ...offer, modelId: item.id, providerModelId: item.id === "standard" ? "alias-abliterated" : item.id,
    expiresAt: null, supportsTools: true, status: "active",
  }));
  catalog.offers.push({ ...catalog.offers[1], providerId: "openrouter" });
  const options = modelOptions({ catalog, connected: ["kilo"], personal: [], subscriptions: [], personalModels: [], zenModels: [] });
  expect(options.map(item => item.model.id)).toEqual(["x-model-heretic", "standard", "uncensored-weak"]);
  expect(options[0].available.map(item => item.provider.id)).toEqual(["kilo"]);
  expect(options[0].locked.map(item => item.provider.id)).toEqual(["openrouter"]);
  expect(automaticModels(catalog)).toEqual([]);
});

test("пикер оставляет топ-10 с реальной квотой, note-only прячет", () => {
  const base = catalogSchema.parse(bundled);
  const keyless = base.providers.find(provider => provider.auth.type === "none")!;
  const keyed = base.providers.find(provider => provider.auth.type === "manual_key" && provider.api === "openai")!;
  const sample = base.models[0];
  const template = base.offers.find(offer => offer.providerId === keyless.id)!;
  const ids = Array.from({ length: 12 }, (_, i) => "model-" + (i + 1));
  const catalog: Catalog = {
    ...base,
    providers: [keyless, keyed],
    models: ids.map((id, i) => ({ ...sample, id, name: "Model " + (i + 1), rank: i + 1, tier: "good", origin: undefined })),
    offers: ids.flatMap((id, i) => [{
      ...template, modelId: id, providerId: i < 5 ? keyless.id : keyed.id, providerModelId: id,
      supportsTools: true, expiresAt: null, status: "active",
      limits: i < 5 ? template.limits : i < 10 ? { rph: 100 } : { note: "у поставщика" },
    }]),
  };
  // 1–5 keyless, 6–10 с числовым лимитом — реальная квота; 11–12 только с note — прячем.
  expect(topFreeModels(catalog).map(model => model.id)).toEqual(ids.slice(0, 10));
  const options = modelOptions({ catalog, connected: [keyless.id], personal: [], subscriptions: [], personalModels: [], zenModels: [] });
  expect(options.map(item => item.model.id)).toEqual(ids.slice(0, 10));
});

test("ставит анонимные быстрые модели перед рейтингом, Ultra оставляет последним", () => {
  const base = catalogSchema.parse(bundled);
  const ids = ["ernie-5.5-flash-preview", "beam-free", "nemotron-3.5-super", "ling-3.2-flash",
    "strong-high", "strong-low", "nemotron-3-ultra", "weak", "uncensored", "x-discovered"];
  const sample = base.models[0];
  const sampleOffer = base.offers.find(offer => offer.providerId === "kilo")!;
  const catalog: Catalog = {
    ...base, models: ids.map((id, rank) => ({
      ...sample, id, rank: id === "strong-high" ? 1000 : rank, origin: id === "x-discovered" ? "discovered" : undefined,
      tier: id === "weak" ? "basic" : "good",
    })), offers: ids.map(id => ({
      ...sampleOffer, modelId: id, providerModelId: id, supportsTools: true, expiresAt: null, status: "active",
    })),
  };
  const benchmarks: Benchmarks = {
    schemaVersion: 1, generatedAt: base.generatedAt,
    source: { name: "Artificial Analysis", url: "https://artificialanalysis.ai/", indexVersion: "5" },
    models: { "strong-high": { index: 60 }, "strong-low": { index: 30 }, "nemotron-3-ultra": { index: 100 } },
  };
  expect(automaticModels(catalog, undefined, benchmarks).map(model => model.id)).toEqual(ids.slice(0, 7));
  for (const id of ids.slice(0, 4)) {
    expect(defaultModel(catalog, undefined, benchmarks)?.id).toBe(id);
    catalog.offers.find(offer => offer.modelId === id)!.supportsTools = false;
  }
  expect(defaultModel(catalog, undefined, benchmarks)?.id).toBe("strong-high");
  expect(defaultModel(catalog)?.id).toBe("strong-low");
});

test("принимает будущие поля провайдера и раздачи и проверяет известные поля", () => {
  const base = catalogSchema.parse(bundled);
  base.providers[0].futureProvider = { value: true };
  base.offers[0].futureOffer = "value";
  const parsed = catalogSchema.parse(base);
  expect(parsed.providers[0].futureProvider).toEqual({ value: true });
  expect(parsed.offers[0].futureOffer).toBe("value");
  const invalid = { ...base, offers: [{ ...base.offers[0], supportsTools: "yes" }] };
  expect(catalogSchema.safeParse(invalid).success).toBe(false);
});

// Cloudflare снят с каталога 2026-11-27 (не подключается у пользователей); поддержка в роутере осталась.
test.skip("Cloudflare сохраняет Account ID и роутит через OpenAI-совместимый адрес", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vsemkod-cloudflare-"));
  const calls: { path?: string; auth?: string; model: string }[] = [];
  const server = createServer(async (req, res) => {
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(chunk);
    calls.push({ path: req.url, auth: req.headers.authorization, model: JSON.parse(Buffer.concat(body).toString()).model });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "pong" }, finish_reason: "stop" }] }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("no test server");
  const originalFetch = fetch;
  vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) => originalFetch(
    String(url).replace("https://api.cloudflare.com", "http://127.0.0.1:" + address.port), init,
  ));
  const catalog = catalogSchema.parse(bundled);
  const cloudflare = catalog.providers.find(provider => provider.id === "cloudflare")!;
  const offer = catalog.offers.find(offer => offer.providerId === cloudflare.id && offer.providerModelId.endsWith("gpt-oss-120b"))!;
  const id = "1234567890abcdef1234567890abcdef";
  const path = join(dir, "keys.json");
  const keys = new FileKeys(path, {});
  const connections = new ConnectService(keys as unknown as KeyStore);
  const router = new Router({
    catalog: () => ({ ...catalog, providers: [cloudflare] }), health: new ProviderHealth(),
    key: providerId => connections.key(providerId), cloudflareAccount: providerId => connections.cloudflareAccount(providerId),
  });
  try {
    await expect(connections.manual(cloudflare, "token", undefined, AbortSignal.timeout(3000), undefined, "../wrong"))
      .rejects.toThrow("Account ID");
    expect(calls).toHaveLength(0);
    await connections.manual(cloudflare, "token", undefined, AbortSignal.timeout(3000), undefined, id);
    await keys.load();
    expect(keys.profile(cloudflare.id)?.accountId).toBe(id);
    expect(connections.connected(catalog)).toContain(cloudflare.id);

    await router.start();
    const result = await fetch(router.baseUrl + "/chat/completions", {
      method: "POST", headers: { authorization: "Bearer " + router.token, "content-type": "application/json" },
      body: JSON.stringify({ model: offer.modelId, messages: [] }),
    });
    expect(result.status).toBe(200);
    expect((await result.json()).choices[0].message.content).toBe("pong");
    expect(catalog.models.find(model => model.id === offer.modelId)?.tier).toBe("basic");
    expect(calls).toEqual(Array(2).fill({
      path: "/client/v4/accounts/" + id + "/ai/v1/chat/completions", auth: "Bearer token", model: offer.providerModelId,
    }));
  } finally {
    vi.unstubAllGlobals();
    await router.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

describe("короткий список моделей большого поставщика", () => {
  it("берёт сильные модели для кода, по две на семейство, без мелких вариантов", async () => {
    const { featuredModels } = await import("../src/shared/model-tags");
    const ids = ["aion-labs/aion-3.0", "anthropic/claude-sonnet-4.5", "anthropic/claude-sonnet-4.6", "anthropic/claude-opus-4.6",
      "anthropic/claude-3-haiku", "openai/gpt-5-nano", "openai/gpt-5.2", "openai/gpt-5.2-codex", "openai/gpt-5.1",
      "google/gemini-3-pro-preview", "google/gemini-3-flash-image", "deepseek/deepseek-v4.1-flash", "qwen/qwen3-coder-480b-a35b",
      "moonshotai/kimi-k3", "z-ai/glm-5.3", "meta-llama/llama-3.1-8b-instruct"];
    const picked = featuredModels(ids.map(id => ({ id, name: id, upstreamId: id }))).map(model => model.id);
    expect(picked).toHaveLength(8);
    expect(picked.slice(0, 2)).toEqual(["anthropic/claude-sonnet-4.6", "anthropic/claude-sonnet-4.5"]);
    expect(picked).toContain("openai/gpt-5.2-codex");
    expect(picked).toContain("google/gemini-3-pro-preview");
    expect(picked).not.toContain("openai/gpt-5-nano");
    expect(picked).not.toContain("google/gemini-3-flash-image");
    expect(picked).not.toContain("aion-labs/aion-3.0");
  });

  it("подписка: семь самых новых моделей без быстрых двойников, как в Codex", async () => {
    const { topModels, newestFirst, isFastTwin } = await import("../src/shared/model-tags");
    const names = ["GPT-5.6 Luna", "GPT-5.6 Luna Fast", "GPT-5.6 Sol", "GPT-5.6 Sol Fast", "GPT-5.6 Terra", "GPT-5.6 Terra Fast",
      "GPT-6 Astra", "GPT-6 Astra Fast", "GPT-6 Luna", "GPT-6 Sol", "GPT-6 Sol Fast", "GPT-6.1 Sol", "GPT-6.1 Sol Fast",
      "GPT-6.1 Terra", "GPT-6.1 Terra Fast", "GPT-6.2 Astra", "GPT-6.2 Astra Fast", "GPT-6.2 Sol", "GPT-6.2 Sol Fast"];
    const models = names.map(name => ({ id: name.toLowerCase().replaceAll(" ", "-"), name }));
    const short = topModels(models, { newest: true, limit: 7 }).map(model => model.name);
    expect(short).toEqual(["GPT-6.2 Sol", "GPT-6.2 Astra", "GPT-6.1 Terra", "GPT-6.1 Sol", "GPT-6 Sol", "GPT-6 Luna", "GPT-6 Astra"]);
    // В полном списке быстрый двойник стоит сразу под своей моделью.
    expect(newestFirst(models).slice(0, 4).map(model => model.name)).toEqual(["GPT-6.2 Sol", "GPT-6.2 Sol Fast", "GPT-6.2 Astra", "GPT-6.2 Astra Fast"]);
    // Без основной модели «Fast» — обычная модель, не двойник.
    expect(isFastTwin({ id: "x", name: "Grok Code Fast" }, [{ id: "x", name: "Grok Code Fast" }])).toBe(false);
  });

  it("подписка: дата выхода важнее номера в названии", async () => {
    const { topModels } = await import("../src/shared/model-tags");
    const models = [{ id: "a", name: "Claude Sonnet 4.6", released: 300 }, { id: "b", name: "GPT-5.2", released: 100 },
      { id: "c", name: "Gemini 3.8 Flash", released: 200 }];
    expect(topModels(models, { newest: true, limit: 2 }).map(model => model.id)).toEqual(["a", "c"]);
  });

  it("ключ агрегатора: сначала модели из каталога с лучшей оценкой, затем сильные семейства", async () => {
    const { topModels, modelSlug } = await import("../src/shared/model-tags");
    const ids = ["anthropic/claude-opus-5", "openai/gpt-6.2", "openai/gpt-6.2-fast", "deepseek/deepseek-v4.1-flash", "z-ai/glm-5.3",
      "google/gemma-4-31b-it", "meta-llama/llama-3.1-8b-instruct", "aion-labs/aion-3.0"];
    const index: Record<string, number> = { "deepseek-v4.1-flash": 52, "glm-5.3": 58, "gemma-4-31b-it": 30 };
    const models = ids.map(id => ({ id, name: id, upstreamId: id }));
    const short = topModels(models, { limit: 5, score: model => index[modelSlug(model.upstreamId)] }).map(model => model.id);
    expect(short.slice(0, 3)).toEqual(["z-ai/glm-5.3", "deepseek/deepseek-v4.1-flash", "google/gemma-4-31b-it"]);
    expect(short).toContain("anthropic/claude-opus-5");
    expect(short).toContain("openai/gpt-6.2");
    expect(short).not.toContain("openai/gpt-6.2-fast");
    expect(modelSlug("deepseek/deepseek-v4.1-flash:free")).toBe("deepseek-v4.1-flash");
  });
});
