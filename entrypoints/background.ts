import { defineBackground } from 'wxt/utils/define-background';
import { z } from 'zod';
import {
  addToHistory,
  setSourcePlatform,
  setStoredListing,
  setTargetPlatform,
} from '../src/services/storage';
import {
  clearCatalog,
  clearPendingRenewal,
  importCatalogJson,
  markCatalogWriterContext,
  removeCatalogEntries,
  removeMissingListing,
  remapCatalogRenewal,
  removeManualLink,
  saveManualLink,
  savePendingRenewal,
  setRefTagEnabled,
  upsertCatalogEntries,
} from '../src/services/catalog-storage';
import { extractPlatformItemId, getSafeVintedNewItemUrl } from '../src/services/cross-ref';
import {
  PLATFORM_MAX_PHOTOS,
  downloadImageAsBlob,
  isSupportedImageUrl,
} from '../src/services/image-downloader';
import {
  NormalizedListingSchema,
  PlatformSchema,
  type NormalizedListing,
  type Platform,
} from '../src/types/listing';

const MAX_DOWNLOAD_BATCH = PLATFORM_MAX_PHOTOS.vinted;
const DOWNLOAD_CONCURRENCY = 4;
const PENDING_TAB_KEY_PREFIX = 'saleator_pending_tab_';
const OpenRenewalMessageSchema = z
  .object({
    target: PlatformSchema,
    listing: NormalizedListingSchema.optional(),
    oldItemId: z.string().regex(/^\d+$/).optional(),
  })
  .refine(({ target, listing }) => !listing || listing.source === target, {
    message: 'La plateforme de l’annonce doit correspondre à celle du renouvellement.',
  });

interface PendingTabPayload {
  target: Platform;
  listing?: NormalizedListing;
}

const memoryPendingTabs = new Map<number, PendingTabPayload>();

async function savePendingTabPayload(tabId: number, payload: PendingTabPayload): Promise<void> {
  memoryPendingTabs.set(tabId, payload);
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    await chrome.storage.session.set({ [`${PENDING_TAB_KEY_PREFIX}${tabId}`]: payload });
  }
}

async function getPendingTabPayload(tabId: number): Promise<PendingTabPayload | null> {
  const fromMemory = memoryPendingTabs.get(tabId);
  if (fromMemory) return fromMemory;
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    const key = `${PENDING_TAB_KEY_PREFIX}${tabId}`;
    const stored = await chrome.storage.session.get(key);
    const val = stored[key] as PendingTabPayload | undefined;
    if (val) {
      memoryPendingTabs.set(tabId, val);
      return val;
    }
  }
  return null;
}

async function deletePendingTabPayload(tabId: number): Promise<void> {
  memoryPendingTabs.delete(tabId);
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    await chrome.storage.session.remove(`${PENDING_TAB_KEY_PREFIX}${tabId}`);
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = Array.from<PromiseSettledResult<R>>({ length: items.length });
  let nextIndex = 0;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      try {
        const value = await worker(items[idx] as T, idx);
        results[idx] = { status: 'fulfilled', value };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  });

  await Promise.all(runners);
  return results;
}

