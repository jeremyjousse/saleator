import { describe, expect, it } from 'vitest';
import {
  buildComparisonReport,
  computeTitleSimilarity,
  extractPlatformItemId,
  formatCompetitorRefTag,
  matchesComparisonSearch,
  parseCompetitorRef,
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
