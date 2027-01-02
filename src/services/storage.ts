import {
  NormalizedListingSchema,
  PlatformSchema,
  type NormalizedListing,
  type Platform,
} from '../types/listing';

export interface StorageData {
  currentListing?: NormalizedListing | null;
  history?: NormalizedListing[];
  targetPlatform?: Platform;
  darkMode?: boolean;
}

export const STORAGE_KEYS = {
  CURRENT_LISTING: 'saleator_current_listing',
  HISTORY: 'saleator_history',
  SOURCE_PLATFORM: 'saleator_source_platform',
  TARGET_PLATFORM: 'saleator_target_platform',
  DARK_MODE: 'saleator_dark_mode',
};

export async function getStoredListing(): Promise<NormalizedListing | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const result = await chrome.storage.local.get(STORAGE_KEYS.CURRENT_LISTING);
  const parsed = NormalizedListingSchema.safeParse(result[STORAGE_KEYS.CURRENT_LISTING]);
  return parsed.success ? parsed.data : null;
}

export async function setStoredListing(listing: NormalizedListing | null): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [STORAGE_KEYS.CURRENT_LISTING]: listing });
}

export async function getStoredHistory(): Promise<NormalizedListing[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return [];
  const result = await chrome.storage.local.get(STORAGE_KEYS.HISTORY);
  const rawHistory: unknown = result[STORAGE_KEYS.HISTORY];
  if (!Array.isArray(rawHistory)) return [];
  return rawHistory
    .map((item: unknown) => NormalizedListingSchema.safeParse(item))
    .filter((parsed): parsed is { success: true; data: NormalizedListing } => parsed.success)
    .map((parsed) => parsed.data);
}

export async function addToHistory(listing: NormalizedListing): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const history = await getStoredHistory();
  const filtered = history.filter((item) => item.id !== listing.id);
  const updated = [listing, ...filtered].slice(0, 20);
  await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: updated });
}

export async function getSourcePlatform(): Promise<Platform> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return 'vinted';
  const result = await chrome.storage.local.get([
    STORAGE_KEYS.SOURCE_PLATFORM,
    STORAGE_KEYS.TARGET_PLATFORM,
    STORAGE_KEYS.CURRENT_LISTING,
  ]);
  const parsed = PlatformSchema.safeParse(result[STORAGE_KEYS.SOURCE_PLATFORM]);
  if (parsed.success) return parsed.data;

  const storedListing = NormalizedListingSchema.safeParse(result[STORAGE_KEYS.CURRENT_LISTING]);
  if (storedListing.success) return storedListing.data.source;

  const targetParsed = PlatformSchema.safeParse(result[STORAGE_KEYS.TARGET_PLATFORM]);
  if (targetParsed.success) {
    return targetParsed.data === 'vinted' ? 'leboncoin' : 'vinted';
  }
  return 'vinted';
}

export async function setSourcePlatform(platform: Platform): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [STORAGE_KEYS.SOURCE_PLATFORM]: platform });
}

export async function getTargetPlatform(): Promise<Platform> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return 'leboncoin';
  const result = await chrome.storage.local.get(STORAGE_KEYS.TARGET_PLATFORM);
  const parsed = PlatformSchema.safeParse(result[STORAGE_KEYS.TARGET_PLATFORM]);
  return parsed.success ? parsed.data : 'leboncoin';
}

export async function setTargetPlatform(platform: Platform): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [STORAGE_KEYS.TARGET_PLATFORM]: platform });
}

export async function getStoredDarkMode(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return false;
  const result = await chrome.storage.local.get(STORAGE_KEYS.DARK_MODE);
  return (result[STORAGE_KEYS.DARK_MODE] as boolean) ?? false;
}

export async function setStoredDarkMode(enabled: boolean): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [STORAGE_KEYS.DARK_MODE]: enabled });
}
