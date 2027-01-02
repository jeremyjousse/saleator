import {
  type NormalizedListing,
  type ListingPhoto,
  type ListingStatus,
  NormalizedListingSchema,
} from '../types/listing';
import { normalizeCategoryFromText, mapConditionFromVintedText } from './mapping';
import {
  extractPlatformItemId,
  isRateLimitedOrBlockedDocument,
  parseCompetitorRef,
  type CatalogEntry,
} from './cross-ref';
import { PLATFORM_MAX_PHOTOS } from './image-downloader';

export function cleanAndFilterVintedPhotoUrl(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || !trimmed.includes('vinted.net')) return null;

  // Strict exclusions
  if (
    trimmed.includes('/users/') ||
    trimmed.includes('/avatars/') ||
    trimmed.includes('/logos/') ||
    trimmed.includes('/badges/') ||
    trimmed.includes('/icons/') ||
    trimmed.includes('/assets/') ||
    trimmed.includes('/50x50/') ||
    trimmed.includes('/100x100/') ||
    trimmed.includes('/f50/') ||
    trimmed.includes('/f100/')
  ) {
    return null;
  }

  // If already has /f800/ or /f1200/, it's a confirmed item photo
  if (trimmed.includes('/f800/') || trimmed.includes('/f1200/')) {
    return trimmed;
  }

  // If it's an item photo path with /thumb/, /f300/, or a large WxH dimension (e.g. 310x430), upgrade it to /f800/
  if (trimmed.includes('/t/')) {
    const upgraded = trimmed.replace(/\/(thumb|f\d{3,4}|(?:[2-9]\d{2}|\d{4})x\d{3,4})\//, '/f800/');
    if (upgraded.includes('/f800/')) {
      return upgraded;
    }
  }

  return null;
}

function getVintedPhotoDedupeKey(cleanUrl: string): string {
  const baseUrl = cleanUrl.split('?')[0] ?? cleanUrl;
  const tokenMatch = baseUrl.match(/\/t\/([^/]+)\/[^/]+\/([^/]+)$/);
  if (tokenMatch?.[1] && tokenMatch[2]) {
    return `t/${tokenMatch[1]}/${tokenMatch[2]}`;
  }
  return baseUrl;
}

const IGNORED_OWNERSHIP_ANCESTORS =
  'header, nav, footer, [data-testid="header"], [id="user-menu-button"], ' +
  '[data-testid="user-menu-button"], [data-testid*="similar"], ' +
  '[data-testid*="recommendation"], [data-testid*="related"], ' +
  '[data-testid*="closet"], [data-testid*="user-items"], ' +
  '[data-testid*="feed"], .similar-items, .related-items, [id^="saleator-"]';

function normalizeVintedControlText(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/\p{Mark}/gu, '')
    .replaceAll(/[\u2018\u2019\u02BC]/g, "'")
    .toLocaleLowerCase()
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

function getVisibleVintedControls(doc: Document): Element[] {
  return Array.from(doc.querySelectorAll('button, a, [role="button"]')).filter(
    (el) =>
      !el.closest(IGNORED_OWNERSHIP_ANCESTORS) &&
      !el.hasAttribute('hidden') &&
      el.getAttribute('aria-hidden') !== 'true',
  );
}

function isVintedBuyControl(el: Element): boolean {
  const testId = (el.getAttribute('data-testid') ?? '').toLocaleLowerCase();
  if (testId === 'item-buy-button') return true;

  const text = normalizeVintedControlText(el.textContent ?? '');
  const ariaLabel = normalizeVintedControlText(el.getAttribute('aria-label') ?? '');
  const isLink = el.tagName.toLowerCase() === 'a';
  const buyPattern = isLink ? /^acheter\b/ : /\bacheter\b/;

  return buyPattern.test(text) || buyPattern.test(ariaLabel);
}

export function hasVintedBuyButton(doc: Document = document): boolean {
  return getVisibleVintedControls(doc).some(isVintedBuyControl);
}

