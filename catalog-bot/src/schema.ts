import { z } from "zod";

// pollinations — keyless-источник в offline-каталоге: единый бесплатный пул вместе с kilo.
export const legacyProviderIds = ["openrouter", "kilo", "numes", "runcrate", "zai", "modelscope", "groq", "pollinations"] as const;
export const providerIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/);
export const tierSchema = z.enum(["top", "good", "new", "basic"]);
export const confidenceSchema = z.enum(["structured", "page", "news"]);
export const dateSchema = z.iso.datetime({ offset: true });

export const limitsSchema = z.object({
  rpm: z.int().positive().optional(),
  rph: z.int().positive().optional(),
  rpd: z.int().positive().optional(),
  tpm: z.int().positive().optional(),
  tpd: z.int().positive().optional(),
  concurrent: z.int().positive().optional(),
  note: z.string().optional(),
  allModelsFree: z.boolean().optional(),
}).strict();

export const modelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  vendor: z.string().min(1),
  tier: tierSchema,
  description: z.string().min(1),
  contextWindow: z.int().positive(),
  capabilities: z.array(z.enum(["code", "tools", "reasoning", "vision"])),
  rank: z.int().nonnegative(),
}).strict();

const httpUrl = z.url({ protocol: /^https?$/ });
export const providerSchema = z.object({
  id: providerIdSchema,
  name: z.string().min(1),
  api: z.enum(["openai", "anthropic"]),
  baseUrl: httpUrl,
  auth: z.discriminatedUnion("type", [
    z.object({ type: z.literal("none") }).strict(),
    z.object({ type: z.literal("oauth_pkce"), authorizeUrl: httpUrl, exchangeUrl: httpUrl }).strict(),
    z.object({ type: z.literal("device_code"), authorizeUrl: httpUrl, exchangeUrl: httpUrl }).strict(),
    z.object({ type: z.literal("manual_key") }).strict(),
    z.object({ type: z.literal("cloudflare") }).strict(),
  ]),
  loginMethods: z.array(z.string().min(1)),
  signupUrl: httpUrl,
  keyPageUrl: httpUrl.nullable(),
  keyPattern: z.string().nullable(),
  clicksToConnect: z.int().nonnegative(),
  freeLimits: limitsSchema,
  dataPolicy: z.string(),
  termsUrl: httpUrl,
  notes: z.string(),
  trust: z.literal("community").optional(),
}).strict();

export const offerSchema = z.object({
  modelId: z.string().min(1),
  providerId: providerIdSchema,
  providerModelId: z.string().min(1),
  free: z.literal(true),
  promo: z.boolean(),
  expiresAt: dateSchema.nullable(),
  supportsTools: z.boolean(),
  contextWindow: z.int().nonnegative(),
  limits: limitsSchema,
  status: z.enum(["active", "unverified", "degraded", "ended"]),
  confidence: confidenceSchema,
  sources: z.array(z.string().min(1)).min(1),
  firstSeen: dateSchema,
  lastSeen: dateSchema,
  lastVerified: dateSchema.nullable(),
  verifiedAt: dateSchema.optional(),
  reviewBy: dateSchema.optional(),
}).strict();

export const candidateSchema = offerSchema.extend({
  suggestedTier: tierSchema.optional(),
  suggestedDescription: z.string().min(1).max(240).optional(),
});

export const catalogSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: dateSchema,
  models: z.array(modelSchema),
  providers: z.array(providerSchema),
  offers: z.array(offerSchema),
  candidates: z.array(candidateSchema),
}).strict().superRefine((catalog, ctx) => {
  const unique = (values: string[], field: string) => {
    if (new Set(values).size !== values.length) {
      ctx.addIssue({ code: "custom", path: [field], message: "Повторяющийся идентификатор" });
    }
  };
  const models = new Set(catalog.models.map(({ id }) => id));
  const providers = new Set(catalog.providers.map(({ id }) => id));
  unique(catalog.models.map(({ id }) => id), "models");
  unique(catalog.providers.map(({ id }) => id), "providers");
  unique([...catalog.offers, ...catalog.candidates].map(offerKey), "offers/candidates");

  for (const field of ["offers", "candidates"] as const) {
    for (const [i, offer] of catalog[field].entries()) {
      const check = (ok: boolean, message: string) => {
        if (!ok) ctx.addIssue({ code: "custom", path: [field, i], message });
      };
      check(providers.has(offer.providerId), "Неизвестный провайдер");
      check(Date.parse(offer.firstSeen) <= Date.parse(offer.lastSeen), "Некорректный порядок дат наблюдений");
      if (offer.verifiedAt || offer.reviewBy || offer.sources.includes("registry:" + offer.providerId)) {
        check(!!offer.verifiedAt && !!offer.reviewBy &&
          Date.parse(offer.verifiedAt) < Date.parse(offer.reviewBy), "Некорректный срок перепроверки реестра");
      }
      if (field === "offers") {
        check(models.has(offer.modelId), "Модели нет в реестре");
        check(offer.confidence !== "news" || offer.lastVerified !== null, "Предложение из новостей требует проверки");
      }
    }
  }
});

