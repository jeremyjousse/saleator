import { z } from 'zod';
import {
  CompetitorRefSchema,
  ListingStatusSchema,
  NormalizedListingSchema,
  PlatformSchema,
  type CompetitorRef,
  type ListingStatus,
  type NormalizedListing,
  type Platform,
} from '../types/listing';

const SUPPORTED_VINTED_HOST_RE = /^(?:www\.)?vinted\.(?:fr|com|es|it|de|be|nl|pt|lt)$/i;
const SUPPORTED_LEBONCOIN_HOST_RE = /^(?:www\.)?leboncoin\.fr$/i;

export function isSupportedPlatformUrl(rawUrl: string, platform: Platform): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return platform === 'vinted'
      ? SUPPORTED_VINTED_HOST_RE.test(parsed.hostname)
      : SUPPORTED_LEBONCOIN_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function getSafeVintedNewItemUrl(originalUrl?: string): string {
  if (originalUrl && isSupportedPlatformUrl(originalUrl, 'vinted')) {
    const parsed = new URL(originalUrl);
    return `${parsed.origin}/items/new`;
  }
  return 'https://www.vinted.fr/items/new';
}

export const CatalogEntrySchema = z
  .object({
    key: z.string().min(1),
    platform: PlatformSchema,
    platformItemId: z.string().min(1),
    url: z.string().url(),
    title: z.string().min(1),
    price: z.number().nonnegative(),
    status: ListingStatusSchema.default('active'),
    photosCount: z.number().int().nonnegative().default(0),
    coverUrl: z.string().optional(),
    competitorRef: CompetitorRefSchema.optional(),
    updatedAt: z.string(),
    listing: NormalizedListingSchema.optional(),
  })
  .superRefine((entry, ctx) => {
    if (!isSupportedPlatformUrl(entry.url, entry.platform)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['url'],
        message: `URL must use HTTPS on a supported ${entry.platform} domain`,
      });
    }
  });
export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;

export const ManualLinkSchema = z.object({
  vintedId: z.string().min(1),
  leboncoinId: z.string().min(1),
  createdAt: z.string(),
});
export type ManualLink = z.infer<typeof ManualLinkSchema>;

export type ComparisonState =
  | 'sold_conflict'
  | 'availability_diff'
  | 'price_diff'
  | 'synced'
  | 'vinted_only'
  | 'leboncoin_only';

export type ComparisonMatchSource = 'manual' | 'ref_tag' | 'title_suggestion' | 'unmatched';

export interface ComparisonPair {
  pairKey: string;
  vinted?: CatalogEntry;
  leboncoin?: CatalogEntry;
  matchSource: ComparisonMatchSource;
  state: ComparisonState;
  priceDiff?: number;
  photosDiff?: number;
}

export interface ComparisonSummary {
  totalPairs: number;
  soldConflicts: number;
  availabilityDiffs: number;
  priceDiffs: number;
  vintedOnly: number;
  leboncoinOnly: number;
  synced: number;
}

export interface ComparisonReport {
  pairs: ComparisonPair[];
  summary: ComparisonSummary;
}

export function sortCatalogEntriesOldestFirst(entries: CatalogEntry[]): CatalogEntry[] {
  return entries.toSorted((a, b) => {
    const getTimestamp = (entry: CatalogEntry): number => {
      const publicationTime = entry.listing ? Date.parse(entry.listing.createdAt) : Number.NaN;
      const cacheTime = Date.parse(entry.updatedAt);
      return Number.isNaN(publicationTime)
        ? Number.isNaN(cacheTime)
          ? 0
          : cacheTime
        : publicationTime;
    };
    return getTimestamp(a) - getTimestamp(b);
  });
}

export function filterCatalogEntriesByPlatform(
  entries: CatalogEntry[],
  platform: Platform,
): CatalogEntry[] {
  return entries.filter((entry) => entry.platform === platform);
}

export function filterRenewableCatalogEntries(
  entries: CatalogEntry[],
  platform: Platform,
): CatalogEntry[] {
  return entries.filter(
    (entry) => entry.platform === platform && entry.status !== 'sold' && entry.status !== 'paused',
  );
}

export interface CrossReferenceRenewal {
  oldPlatform: Platform;
  oldId: string;
  newPlatform: Platform;
  newId: string;
}

