import { z } from 'zod';
import {
  CatalogEntrySchema,
  ManualLinkSchema,
  extractPlatformItemId,
  matchesListingItemId,
  parseCompetitorRef,
  remapCrossReferenceLinks,
  type CatalogEntry,
  type ManualLink,
} from './cross-ref';
import { PlatformSchema, type NormalizedListing, type Platform } from '../types/listing';
import { getStoredHistory, getStoredListing, STORAGE_KEYS } from './storage';

export const CATALOG_ENTRIES_KEY = 'saleator_catalog_entries';
export const MANUAL_LINKS_KEY = 'saleator_manual_links';
export const REF_TAG_ENABLED_KEY = 'saleator_ref_tag_enabled';
export const PENDING_RENEWAL_KEY = 'saleator_pending_renewal';

const PendingRenewalSchema = z.object({
  platform: PlatformSchema,
  oldItemId: z.string().regex(/^\d+$/),
  startedAt: z.string(),
});
export type PendingRenewal = z.infer<typeof PendingRenewalSchema>;

const CatalogMapSchema = z.record(z.string(), CatalogEntrySchema);
const ManualLinksArraySchema = z.array(ManualLinkSchema);

const CatalogExportSchema = z.object({
  version: z.literal(1),
  entries: z.array(CatalogEntrySchema),
  manualLinks: ManualLinksArraySchema,
});

const PLACEHOLDER_PHOTO_RE = /placeholder\.jpg(?:[?#]|$)/i;

let isBackgroundWriterContext = false;
let catalogMutationQueue: Promise<void> = Promise.resolve();

export function markCatalogWriterContext(): void {
  isBackgroundWriterContext = true;
}

async function enqueueCatalogMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = catalogMutationQueue.then(operation, operation);
  catalogMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function sendCatalogMutation<T>(
  message: Record<string, unknown>,
  fallback: () => Promise<T>,
): Promise<T> {
  if (isBackgroundWriterContext || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return enqueueCatalogMutation(fallback);
  }

  try {
    const response: unknown = await chrome.runtime.sendMessage(message);
    if (
      response &&
      typeof response === 'object' &&
      'success' in response &&
      response.success === true &&
      'data' in response
    ) {
      return response.data as T;
    }
    if (
      response &&
      typeof response === 'object' &&
      'success' in response &&
      response.success === false &&
      'error' in response &&
      typeof response.error === 'string'
    ) {
      throw new Error(response.error);
    }
  } catch (err) {
    // Only fall back when the background receiver does not exist (e.g. unit tests)
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('Receiving end does not exist') && !msg.includes('not available')) {
      throw err;
    }
  }

  return enqueueCatalogMutation(fallback);
}

function isPlaceholderOnlyPhotos(entry: CatalogEntry): boolean {
  const photos = entry.listing?.photos;
  if (!photos || photos.length === 0) return true;
  return photos.length === 1 && PLACEHOLDER_PHOTO_RE.test(photos[0]?.url ?? '');
}

function mergeCatalogEntry(
  existing: CatalogEntry | undefined,
  validated: CatalogEntry,
): CatalogEntry {
  const isPartialEditSnapshot = /\/(editer|edit)\b/.test(validated.url);
  const preservedPrice =
    isPartialEditSnapshot && validated.price === 0 && existing && existing.price > 0
      ? existing.price
      : validated.price;

  const hasFullListing = Boolean(validated.listing);
  const existingHasRealPhotos = Boolean(existing && !isPlaceholderOnlyPhotos(existing));
  const incomingIsPlaceholder = isPlaceholderOnlyPhotos(validated);

  let mergedListing =
    isPartialEditSnapshot && incomingIsPlaceholder && existing?.listing && existingHasRealPhotos
      ? validated.listing
        ? { ...validated.listing, photos: existing.listing.photos, status: existing.status }
        : existing.listing
      : (validated.listing ?? existing?.listing);

  if (existing && mergedListing && validated.listing) {
    const previousDate = existing.listing?.createdAt ?? existing.updatedAt;
    const previousTime = Date.parse(previousDate);
    const incomingTime = Date.parse(mergedListing.createdAt);
    if (
      Number.isFinite(previousTime) &&
      (!Number.isFinite(incomingTime) || previousTime < incomingTime)
    ) {
      mergedListing = { ...mergedListing, createdAt: previousDate };
    }
  }

  const mergedStatus =
    isPartialEditSnapshot &&
    validated.status === 'active' &&
    existing &&
    existing.status !== 'active'
      ? existing.status
      : validated.status;

  // Inherit competitorRef only for summary entries (list scans without a full listing).
  const mergedCompetitorRef = hasFullListing
    ? validated.competitorRef
    : (validated.competitorRef ?? existing?.competitorRef);

  const mergedPhotosCount =
    mergedListing &&
    mergedListing.photos.length > 0 &&
    !isPlaceholderOnlyPhotos({ ...validated, listing: mergedListing })
      ? mergedListing.photos.length
      : validated.photosCount > 1
        ? validated.photosCount
        : Math.max(validated.photosCount, existing?.photosCount ?? 0);

  return {
    ...existing,
    ...validated,
    price: preservedPrice,
    status: mergedStatus,
    listing: mergedListing,
    competitorRef: mergedCompetitorRef,
    photosCount: mergedPhotosCount,
    coverUrl:
      isPartialEditSnapshot && incomingIsPlaceholder && existing?.coverUrl
        ? existing.coverUrl
        : (validated.coverUrl ?? existing?.coverUrl),
  };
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
  return sendCatalogMutation<CatalogEntry[]>(
    { type: 'CATALOG_UPSERT_ENTRIES', entries: incoming },
    async () => {
      const map = await readCatalogMap();
      for (const entry of incoming) {
        const validated = CatalogEntrySchema.parse(entry);
        map[validated.key] = mergeCatalogEntry(map[validated.key], validated);
      }

      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ [CATALOG_ENTRIES_KEY]: map });
      }
      return Object.values(map);
    },
  );
}