export function isOwnVintedListingPage(doc: Document = document): boolean {
  if (isRateLimitedOrBlockedDocument(doc)) {
    return false;
  }

  const pathname =
    doc.location?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '');

  if (/\/items\/\d+\/edit(?:[/?#]|$)/.test(pathname)) {
    const titleInput = doc.querySelector<HTMLInputElement>(
      'input[name="title"], input[data-testid="item-title-input"], #title',
    );
    const descInput = doc.querySelector<HTMLTextAreaElement>(
      'textarea[name="description"], textarea[data-testid="item-description-input"], #description',
    );
    const hasLoadedForm = Boolean(titleInput?.value.trim() || descInput);
    return hasLoadedForm && !hasVintedBuyButton(doc);
  }

  if (!/\/items\/\d+/.test(pathname)) {
    return false;
  }

  let hasEditButton = false;
  let hasDeleteButton = false;

  for (const el of getVisibleVintedControls(doc)) {
    if (isVintedBuyControl(el)) {
      return false;
    }

    const text = normalizeVintedControlText(el.textContent ?? '');
    const ariaLabel = normalizeVintedControlText(el.getAttribute('aria-label') ?? '');

    if (text.includes("modifier l'annonce") || ariaLabel.includes("modifier l'annonce")) {
      hasEditButton = true;
    }

    if (/\bsupprimer\b/.test(text) || /\bsupprimer\b/.test(ariaLabel)) {
      hasDeleteButton = true;
    }
  }

  return hasEditButton && hasDeleteButton;
}

function isInsideIgnoredSection(el: Element): boolean {
  return Boolean(
    el.closest(
      'header, nav, footer, aside, [id="user-menu-button"], [data-testid="user-menu-button"], ' +
        '[data-testid="header"], figure[class*="avatar"], figure[class*="header-avatar"], ' +
        'div[class*="Image__circle"], [data-testid*="similar"], [data-testid*="recommendation"], ' +
        '[data-testid*="related"], [data-testid*="closet"], [data-testid*="user-items"], ' +
        '[data-testid*="feed"], .similar-items, .related-items',
    ),
  );
}

const IGNORED_SCRIPT_KEY_SUBSTRINGS = [
  'similar',
  'closet',
  'recommended',
  'recommendation',
  'user_items',
  'useritems',
  'related',
  'other_items',
  'otheritems',
  'seller_items',
  'selleritems',
  'feed',
  'catalog',
];

const EXACT_IGNORED_SCRIPT_KEYS = new Set(['user', 'seller', 'buyer', 'author', 'productitem']);

function scanBalancedJsonEnd(source: string, startIndex: number): number {
  const openChar = source[startIndex];
  if (openChar !== '[' && openChar !== '{') return -1;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '[' || ch === '{') {
      depth++;
    } else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

function advanceUtf8Bytes(text: string, start: number, byteLen: number): number {
  let bytes = 0;
  let i = start;
  while (i < text.length && bytes < byteLen) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
      i += 1;
    } else if (code < 0x800) {
      bytes += 2;
      i += 1;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 2;
    } else {
      bytes += 3;
      i += 1;
    }
  }
  return i;
}

const NEXT_FLIGHT_PUSH_RE = /__next_f(?:\s*=\s*[^;)]+)?\)?\s*\.push\s*\(/g;

function extractNextFlightText(doc: Document): string {
  const chunks: string[] = [];
  const scripts = doc.querySelectorAll('script:not([src])');

  for (const script of Array.from(scripts)) {
    const typeAttr = script.getAttribute('type')?.toLowerCase();
    if (typeAttr === 'application/ld+json' || typeAttr === 'application/json') {
      continue;
    }

    const content = script.textContent;
    if (!content || !content.includes('__next_f')) {
      continue;
    }

    NEXT_FLIGHT_PUSH_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = NEXT_FLIGHT_PUSH_RE.exec(content)) !== null) {
      let argStart = match.index + match[0].length;
      while (argStart < content.length && /\s/.test(content[argStart] ?? '')) {
        argStart++;
      }

      if (content[argStart] !== '[') {
        continue;
      }

      const argEnd = scanBalancedJsonEnd(content, argStart);
      if (argEnd === -1) break;

      try {
        const parsed: unknown = JSON.parse(content.slice(argStart, argEnd + 1));
        if (Array.isArray(parsed) && parsed[0] === 1 && typeof parsed[1] === 'string') {
          chunks.push(parsed[1]);
        }
      } catch {
        // Ignore malformed flight push call
      }

      NEXT_FLIGHT_PUSH_RE.lastIndex = argEnd + 1;
    }
  }

  return chunks.join('');
}

function parseNextFlightPayloads(flightText: string): {
  recordsById: Map<string, unknown>;
  payloads: unknown[];
} {
  const recordsById = new Map<string, unknown>();
  const payloads: unknown[] = [];

  let pos = 0;
  while (pos < flightText.length) {
    while (pos < flightText.length && (flightText[pos] === '\n' || flightText[pos] === '\r')) {
      pos++;
    }
    if (pos >= flightText.length) break;

    const remaining = flightText.slice(pos, pos + 24);
    const idMatch = remaining.match(/^([0-9a-zA-Z]+):/);

    let chunkId: string | null = null;
    let bodyStart = pos;

    if (idMatch?.[1]) {
      chunkId = idMatch[1];
      bodyStart = pos + idMatch[0].length;
    }

    const firstChar = flightText[bodyStart];
    if (firstChar === '{' || firstChar === '[') {
      const jsonEnd = scanBalancedJsonEnd(flightText, bodyStart);
      if (jsonEnd !== -1) {
        try {
          const parsed: unknown = JSON.parse(flightText.slice(bodyStart, jsonEnd + 1));
          if (chunkId) recordsById.set(chunkId, parsed);
          payloads.push(parsed);
        } catch {
          // Ignore non-JSON chunk
        }
        pos = jsonEnd + 1;
        continue;
      }
    }

    if (chunkId && firstChar === 'T') {
      const textHeader = flightText.slice(bodyStart, bodyStart + 24).match(/^T([0-9a-fA-F]+),/);
      if (textHeader?.[1]) {
        const byteLen = Number.parseInt(textHeader[1], 16);
        const textStart = bodyStart + textHeader[0].length;
        if (Number.isFinite(byteLen) && byteLen >= 0) {
          pos = advanceUtf8Bytes(flightText, textStart, byteLen);
          continue;
        }
      }
    }

    const nextNewline = flightText.indexOf('\n', bodyStart);
    if (nextNewline === -1) break;
    pos = nextNewline + 1;
  }

  return { recordsById, payloads };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function extractNumericId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return value.trim();
  }
  return undefined;
}

