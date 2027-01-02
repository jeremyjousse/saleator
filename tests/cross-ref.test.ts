import { describe, expect, it } from 'vitest';
import {
  buildComparisonReport,
  computeTitleSimilarity,
  extractPlatformItemId,
  formatCompetitorRefTag,
  matchesCatalogEntrySearch,
  matchesComparisonSearch,
  matchesListingItemId,
  parseCompetitorRef,
  remapCrossReferenceLinks,
  sortCatalogEntriesOldestFirst,
  filterRenewableCatalogEntries,
  upsertCompetitorRefInDescription,
  type CatalogEntry,
  type ComparisonPair,
} from '../src/services/cross-ref';

describe('Cross-Reference Helpers', () => {
  it('extracts platform IDs from Vinted and LeBonCoin URLs including edit routes', () => {
    expect(
      extractPlatformItemId('https://www.vinted.fr/items/123456789-veste-cuir', 'vinted'),
    ).toBe('123456789');
    expect(extractPlatformItemId('https://www.vinted.fr/items/123456789/edit', 'vinted')).toBe(
      '123456789',
    );
    expect(extractPlatformItemId('https://www.vinted.fr/items/new', 'vinted')).toBeNull();

    expect(
      extractPlatformItemId('https://www.leboncoin.fr/ad/electromenager/2379755091', 'leboncoin'),
    ).toBe('2379755091');
    expect(
      extractPlatformItemId('https://www.leboncoin.fr/annonce/3335528001/editer', 'leboncoin'),
    ).toBe('3335528001');
    expect(
      extractPlatformItemId('https://www.leboncoin.fr/annonce/3335528001.html', 'leboncoin'),
    ).toBe('3335528001');
  });

  it('formats, parses, and upserts [REF:...] tags without duplication', () => {
    expect(formatCompetitorRefTag('leboncoin', '2379755091')).toBe('[REF:L2379755091]');
    expect(formatCompetitorRefTag('vinted', '987654')).toBe('[REF:V987654]');

    expect(parseCompetitorRef('Super état\n\n[ref: l2379755091]')).toEqual({
      platform: 'leboncoin',
      id: '2379755091',
    });
    expect(parseCompetitorRef('Description [REF:V987654]')).toEqual({
      platform: 'vinted',
      id: '987654',
    });
    expect(parseCompetitorRef('Aucune référence')).toBeNull();

    const updated = upsertCompetitorRefInDescription(
      'Veste en jean\n\n[REF:V111]',
      'vinted',
      '987654',
    );
    expect(updated).toBe('Veste en jean\n\n[REF:V987654]');
    expect(upsertCompetitorRefInDescription('', 'leboncoin', '42')).toBe('[REF:L42]');
  });

  it('computes normalized title similarity', () => {
    expect(
      computeTitleSimilarity('Veste en cuir vintage Taille M', 'Veste en cuir vintage taille M'),
    ).toBe(1);
    expect(computeTitleSimilarity('Sorbetière Magimix', 'Vélo de route Carbon')).toBe(0);
  });
});

