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

export function isVintedItemPhotoUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (!rawUrl.includes('vinted.net')) return false;

  // Discard avatars, user profile pictures, logos, icons, badges, UI assets, and small avatar dimensions (50x50, 100x100, f50)
  if (
    rawUrl.includes('/users/') ||
    rawUrl.includes('/avatars/') ||
    rawUrl.includes('/logos/') ||
    rawUrl.includes('/badges/') ||
    rawUrl.includes('/icons/') ||
    rawUrl.includes('/assets/') ||
    rawUrl.includes('/50x50/') ||
    rawUrl.includes('/100x100/') ||
    rawUrl.includes('/f50/') ||
    rawUrl.includes('/f100/')
  ) {
    return false;
  }

  // Must contain /f800/ (or high-res /f1200/)
  return rawUrl.includes('/f800/') || rawUrl.includes('/f1200/');
}

export function cleanAndFilterVintedPhotoUrl(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  if (!rawUrl.includes('vinted.net')) return null;

  // Strict exclusions
  if (
    rawUrl.includes('/users/') ||
    rawUrl.includes('/avatars/') ||
    rawUrl.includes('/logos/') ||
    rawUrl.includes('/badges/') ||
    rawUrl.includes('/icons/') ||
    rawUrl.includes('/assets/') ||
    rawUrl.includes('/50x50/') ||
    rawUrl.includes('/100x100/') ||
    rawUrl.includes('/f50/') ||
    rawUrl.includes('/f100/')
  ) {
    return null;
  }

  // If already has /f800/ or /f1200/, it's a confirmed item photo
  if (rawUrl.includes('/f800/') || rawUrl.includes('/f1200/')) {
    return rawUrl;
  }

  // If it's an item photo path with /thumb/, /f300/, or a large WxH dimension (e.g. 310x430), upgrade it to /f800/
  if (rawUrl.includes('/t/')) {
    const upgraded = rawUrl.replace(/\/(thumb|f\d{3,4}|(?:[2-9]\d{2}|\d{4})x\d{3,4})\//, '/f800/');
    if (upgraded.includes('/f800/')) {
      return upgraded;
    }
  }

  return null;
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

function extractPhotosFromScripts(doc: Document): string[] {
  const urls: string[] = [];
  const scriptElements = doc.querySelectorAll(
    'script[data-js-react-on-rails-store], script.js-react-on-rails-component, script[type="application/json"]',
  );

  for (const script of Array.from(scriptElements)) {
    const content = script.textContent;
    if (!content || (!content.includes('photos') && !content.includes('f800'))) continue;

    try {
      const data = JSON.parse(content);
      const findPhotos = (obj: unknown) => {
        if (!obj || typeof obj !== 'object') return;
        const record = obj as Record<string, unknown>;

        if (Array.isArray(record.photos)) {
          for (const p of record.photos) {
            if (p && typeof p === 'object') {
              const photoRecord = p as Record<string, unknown>;
              const photoUrl =
                photoRecord.full_size_url || photoRecord.url || photoRecord.image_url;
              if (typeof photoUrl === 'string') {
                const clean = cleanAndFilterVintedPhotoUrl(photoUrl);
                if (clean) urls.push(clean);
              }
            }
          }
        }

        for (const key of Object.keys(record)) {
          if (
            key.includes('similar') ||
            key.includes('closet') ||
            key.includes('recommended') ||
            key.includes('user_items')
          ) {
            continue;
          }
          findPhotos(record[key]);
        }
      };

      findPhotos(data);
    } catch {
      // not JSON or parse error, ignore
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

    // Source B: Embedded React on Rails / Redux stores
    const scriptUrls = extractPhotosFromScripts(doc);
    for (const sUrl of scriptUrls) {
      candidateUrls.push(sUrl);
    }

    // Source C: DOM Gallery extraction (always queried to capture all gallery items beyond cover image)
    const galleryContainers = [
      doc.querySelector('[data-testid*="item-photos"]'),
      doc.querySelector('[data-testid*="item-photo-carousel"]'),
      doc.querySelector('[data-testid*="dropzone"]'),
      doc.querySelector('.item-photos'),
      doc.querySelector('.item-page__main-photos'),
      doc.querySelector('.main-photo-carousel'),
      doc.querySelector('[data-testid="item-view"]'),
    ];

    const gallery = galleryContainers.find(Boolean);
    const scope = gallery || doc.querySelector('main') || doc.body;

    const photoElements = scope.querySelectorAll(
      '[data-testid*="item-photo"] a, [data-testid*="item-photo"] img, [data-testid*="item-photo"], ' +
        '[data-testid*="item-photos"] a, [data-testid*="item-photos"] img, ' +
        '[data-testid*="photo"] img, ' +
        'a.item-photo, img.item-photo, figure.item-photo img, ' +
        '[data-testid*="carousel"] a, [data-testid*="carousel"] img, ' +
        '[data-testid*="gallery"] a, [data-testid*="gallery"] img',
    );

    for (const el of Array.from(photoElements)) {
      if (isInsideIgnoredSection(el)) {
        continue;
      }

      const href = el.getAttribute('href');
      const src =
        el.getAttribute('src') || el.getAttribute('data-src') || el.getAttribute('data-original');

      if (href) {
        const clean = cleanAndFilterVintedPhotoUrl(href);
        if (clean) candidateUrls.push(clean);
      }
      if (src) {
        const clean = cleanAndFilterVintedPhotoUrl(src);
        if (clean) candidateUrls.push(clean);
      }
    }

    // Source D: Fallback to og:image if still empty
    if (candidateUrls.length === 0) {
      const ogImg = doc.querySelector('meta[property="og:image"]')?.getAttribute('content');
      if (ogImg) {
        const clean = cleanAndFilterVintedPhotoUrl(ogImg);
        if (clean) candidateUrls.push(clean);
      }
    }

    // Deduplicate photos while preserving order and stripping query cache busters for identity
    const photos: ListingPhoto[] = [];
    const seenBaseUrls = new Set<string>();

    for (const cleanUrl of candidateUrls) {
      const baseKey = cleanUrl.split('?')[0] || cleanUrl;
      if (!seenBaseUrls.has(baseKey)) {
        seenBaseUrls.add(baseKey);
        photos.push({ url: cleanUrl, isCover: photos.length === 0 });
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