function looksLikeItemRecord(record: Record<string, unknown>): boolean {
  return (
    'photos' in record ||
    'can_buy' in record ||
    'canBuy' in record ||
    'seller_id' in record ||
    'sellerId' in record ||
    'isDraft' in record ||
    'is_draft' in record ||
    ('title' in record && 'price' in record)
  );
}

function isIgnoredScriptKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    EXACT_IGNORED_SCRIPT_KEYS.has(lower) ||
    IGNORED_SCRIPT_KEY_SUBSTRINGS.some((ignored) => lower.includes(ignored))
  );
}

function extractPhotoEntry(
  photo: unknown,
  resolve: (value: unknown) => unknown,
): { url: string; isMain: boolean } | null {
  const resolved = resolve(photo);
  if (typeof resolved === 'string') {
    const clean = cleanAndFilterVintedPhotoUrl(resolved);
    return clean ? { url: clean, isMain: false } : null;
  }

  if (!isPlainRecord(resolved)) return null;

  const isMain = resolved.is_main === true || resolved.isMain === true;
  const directCandidates = [
    resolved.full_size_url,
    resolved.fullSizeUrl,
    resolved.url,
    resolved.image_url,
    resolved.imageUrl,
  ];

  for (const candidate of directCandidates) {
    const resolvedCandidate = resolve(candidate);
    if (typeof resolvedCandidate === 'string') {
      const clean = cleanAndFilterVintedPhotoUrl(resolvedCandidate);
      if (clean) return { url: clean, isMain };
    }
  }

  const thumbnails = resolve(resolved.thumbnails);
  if (Array.isArray(thumbnails)) {
    for (let i = thumbnails.length - 1; i >= 0; i--) {
      const thumb = resolve(thumbnails[i]);
      if (isPlainRecord(thumb)) {
        const thumbUrl = resolve(thumb.url);
        if (typeof thumbUrl === 'string') {
          const clean = cleanAndFilterVintedPhotoUrl(thumbUrl);
          if (clean) return { url: clean, isMain };
        }
      }
    }
  }

  return null;
}

function collectPhotosFromPayload(
  roots: unknown[],
  targetItemId: string | undefined,
  recordsById?: Map<string, unknown>,
): { matched: string[]; untagged: string[] } {
  const matched: string[] = [];
  const untagged: string[] = [];
  const visitedMatched = new WeakSet<object>();
  const visitedUntagged = new WeakSet<object>();

  const resolve = (value: unknown, seenRefs = new Set<string>()): unknown => {
    if (!recordsById || typeof value !== 'string') return value;
    const refMatch = value.match(/^\$([0-9a-zA-Z]+)$/);
    if (!refMatch?.[1]) return value;
    const refId = refMatch[1];
    if (seenRefs.has(refId) || !recordsById.has(refId)) return value;
    seenRefs.add(refId);
    return resolve(recordsById.get(refId), seenRefs);
  };

  const visit = (node: unknown, matchedTarget: boolean): void => {
    const resolved = resolve(node);
    if (!resolved || typeof resolved !== 'object') return;

    if (Array.isArray(resolved)) {
      const visited = matchedTarget ? visitedMatched : visitedUntagged;
      if (visited.has(resolved)) return;
      visited.add(resolved);
      for (const item of resolved) {
        visit(item, matchedTarget);
      }
      return;
    }

    if (!isPlainRecord(resolved)) return;

    const editModel = resolve(resolved.itemEditModel);
    const editModelId = isPlainRecord(editModel) ? extractNumericId(editModel.id) : undefined;
    const explicitItemId =
      extractNumericId(resolve(resolved.item_id)) ??
      extractNumericId(resolve(resolved.itemId)) ??
      editModelId ??
      (looksLikeItemRecord(resolved) ? extractNumericId(resolve(resolved.id)) : undefined);

    if (targetItemId && explicitItemId && explicitItemId !== targetItemId) {
      return;
    }

    const nextMatched = matchedTarget || Boolean(targetItemId && explicitItemId === targetItemId);
    const visited = nextMatched ? visitedMatched : visitedUntagged;
    if (visited.has(resolved)) return;
    visited.add(resolved);

    const resolvedPhotos = resolve(resolved.photos);
    if (Array.isArray(resolvedPhotos)) {
      const entries: { url: string; isMain: boolean }[] = [];
      for (const p of resolvedPhotos) {
        const entry = extractPhotoEntry(p, resolve);
        if (entry) entries.push(entry);
      }
      if (entries.length > 0) {
        const mainUrls = entries.filter((e) => e.isMain).map((e) => e.url);
        const otherUrls = entries.filter((e) => !e.isMain).map((e) => e.url);
        const targetBucket = nextMatched ? matched : untagged;
        targetBucket.push(...mainUrls, ...otherUrls);
      }
    }

    for (const [key, child] of Object.entries(resolved)) {
      if (key === 'photos' || isIgnoredScriptKey(key)) {
        continue;
      }
      visit(child, nextMatched);
    }
  };

  for (const root of roots) {
    visit(root, false);
  }

  return { matched, untagged };
}

