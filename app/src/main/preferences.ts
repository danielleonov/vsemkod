import { voiceDefaults, voiceLanguages, voiceModels } from "../shared/voice";
import { z } from "zod";
import { accessModes } from "../shared/workspace";

export const preferenceDefaults = {
  ...voiceDefaults,
  auto: true, clipboard: false, catalogUpdates: true, theme: "system", fontSize: "normal", ambientBg: "calm",
  defaultAccess: "ask", fullAccessConfirmed: false, busyEnter: "queue",
  connectionWizardSeen: false, openAtLogin: false, autoUpdate: true, trayHintShown: false, notifications: true, notificationSound: true, keepAwake: false, panelWidth: 360, agentSteps: 0, webSearch: false,
  /** Сколько минут ждать первый токен от модели на этом компьютере или в локальной сети. */
  localWaitMinutes: 20
} as const;

export const preferencesSchema = z.object({
  directory: z.string().min(1), auto: z.boolean(), clipboard: z.boolean(), catalogUpdates: z.boolean(),
  theme: z.enum(["system", "dark", "light"]), fontSize: z.enum(["small", "normal", "large"]),
  ambientBg: z.enum(["off", "calm", "normal"]).optional(),
  defaultAccess: z.enum(accessModes), fullAccessConfirmed: z.boolean(), busyEnter: z.enum(["queue", "interrupt"]),
  connectionWizardSeen: z.boolean().optional(),
  closeToTray: z.boolean().optional(), openAtLogin: z.boolean().optional(), autoUpdate: z.boolean().optional(), trayHintShown: z.boolean().optional(),
  notifications: z.boolean(), notificationSound: z.boolean(), keepAwake: z.boolean(),
  panelWidth: z.number().int().min(260).max(700), agentSteps: z.number().int().min(0).max(200), webSearch: z.boolean(),
  localWaitMinutes: z.number().int().min(1).max(120).optional(),
  voiceModel: z.enum(voiceModels).optional(),
  voiceLanguage: z.string().refine(value => value === "auto" || voiceLanguages.includes(value)).optional(),
  voiceSilence: z.union([z.literal(0), z.literal(10), z.literal(30)]).optional(),
  voiceDevice: z.string().max(512).optional(),
  voiceGroq: z.boolean().optional(),
  /** Порядок источников, заданный вручную (ID провайдеров); пусто — сначала самый быстрый. */
  sourceOrder: z.array(z.string().min(1).max(80)).max(100).optional(),
  /** Источник, закреплённый первым для модели: modelId → ID провайдера. */
  modelSources: z.record(z.string().min(1).max(200), z.string().min(1).max(80))
    .refine(value => Object.keys(value).length <= 300).optional()
});

export function migratePreferences(input: Partial<z.infer<typeof preferencesSchema>>, directory: string) {
  return { ...preferenceDefaults, directory, ...input };
}
