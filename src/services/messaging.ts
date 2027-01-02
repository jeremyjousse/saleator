import type { NormalizedListing, Platform } from '../types/listing';
import type { CatalogEntry } from './cross-ref';

export type ExtensionMessage =
  | { type: 'CATALOG_REMOVE_MISSING_LISTING'; platform: Platform; itemId: string }
  | { type: 'EXTRACT_LISTING' }
  | { type: 'SCAN_CATALOG_LIST' }
  | {
      type: 'INSERT_COMPETITOR_REF';
      competitorPlatform: Platform;
      competitorId: string;
      expectedPlatform?: Platform;
      expectedItemId?: string;
    }
  | { type: 'FILL_FORM'; listing: NormalizedListing; step?: 'title' | 'photos' | 'details' }
  | { type: 'OPEN_TARGET_PLATFORM'; target: Platform; listing: NormalizedListing }
  | {
      type: 'OPEN_RENEWAL_PLATFORM';
      target: Platform;
      listing?: NormalizedListing;
      oldItemId?: string;
    }
  | { type: 'CATALOG_CLEAR_PENDING_RENEWAL' }
  | { type: 'DUPLICATE_VINTED_LISTING'; listing: NormalizedListing }
  | { type: 'GET_PENDING_TAB_LISTING' }
  | { type: 'DOWNLOAD_IMAGES'; urls: string[] }
  | { type: 'CATALOG_UPSERT_ENTRIES'; entries: CatalogEntry[] }
  | { type: 'CATALOG_REMOVE_ENTRIES'; keys: string[] }
  | { type: 'CATALOG_CLEAR' }
  | { type: 'CATALOG_SAVE_MANUAL_LINK'; vintedId: string; leboncoinId: string }
  | { type: 'CATALOG_REMOVE_MANUAL_LINK'; vintedId: string; leboncoinId: string }
  | { type: 'CATALOG_SET_REF_TAG'; enabled: boolean }
  | { type: 'CATALOG_IMPORT_JSON'; rawJson: string }
  | {
      type: 'CATALOG_REMAP_RENEWAL';
      oldEntry: CatalogEntry;
      newUrl: string;
      newPlatformItemId: string;
    }
  | { type: 'PING' };

export type ExtensionResponse =
  | { success: true; data?: unknown; listing?: NormalizedListing | null; message?: string }
  | { success: false; error: string };

export async function sendMessageToActiveTab<T = unknown>(
  message: ExtensionMessage,
): Promise<T | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs) return null;

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id) return null;

  try {
    const response = await chrome.tabs.sendMessage(activeTab.id, message);
    return response as T;
  } catch (err) {
    console.warn('Saleator: Error sending message to active tab', err);
    return null;
  }
}

export async function openPlatformTab(platform: Platform): Promise<chrome.tabs.Tab | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs) return null;

  const url =
    platform === 'vinted'
      ? 'https://www.vinted.fr/items/new'
      : 'https://www.leboncoin.fr/deposer-une-annonce';

  return chrome.tabs.create({ url });
}