function extractPhotosFromScripts(doc: Document, targetItemId?: string): string[] {
  const matchedUrls: string[] = [];
  const untaggedUrls: string[] = [];

  // 1. Standard JSON script stores (React on Rails, __NEXT_DATA__, application/json)
  const jsonScripts = doc.querySelectorAll(
    'script[data-js-react-on-rails-store], script.js-react-on-rails-component, script[type="application/json"]',
  );

  for (const script of Array.from(jsonScripts)) {
    const content = script.textContent;
    if (!content || (!content.includes('photos') && !content.includes('f800'))) continue;

    try {
      const data: unknown = JSON.parse(content);
      const { matched, untagged } = collectPhotosFromPayload([data], targetItemId);
      matchedUrls.push(...matched);
      untaggedUrls.push(...untagged);
    } catch {
      // not JSON or parse error, ignore
    }
  }

  // 2. Next.js App Router RSC flight chunks (self.__next_f.push([1, "..."]))
  const flightText = extractNextFlightText(doc);
  if (flightText && (flightText.includes('photos') || flightText.includes('vinted.net'))) {
    const { recordsById, payloads } = parseNextFlightPayloads(flightText);
    const { matched, untagged } = collectPhotosFromPayload(payloads, targetItemId, recordsById);
    matchedUrls.push(...matched);
    untaggedUrls.push(...untagged);
  }

  if (targetItemId && matchedUrls.length > 0) {
    return matchedUrls;
  }
  return untaggedUrls;
}

const SPECIFIC_GALLERY_SELECTORS = [
  '[data-testid*="item-photos"]',
  '[data-testid*="item-photo-carousel"]',
  '[data-testid*="dropzone"]',
  '[data-testid*="photo-uploader"]',
  '[data-testid*="image-upload"]',
  '.item-photos',
  '.item-page__main-photos',
  '.main-photo-carousel',
  '[class*="dropzone"]',
  '[class*="photo-upload"]',
  '[role="dialog"] [data-testid*="gallery"]',
  '[role="dialog"] [data-testid*="carousel"]',
  '[role="dialog"] [data-testid*="photo"]',
  '[data-testid*="lightbox"]',
].join(', ');

function extractUrlsFromDomElement(el: Element): string[] {
  const urls: string[] = [];
  const href = el.getAttribute('href');
  const src =
    el.getAttribute('src') || el.getAttribute('data-src') || el.getAttribute('data-original');

  if (href) {
    const clean = cleanAndFilterVintedPhotoUrl(href);
    if (clean) urls.push(clean);
  }
  let foundSrc = false;
  if (src) {
    const clean = cleanAndFilterVintedPhotoUrl(src);
    if (clean) {
      urls.push(clean);
      foundSrc = true;
    }
  }
  if (!foundSrc) {
    const srcset = el.getAttribute('srcset');
    if (srcset) {
      const srcsetCandidates = srcset
        .split(',')
        .map((part) => part.trim().split(/\s+/)[0])
        .filter((candidate): candidate is string => Boolean(candidate))
        .toReversed();
      for (const candidate of srcsetCandidates) {
        const clean = cleanAndFilterVintedPhotoUrl(candidate);
        if (clean) {
          urls.push(clean);
          break;
        }
      }
    }
  }

  const styleAttr = el.getAttribute('style');
  if (styleAttr && styleAttr.includes('background-image')) {
    const bgMatch = styleAttr.match(/background-image\s*:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)/i);
    if (bgMatch?.[1]) {
      const clean = cleanAndFilterVintedPhotoUrl(bgMatch[1]);
      if (clean) urls.push(clean);
    }
  }

  return urls;
}