describe('Renewer helpers', () => {
  const makeEntry = (
    overrides: Partial<CatalogEntry> & { platform: 'vinted' | 'leboncoin'; platformItemId: string },
  ): CatalogEntry => ({
    key: `${overrides.platform}:${overrides.platformItemId}`,
    url:
      overrides.platform === 'vinted'
        ? `https://www.vinted.fr/items/${overrides.platformItemId}`
        : `https://www.leboncoin.fr/ad/autres/${overrides.platformItemId}`,
    title: 'Article test',
    price: 30,
    status: 'active',
    photosCount: 2,
    updatedAt: '2026-12-26T10:00:00.000Z',
    ...overrides,
  });

  it('sorts oldest first and filters by website', () => {
    const entries = [
      makeEntry({
        platform: 'vinted',
        platformItemId: '300',
        listing: {
          id: 'vinted-300',
          source: 'vinted',
          originalUrl: 'https://www.vinted.fr/items/300',
          platformItemId: '300',
          title: 'Plus récent',
          description: '',
          price: 30,
          currency: 'EUR',
          condition: 'very_good',
          category: { sourceCategory: 'Autre', normalized: 'other' },
          photos: [{ url: 'https://img.vinted.net/300.jpg', isCover: true }],
          createdAt: '2026-12-28T10:00:00.000Z',
        },
      }),
      makeEntry({
        platform: 'leboncoin',
        platformItemId: '100',
        updatedAt: '2026-12-25T10:00:00.000Z',
      }),
      makeEntry({
        platform: 'vinted',
        platformItemId: '200',
        updatedAt: '2026-12-27T10:00:00.000Z',
      }),
    ];

    expect(sortCatalogEntriesOldestFirst(entries).map((entry) => entry.platformItemId)).toEqual([
      '100',
      '200',
      '300',
    ]);
    expect(
      filterRenewableCatalogEntries(entries, 'vinted').map((entry) => entry.platformItemId),
    ).toEqual(['300', '200']);
  });

  it('falls back to cache timestamp when publication date is unavailable', () => {
    const entries = [
      makeEntry({
        platform: 'leboncoin',
        platformItemId: '100',
        updatedAt: '2026-12-20T10:00:00.000Z',
      }),
      makeEntry({
        platform: 'leboncoin',
        platformItemId: '200',
        updatedAt: '2026-12-22T10:00:00.000Z',
      }),
    ];

    expect(sortCatalogEntriesOldestFirst(entries).map((entry) => entry.platformItemId)).toEqual([
      '100',
      '200',
    ]);
  });

  it('excludes sold and paused listings from both website filters', () => {
    const entries = [
      makeEntry({ platform: 'vinted', platformItemId: '100', status: 'active' }),
      makeEntry({ platform: 'vinted', platformItemId: '200', status: 'sold' }),
      makeEntry({ platform: 'leboncoin', platformItemId: '300', status: 'paused' }),
      makeEntry({ platform: 'leboncoin', platformItemId: '400', status: 'reserved' }),
    ];

    expect(
      filterRenewableCatalogEntries(entries, 'vinted').map((entry) => entry.platformItemId),
    ).toEqual(['100']);
    expect(
      filterRenewableCatalogEntries(entries, 'leboncoin').map((entry) => entry.platformItemId),
    ).toEqual(['400']);
  });

  it('searches listing titles and numbers without case or accent sensitivity', () => {
    const entry = makeEntry({
      platform: 'vinted',
      platformItemId: '12345678',
      title: 'Sorbetière Magimix',
    });

    expect(matchesCatalogEntrySearch(entry, '  MAGIMIX sorbetiere  ')).toBe(true);
    expect(matchesCatalogEntrySearch(entry, '3456')).toBe(true);
    expect(matchesCatalogEntrySearch(entry, 'velo')).toBe(false);
    expect(matchesCatalogEntrySearch(entry, '   ')).toBe(true);
  });

  it('remaps manual links and competitor references to renewed IDs', () => {
    const oldEntry = makeEntry({
      platform: 'vinted',
      platformItemId: '100',
      competitorRef: { platform: 'leboncoin', id: '200' },
    });
    const counterpart = makeEntry({
      platform: 'leboncoin',
      platformItemId: '200',
      competitorRef: { platform: 'vinted', id: '100' },
    });

    const remapped = remapCrossReferenceLinks(
      [oldEntry, counterpart],
      [{ vintedId: '100', leboncoinId: '200', createdAt: '2026-12-26T10:00:00.000Z' }],
      { oldPlatform: 'vinted', oldId: '100', newPlatform: 'vinted', newId: '999' },
    );

    expect(remapped.manualLinks).toEqual([
      { vintedId: '999', leboncoinId: '200', createdAt: '2026-12-26T10:00:00.000Z' },
    ]);
    expect(remapped.entries[0]?.competitorRef).toEqual({ platform: 'leboncoin', id: '200' });
    expect(remapped.entries[1]?.competitorRef).toEqual({ platform: 'vinted', id: '999' });
  });

  it('creates a durable manual link when renewing a pair linked only via counterpart [REF] tag', () => {
    const oldEntry = makeEntry({
      platform: 'vinted',
      platformItemId: '100',
    });
    const counterpart = makeEntry({
      platform: 'leboncoin',
      platformItemId: '200',
      competitorRef: { platform: 'vinted', id: '100' },
    });

    const remapped = remapCrossReferenceLinks([oldEntry, counterpart], [], {
      oldPlatform: 'vinted',
      oldId: '100',
      newPlatform: 'vinted',
      newId: '999',
    });

    expect(remapped.entries[1]?.competitorRef).toEqual({ platform: 'vinted', id: '999' });
    expect(remapped.manualLinks).toEqual([
      expect.objectContaining({ vintedId: '999', leboncoinId: '200' }),
    ]);
  });

  it('matches normalized listings by platform and explicit or URL item ID', () => {
    const base = {
      id: 'vinted-123',
      source: 'vinted' as const,
      originalUrl: 'https://www.vinted.fr/items/123-livre',
      title: 'Livre',
      description: '',
      price: 5,
      currency: 'EUR' as const,
      condition: 'good' as const,
      category: { sourceCategory: 'Livres', normalized: 'books' },
      photos: [{ url: 'https://img.vinted.net/123.jpg', isCover: true }],
      createdAt: '2026-12-26T10:00:00.000Z',
    };

    expect(matchesListingItemId(base, 'vinted', '123')).toBe(true);
    expect(matchesListingItemId({ ...base, platformItemId: '999' }, 'vinted', '999')).toBe(true);
    expect(matchesListingItemId(base, 'leboncoin', '123')).toBe(false);
    expect(matchesListingItemId(base, 'vinted', '456')).toBe(false);
  });
});

