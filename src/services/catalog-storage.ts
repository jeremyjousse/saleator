import { z } from 'zod';
import {
  CatalogEntrySchema,
  ManualLinkSchema,
  extractPlatformItemId,
  parseCompetitorRef,
  type CatalogEntry,
  type ManualLink,
} from './cross-ref';
import type { NormalizedListing } from '../types/listing';

export const CATALOG_ENTRIES_KEY = 'saleator_catalog_entries';
export const MANUAL_LINKS_KEY = 'saleator_manual_links';
export const REF_TAG_ENABLED_KEY = 'saleator_ref_tag_enabled';

const CatalogMapSchema = z.record(z.string(), CatalogEntrySchema);
const ManualLinksArraySchema = z.array(ManualLinkSchema);

const CatalogExportSchema = z.object({
  version: z.literal(1),
  entries: z.array(CatalogEntrySchema),
  manualLinks: ManualLinksArraySchema,
});

let catalogMutationQueue: Promise<void> = Promise.resolve();

async function enqueueCatalogMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = catalogMutationQueue.then(operation, operation);
  catalogMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function catalogEntryFromListing(listing: NormalizedListing): CatalogEntry | null {
  const platformItemId =
    listing.platformItemId || extractPlatformItemId(listing.originalUrl, listing.source);
  if (!platformItemId) return null;

  const competitorRef =
    listing.competitorRef ?? parseCompetitorRef(listing.description) ?? undefined;
  const enrichedListing: NormalizedListing = {
    ...listing,
    platformItemId,
    competitorRef,
  };

  return {
    key: `${listing.source}:${platformItemId}`,
    platform: listing.source,
    platformItemId,
    url: listing.originalUrl,
    title: listing.title,
    price: listing.price,
    status: listing.status ?? 'active',
    photosCount: listing.photos.length,
    coverUrl: listing.photos[0]?.url,
    competitorRef,
    updatedAt: new Date().toISOString(),
    listing: enrichedListing,
  };
}

async function readCatalogMap(): Promise<Record<string, CatalogEntry>> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return {};
  const result = await chrome.storage.local.get(CATALOG_ENTRIES_KEY);
  const raw: unknown = result[CATALOG_ENTRIES_KEY];
  if (!raw || typeof raw !== 'object') return {};

  const parsed = CatalogMapSchema.safeParse(raw);
  if (parsed.success) return parsed.data;

  // Recover valid entries individually if a single entry is malformed
  const recovered: Record<string, CatalogEntry> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const entryParsed = CatalogEntrySchema.safeParse(val);
    if (entryParsed.success) {
      recovered[key] = entryParsed.data;
    }
  }
  return recovered;
}

export async function getCatalogEntries(): Promise<CatalogEntry[]> {
  const map = await readCatalogMap();
  return Object.values(map).toSorted(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
}

export async function upsertCatalogEntries(incoming: CatalogEntry[]): Promise<CatalogEntry[]> {
  return enqueueCatalogMutation(async () => {
    const map = await readCatalogMap();
    for (const entry of incoming) {
      const validated = CatalogEntrySchema.parse(entry);
      const existing = map[validated.key];
      const isPartialEditSnapshot = /\/(editer|edit)\b/.test(validated.url);
      const preservedPrice =
        isPartialEditSnapshot && validated.price === 0 && existing && existing.price > 0
          ? existing.price
          : validated.price;

      map[validated.key] = {
        ...existing,
        ...validated,
        price: preservedPrice,
        // Preserve full cached listing & competitorRef if list-scan only provided a summary
        listing: validated.listing ?? existing?.listing,
        competitorRef: validated.competitorRef ?? existing?.competitorRef,
        photosCount:
          validated.photosCount > 0 ? validated.photosCount : (existing?.photosCount ?? 0),
        coverUrl: validated.coverUrl ?? existing?.coverUrl,
      };
    }

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [CATALOG_ENTRIES_KEY]: map });
    }
    return Object.values(map);
  });
}

export async function upsertCatalogEntry(entry: CatalogEntry): Promise<CatalogEntry[]> {
  return upsertCatalogEntries([entry]);
}