function extractPhotosFromDom(doc: Document, isEditPage: boolean): string[] {
  const urls: string[] = [];
  const specificContainers = Array.from(doc.querySelectorAll(SPECIFIC_GALLERY_SELECTORS)).filter(
    (container) => !isInsideIgnoredSection(container),
  );

  if (specificContainers.length > 0) {
    for (const container of specificContainers) {
      const isNestedContainer = specificContainers.some(
        (other) => other !== container && other.contains(container),
      );
      if (isNestedContainer) continue;

      const mediaElements = container.querySelectorAll('a[href], img, [style*="background-image"]');
      for (const el of Array.from(mediaElements)) {
        if (isInsideIgnoredSection(el)) continue;
        urls.push(...extractUrlsFromDomElement(el));
      }
    }
    return urls;
  }

  const fallbackScope =
    doc.querySelector('[data-testid="item-view"]') || doc.querySelector('main') || doc.body;
  if (!fallbackScope) return urls;

  const photoElements = fallbackScope.querySelectorAll(
    '[data-testid*="item-photo"] a, [data-testid*="item-photo"] img, [data-testid*="item-photo"], ' +
      '[data-testid*="item-photos"] a, [data-testid*="item-photos"] img, ' +
      '[data-testid*="photo"] img, ' +
      'a.item-photo, img.item-photo, figure.item-photo img, ' +
      '[data-testid*="carousel"] a, [data-testid*="carousel"] img, ' +
      '[data-testid*="gallery"] a, [data-testid*="gallery"] img',
  );

  for (const el of Array.from(photoElements)) {
    if (isInsideIgnoredSection(el)) continue;
    urls.push(...extractUrlsFromDomElement(el));
  }

  if (isEditPage && urls.length === 0) {
    for (const img of Array.from(fallbackScope.querySelectorAll('form img, img'))) {
      if (isInsideIgnoredSection(img)) continue;
      urls.push(...extractUrlsFromDomElement(img));
    }
  }

  return urls;
}

function detectVintedListingStatus(doc: Document): ListingStatus {
  const statusElements = doc.querySelectorAll(
    '[data-testid*="item-status"], [data-testid="item-box-status"], ' +
      '[data-testid="item-sold-banner"], .item-box__sold',
  );
  for (const element of statusElements) {
    if (
      isInsideIgnoredSection(element) ||
      element.closest(
        'button, a, [role="button"], [data-testid*="product-item-id-"], [data-testid="grid-item"]',
      )
    ) {
      continue;
    }

    const status = element.cloneNode(true);
    if (!(status instanceof Element)) continue;
    for (const control of status.querySelectorAll('button, a, [role="button"]')) control.remove();
    const statusText = status.textContent?.toLowerCase() ?? '';
    if (statusText.includes('vendu') || statusText.includes('sold')) return 'sold';
    if (statusText.includes('réserv') || statusText.includes('reserv')) return 'reserved';
    if (
      statusText.includes('masqu') ||
      statusText.includes('hidden') ||
      statusText.includes('pause')
    ) {
      return 'paused';
    }
    if (element.matches('[data-testid="item-sold-banner"], .item-box__sold')) return 'sold';
  }
  return 'active';
}

export function isVintedListingNotFound(doc: Document = document): boolean {
  const url = doc.location?.href ?? window.location.href;
  if (!extractPlatformItemId(url, 'vinted') || isRateLimitedOrBlockedDocument(doc)) return false;
  return Array.from(doc.querySelectorAll('h1, h2')).some(
    (heading) =>
      !isInsideIgnoredSection(heading) &&
      /^(?:page not found|page introuvable|page non trouvée)$/i.test(
        heading.textContent?.trim() ?? '',
      ),
  );
}