describe('buildComparisonReport', () => {
  const makeEntry = (
    overrides: Partial<CatalogEntry> & { platform: 'vinted' | 'leboncoin'; platformItemId: string },
  ): CatalogEntry => ({
    key: `${overrides.platform}:${overrides.platformItemId}`,
    url:
      overrides.platform === 'vinted'
        ? `https://www.vinted.fr/items/${overrides.platformItemId}`
        : `https://www.leboncoin.fr/ad/autres/${overrides.platformItemId}`,
    title: 'Article test',
    price: 30,
    status: 'active',
    photosCount: 4,
    updatedAt: '2026-12-26T10:00:00.000Z',
    ...overrides,
  });

  it('matches by manual link, ref_tag, and title suggestion and flags sold conflicts first', () => {
    const entries: CatalogEntry[] = [
      // Sold conflict via REF tag
      makeEntry({
        platform: 'vinted',
        platformItemId: '100',
        title: 'Sorbetière Magimix',
        price: 35,
        status: 'sold',
        competitorRef: { platform: 'leboncoin', id: '200' },
      }),
      makeEntry({
        platform: 'leboncoin',
        platformItemId: '200',
        title: 'Bloque moteur sorbetière Magimix',
        price: 35,
        status: 'active',
      }),
      // Price diff via manual link
      makeEntry({
        platform: 'vinted',
        platformItemId: '101',
        title: 'Pull cachemire',
        price: 40,
      }),
      makeEntry({
        platform: 'leboncoin',
        platformItemId: '201',
        title: 'Pull laine',
        price: 45,
      }),
      // Title suggestion synced
      makeEntry({
        platform: 'vinted',
        platformItemId: '102',
        title: 'Lampe vintage laiton',
        price: 25,
      }),
      makeEntry({
        platform: 'leboncoin',
        platformItemId: '202',
        title: 'Lampe vintage laiton',
        price: 25,
      }),
      // Unmatched Vinted only
      makeEntry({
        platform: 'vinted',
        platformItemId: '103',
        title: 'Tasse céramique artisanale',
        price: 12,
      }),
    ];

    const report = buildComparisonReport(entries, [
      { vintedId: '101', leboncoinId: '201', createdAt: '2026-12-26T10:00:00.000Z' },
    ]);

    expect(report.summary).toEqual({
      totalPairs: 4,
      soldConflicts: 1,
      availabilityDiffs: 0,
      priceDiffs: 1,
      vintedOnly: 1,
      leboncoinOnly: 0,
      synced: 1,
    });

    expect(report.pairs[0]?.state).toBe('sold_conflict');
    expect(report.pairs[0]?.matchSource).toBe('ref_tag');

    expect(report.pairs[1]?.state).toBe('price_diff');
    expect(report.pairs[1]?.matchSource).toBe('manual');
    expect(report.pairs[1]?.priceDiff).toBe(-5);

    expect(report.pairs[2]?.state).toBe('vinted_only');

    expect(report.pairs[3]?.state).toBe('synced');
    expect(report.pairs[3]?.matchSource).toBe('title_suggestion');
  });
});

describe('matchesComparisonSearch', () => {
  const pair: ComparisonPair = {
    pairKey: '100:200',
    matchSource: 'manual',
    state: 'synced',
    vinted: {
      key: 'vinted:100',
      platform: 'vinted',
      platformItemId: '100456',
      url: 'https://www.vinted.fr/items/100456',
      title: 'Sorbetière Magimix Le Glacier',
      price: 35,
      status: 'active',
      photosCount: 3,
      updatedAt: '2026-12-26T10:00:00.000Z',
    },
    leboncoin: {
      key: 'leboncoin:200',
      platform: 'leboncoin',
      platformItemId: '200789',
      url: 'https://www.leboncoin.fr/ad/electromenager/200789',
      title: 'Machine à glace vintage',
      price: 35,
      status: 'active',
      photosCount: 3,
      updatedAt: '2026-12-26T10:00:00.000Z',
    },
  };

  it('matches empty or whitespace queries', () => {
    expect(matchesComparisonSearch(pair, '')).toBe(true);
    expect(matchesComparisonSearch(pair, '   ')).toBe(true);
  });

  it('matches accent-insensitive and multi-word tokens across Vinted and LeBonCoin titles', () => {
    expect(matchesComparisonSearch(pair, 'sorbetiere glacier')).toBe(true);
    expect(matchesComparisonSearch(pair, 'GLACE vintage')).toBe(true);
    expect(matchesComparisonSearch(pair, 'sorbetiere vintage')).toBe(true);
  });

  it('matches platform item IDs and rejects non-matching queries', () => {
    expect(matchesComparisonSearch(pair, '100456')).toBe(true);
    expect(matchesComparisonSearch(pair, '200789')).toBe(true);
    expect(matchesComparisonSearch(pair, 'vélo route')).toBe(false);
  });
});