export const changeSchema = z.object({
  type: z.enum(["offer_added", "offer_ended", "offer_changed", "candidate_added", "model_tier_changed"]),
  date: dateSchema,
  text: z.string().min(1),
  modelId: z.string().min(1),
  providerId: providerIdSchema.optional(),
  providerModelId: z.string().min(1).optional(),
}).strict();
export const changesSchema = z.array(changeSchema).max(200);

const radarModelSchema = z.object({
  source: z.literal("opencode-zen"),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  contextWindow: z.int().nonnegative(),
  tools: z.boolean(),
  free: z.literal(true),
  firstSeen: dateSchema,
  lastSeen: dateSchema,
  active: z.boolean(),
}).strict();

export const freeListSectionSchema = z.enum(["provider_api", "inference_provider"]);
const providerHeadingSchema = z.object({
  name: z.string().min(1),
  section: freeListSectionSchema,
});
export const freeListProviderSchema = providerHeadingSchema.extend({
  url: z.url({ protocol: /^https$/ }),
}).strict();
const radarProviderSchema = providerHeadingSchema.extend({
  firstSeen: dateSchema,
  source: z.literal("awesome-free-llm-apis"),
}).strict();

const radarFreeLlmProviderSchema = z.object({
  provider: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  baseUrl: z.url({ protocol: /^https$/ }),
  signup: z.enum(["no", "registration"]),
  rateLimit: z.string(),
  keyHelpUrl: z.url({ protocol: /^https$/ }).optional(),
  models: z.array(z.object({
    id: z.string().min(1),
    catalogModelId: z.string().min(1),
  }).strict()).min(1),
  firstSeen: dateSchema,
}).strict();

export const discoveredInputSchema = z.object({
  id: providerIdSchema,
  name: z.string().min(1).max(200),
  baseUrl: httpUrl.nullable(),
  signupUrl: httpUrl.nullable(),
  models: z.array(z.string().min(1).max(250)),
  endsAt: dateSchema.nullable(),
  sources: z.array(httpUrl).min(1),
  limits: limitsSchema.optional(),
}).strict();

const discoveredSchema = discoveredInputSchema.extend({
  probe: z.object({
    at: dateSchema.nullable(),
    status: z.enum(["pending", "watching", "available", "key-required", "unreachable", "dead"]),
    tools: z.boolean().nullable(),
    authenticated: z.boolean().optional(),
  }).strict(),
  probedModel: z.string().min(1).optional(),
});

export type DiscoveredInput = z.infer<typeof discoveredInputSchema>;
export type Discovered = z.infer<typeof discoveredSchema>;

export const radarSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: dateSchema,
  models: z.array(radarModelSchema),
  providers: z.array(radarProviderSchema).optional(),
  freeLlm: z.array(radarFreeLlmProviderSchema).optional(),
  discovered: z.array(discoveredSchema).optional(),
}).strict();

export type ProviderId = z.infer<typeof providerIdSchema>;
export type Provider = z.infer<typeof providerSchema>;
export type Model = z.infer<typeof modelSchema>;
export type Offer = z.infer<typeof offerSchema>;
export type Candidate = z.infer<typeof candidateSchema>;
export type Catalog = z.infer<typeof catalogSchema>;
export type Change = z.infer<typeof changeSchema>;
export type Limits = z.infer<typeof limitsSchema>;
export type Radar = z.infer<typeof radarSchema>;
export type RadarProvider = z.infer<typeof radarProviderSchema>;
export type RadarFreeLlmProvider = z.infer<typeof radarFreeLlmProviderSchema>;
export type FreeListProvider = z.infer<typeof freeListProviderSchema>;
export type RadarModel = z.infer<typeof radarModelSchema>;
export type RadarObservation = Omit<RadarModel, "firstSeen" | "lastSeen" | "active">;

export function offerKey(offer: Pick<Offer, "providerId" | "providerModelId">): string {
  return offer.providerId + ":" + offer.providerModelId;
}