export async function upsertCatalogEntry(entry: CatalogEntry): Promise<CatalogEntry[]> {
  return upsertCatalogEntries([entry]);
}

export async function removeCatalogEntries(keys: string[]): Promise<CatalogEntry[]> {
  return sendCatalogMutation<CatalogEntry[]>({ type: 'CATALOG_REMOVE_ENTRIES', keys }, async () => {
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

export async function removeMissingListing(platform: Platform, itemId: string): Promise<void> {
  const validatedPlatform = PlatformSchema.parse(platform);
  const validatedId = z.string().regex(/^\d+$/).parse(itemId);
  await sendCatalogMutation(
    { type: 'CATALOG_REMOVE_MISSING_LISTING', platform: validatedPlatform, itemId: validatedId },
    async () => {
      if (typeof chrome === 'undefined' || !chrome.storage?.local) {
        throw new Error('Stockage local indisponible.');
      }
      const [map, links, history, current] = await Promise.all([
        readCatalogMap(),
        getManualLinks(),
        getStoredHistory(),
        getStoredListing(),
      ]);
      delete map[`${validatedPlatform}:${validatedId}`];
      await chrome.storage.local.set({
        [CATALOG_ENTRIES_KEY]: map,
        [MANUAL_LINKS_KEY]: links.filter(
          (link) =>
            (validatedPlatform === 'vinted' ? link.vintedId : link.leboncoinId) !== validatedId,
        ),
        [STORAGE_KEYS.HISTORY]: history.filter(
          (listing) => !matchesListingItemId(listing, validatedPlatform, validatedId),
        ),
        ...(current && matchesListingItemId(current, validatedPlatform, validatedId)
          ? { [STORAGE_KEYS.CURRENT_LISTING]: null }
          : {}),
      });
      return true;
    },
  );
}

async function readPendingRenewal(): Promise<PendingRenewal | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const result = await chrome.storage.local.get(PENDING_RENEWAL_KEY);
  const parsed = PendingRenewalSchema.safeParse(result[PENDING_RENEWAL_KEY]);
  return parsed.success ? parsed.data : null;
}

export async function savePendingRenewal(platform: Platform, oldItemId: string): Promise<void> {
  const validatedPlatform = PlatformSchema.parse(platform);
  const validatedId = z.string().regex(/^\d+$/).parse(oldItemId);
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({
    [PENDING_RENEWAL_KEY]: {
      platform: validatedPlatform,
      oldItemId: validatedId,
      startedAt: new Date().toISOString(),
    } satisfies PendingRenewal,
  });
}

export async function clearPendingRenewal(): Promise<void> {
  await sendCatalogMutation<undefined>({ type: 'CATALOG_CLEAR_PENDING_RENEWAL' }, async () => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return undefined;
    await chrome.storage.local.set({ [PENDING_RENEWAL_KEY]: null });
    return undefined;
  });
}

export async function remapCatalogRenewal(
  oldEntry: CatalogEntry,
  newUrl: string,
  newPlatformItemId: string,
): Promise<{ entries: CatalogEntry[]; manualLinks: ManualLink[] }> {
  CatalogEntrySchema.parse(oldEntry);
  if (
    oldEntry.key !== `${oldEntry.platform}:${oldEntry.platformItemId}` ||
    extractPlatformItemId(oldEntry.url, oldEntry.platform) !== oldEntry.platformItemId ||
    (oldEntry.listing &&
      (oldEntry.listing.source !== oldEntry.platform ||
        (oldEntry.listing.platformItemId ??
          extractPlatformItemId(oldEntry.listing.originalUrl, oldEntry.platform)) !==
          oldEntry.platformItemId))
  ) {
    throw new Error('Identité source de l’annonce incohérente.');
  }
  z.string().regex(/^\d+$/).parse(newPlatformItemId);
  if (extractPlatformItemId(newUrl, oldEntry.platform) !== newPlatformItemId) {
    throw new Error('L’URL doit correspondre au numéro de la nouvelle annonce.');
  }
  if (newPlatformItemId === oldEntry.platformItemId) {
    throw new Error('La nouvelle annonce doit avoir un numéro différent de l’ancienne.');
  }
  return sendCatalogMutation<{ entries: CatalogEntry[]; manualLinks: ManualLink[] }>(
    {
      type: 'CATALOG_REMAP_RENEWAL',
      oldEntry,
      newUrl,
      newPlatformItemId,
    },
    async () => {
      const [map, pendingRenewal] = await Promise.all([readCatalogMap(), readPendingRenewal()]);
      const newKey = `${oldEntry.platform}:${newPlatformItemId}`;
      const existingDest = map[newKey];
      const isSessionCachedDest = Boolean(
        existingDest &&
        pendingRenewal &&
        pendingRenewal.platform === oldEntry.platform &&
        pendingRenewal.oldItemId === oldEntry.platformItemId &&
        Number.isFinite(Date.parse(existingDest.updatedAt)) &&
        Number.isFinite(Date.parse(pendingRenewal.startedAt)) &&
        Date.parse(existingDest.updatedAt) >= Date.parse(pendingRenewal.startedAt),
      );
      if (existingDest && !isSessionCachedDest) {
        throw new Error('Une annonce avec ce numéro existe déjà dans le catalogue.');
      }

      const sourceEntry =
        map[oldEntry.key] ?? map[`${oldEntry.platform}:${oldEntry.platformItemId}`] ?? oldEntry;
      const now = new Date().toISOString();
      const baseEntry = isSessionCachedDest && existingDest ? existingDest : sourceEntry;
      const resolvedListing = existingDest?.listing ?? sourceEntry.listing;
      const mergedCompetitorRef = baseEntry.competitorRef ?? sourceEntry.competitorRef;

      const newEntry: CatalogEntry = {
        ...baseEntry,
        key: newKey,
        platform: sourceEntry.platform,
        platformItemId: newPlatformItemId,
        url: newUrl,
        competitorRef: mergedCompetitorRef,
        updatedAt: now,
        listing: resolvedListing
          ? {
              ...resolvedListing,
              id: `${sourceEntry.platform}-${newPlatformItemId}`,
              source: sourceEntry.platform,
              originalUrl: newUrl,
              platformItemId: newPlatformItemId,
              competitorRef: resolvedListing.competitorRef ?? mergedCompetitorRef,
              createdAt: now,
            }
          : undefined,
      };
      const validated = CatalogEntrySchema.parse(newEntry);
      delete map[oldEntry.key];
      delete map[`${sourceEntry.platform}:${sourceEntry.platformItemId}`];
      map[validated.key] = validated;

      const [currentLinks, history, current] = await Promise.all([
        getManualLinks(),
        getStoredHistory(),
        getStoredListing(),
      ]);
      const remapped = remapCrossReferenceLinks(Object.values(map), currentLinks, {
        oldPlatform: sourceEntry.platform,
        oldId: sourceEntry.platformItemId,
        newPlatform: sourceEntry.platform,
        newId: newPlatformItemId,
      });

      const remappedMap: Record<string, CatalogEntry> = {};
      for (const entry of remapped.entries) remappedMap[entry.key] = entry;

      const remapListingCompetitorRef = (listing: NormalizedListing): NormalizedListing =>
        listing.competitorRef?.platform === sourceEntry.platform &&
        listing.competitorRef.id === sourceEntry.platformItemId
          ? {
              ...listing,
              competitorRef: { platform: sourceEntry.platform, id: newPlatformItemId },
            }
          : listing;

      const updatedHistory = history.flatMap((listing) => {
        if (!matchesListingItemId(listing, sourceEntry.platform, sourceEntry.platformItemId)) {
          return [remapListingCompetitorRef(listing)];
        }
        return validated.listing ? [validated.listing] : [];
      });

      const updatedCurrent = current
        ? matchesListingItemId(current, sourceEntry.platform, sourceEntry.platformItemId)
          ? (validated.listing ?? null)
          : remapListingCompetitorRef(current)
        : undefined;

      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({
          [CATALOG_ENTRIES_KEY]: remappedMap,
          [MANUAL_LINKS_KEY]: remapped.manualLinks,
          [STORAGE_KEYS.HISTORY]: updatedHistory,
          [PENDING_RENEWAL_KEY]: null,
          ...(updatedCurrent !== undefined
            ? { [STORAGE_KEYS.CURRENT_LISTING]: updatedCurrent }
            : {}),
        });
      }

      return {
        entries: remapped.entries,
        manualLinks: remapped.manualLinks,
      };
    },
  );
}

