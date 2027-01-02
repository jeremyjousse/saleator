import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CATALOG_ENTRIES_KEY,
  MANUAL_LINKS_KEY,
  PENDING_RENEWAL_KEY,
  catalogEntryFromListing,
  clearPendingRenewal,
  exportCatalogJson,
  getCatalogEntries,
  getManualLinks,
  importCatalogJson,
  removeCatalogEntries,
  removeManualLink,
  remapCatalogRenewal,
  removeMissingListing,
  saveManualLink,
  savePendingRenewal,
  upsertCatalogEntries,
} from '../src/services/catalog-storage';
import type { NormalizedListing } from '../src/types/listing';
import {
  buildComparisonReport,
  filterRenewableCatalogEntries,
  sortCatalogEntriesOldestFirst,
} from '../src/services/cross-ref';
import { extractVintedListing } from '../src/services/extractor-vinted';
import { STORAGE_KEYS } from '../src/services/storage';

describe('Catalog Storage', () => {
  afterEach(() => {
    vi.useRealTimers();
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

  it('keeps an opened listing at its original age when its cache entry is refreshed', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const oldEntry = catalogEntryFromListing(sampleListing)!;
    const newerEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'leboncoin-123456',
      originalUrl: 'https://www.leboncoin.fr/ad/autres/123456',
      platformItemId: '123456',
      createdAt: '2026-12-27T10:00:00.000Z',
    })!;
    await upsertCatalogEntries([oldEntry, newerEntry]);

    await upsertCatalogEntries([
      catalogEntryFromListing({
        ...sampleListing,
        createdAt: '2026-12-30T10:00:00.000Z',
      })!,
    ]);

    const entries = filterRenewableCatalogEntries(await getCatalogEntries(), 'leboncoin');
    expect(sortCatalogEntriesOldestFirst(entries).map((entry) => entry.platformItemId)).toEqual([
      '3335528001',
      '123456',
    ]);
  });

  it('preserves the cache timestamp when opening a summary-only listing', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const entry = catalogEntryFromListing(sampleListing)!;
    await upsertCatalogEntries([
      { ...entry, listing: undefined, updatedAt: '2026-12-20T10:00:00.000Z' },
    ]);
    await upsertCatalogEntries([
      catalogEntryFromListing({
        ...sampleListing,
        createdAt: '2026-12-30T10:00:00.000Z',
      })!,
    ]);

    expect((await getCatalogEntries())[0]?.listing?.createdAt).toBe('2026-12-20T10:00:00.000Z');
  });

  it('keeps an active Vinted listing visible after caching its detail page', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);
    const initial = catalogEntryFromListing({
      ...sampleListing,
      source: 'vinted',
      id: 'vinted-12345',
      platformItemId: '12345',
      originalUrl: 'https://www.vinted.fr/items/12345-book',
      status: 'active',
    })!;
    await upsertCatalogEntries([initial]);

    const doc = document.implementation.createHTMLDocument('Vinted');
    Object.defineProperty(doc, 'location', {
      value: {
        href: initial.url,
        pathname: '/items/12345-book',
        origin: 'https://www.vinted.fr',
      },
    });
    doc.body.innerHTML = `
      <h1 data-testid="item-title">Livre</h1>
      <div data-testid="item-status"><button>Marquer comme vendu</button></div>
      <section data-testid="similar-items">
        <span data-testid="item-sold-banner">Vendu</span>
      </section>
    `;
    const listing = extractVintedListing(doc);
    expect(listing).not.toBeNull();
    if (!listing) throw new Error('Expected an extracted listing');
    const refreshed = catalogEntryFromListing(listing);
    expect(refreshed).not.toBeNull();
    if (!refreshed) throw new Error('Expected a catalog entry');
    await upsertCatalogEntries([refreshed]);

    expect(filterRenewableCatalogEntries(await getCatalogEntries(), 'vinted')).toEqual([
      expect.objectContaining({ platformItemId: '12345', status: 'active' }),
    ]);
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

  it('remaps a renewed listing and its local cross-reference links', async () => {
    vi.useFakeTimers();
    const renewalDate = '2027-01-01T10:00:00.000Z';
    vi.setSystemTime(new Date(renewalDate));
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const vintedEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'vinted-987654',
      source: 'vinted',
      originalUrl: 'https://www.vinted.fr/items/987654',
      platformItemId: '987654',
      competitorRef: { platform: 'leboncoin', id: '3335528001' },
    })!;
    const leboncoinEntry = catalogEntryFromListing({
      ...sampleListing,
      competitorRef: { platform: 'vinted', id: '987654' },
    })!;

    await upsertCatalogEntries([vintedEntry, leboncoinEntry]);
    mem.store[STORAGE_KEYS.HISTORY] = [vintedEntry.listing!, leboncoinEntry.listing!];
    mem.store[STORAGE_KEYS.CURRENT_LISTING] = vintedEntry.listing!;
    await saveManualLink('987654', '3335528001');

    const remapped = await remapCatalogRenewal(
      vintedEntry,
      'https://www.vinted.fr/items/999888',
      '999888',
    );

    expect(remapped.entries.map((entry) => entry.platformItemId)).toContain('999888');
    expect(remapped.entries.map((entry) => entry.platformItemId)).not.toContain('987654');
    expect(remapped.manualLinks).toEqual([
      expect.objectContaining({ vintedId: '999888', leboncoinId: '3335528001' }),
    ]);
    const renewed = remapped.entries.find((entry) => entry.platformItemId === '999888');
    expect(renewed?.listing?.createdAt).toBe(renewalDate);
    expect(renewed?.updatedAt).toBe(renewalDate);
    expect(mem.store[STORAGE_KEYS.CURRENT_LISTING]).toEqual(renewed?.listing);
    expect(mem.store[STORAGE_KEYS.HISTORY]).toEqual([
      renewed?.listing,
      {
        ...leboncoinEntry.listing!,
        competitorRef: { platform: 'vinted', id: '999888' },
      },
    ]);
    expect(sortCatalogEntriesOldestFirst(remapped.entries).at(-1)?.key).toBe('vinted:999888');
  });

  it('remaps counterpart competitorRef in current selection during renewal', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const vintedEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'vinted-987654',
      source: 'vinted',
      originalUrl: 'https://www.vinted.fr/items/987654',
      platformItemId: '987654',
      competitorRef: { platform: 'leboncoin', id: '3335528001' },
    })!;
    const leboncoinEntry = catalogEntryFromListing({
      ...sampleListing,
      competitorRef: { platform: 'vinted', id: '987654' },
    })!;

    await upsertCatalogEntries([vintedEntry, leboncoinEntry]);
    mem.store[STORAGE_KEYS.CURRENT_LISTING] = leboncoinEntry.listing!;

    await remapCatalogRenewal(vintedEntry, 'https://www.vinted.fr/items/999888', '999888');

    expect(mem.store[STORAGE_KEYS.CURRENT_LISTING]).toEqual({
      ...leboncoinEntry.listing!,
      competitorRef: { platform: 'vinted', id: '999888' },
    });
  });

  it('rejects inconsistent source identities without deleting unrelated entries', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const targetEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'vinted-100',
      source: 'vinted',
      platformItemId: '100',
      originalUrl: 'https://www.vinted.fr/items/100',
    })!;
    const unrelatedEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'vinted-200',
      source: 'vinted',
      platformItemId: '200',
      originalUrl: 'https://www.vinted.fr/items/200',
    })!;
    await upsertCatalogEntries([targetEntry, unrelatedEntry]);
    const before = structuredClone(mem.store);

    await expect(
      remapCatalogRenewal(
        { ...targetEntry, key: 'vinted:200' },
        'https://www.vinted.fr/items/999',
        '999',
      ),
    ).rejects.toThrow('incohérente');

    await expect(
      remapCatalogRenewal(
        { ...targetEntry, url: 'https://www.vinted.fr/items/200' },
        'https://www.vinted.fr/items/999',
        '999',
      ),
    ).rejects.toThrow('incohérente');

    await expect(
      remapCatalogRenewal(
        {
          ...targetEntry,
          listing: { ...targetEntry.listing!, platformItemId: '200' },
        },
        'https://www.vinted.fr/items/999',
        '999',
      ),
    ).rejects.toThrow('incohérente');

    expect(mem.store).toEqual(before);
  });

  it('rejects an existing destination without changing catalog entries or manual links', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);
    const oldEntry = catalogEntryFromListing(sampleListing)!;
    const existingEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'leboncoin-999888',
      platformItemId: '999888',
      originalUrl: 'https://www.leboncoin.fr/ad/ameublement/999888',
      title: 'Annonce à conserver',
    })!;
    await upsertCatalogEntries([oldEntry, existingEntry]);
    await saveManualLink('987654', oldEntry.platformItemId);
    const before = structuredClone(mem.store);

    await expect(
      remapCatalogRenewal(oldEntry, existingEntry.url, existingEntry.platformItemId),
    ).rejects.toThrow('existe déjà');
    expect(mem.store).toEqual(before);
  });

  it.each([
    ['https://www.leboncoin.fr/ad/ameublement/3335528001', '3335528001', 'différent'],
    ['https://www.leboncoin.fr/ad/ameublement/999888', '777666', 'correspondre'],
    ['https://www.leboncoin.fr/ad/ameublement/999888', 'invalid', 'Invalid'],
    ['https://example.com/ad/ameublement/999888', '999888', 'supported'],
  ])('rejects invalid renewal destination %s without writes', async (url, id, error) => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);
    const oldEntry = catalogEntryFromListing(sampleListing)!;
    await upsertCatalogEntries([oldEntry]);
    const before = structuredClone(mem.store);

    await expect(remapCatalogRenewal(oldEntry, url, id)).rejects.toThrow(error);
    expect(mem.store).toEqual(before);
  });

  it('merges a newly auto-cached destination created during an active renewal session', async () => {
    vi.useFakeTimers();
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const oldEntry = {
      ...catalogEntryFromListing(sampleListing)!,
      listing: undefined,
    };
    await upsertCatalogEntries([oldEntry]);

    vi.setSystemTime(new Date('2027-01-01T10:00:00.000Z'));
    await savePendingRenewal('leboncoin', oldEntry.platformItemId);

    vi.setSystemTime(new Date('2027-01-01T10:01:00.000Z'));
    const autoCachedDest = catalogEntryFromListing({
      ...sampleListing,
      id: 'leboncoin-999888',
      platformItemId: '999888',
      originalUrl: 'https://www.leboncoin.fr/ad/ameublement/999888',
      title: 'Chaise scandinave fraîchement publiée',
      price: 60,
    })!;
    await upsertCatalogEntries([autoCachedDest]);

    vi.setSystemTime(new Date('2027-01-01T10:02:00.000Z'));
    const remapped = await remapCatalogRenewal(
      oldEntry,
      'https://www.leboncoin.fr/ad/ameublement/999888',
      '999888',
    );

    const renewed = remapped.entries.find((entry) => entry.key === 'leboncoin:999888');
    expect(renewed?.title).toBe('Chaise scandinave fraîchement publiée');
    expect(renewed?.price).toBe(60);
    expect(renewed?.listing?.createdAt).toBe('2027-01-01T10:02:00.000Z');
    expect(remapped.entries.some((entry) => entry.key === oldEntry.key)).toBe(false);
    expect(mem.store[PENDING_RENEWAL_KEY]).toBeNull();
  });

  it('rejects a destination cached before the renewal session started even after cancellation', async () => {
    vi.useFakeTimers();
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const oldEntry = catalogEntryFromListing(sampleListing)!;
    vi.setSystemTime(new Date('2027-01-01T09:59:00.000Z'));
    const existingEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'leboncoin-999888',
      platformItemId: '999888',
      originalUrl: 'https://www.leboncoin.fr/ad/ameublement/999888',
    })!;
    await upsertCatalogEntries([oldEntry, existingEntry]);

    vi.setSystemTime(new Date('2027-01-01T10:00:00.000Z'));
    await savePendingRenewal('leboncoin', oldEntry.platformItemId);
    await expect(
      remapCatalogRenewal(oldEntry, existingEntry.url, existingEntry.platformItemId),
    ).rejects.toThrow('existe déjà');

    await clearPendingRenewal();
    expect(mem.store[PENDING_RENEWAL_KEY]).toBeNull();
  });

  it('builds the renewed listing from the latest stored source entry rather than stale snapshot', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const summarySnapshot = {
      ...catalogEntryFromListing(sampleListing)!,
      listing: undefined,
      price: 50,
    };
    await upsertCatalogEntries([summarySnapshot]);

    const refreshedFull = catalogEntryFromListing({
      ...sampleListing,
      price: 62,
      description: 'Description mise à jour\n\n[REF:V987654]',
    })!;
    await upsertCatalogEntries([refreshedFull]);

    const remapped = await remapCatalogRenewal(
      summarySnapshot,
      'https://www.leboncoin.fr/ad/ameublement/999888',
      '999888',
    );
    const renewed = remapped.entries.find((entry) => entry.key === 'leboncoin:999888');
    expect(renewed?.price).toBe(62);
    expect(renewed?.listing?.description).toContain('Description mise à jour');
    expect(renewed?.competitorRef).toEqual({ platform: 'vinted', id: '987654' });
  });

  it('keeps [REF]-only counterpart links durable across subsequent counterpart auto-cache refreshes', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);

    const vintedEntry = catalogEntryFromListing({
      ...sampleListing,
      id: 'vinted-987654',
      source: 'vinted',
      originalUrl: 'https://www.vinted.fr/items/987654',
      platformItemId: '987654',
      description: 'Chaise scandinave',
      competitorRef: undefined,
    })!;
    const leboncoinEntry = catalogEntryFromListing(sampleListing)!;
    await upsertCatalogEntries([vintedEntry, leboncoinEntry]);

    await remapCatalogRenewal(vintedEntry, 'https://www.vinted.fr/items/999888', '999888');

    // Re-cache the LeBonCoin counterpart whose marketplace description still has [REF:V987654]
    await upsertCatalogEntries([catalogEntryFromListing(sampleListing)!]);

    const report = buildComparisonReport(await getCatalogEntries(), await getManualLinks());
    expect(report.pairs).toEqual([
      expect.objectContaining({
        matchSource: 'manual',
        vinted: expect.objectContaining({ platformItemId: '999888' }),
        leboncoin: expect.objectContaining({ platformItemId: '3335528001' }),
      }),
    ]);
  });

  it('removes only the missing Vinted item from catalog, history, selection and manual links', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);
    const missing: NormalizedListing = {
      ...sampleListing,
      source: 'vinted',
      platformItemId: '123',
      originalUrl: 'https://www.vinted.fr/items/123',
      id: 'vinted-123',
    };
    await upsertCatalogEntries([
      catalogEntryFromListing(missing)!,
      catalogEntryFromListing(sampleListing)!,
    ]);
    mem.store[STORAGE_KEYS.HISTORY] = [missing, sampleListing];
    mem.store[STORAGE_KEYS.CURRENT_LISTING] = missing;
    await saveManualLink('123', '3335528001');

    await removeMissingListing('vinted', '123');

    expect((await getCatalogEntries()).map((entry) => entry.key)).toEqual(['leboncoin:3335528001']);
    expect(mem.store[STORAGE_KEYS.HISTORY]).toEqual([sampleListing]);
    expect(mem.store[STORAGE_KEYS.CURRENT_LISTING]).toBeNull();
    expect(await getManualLinks()).toEqual([]);
  });

  it('removes a disabled LeBonCoin item without removing its Vinted counterpart', async () => {
    const mem = createMemoryChrome();
    vi.stubGlobal('chrome', mem.chrome);
    const vinted = {
      ...sampleListing,
      source: 'vinted' as const,
      id: 'vinted-123',
      platformItemId: '123',
      originalUrl: 'https://www.vinted.fr/items/123',
    };
    await upsertCatalogEntries([
      catalogEntryFromListing(sampleListing)!,
      catalogEntryFromListing(vinted)!,
    ]);
    mem.store[STORAGE_KEYS.HISTORY] = [sampleListing, vinted];
    mem.store[STORAGE_KEYS.CURRENT_LISTING] = vinted;
    await saveManualLink('123', '3335528001');
    await removeMissingListing('leboncoin', '3335528001');
    expect((await getCatalogEntries()).map((entry) => entry.key)).toEqual(['vinted:123']);
    expect(mem.store[STORAGE_KEYS.HISTORY]).toEqual([vinted]);
    expect(mem.store[STORAGE_KEYS.CURRENT_LISTING]).toEqual(vinted);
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