export function remapCrossReferenceLinks(
  entries: CatalogEntry[],
  manualLinks: ManualLink[],
  renewal: CrossReferenceRenewal,
): { entries: CatalogEntry[]; manualLinks: ManualLink[] } {
  const remapId = (platform: Platform, id: string): string =>
    platform === renewal.oldPlatform && id === renewal.oldId ? renewal.newId : id;

  const counterpartPairs: Array<{ vintedId: string; leboncoinId: string }> = [];
  const remappedEntries = entries.map((entry) => {
    const entryRefMatches =
      entry.competitorRef?.platform === renewal.oldPlatform &&
      entry.competitorRef.id === renewal.oldId;
    const listingRefMatches =
      entry.listing?.competitorRef?.platform === renewal.oldPlatform &&
      entry.listing.competitorRef.id === renewal.oldId;

    if ((entryRefMatches || listingRefMatches) && entry.platform !== renewal.newPlatform) {
      counterpartPairs.push(
        renewal.newPlatform === 'vinted'
          ? { vintedId: renewal.newId, leboncoinId: entry.platformItemId }
          : { vintedId: entry.platformItemId, leboncoinId: renewal.newId },
      );
    }

    const competitorRef = entryRefMatches
      ? { platform: renewal.newPlatform, id: renewal.newId }
      : entry.competitorRef;

    const listing =
      entry.listing && listingRefMatches
        ? {
            ...entry.listing,
            competitorRef: { platform: renewal.newPlatform, id: renewal.newId },
          }
        : entry.listing;

    return {
      ...entry,
      competitorRef,
      listing,
    };
  });

  const seenPairs = new Set<string>();
  const remappedLinks: ManualLink[] = [];
  for (const link of manualLinks) {
    const remapped = {
      ...link,
      vintedId: remapId('vinted', link.vintedId),
      leboncoinId: remapId('leboncoin', link.leboncoinId),
    };
    const pairKey = `${remapped.vintedId}:${remapped.leboncoinId}`;
    if (!seenPairs.has(pairKey)) {
      seenPairs.add(pairKey);
      remappedLinks.push(remapped);
    }
  }

  for (const pair of counterpartPairs) {
    const pairKey = `${pair.vintedId}:${pair.leboncoinId}`;
    if (!seenPairs.has(pairKey)) {
      seenPairs.add(pairKey);
      remappedLinks.push({
        vintedId: pair.vintedId,
        leboncoinId: pair.leboncoinId,
        createdAt: new Date().toISOString(),
      });
    }
  }

  return { entries: remappedEntries, manualLinks: remappedLinks };
}

const RATE_LIMIT_TITLE_OR_HEADING_RE =
  /you are rate limited|rate limit(?:ed| exceeded)|too many requests|trop de requ[eê]tes|just a moment|attention required|access denied|vous avez [eé]t[eé] bloqu[eé]/i;

const STRICT_RATE_LIMIT_BODY_RE = /\byou are rate limited\b|\brate limit exceeded\b/i;

export function isRateLimitedOrBlockedDocument(doc: Document = document): boolean {
  const titleAndHeading = [
    doc.title,
    doc.querySelector('h1')?.textContent,
    doc.querySelector('h2')?.textContent,
  ]
    .filter(Boolean)
    .join(' ');

  if (RATE_LIMIT_TITLE_OR_HEADING_RE.test(titleAndHeading)) {
    return true;
  }

  const bodyText = doc.body?.textContent?.trim() ?? '';
  if (STRICT_RATE_LIMIT_BODY_RE.test(bodyText)) {
    return true;
  }

  const mainText = doc.querySelector('main')?.textContent?.trim() ?? '';
  if (
    mainText.length > 0 &&
    mainText.length < 3000 &&
    RATE_LIMIT_TITLE_OR_HEADING_RE.test(mainText)
  ) {
    return true;
  }

  if (
    bodyText.length > 0 &&
    bodyText.length < 3000 &&
    RATE_LIMIT_TITLE_OR_HEADING_RE.test(bodyText)
  ) {
    return true;
  }

  return false;
}

export function extractPlatformItemId(url: string, platform: Platform): string | null {
  if (!url) return null;
  let pathname: string;
  if (url.startsWith('/')) {
    try {
      pathname = new URL(url, 'https://saleator.invalid').pathname;
    } catch {
      return null;
    }
  } else {
    try {
      pathname = new URL(url).pathname;
    } catch {
      return null;
    }
  }

  if (platform === 'vinted') {
    const match = pathname.match(/\/items\/(\d+)(?:[-/]|$)/);
    return match?.[1] ?? null;
  }
  const match = pathname.match(/\/(?:ad|vi|annonce)\/(?:[^/]+\/)?(\d+)(?:\.html)?(?:\/|$)/);
  return match?.[1] ?? null;
}