export async function removeCatalogEntries(keys: string[]): Promise<CatalogEntry[]> {
  return enqueueCatalogMutation(async () => {
    const keySet = new Set(keys);
    if (keySet.size === 0) return getCatalogEntries();

    const map = await readCatalogMap();
    const removedVintedIds = new Set<string>();
    const removedLbcIds = new Set<string>();

    for (const key of keySet) {
      const entry = map[key];
      if (entry) {
        if (entry.platform === 'vinted') removedVintedIds.add(entry.platformItemId);
        else removedLbcIds.add(entry.platformItemId);
        delete map[key];
      } else if (key.startsWith('vinted:')) {
        removedVintedIds.add(key.slice('vinted:'.length));
      } else if (key.startsWith('leboncoin:')) {
        removedLbcIds.add(key.slice('leboncoin:'.length));
      }
    }

    const currentLinks = await getManualLinks();
    const filteredLinks = currentLinks.filter(
      (link) => !removedVintedIds.has(link.vintedId) && !removedLbcIds.has(link.leboncoinId),
    );

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({
        [CATALOG_ENTRIES_KEY]: map,
        ...(filteredLinks.length !== currentLinks.length
          ? { [MANUAL_LINKS_KEY]: filteredLinks }
          : {}),
      });
    }
    return Object.values(map);
  });
}

export async function removeCatalogEntry(key: string): Promise<CatalogEntry[]> {
  return removeCatalogEntries([key]);
}

export async function clearCatalog(): Promise<void> {
  await enqueueCatalogMutation(async () => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    await chrome.storage.local.set({
      [CATALOG_ENTRIES_KEY]: {},
      [MANUAL_LINKS_KEY]: [],
    });
  });
}

export async function getManualLinks(): Promise<ManualLink[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return [];
  const result = await chrome.storage.local.get(MANUAL_LINKS_KEY);
  const parsed = ManualLinksArraySchema.safeParse(result[MANUAL_LINKS_KEY] ?? []);
  return parsed.success ? parsed.data : [];
}

export async function saveManualLink(vintedId: string, leboncoinId: string): Promise<ManualLink[]> {
  return enqueueCatalogMutation(async () => {
    const current = await getManualLinks();
    const filtered = current.filter(
      (item) => item.vintedId !== vintedId && item.leboncoinId !== leboncoinId,
    );
    const updated: ManualLink[] = [
      { vintedId, leboncoinId, createdAt: new Date().toISOString() },
      ...filtered,
    ];
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [MANUAL_LINKS_KEY]: updated });
    }
    return updated;
  });
}

export async function removeManualLink(
  vintedId: string,
  leboncoinId: string,
): Promise<ManualLink[]> {
  return enqueueCatalogMutation(async () => {
    const current = await getManualLinks();
    const updated = current.filter(
      (item) => !(item.vintedId === vintedId && item.leboncoinId === leboncoinId),
    );
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [MANUAL_LINKS_KEY]: updated });
    }
    return updated;
  });
}

export async function getRefTagEnabled(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return true;
  const result = await chrome.storage.local.get(REF_TAG_ENABLED_KEY);
  return typeof result[REF_TAG_ENABLED_KEY] === 'boolean' ? result[REF_TAG_ENABLED_KEY] : true;
}

export async function setRefTagEnabled(enabled: boolean): Promise<void> {
  await enqueueCatalogMutation(async () => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    await chrome.storage.local.set({ [REF_TAG_ENABLED_KEY]: enabled });
  });
}

export async function exportCatalogJson(): Promise<string> {
  const [entries, manualLinks] = await Promise.all([getCatalogEntries(), getManualLinks()]);
  return JSON.stringify({ version: 1, entries, manualLinks }, null, 2);
}

export async function importCatalogJson(
  rawJson: string,
): Promise<{ importedEntries: number; importedLinks: number }> {
  return enqueueCatalogMutation(async () => {
    const parsedJson: unknown = JSON.parse(rawJson);
    const payload = CatalogExportSchema.parse(parsedJson);

    const map = await readCatalogMap();
    for (const entry of payload.entries) {
      const validated = CatalogEntrySchema.parse(entry);
      const existing = map[validated.key];
      map[validated.key] = {
        ...existing,
        ...validated,
        listing: validated.listing ?? existing?.listing,
        competitorRef: validated.competitorRef ?? existing?.competitorRef,
        photosCount:
          validated.photosCount > 0 ? validated.photosCount : (existing?.photosCount ?? 0),
        coverUrl: validated.coverUrl ?? existing?.coverUrl,
      };
    }

    const existingLinks = await getManualLinks();
    const mergedLinks = [...existingLinks];
    for (const link of payload.manualLinks) {
      const exists = mergedLinks.some(
        (item) => item.vintedId === link.vintedId && item.leboncoinId === link.leboncoinId,
      );
      if (!exists) mergedLinks.push(link);
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({
        [CATALOG_ENTRIES_KEY]: map,
        [MANUAL_LINKS_KEY]: mergedLinks,
      });
    }

    return {
      importedEntries: payload.entries.length,
      importedLinks: payload.manualLinks.length,
    };
  });
}