export async function clearCatalog(): Promise<void> {
  await sendCatalogMutation<undefined>({ type: 'CATALOG_CLEAR' }, async () => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return undefined;
    await chrome.storage.local.set({
      [CATALOG_ENTRIES_KEY]: {},
      [MANUAL_LINKS_KEY]: [],
    });
    return undefined;
  });
}

export async function getManualLinks(): Promise<ManualLink[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return [];
  const result = await chrome.storage.local.get(MANUAL_LINKS_KEY);
  const parsed = ManualLinksArraySchema.safeParse(result[MANUAL_LINKS_KEY] ?? []);
  return parsed.success ? parsed.data : [];
}

export async function saveManualLink(vintedId: string, leboncoinId: string): Promise<ManualLink[]> {
  return sendCatalogMutation<ManualLink[]>(
    { type: 'CATALOG_SAVE_MANUAL_LINK', vintedId, leboncoinId },
    async () => {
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
    },
  );
}

export async function removeManualLink(
  vintedId: string,
  leboncoinId: string,
): Promise<ManualLink[]> {
  return sendCatalogMutation<ManualLink[]>(
    { type: 'CATALOG_REMOVE_MANUAL_LINK', vintedId, leboncoinId },
    async () => {
      const current = await getManualLinks();
      const updated = current.filter(
        (item) => !(item.vintedId === vintedId && item.leboncoinId === leboncoinId),
      );
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ [MANUAL_LINKS_KEY]: updated });
      }
      return updated;
    },
  );
}