export function matchesListingItemId(
  listing: NormalizedListing,
  platform: Platform,
  itemId: string,
): boolean {
  return (
    listing.source === platform &&
    (listing.platformItemId ?? extractPlatformItemId(listing.originalUrl, platform)) === itemId
  );
}

export function formatCompetitorRefTag(platform: Platform, id: string): string {
  const prefix = platform === 'leboncoin' ? 'L' : 'V';
  return `[REF:${prefix}${id.trim()}]`;
}

export function parseCompetitorRef(text: string): CompetitorRef | null {
  if (!text) return null;
  const match = text.match(/\[\s*REF\s*:\s*([LV])\s*(\d+)\s*\]/i);
  if (!match || !match[1] || !match[2]) return null;
  const code = match[1].toUpperCase();
  return {
    platform: code === 'L' ? 'leboncoin' : 'vinted',
    id: match[2],
  };
}

export function upsertCompetitorRefInDescription(
  description: string,
  competitorPlatform: Platform,
  competitorId: string,
): string {
  const tag = formatCompetitorRefTag(competitorPlatform, competitorId);
  const cleaned = description.replaceAll(/\n{0,2}\[\s*REF\s*:\s*[LV]\s*\d+\s*\]/gi, '').trimEnd();
  return cleaned ? `${cleaned}\n\n${tag}` : tag;
}

