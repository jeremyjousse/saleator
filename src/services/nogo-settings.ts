import { z } from 'zod';

export const DEFAULT_NOGO_REQUIRED_PHRASE = '🚨 PAS DE VINTED GO 🚨';
export const DEFAULT_NOGO_REFUSAL_MESSAGE =
  'Bonjour, je ne peux pas accepter une livraison avec Vinted Go. Merci pour votre compréhension.';

export const NoGoSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  requiredPhrase: z
    .string()
    .trim()
    .min(1, 'La phrase requise ne peut pas être vide.')
    .max(160)
    .default(DEFAULT_NOGO_REQUIRED_PHRASE),
  refusalMessage: z
    .string()
    .trim()
    .min(1, 'Le message de refus ne peut pas être vide.')
    .max(1000)
    .default(DEFAULT_NOGO_REFUSAL_MESSAGE),
});

export type NoGoSettings = z.infer<typeof NoGoSettingsSchema>;

export const DEFAULT_NOGO_SETTINGS: NoGoSettings = NoGoSettingsSchema.parse({});

export const NOGO_STORAGE_KEY = 'saleator_nogo_settings';

export async function loadNoGoSettings(): Promise<NoGoSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return { ...DEFAULT_NOGO_SETTINGS };
  }

  const stored = await chrome.storage.local.get(NOGO_STORAGE_KEY);
  const raw: unknown = stored[NOGO_STORAGE_KEY];
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_NOGO_SETTINGS };
  }

  const parsed = NoGoSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    console.warn('Saleator NoGo: Invalid stored settings, falling back to defaults', parsed.error);
    return { ...DEFAULT_NOGO_SETTINGS };
  }

  return parsed.data;
}

export async function saveNoGoSettings(settings: NoGoSettings): Promise<NoGoSettings> {
  const validated = NoGoSettingsSchema.parse(settings);
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return validated;
  }

  await chrome.storage.local.set({ [NOGO_STORAGE_KEY]: validated });
  return validated;
}
