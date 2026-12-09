import { z } from "zod";
import { providers } from "../registry/providers.js";
import { requestJson } from "./common.js";
import type { Observation, SourceResult } from "./common.js";

// https://blockrun.ai/api/v1/models — billing_mode "free" означает бесплатный пул без ключа.
// capabilities.tools бывает null у моделей, которые инструменты реально поддерживают (проба 09.12.2026),
// поэтому поддержкой считаем всё, кроме явного false.
const blockrunModels = z.object({
  data: z.array(z.object({
    id: z.string().min(1).max(250),
    name: z.string().nullish(),
    context_window: z.number().int().nonnegative().nullish(),
    capabilities: z.object({ tools: z.boolean().nullish() }).nullish(),
    billing_mode: z.string().nullish(),
  })),
});

export function parseBlockrun(input: unknown): Observation[] {
  return blockrunModels.parse(input).data
    .filter((model) => model.billing_mode === "free")
    .map((model) => ({
      providerId: "blockrun",
      providerModelId: model.id,
      confidence: "structured" as const,
      source: "blockrun:/api/v1/models",
      name: model.name?.trim() || undefined,
      supportsTools: model.capabilities?.tools ?? true,
      contextWindow: model.context_window || undefined,
    }));
}

export async function fetchBlockrun(): Promise<SourceResult> {
  const response = await requestJson(providers.blockrun.baseUrl + "/models");
  return { id: "blockrun", observations: parseBlockrun(response) };
}