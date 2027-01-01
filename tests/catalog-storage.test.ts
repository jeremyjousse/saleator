import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CATALOG_ENTRIES_KEY,
  MANUAL_LINKS_KEY,
  catalogEntryFromListing,
  exportCatalogJson,
  getCatalogEntries,
  getManualLinks,
  importCatalogJson,
  removeCatalogEntries,
  removeManualLink,
  saveManualLink,
  upsertCatalogEntries,
} from '../src/services/catalog-storage';
import type { NormalizedListing } from '../src/types/listing';

describe('Catalog Storage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function createMemoryChrome() {
    const store: Record<string, unknown> = {};
    return {
      store,
      chrome: {
        storage: {
          local: {
            get: vi.fn(async (key: string) => ({ [key]: store[key] })),
            set: vi.fn(async (obj: Record<string, unknown>) => {
              Object.assign(store, obj);
            }),
          },
        },
      },
    };
  }

  const sampleListing: NormalizedListing = {
    id: 'leboncoin-3335528001',
    source: 'leboncoin',
    originalUrl: 'https://www.leboncoin.fr/annonce/3335528001/editer',
    platformItemId: '3335528001',
    title: 'Chaise scandinave',
    description: 'Très bon état\n\n[REF:V987654]',
    price: 55,
    currency: 'EUR',
    condition: 'very_good',
    photos: [{ url: 'https://img.leboncoin.fr/ad-image/1.jpg', isCover: true }],
    category: {
      sourceCategory: 'Ameublement',
      normalized: 'home',
      targetCategoryName: 'Maison > Décoration',
    },
    createdAt: '2026-12-26T10:00:00.000Z',
  };

  it('builds a catalog entry with extracted ID and [REF] and preserves full listing on list-scan merge', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const entry = catalogEntryFromListing(sampleListing);
    expect(entry).not.toBeNull();
    expect(entry?.platformItemId).toBe('3335528001');
    expect(entry?.competitorRef).toEqual({ platform: 'vinted', id: '987654' });

    await upsertCatalogEntries([entry!]);

    // Subsequent list scan only has summary (no full listing, photosCount=0)
    await upsertCatalogEntries([
      {
        key: 'leboncoin:3335528001',
        platform: 'leboncoin',
        platformItemId: '3335528001',
        url: 'https://www.leboncoin.fr/ad/ameublement/3335528001',
        title: 'Chaise scandinave',
        price: 50,
        status: 'paused',
        photosCount: 0,
        updatedAt: '2026-12-26T11:00:00.000Z',
      },
    ]);

    const stored = await getCatalogEntries();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.price).toBe(50);
    expect(stored[0]?.status).toBe('paused');
    expect(stored[0]?.competitorRef).toEqual({ platform: 'vinted', id: '987654' });
    expect(stored[0]?.listing?.title).toBe('Chaise scandinave');
  });

  it('saves/removes manual links and exports/imports catalog JSON safely', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const entry = catalogEntryFromListing(sampleListing)!;
    await upsertCatalogEntries([entry]);
    await saveManualLink('987654', '3335528001');

    const json = await exportCatalogJson();

    // Reset memory store and re-import
    mem.store[CATALOG_ENTRIES_KEY] = {};
    mem.store[MANUAL_LINKS_KEY] = [];

    const result = await importCatalogJson(json);
    expect(result).toEqual({ importedEntries: 1, importedLinks: 1 });

    const remainingLinks = await removeManualLink('987654', '3335528001');
    expect(remainingLinks).toEqual([]);
  });

  it('removes catalog entries from stock and cleans up associated manual links', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const lbcEntry = catalogEntryFromListing(sampleListing)!;
    const vintedEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'vinted-987654',
      source: 'vinted',
      originalUrl: 'https://www.vinted.fr/items/987654',
      platformItemId: '987654',
      description: 'Veste',
    })!;
    const keptEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'vinted-111222',
      source: 'vinted',
      originalUrl: 'https://www.vinted.fr/items/111222',
      platformItemId: '111222',
      description: 'Pull',
    })!;

    await upsertCatalogEntries([lbcEntry, vintedEntry, keptEntry]);
    await saveManualLink('987654', '3335528001');

    await removeCatalogEntries([vintedEntry.key, lbcEntry.key]);

    const entries = await getCatalogEntries();
    expect(entries.map((entry) => entry.key)).toEqual(['vinted:111222']);
    expect(await getManualLinks()).toEqual([]);
  });

  it('preserves entries from concurrent catalog upserts', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const vintedEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'vinted-987654',
      source: 'vinted',
      originalUrl: 'https://www.vinted.fr/items/987654',
      platformItemId: '987654',
    })!;
    const leboncoinEntry = catalogEntryFromListing(sampleListing)!;

    await Promise.all([
      upsertCatalogEntries([vintedEntry]),
      upsertCatalogEntries([leboncoinEntry]),
    ]);

    expect((await getCatalogEntries()).map((entry) => entry.key).toSorted()).toEqual([
      'leboncoin:3335528001',
      'vinted:987654',
    ]);
  });
});