export function extractVintedListing(doc: Document = document): NormalizedListing | null {
  try {
    if (isRateLimitedOrBlockedDocument(doc) || isVintedListingNotFound(doc)) {
      return null;
    }

    const url = doc.location?.href || window.location.href;
    const isEditPage = /\/items\/\d+\/edit/.test(url);
    const platformItemId = extractPlatformItemId(url, 'vinted') ?? undefined;

    // 1. Try extracting structured JSON-LD data (skip on edit pages where form inputs hold live state)
    let jsonLdData: Record<string, unknown> | null = null;
    if (!isEditPage) {
      const jsonLdElements = doc.querySelectorAll('script[type="application/ld+json"]');
      for (const el of Array.from(jsonLdElements)) {
        try {
          const parsed = JSON.parse(el.textContent || '{}');
          if (parsed['@type'] === 'Product' || parsed['@type'] === 'ItemPage') {
            jsonLdData = parsed;
            break;
          }
        } catch {
          // ignore parse error
        }
      }
    }

    // Extract Title
    let title = '';
    if (isEditPage) {
      const titleInput = doc.querySelector<HTMLInputElement>(
        'input[name="title"], input[data-testid="item-title-input"], #title',
      );
      title = titleInput?.value?.trim() || '';
    }
    if (!title && jsonLdData?.name && typeof jsonLdData.name === 'string') {
      title = jsonLdData.name;
    } else if (!title) {
      const titleEl =
        doc.querySelector('h1[data-testid="item-title"]') ||
        doc.querySelector('h1') ||
        doc.querySelector('meta[property="og:title"]');
      title =
        titleEl?.getAttribute('content') ||
        titleEl?.textContent?.trim() ||
        (doc.title ? doc.title.split('|')[0]?.trim() || '' : '');
    }

    // Extract Description
    let description = '';
    if (isEditPage) {
      const descInput = doc.querySelector<HTMLTextAreaElement>(
        'textarea[name="description"], textarea[data-testid="item-description-input"], #description',
      );
      description = descInput?.value ?? '';
    } else if (jsonLdData?.description && typeof jsonLdData.description === 'string') {
      description = jsonLdData.description;
    } else {
      const descEl =
        doc.querySelector('[itemprop="description"]') ||
        doc.querySelector('[data-testid="item-description"]') ||
        doc.querySelector('meta[property="og:description"]');
      description = descEl?.getAttribute('content') || descEl?.textContent?.trim() || '';
    }

    // Extract Price
    let price = 0;
    if (isEditPage) {
      const priceInput = doc.querySelector<HTMLInputElement>(
        'input[name="price"], input[data-testid="item-price-input"], #price',
      );
      if (priceInput?.value) {
        const parsed = parseFloat(priceInput.value.replace(',', '.'));
        if (!Number.isNaN(parsed)) price = parsed;
      }
    }
    if (!price && jsonLdData?.offers && typeof jsonLdData.offers === 'object') {
      const offers = jsonLdData.offers as Record<string, unknown>;
      if (offers.price) {
        price = parseFloat(String(offers.price));
      }
    }
    if (!isEditPage && (!price || isNaN(price))) {
      const priceEl =
        doc.querySelector('[data-testid="item-price"]') ||
        doc.querySelector('.item-price') ||
        doc.querySelector('[itemprop="price"]');
      const rawPrice = priceEl?.getAttribute('content') || priceEl?.textContent || '';
      const matched = rawPrice
        .replace(/\s+/g, '')
        .replace(',', '.')
        .match(/(\d+(\.\d+)?)/);
      if (matched && matched[1]) {
        price = parseFloat(matched[1]);
      }
    }

    // Extract Photos: gather candidate photos from all listing-specific sources
    const candidateUrls: string[] = [];

    if (isEditPage) {
      // On edit pages, prioritize live DOM dropzone/uploader state, then supplement from scripts
      candidateUrls.push(...extractPhotosFromDom(doc, true));
      candidateUrls.push(...extractPhotosFromScripts(doc, platformItemId));
    } else {
      // Source A: JSON-LD images
      if (jsonLdData?.image) {
        const rawImages = Array.isArray(jsonLdData.image) ? jsonLdData.image : [jsonLdData.image];
        for (const img of rawImages) {
          if (typeof img === 'string') {
            const clean = cleanAndFilterVintedPhotoUrl(img);
            if (clean) candidateUrls.push(clean);
          }
        }
      }

      // Source B: Embedded Next.js flight / React-on-Rails / JSON scripts
      candidateUrls.push(...extractPhotosFromScripts(doc, platformItemId));

      // Source C: DOM Gallery & open modal extraction
      candidateUrls.push(...extractPhotosFromDom(doc, false));
    }

    // Source D: Fallback to og:image if still empty
    if (candidateUrls.length === 0) {
      const ogImg = doc.querySelector('meta[property="og:image"]')?.getAttribute('content');
      if (ogImg) {
        const clean = cleanAndFilterVintedPhotoUrl(ogImg);
        if (clean) candidateUrls.push(clean);
      }
    }

    // Deduplicate photos while preserving cover-first order and enforcing Vinted's 20-photo cap
    const photos: ListingPhoto[] = [];
    const seenKeys = new Set<string>();

    for (const cleanUrl of candidateUrls) {
      const dedupeKey = getVintedPhotoDedupeKey(cleanUrl);
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        photos.push({ url: cleanUrl, isCover: photos.length === 0 });
        if (photos.length >= PLATFORM_MAX_PHOTOS.vinted) {
          break;
        }
      }
    }

    // Extract Brand, Size, Condition, Color from details list
    let brand: string | undefined;
    let size: string | undefined;
    let color: string | undefined;
    let rawCondition = 'Très bon état';

    const detailRows = doc.querySelectorAll(
      '[data-testid="item-attributes"] .details-list__item, .details-list__item',
    );
    for (const row of Array.from(detailRows)) {
      const text = row.textContent?.toLowerCase() || '';
      const val = row.querySelector('.details-list__item-value')?.textContent?.trim();

      if (text.includes('marque') || text.includes('brand')) {
        brand = val || row.textContent?.replace(/marque|brand/i, '').trim();
      } else if (text.includes('taille') || text.includes('size')) {
        size = val || row.textContent?.replace(/taille|size/i, '').trim();
      } else if (text.includes('couleur') || text.includes('color') || text.includes('colour')) {
        color = val || row.textContent?.replace(/couleur|colou?r/i, '').trim();
      } else if (text.includes('état') || text.includes('etat') || text.includes('condition')) {
        rawCondition =
          val || row.textContent?.replace(/état|etat|condition/i, '').trim() || rawCondition;
      }
    }

    // Extract Category / Breadcrumbs
    const breadcrumbEls = doc.querySelectorAll(
      'nav[aria-label="Breadcrumb"] a, .breadcrumbs__item a',
    );
    const breadcrumbs = Array.from(breadcrumbEls)
      .map((el) => el.textContent?.trim())
      .filter(Boolean)
      .join(' > ');

    const categoryDef = normalizeCategoryFromText(`${breadcrumbs} ${title}`, 'vinted');

    const listing: NormalizedListing = {
      id: `vinted-${platformItemId || Date.now()}`,
      source: 'vinted',
      originalUrl: url,
      platformItemId,
      status: detectVintedListingStatus(doc),
      competitorRef: parseCompetitorRef(description) ?? undefined,
      title: title || 'Annonce Vinted',
      description,
      price: price || 0,
      currency: 'EUR',
      condition: mapConditionFromVintedText(rawCondition),
      brand,
      size,
      color,
      photos:
        photos.length > 0
          ? photos
          : [{ url: 'https://images.vinted.net/placeholder.jpg', isCover: true }],
      category: {
        sourceCategory: breadcrumbs || categoryDef.vintedDefault,
        normalized: categoryDef.normalized,
        targetCategoryName: categoryDef.leboncoinDefault,
      },
      createdAt: new Date().toISOString(),
    };

    return NormalizedListingSchema.parse(listing);
  } catch (err) {
    console.error('Saleator: Error extracting Vinted listing', err);
    return null;
  }
}