export function normalizeTitleForMatch(title: string): string {
  return title
    .normalize('NFD')
    .replaceAll(/\p{Mark}/gu, '')
    .toLocaleLowerCase()
    .replaceAll(/[^a-z0-9\s]/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/\p{Mark}/gu, '')
    .toLocaleLowerCase()
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

function matchesSearch(values: (string | undefined)[], query: string): boolean {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return true;

  const haystack = normalizeSearchText(
    values.filter((value): value is string => Boolean(value)).join(' '),
  );

  return normalizedQuery.split(' ').every((token) => haystack.includes(token));
}

export function matchesCatalogEntrySearch(entry: CatalogEntry, query: string): boolean {
  return matchesSearch([entry.title, entry.platformItemId], query);
}

export function matchesComparisonSearch(pair: ComparisonPair, query: string): boolean {
  return matchesSearch(
    [
      pair.vinted?.title,
      pair.vinted?.platformItemId,
      pair.leboncoin?.title,
      pair.leboncoin?.platformItemId,
    ],
    query,
  );
}

export function computeTitleSimilarity(titleA: string, titleB: string): number {
  const normA = normalizeTitleForMatch(titleA);
  const normB = normalizeTitleForMatch(titleB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const tokensA = new Set(normA.split(' ').filter((t) => t.length >= 2));
  const tokensB = new Set(normB.split(' ').filter((t) => t.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function isUnavailableStatus(status: ListingStatus): boolean {
  return status === 'sold' || status === 'paused';
}

function computePairState(vinted?: CatalogEntry, leboncoin?: CatalogEntry): ComparisonState {
  if (vinted && leboncoin) {
    const vSold = vinted.status === 'sold';
    const lSold = leboncoin.status === 'sold';
    if (
      (vSold && !isUnavailableStatus(leboncoin.status)) ||
      (lSold && !isUnavailableStatus(vinted.status))
    ) {
      return 'sold_conflict';
    }
    if (
      vinted.status !== leboncoin.status &&
      (vinted.status === 'active' || leboncoin.status === 'active')
    ) {
      return 'availability_diff';
    }
    if (Math.abs(vinted.price - leboncoin.price) > 0.01) {
      return 'price_diff';
    }
    return 'synced';
  }
  return vinted ? 'vinted_only' : 'leboncoin_only';
}

const STATE_SORT_PRIORITY: Record<ComparisonState, number> = {
  sold_conflict: 0,
  availability_diff: 1,
  price_diff: 2,
  vinted_only: 3,
  leboncoin_only: 4,
  synced: 5,
};

export function buildComparisonReport(
  entries: CatalogEntry[],
  manualLinks: ManualLink[],
): ComparisonReport {
  const vintedMap = new Map<string, CatalogEntry>();
  const lbcMap = new Map<string, CatalogEntry>();

  for (const entry of entries) {
    if (entry.platform === 'vinted') {
      vintedMap.set(entry.platformItemId, entry);
    } else {
      lbcMap.set(entry.platformItemId, entry);
    }
  }

  const usedVinted = new Set<string>();
  const usedLbc = new Set<string>();
  const pairs: ComparisonPair[] = [];

  const pushPair = (
    vinted: CatalogEntry | undefined,
    leboncoin: CatalogEntry | undefined,
    matchSource: ComparisonMatchSource,
  ) => {
    if (vinted) usedVinted.add(vinted.platformItemId);
    if (leboncoin) usedLbc.add(leboncoin.platformItemId);
    const state = computePairState(vinted, leboncoin);
    pairs.push({
      pairKey: `${vinted?.platformItemId ?? 'none'}:${leboncoin?.platformItemId ?? 'none'}`,
      vinted,
      leboncoin,
      matchSource,
      state,
      priceDiff:
        vinted && leboncoin ? Math.round((vinted.price - leboncoin.price) * 100) / 100 : undefined,
      photosDiff: vinted && leboncoin ? vinted.photosCount - leboncoin.photosCount : undefined,
    });
  };

  // 1. Explicit manual links
  for (const link of manualLinks) {
    if (usedVinted.has(link.vintedId) || usedLbc.has(link.leboncoinId)) continue;
    const vEntry = vintedMap.get(link.vintedId);
    const lEntry = lbcMap.get(link.leboncoinId);
    if (vEntry && lEntry) {
      pushPair(vEntry, lEntry, 'manual');
    }
  }

  // 2. [REF:L...] / [REF:V...] tags embedded in descriptions
  for (const vEntry of vintedMap.values()) {
    if (usedVinted.has(vEntry.platformItemId)) continue;
    if (vEntry.competitorRef?.platform === 'leboncoin') {
      const targetId = vEntry.competitorRef.id;
      const lEntry = lbcMap.get(targetId);
      if (lEntry && !usedLbc.has(targetId)) {
        pushPair(vEntry, lEntry, 'ref_tag');
      }
    }
  }

  for (const lEntry of lbcMap.values()) {
    if (usedLbc.has(lEntry.platformItemId)) continue;
    if (lEntry.competitorRef?.platform === 'vinted') {
      const targetId = lEntry.competitorRef.id;
      const vEntry = vintedMap.get(targetId);
      if (vEntry && !usedVinted.has(targetId)) {
        pushPair(vEntry, lEntry, 'ref_tag');
      }
    }
  }

  // 3. Title similarity suggestions for unmatched entries (>= 0.75)
  for (const vEntry of vintedMap.values()) {
    if (usedVinted.has(vEntry.platformItemId)) continue;

    let bestMatch: CatalogEntry | undefined;
    let bestScore = 0;

    for (const lEntry of lbcMap.values()) {
      if (usedLbc.has(lEntry.platformItemId)) continue;
      const score = computeTitleSimilarity(vEntry.title, lEntry.title);
      if (score >= 0.75 && score > bestScore) {
        bestScore = score;
        bestMatch = lEntry;
      }
    }

    if (bestMatch) {
      pushPair(vEntry, bestMatch, 'title_suggestion');
    }
  }

  // 4. Remaining unmatched entries
  for (const vEntry of vintedMap.values()) {
    if (!usedVinted.has(vEntry.platformItemId)) {
      pushPair(vEntry, undefined, 'unmatched');
    }
  }

  for (const lEntry of lbcMap.values()) {
    if (!usedLbc.has(lEntry.platformItemId)) {
      pushPair(undefined, lEntry, 'unmatched');
    }
  }

  const sortedPairs = pairs.toSorted(
    (a, b) => STATE_SORT_PRIORITY[a.state] - STATE_SORT_PRIORITY[b.state],
  );

  const summary: ComparisonSummary = {
    totalPairs: sortedPairs.length,
    soldConflicts: sortedPairs.filter((p) => p.state === 'sold_conflict').length,
    availabilityDiffs: sortedPairs.filter((p) => p.state === 'availability_diff').length,
    priceDiffs: sortedPairs.filter((p) => p.state === 'price_diff').length,
    vintedOnly: sortedPairs.filter((p) => p.state === 'vinted_only').length,
    leboncoinOnly: sortedPairs.filter((p) => p.state === 'leboncoin_only').length,
    synced: sortedPairs.filter((p) => p.state === 'synced').length,
  };

  return { pairs: sortedPairs, summary };
}