export default defineBackground(() => {
  markCatalogWriterContext();

  // Enable opening side panel when clicking the extension action icon
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
      console.warn('Saleator: SidePanel setPanelBehavior error', err);
    });
  }

  chrome.tabs?.onRemoved?.addListener((tabId) => {
    void deletePendingTabPayload(tabId);
  });

  // Listen to background messages
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'GET_PENDING_TAB_LISTING') {
      const tabId = sender.tab?.id;
      (async () => {
        if (tabId === undefined) {
          sendResponse({ success: true, payload: null });
          return;
        }
        const payload = await getPendingTabPayload(tabId);
        sendResponse({ success: true, payload });
      })();
      return true;
    }

    if (message.type === 'OPEN_TARGET_PLATFORM') {
      const { target, listing } = message;
      (async () => {
        try {
          await setStoredListing(listing);
          await setTargetPlatform(target);

          const targetUrl =
            target === 'vinted'
              ? getSafeVintedNewItemUrl(listing?.originalUrl)
              : 'https://www.leboncoin.fr/deposer-une-annonce';

          const tab = await chrome.tabs.create({ url: targetUrl });
          if (tab.id !== undefined) {
            await savePendingTabPayload(tab.id, { target, listing });
          }
          sendResponse({ success: true, tabId: tab.id });
        } catch (cause) {
          sendResponse({
            success: false,
            error:
              cause instanceof Error ? cause.message : 'Impossible d’ouvrir la plateforme cible.',
          });
        }
      })();
      return true;
    }

    if (message.type === 'OPEN_RENEWAL_PLATFORM') {
      (async () => {
        try {
          const { target, listing, oldItemId } = OpenRenewalMessageSchema.parse(message);
          await setStoredListing(listing ?? null);
          await setTargetPlatform(target);
          const resolvedOldItemId =
            oldItemId ??
            listing?.platformItemId ??
            (listing ? extractPlatformItemId(listing.originalUrl, target) : null);
          if (resolvedOldItemId) {
            await savePendingRenewal(target, resolvedOldItemId);
          }

          const targetUrl =
            target === 'vinted'
              ? getSafeVintedNewItemUrl(listing?.originalUrl)
              : 'https://www.leboncoin.fr/deposer-une-annonce';

          const tab = await chrome.tabs.create({ url: targetUrl });
          if (tab.id !== undefined && listing) {
            await savePendingTabPayload(tab.id, { target, listing });
          }
          sendResponse({ success: true, tabId: tab.id });
        } catch (cause) {
          sendResponse({
            success: false,
            error:
              cause instanceof Error
                ? cause.message
                : 'Impossible d’ouvrir le formulaire de renouvellement.',
          });
        }
      })();
      return true;
    }

    if (message.type === 'DUPLICATE_VINTED_LISTING') {
      const { listing } = message;
      (async () => {
        try {
          await setStoredListing(listing);
          await addToHistory(listing);
          await setSourcePlatform('vinted');
          await setTargetPlatform('vinted');

          const tab = await chrome.tabs.create({
            url: getSafeVintedNewItemUrl(listing?.originalUrl),
          });
          if (tab.id !== undefined) {
            await savePendingTabPayload(tab.id, { target: 'vinted', listing });
          }
          sendResponse({ success: true, tabId: tab.id });
        } catch (cause) {
          sendResponse({
            success: false,
            error: cause instanceof Error ? cause.message : 'Impossible de dupliquer l’annonce.',
          });
        }
      })();
      return true;
    }

    if (message.type === 'DOWNLOAD_IMAGES') {
      const rawUrls = Array.isArray(message.urls) ? (message.urls as unknown[]) : [];
      const urls = rawUrls
        .filter((u): u is string => typeof u === 'string' && isSupportedImageUrl(u))
        .slice(0, MAX_DOWNLOAD_BATCH);

      (async () => {
        const settled = await runWithConcurrency(urls, DOWNLOAD_CONCURRENCY, async (url, idx) => {
          const downloaded = await downloadImageAsBlob(url, `saleator-${idx}.jpg`);
          return { name: downloaded.name, dataUrl: downloaded.dataUrl };
        });

        const images: { name: string; dataUrl: string }[] = [];
        for (const [idx, result] of settled.entries()) {
          if (result.status === 'fulfilled') {
            images.push(result.value);
          } else {
            console.warn('Saleator background: failed to download image', urls[idx], result.reason);
          }
        }
        sendResponse({ success: true, images });
      })();
      return true;
    }

    if (
      message.type === 'CATALOG_REMOVE_MISSING_LISTING' ||
      message.type === 'CATALOG_UPSERT_ENTRIES' ||
      message.type === 'CATALOG_REMOVE_ENTRIES' ||
      message.type === 'CATALOG_CLEAR' ||
      message.type === 'CATALOG_SAVE_MANUAL_LINK' ||
      message.type === 'CATALOG_REMOVE_MANUAL_LINK' ||
      message.type === 'CATALOG_SET_REF_TAG' ||
      message.type === 'CATALOG_IMPORT_JSON' ||
      message.type === 'CATALOG_REMAP_RENEWAL' ||
      message.type === 'CATALOG_CLEAR_PENDING_RENEWAL'
    ) {
      (async () => {
        try {
          let data: unknown;
          switch (message.type) {
            case 'CATALOG_REMOVE_MISSING_LISTING':
              await removeMissingListing(message.platform, message.itemId);
              data = true;
              break;
            case 'CATALOG_UPSERT_ENTRIES':
              data = await upsertCatalogEntries(message.entries);
              break;
            case 'CATALOG_REMOVE_ENTRIES':
              data = await removeCatalogEntries(message.keys);
              break;
            case 'CATALOG_CLEAR':
              await clearCatalog();
              data = undefined;
              break;
            case 'CATALOG_SAVE_MANUAL_LINK':
              data = await saveManualLink(message.vintedId, message.leboncoinId);
              break;
            case 'CATALOG_REMOVE_MANUAL_LINK':
              data = await removeManualLink(message.vintedId, message.leboncoinId);
              break;
            case 'CATALOG_SET_REF_TAG':
              await setRefTagEnabled(Boolean(message.enabled));
              data = undefined;
              break;
            case 'CATALOG_IMPORT_JSON':
              data = await importCatalogJson(String(message.rawJson));
              break;
            case 'CATALOG_REMAP_RENEWAL':
              data = await remapCatalogRenewal(
                message.oldEntry,
                String(message.newUrl),
                String(message.newPlatformItemId),
              );
              break;
            case 'CATALOG_CLEAR_PENDING_RENEWAL':
              await clearPendingRenewal();
              data = undefined;
              break;
          }
          sendResponse({ success: true, data });
        } catch (cause) {
          sendResponse({
            success: false,
            error:
              cause instanceof Error
                ? cause.message
                : 'Erreur lors de la mise à jour du catalogue.',
          });
        }
      })();
      return true;
    }
  });
});