export async function getRefTagEnabled(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return true;
  const result = await chrome.storage.local.get(REF_TAG_ENABLED_KEY);
  return typeof result[REF_TAG_ENABLED_KEY] === 'boolean' ? result[REF_TAG_ENABLED_KEY] : true;
}

export async function setRefTagEnabled(enabled: boolean): Promise<void> {
  await sendCatalogMutation<undefined>({ type: 'CATALOG_SET_REF_TAG', enabled }, async () => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return undefined;
    await chrome.storage.local.set({ [REF_TAG_ENABLED_KEY]: enabled });
    return undefined;
  });
}

export async function exportCatalogJson(): Promise<string> {
  const [entries, manualLinks] = await Promise.all([getCatalogEntries(), getManualLinks()]);
  return JSON.stringify({ version: 1, entries, manualLinks }, null, 2);
}

export async function importCatalogJson(
  rawJson: string,
): Promise<{ importedEntries: number; importedLinks: number }> {
  return sendCatalogMutation<{ importedEntries: number; importedLinks: number }>(
    { type: 'CATALOG_IMPORT_JSON', rawJson },
    async () => {
      const parsedJson: unknown = JSON.parse(rawJson);
      const payload = CatalogExportSchema.parse(parsedJson);

      const map = await readCatalogMap();
      for (const entry of payload.entries) {
        const validated = CatalogEntrySchema.parse(entry);
        map[validated.key] = mergeCatalogEntry(map[validated.key], validated);
      }

      const existingLinks = await getManualLinks();
      const usedVinted = new Set(existingLinks.map((link) => link.vintedId));
      const usedLbc = new Set(existingLinks.map((link) => link.leboncoinId));
      const mergedLinks = [...existingLinks];
      let importedLinks = 0;

      for (const link of payload.manualLinks) {
        if (usedVinted.has(link.vintedId) || usedLbc.has(link.leboncoinId)) {
          continue;
        }
        usedVinted.add(link.vintedId);
        usedLbc.add(link.leboncoinId);
        mergedLinks.push(link);
        importedLinks += 1;
      }

      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({
          [CATALOG_ENTRIES_KEY]: map,
          [MANUAL_LINKS_KEY]: mergedLinks,
        });
      }

      return {
        importedEntries: payload.entries.length,
        importedLinks,
      };
    },
  );
}