const IGNORED_LIST_ANCESTORS =
  'header, nav, footer, aside, [id="user-menu-button"], [data-testid="user-menu-button"], ' +
  '[data-testid="header"], [data-testid*="similar"], [data-testid*="recommendation"], ' +
  '[data-testid*="related"], .similar-items, .related-items, [id^="saleator-"], [data-saleator-uncached-item], [data-saleator-list-badge]';

const VINTED_LIST_CARD_SELECTOR =
  '[data-testid^="product-item-id-"]:not([data-testid*="--"]), [class*="new-item-box__container"], ' +
  '[data-testid="grid-item"], .feed-grid__item, [class*="feed-grid__item-content"], ' +
  '[data-testid*="item-box"], article, li';

export interface OwnVintedListCard {
  itemId: string;
  card: HTMLElement;
  overlayTarget: HTMLElement;
  entry: CatalogEntry;
}

function isInsideIgnoredListSection(el: Element): boolean {
  return Boolean(el.closest(IGNORED_LIST_ANCESTORS));
}

function parseVintedCardStatus(text: string): ListingStatus {
  const lower = text.toLowerCase();
  if (lower.includes('vendu') || lower.includes('sold')) return 'sold';
  if (lower.includes('réserv') || lower.includes('reserv')) return 'reserved';
  if (lower.includes('masqu') || lower.includes('hidden')) return 'paused';
  return 'active';
}

function resolveAriaLabelledByText(el: Element, doc: Document): string {
  const rawIds = el.getAttribute('aria-labelledby');
  if (!rawIds) return '';
  return rawIds
    .split(/\s+/)
    .map((id) => doc.getElementById(id)?.textContent?.trim() ?? '')
    .filter(Boolean)
    .join(' ');
}

function extractVintedListCardEntry(
  card: HTMLElement,
  link: HTMLAnchorElement,
  fullUrl: string,
  itemId: string,
  now: string,
  doc: Document,
): CatalogEntry {
  const img = card.querySelector<HTMLImageElement>('img');
  const titleAttrEl = link.querySelector<HTMLElement>('[title]');
  const labelledByText = resolveAriaLabelledByText(link, doc);
  const rawTitle =
    link.getAttribute('title')?.trim() ||
    titleAttrEl?.getAttribute('title')?.trim() ||
    labelledByText ||
    img?.getAttribute('alt')?.trim() ||
    card
      .querySelector(
        '[data-testid*="title"]:not([data-testid*="--description-title"]), h3, p:not([data-testid*="--description"])',
      )
      ?.textContent?.trim() ||
    `Article ${itemId}`;
  const title = rawTitle.split(',')[0]?.trim() || `Article ${itemId}`;

  let price = 0;
  const priceEl = card.querySelector(
    '[data-testid$="--price-text"], [data-testid*="price"], [class*="price"]',
  );
  if (priceEl?.textContent) {
    const priceMatch = priceEl.textContent
      .replace(/\s+/g, '')
      .replace(',', '.')
      .match(/(\d+(?:\.\d+)?)€?/);
    if (priceMatch?.[1]) {
      price = parseFloat(priceMatch[1]);
    }
  }

  const statusText = Array.from(
    card.querySelectorAll<HTMLElement>(
      '[data-testid*="status"], [data-testid*="badge"], [data-testid*="overlay"], [class*="status" i], [class*="badge" i], [class*="overlay" i]',
    ),
  )
    .map((el) => el.textContent ?? '')
    .join(' ');

  const rawCover = img?.getAttribute('src') || img?.getAttribute('data-src') || '';
  const coverUrl = cleanAndFilterVintedPhotoUrl(rawCover) ?? undefined;

  return {
    key: `vinted:${itemId}`,
    platform: 'vinted',
    platformItemId: itemId,
    url: fullUrl.replace(/\/edit(?:[/?#].*)?$/, ''),
    title,
    price,
    status: parseVintedCardStatus(statusText),
    photosCount: coverUrl ? 1 : 0,
    coverUrl,
    updatedAt: now,
  };
}

function hasCardOwnListingSignal(card: Element): boolean {
  if (card.querySelector('[data-testid="bump-button"], a[href*="/items/"][href*="/edit"]')) {
    return true;
  }

  for (const btn of Array.from(card.querySelectorAll('button, a, [role="button"]'))) {
    const text = normalizeVintedControlText(btn.textContent ?? '');
    if (text === 'booster' || text.includes("modifier l'annonce")) {
      return true;
    }
  }

  const viewsEl = card.querySelector('[data-testid$="--description-title"]');
  if (viewsEl && /\b\d+\s+vues?\b/i.test(viewsEl.textContent ?? '')) {
    return true;
  }

  return false;
}

function isOwnVintedListContext(doc: Document, pathname: string): boolean {
  const hasAnyBump = Array.from(doc.querySelectorAll('[data-testid="bump-button"]')).some(
    (el) => !isInsideIgnoredListSection(el),
  );
  if (hasAnyBump) return true;

  const isMemberOrDressingPath =
    pathname.includes('/member/') ||
    pathname.includes('/dressing') ||
    pathname.includes('/my-items');
  if (!isMemberOrDressingPath) return false;

  if (
    doc.querySelector(
      'a[href*="/settings/profile"], a[href*="/member/general"], [data-testid="profile-edit-button"]',
    )
  ) {
    return true;
  }

  for (const el of getVisibleVintedControls(doc)) {
    const text = normalizeVintedControlText(el.textContent ?? '');
    if (
      text.includes('modifier mon profil') ||
      text.includes('modifier le profil') ||
      text.includes('ajouter un article') ||
      text === 'booster'
    ) {
      return true;
    }
  }

  return Array.from(doc.querySelectorAll('[data-testid$="--description-title"]')).some((el) =>
    /\b\d+\s+vues?\b/i.test(el.textContent ?? ''),
  );
}

export function detectOwnVintedListCards(doc: Document = document): OwnVintedListCard[] {
  if (isRateLimitedOrBlockedDocument(doc)) return [];

  const pathname =
    doc.location?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  if (
    /\/items\/\d+/.test(pathname) ||
    pathname.includes('/items/new') ||
    /\/(inbox|messages)(\/|$)/.test(pathname)
  ) {
    return [];
  }

  const origin = doc.location?.origin || 'https://www.vinted.fr';
  const ownPage = isOwnVintedListContext(doc, pathname);
  const links = doc.querySelectorAll<HTMLAnchorElement>('a[href*="/items/"]');
  const seenIds = new Set<string>();
  const cards: OwnVintedListCard[] = [];
  const now = new Date().toISOString();

  for (const link of Array.from(links)) {
    if (isInsideIgnoredListSection(link)) continue;

    const href = link.getAttribute('href') || '';
    const fullUrl = href.startsWith('http')
      ? href
      : `${origin}${href.startsWith('/') ? '' : '/'}${href}`;
    const itemId = extractPlatformItemId(fullUrl, 'vinted');
    if (!itemId || seenIds.has(itemId)) continue;

    const card = link.closest<HTMLElement>(VINTED_LIST_CARD_SELECTOR) || link;
    if (!ownPage && !hasCardOwnListingSignal(card)) continue;

    const overlayTarget =
      card.querySelector<HTMLElement>(
        '.l0NZ1G_new-item-box__image-container, [class*="item-box__image-container"], [data-testid$="--image"]',
      ) ?? card;

    seenIds.add(itemId);
    cards.push({
      itemId,
      card,
      overlayTarget,
      entry: extractVintedListCardEntry(card, link, fullUrl, itemId, now, doc),
    });
  }

  return cards;
}

export function extractVintedListEntries(doc: Document = document): CatalogEntry[] {
  const origin = doc.location?.origin || 'https://www.vinted.fr';
  const links = doc.querySelectorAll<HTMLAnchorElement>('a[href*="/items/"]');
  const seenIds = new Set<string>();
  const entries: CatalogEntry[] = [];
  const now = new Date().toISOString();

  for (const link of Array.from(links)) {
    if (isInsideIgnoredListSection(link)) continue;

    const href = link.getAttribute('href') || '';
    const fullUrl = href.startsWith('http')
      ? href
      : `${origin}${href.startsWith('/') ? '' : '/'}${href}`;
    const itemId = extractPlatformItemId(fullUrl, 'vinted');
    if (!itemId || seenIds.has(itemId)) continue;

    const card = link.closest<HTMLElement>(VINTED_LIST_CARD_SELECTOR) || link;

    seenIds.add(itemId);
    entries.push(extractVintedListCardEntry(card, link, fullUrl, itemId, now, doc));
  }

  return entries;
}
