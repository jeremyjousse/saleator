import {
  type NormalizedListing,
  type ListingPhoto,
  type ListingStatus,
  NormalizedListingSchema,
} from '../types/listing';
import { normalizeCategoryFromText, mapConditionFromLeboncoinText } from './mapping';
import {
  extractPlatformItemId,
  isRateLimitedOrBlockedDocument,
  parseCompetitorRef,
  type CatalogEntry,
} from './cross-ref';

export function isLeboncoinListingDisabled(doc: Document = document): boolean {
  const url = doc.location?.href ?? window.location.href;
  if (!extractPlatformItemId(url, 'leboncoin') || isRateLimitedOrBlockedDocument(doc)) return false;
  return Array.from(doc.querySelectorAll('h1, h2')).some(
    (heading) =>
      !heading.closest(
        'header, nav, footer, aside, [data-qa-id*="similar"], [data-qa-id="adcard"]',
      ) && /^cette annonce est désactivée$/i.test(heading.textContent?.trim() ?? ''),
  );
}

export function isLeboncoinAdPhotoUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (!rawUrl.startsWith('http')) return false;
  if (!rawUrl.includes('leboncoin.fr')) return false;

  const lower = rawUrl.toLowerCase();
  if (
    lower.includes('/_next/') ||
    lower.includes('/profile/pictures/') ||
    lower.includes('/tenants/') ||
    lower.includes('rule=pp-') ||
    lower.endsWith('.svg') ||
    lower.includes('/assets/') ||
    lower.includes('/favicons/')
  ) {
    return false;
  }

  return (
    lower.includes('/lbcpb1/images/') ||
    lower.includes('/ad-image/') ||
    lower.includes('/ad-large/') ||
    lower.includes('rule=ad-') ||
    lower.includes('rule=classified-')
  );
}

function deduplicatePhotos(urls: string[]): ListingPhoto[] {
  const photos: ListingPhoto[] = [];
  const seenBaseUrls = new Set<string>();

  for (const url of urls) {
    const baseKey = url.split('?')[0] || url;
    if (!seenBaseUrls.has(baseKey)) {
      seenBaseUrls.add(baseKey);
      photos.push({ url, isCover: photos.length === 0 });
    }
  }

  return photos;
}

function extractUrlAdId(url: string): string | null {
  return extractPlatformItemId(url, 'leboncoin');
}

function isLeboncoinEditUrl(url: string): boolean {
  return /\/annonce\/\d+\/editer/.test(url);
}

function getVisibleMainText(doc: Document): string {
  const root = doc.querySelector('main') || doc.body;
  if (!root) return '';

  const clone = root.cloneNode(true) as Element;
  for (const el of Array.from(clone.querySelectorAll('script, style, noscript, template'))) {
    el.remove();
  }
  return clone.textContent?.toLowerCase() ?? '';
}

function mapLeboncoinStatus(rawStatus: unknown, doc: Document, isEditPage = false): ListingStatus {
  if (typeof rawStatus === 'string') {
    const lower = rawStatus.toLowerCase();
    if (lower.includes('sold') || lower.includes('vendu')) return 'sold';
    if (lower.includes('paused') || lower.includes('pause')) return 'paused';
    if (lower.includes('reserved') || lower.includes('reserv')) return 'reserved';
    if (lower.includes('active') || lower.includes('online')) return 'active';
  }

  const bannerText =
    doc.querySelector('[data-topbanner="true"]')?.textContent?.toLowerCase() ??
    doc
      .querySelector(
        '[data-qa-id="adview_spotlight_description_container"] [data-topbanner="true"]',
      )
      ?.textContent?.toLowerCase() ??
    '';

  if (bannerText.includes('article vendu') || bannerText.includes('déjà été vendu')) return 'sold';
  if (bannerText.includes('en pause')) return 'paused';
  if (bannerText.includes('achat est en cours')) return 'reserved';

  if (!isEditPage) {
    const visibleText = getVisibleMainText(doc);
    if (
      visibleText.includes('cette annonce est désactivée') ||
      visibleText.includes('le bien a déjà été vendu')
    ) {
      return 'sold';
    }
  }

  return 'active';
}

function isInsideIgnoredLeboncoinSection(el: Element): boolean {
  return Boolean(
    el.closest(
      'header, nav, footer, aside, [data-qa-id*="similar"], [data-qa-id="adcard"], ' +
        '[data-qa-id="adview_profile_part"], .pxHLVq_references, .advertisingFooter, ' +
        '[id*="google_ads"], [data-liberty-position-name]',
    ),
  );
}

export function extractLeboncoinListing(doc: Document = document): NormalizedListing | null {
  try {
    if (isRateLimitedOrBlockedDocument(doc) || isLeboncoinListingDisabled(doc)) {
      return null;
    }

    const url = doc.location?.href || window.location.href;
    const currentUrlAdId = extractUrlAdId(url);
    const isEditPage = isLeboncoinEditUrl(url);

    // 1. Try Next.js __NEXT_DATA__ (only when it matches the current URL ad ID if one exists)
    const nextDataEl = doc.getElementById('__NEXT_DATA__');
    if (nextDataEl && nextDataEl.textContent && !isEditPage) {
      try {
        const nextData = JSON.parse(nextDataEl.textContent);
        const ad =
          nextData?.props?.pageProps?.ad ||
          nextData?.props?.pageProps?.classified ||
          nextData?.props?.pageProps?.initialData?.ad;

        const adIdMatches =
          !currentUrlAdId || !ad?.list_id || String(ad.list_id) === currentUrlAdId;

        if (ad && adIdMatches) {
          const title = ad.subject || ad.title || '';
          const description = ad.body || ad.description || '';
          const price = Array.isArray(ad.price)
            ? ad.price[0]
            : ad.price_cents
              ? ad.price_cents / 100
              : Number(ad.price) || 0;

          const rawUrls: string[] = [];
          const candidateList =
            Array.isArray(ad.images?.urls_large) && ad.images.urls_large.length > 0
              ? ad.images.urls_large
              : ad.images?.urls;

          if (Array.isArray(candidateList)) {
            for (const imgUrl of candidateList) {
              if (typeof imgUrl === 'string' && imgUrl.startsWith('http')) {
                rawUrls.push(imgUrl);
              }
            }
          }
          const photos = deduplicatePhotos(rawUrls);

          let rawCondition = 'Très bon état';
          let brand: string | undefined;
          let size: string | undefined;

          if (Array.isArray(ad.attributes)) {
            for (const attr of ad.attributes) {
              const key = String(attr.key || '').toLowerCase();
              const val = String(attr.value_label || attr.value || '');
              if (key.includes('condition') || key.includes('etat')) {
                rawCondition = val;
              } else if (key.includes('brand') || key.includes('marque')) {
                brand = val;
              } else if (key.includes('size') || key.includes('taille')) {
                size = val;
              }
            }
          }

          const categoryName = ad.category_name || ad.category?.name || '';
          const categoryDef = normalizeCategoryFromText(`${categoryName} ${title}`, 'leboncoin');
          const platformItemId = ad.list_id ? String(ad.list_id) : (currentUrlAdId ?? undefined);

          const listing: NormalizedListing = {
            id: `leboncoin-${platformItemId || Date.now()}`,
            source: 'leboncoin',
            originalUrl: url,
            platformItemId,
            status: mapLeboncoinStatus(ad.status, doc),
            competitorRef: parseCompetitorRef(description) ?? undefined,
            title: title || 'Annonce LeBonCoin',
            description,
            price: Number(price) || 0,
            currency: 'EUR',
            condition: mapConditionFromLeboncoinText(rawCondition),
            brand,
            size,
            location: ad.location?.city || ad.location?.zipcode,
            photos:
              photos.length > 0
                ? photos
                : [{ url: 'https://static.leboncoin.fr/placeholder.jpg', isCover: true }],
            category: {
              sourceCategory: categoryName || categoryDef.leboncoinDefault,
              normalized: categoryDef.normalized,
              targetCategoryName: categoryDef.vintedDefault,
            },
            createdAt: new Date().toISOString(),
          };

          return NormalizedListingSchema.parse(listing);
        }
      } catch (err) {
        console.warn('Saleator: Error parsing __NEXT_DATA__, falling back to DOM/JSON-LD', err);
      }
    }

    // 2. DOM / Edit-form / JSON-LD fallback
    let title = '';
    if (isEditPage) {
      const titleInput =
        doc.querySelector<HTMLInputElement>('input[name="subject"]') ||
        doc.querySelector<HTMLInputElement>('input[name="title"]') ||
        doc.querySelector<HTMLInputElement>('#subject') ||
        doc.querySelector<HTMLInputElement>('[data-qa-id="subject"]') ||
        doc.querySelector<HTMLInputElement>('input[aria-label*="titre" i]') ||
        doc.querySelector<HTMLInputElement>('input[placeholder*="titre" i]');
      title = titleInput?.value?.trim() || '';
    }
    if (!title) {
      const titleEl =
        doc.querySelector('h1[data-qa-id="adview_title"]') ||
        doc.querySelector('main h1') ||
        doc.querySelector('h1') ||
        doc.querySelector('meta[property="og:title"]');
      title = titleEl?.getAttribute('content') || titleEl?.textContent?.trim() || '';
    }

    let description = '';
    if (isEditPage) {
      const descInput =
        doc.querySelector<HTMLTextAreaElement>('textarea[name="body"]') ||
        doc.querySelector<HTMLTextAreaElement>('textarea[name="description"]') ||
        doc.querySelector<HTMLTextAreaElement>('#body') ||
        doc.querySelector<HTMLTextAreaElement>('[data-qa-id="body"]') ||
        doc.querySelector<HTMLTextAreaElement>('main textarea');
      description = descInput?.value ?? '';
    } else {
      const descEl =
        doc.querySelector('[data-qa-id="adview_description_container"]') ||
        doc.querySelector('meta[property="og:description"]');
      description = descEl?.getAttribute('content') || descEl?.textContent?.trim() || '';
    }

    let price = 0;
    if (isEditPage) {
      const priceInput =
        doc.querySelector<HTMLInputElement>('input[name="price"]') ||
        doc.querySelector<HTMLInputElement>('#price') ||
        doc.querySelector<HTMLInputElement>('[data-qa-id="price"]') ||
        doc.querySelector<HTMLInputElement>('input[name*="price" i]') ||
        doc.querySelector<HTMLInputElement>('input[id*="price" i]') ||
        doc.querySelector<HTMLInputElement>('input[aria-label*="prix" i]') ||
        doc.querySelector<HTMLInputElement>('input[placeholder*="prix" i]') ||
        doc.querySelector<HTMLInputElement>('input[inputmode="numeric"]') ||
        doc.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
      if (priceInput?.value) {
        const matched = priceInput.value
          .replace(/\s+/g, '')
          .replace(',', '.')
          .match(/(\d+(?:\.\d+)?)/);
        if (matched?.[1]) {
          const parsed = parseFloat(matched[1]);
          if (!Number.isNaN(parsed)) price = parsed;
        }
      }
    }
    if (!price) {
      const priceEl =
        doc.querySelector('[data-qa-id="adview_price"]') ||
        doc.querySelector('[data-qa-id*="price"]') ||
        doc.querySelector('.adview_price');
      if (priceEl?.textContent) {
        const match = priceEl.textContent
          .replace(/\s+/g, '')
          .replace(',', '.')
          .match(/(\d+(\.\d+)?)/);
        if (match && match[1]) price = parseFloat(match[1]);
      }
    }

    // Extract photos strictly from the ad's own gallery/carousel first
    const candidateUrls: string[] = [];
    const galleryContainers = [
      doc.querySelector('[data-qa-id="classified-carousel"]'),
      doc.querySelector('[data-qa-id="adview_gallery"]'),
      doc.querySelector('[data-qa-id="adview_image"]'),
      doc.querySelector('section[aria-label*="galerie" i]'),
    ].filter((el): el is Element => Boolean(el));

    for (const container of galleryContainers) {
      const imgs = container.querySelectorAll('img');
      for (const img of Array.from(imgs)) {
        const src = img.getAttribute('src') || img.getAttribute('data-src');
        if (src && isLeboncoinAdPhotoUrl(src)) {
          candidateUrls.push(src);
        }
      }
      if (candidateUrls.length > 0) break;
    }

    // Secondary DOM fallback scoped to main ad article (excluding similar ads, profiles, ads)
    if (candidateUrls.length === 0) {
      const scope = doc.querySelector('.pxHLVq_main') || doc.querySelector('main') || doc.body;
      const imgEls = scope.querySelectorAll('img[src*="img.leboncoin.fr"]');
      for (const img of Array.from(imgEls)) {
        if (isInsideIgnoredLeboncoinSection(img)) continue;
        const src = img.getAttribute('src');
        if (src && isLeboncoinAdPhotoUrl(src)) {
          candidateUrls.push(src);
        }
      }
    }

    // Final fallback to og:image
    if (candidateUrls.length === 0) {
      const ogImg = doc.querySelector('meta[property="og:image"]')?.getAttribute('content');
      if (ogImg && isLeboncoinAdPhotoUrl(ogImg)) {
        candidateUrls.push(ogImg);
      }
    }

    const photos = deduplicatePhotos(candidateUrls);

    // Extract Condition & Brand from criteria container when available
    let rawCondition = 'Très bon état';
    let brand: string | undefined;
    let size: string | undefined;

    const conditionVal = doc
      .querySelector('[data-qa-id="criteria_item_condition"] p:last-child')
      ?.textContent?.trim();
    if (conditionVal) rawCondition = conditionVal;

    const brandEl = doc.querySelector('[data-qa-id*="brand"] p:last-child');
    if (brandEl?.textContent?.trim()) brand = brandEl.textContent.trim();

    const sizeEl = doc.querySelector('[data-qa-id*="size"] p:last-child');
    if (sizeEl?.textContent?.trim()) size = sizeEl.textContent.trim();

    const breadcrumbCategory =
      doc
        .querySelector('nav[data-spark-component="breadcrumb"] li:nth-of-type(3) [itemprop="name"]')
        ?.textContent?.trim() || '';

    const categoryDef = normalizeCategoryFromText(`${breadcrumbCategory} ${title}`, 'leboncoin');

    const fallbackListing: NormalizedListing = {
      id: `leboncoin-${currentUrlAdId || Date.now()}`,
      source: 'leboncoin',
      originalUrl: url,
      platformItemId: currentUrlAdId ?? undefined,
      status: mapLeboncoinStatus(undefined, doc, isEditPage),
      competitorRef: parseCompetitorRef(description) ?? undefined,
      title: title || (isEditPage ? '' : doc.title) || 'Annonce LeBonCoin',
      description,
      price,
      currency: 'EUR',
      condition: mapConditionFromLeboncoinText(rawCondition),
      brand,
      size,
      photos:
        photos.length > 0
          ? photos
          : [{ url: 'https://static.leboncoin.fr/placeholder.jpg', isCover: true }],
      category: {
        sourceCategory: breadcrumbCategory || categoryDef.leboncoinDefault,
        normalized: categoryDef.normalized,
        targetCategoryName: categoryDef.vintedDefault,
      },
      createdAt: new Date().toISOString(),
    };

    return NormalizedListingSchema.parse(fallbackListing);
  } catch (err) {
    console.error('Saleator: Error extracting LeBonCoin listing', err);
    return null;
  }
}

function parseListCardStatus(text: string): ListingStatus {
  const lower = text.toLowerCase();
  if (lower.includes('vendu') || lower.includes('expiré') || lower.includes('supprim')) {
    return 'sold';
  }
  if (lower.includes('en pause') || lower.includes('désactiv')) {
    return 'paused';
  }
  if (lower.includes('réserv') || lower.includes('en cours')) {
    return 'reserved';
  }
  return 'active';
}

const IGNORED_LBC_LIST_ANCESTORS =
  'header, nav, footer, aside, [data-qa-id*="similar"], [id^="saleator-"], [data-saleator-list-badge]';

const LBC_LIST_CARD_SELECTOR =
  '[data-qa-id*="adcard"], [data-qa-id*="ad_item"], [data-test-id*="ad"], article, li, [class*="card" i]';

export interface OwnLeboncoinListCard {
  itemId: string;
  card: HTMLElement;
  overlayTarget: HTMLElement;
  entry: CatalogEntry;
}

function extractLeboncoinListCardEntry(
  card: HTMLElement,
  link: HTMLAnchorElement,
  fullUrl: string,
  itemId: string,
  now: string,
): CatalogEntry | null {
  const titleEl = card.querySelector<HTMLElement>(
    '[data-qa-id*="title"], h2, h3, [class*="title" i], p',
  );
  const title = (
    titleEl?.textContent?.trim() ||
    link.getAttribute('title')?.trim() ||
    link.textContent?.trim() ||
    `Annonce ${itemId}`
  ).slice(0, 140);

  if (!title) return null;

  let price = 0;
  const priceEl = card.querySelector<HTMLElement>(
    '[data-qa-id*="price"], [class*="price" i], [data-test-id*="price"]',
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
      '[data-qa-id*="status"], [data-qa-id*="badge"], [class*="status" i], [class*="badge" i], [data-topbanner="true"]',
    ),
  )
    .map((el) => el.textContent ?? '')
    .join(' ');

  const img = card.querySelector<HTMLImageElement>('img[src*="img.leboncoin.fr"]');
  const coverUrl = img?.getAttribute('src') || undefined;

  return {
    key: `leboncoin:${itemId}`,
    platform: 'leboncoin',
    platformItemId: itemId,
    url: fullUrl.replace(/\/editer(?:[/?#].*)?$/, ''),
    title,
    price,
    status: parseListCardStatus(statusText),
    photosCount: coverUrl ? 1 : 0,
    coverUrl: coverUrl && isLeboncoinAdPhotoUrl(coverUrl) ? coverUrl : undefined,
    updatedAt: now,
  };
}

export function detectOwnLeboncoinListCards(doc: Document = document): OwnLeboncoinListCard[] {
  if (isRateLimitedOrBlockedDocument(doc)) return [];

  const pathname =
    doc.location?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  if (
    pathname.includes('/ad/') ||
    pathname.includes('/vi/') ||
    isLeboncoinEditUrl(pathname) ||
    pathname.includes('/deposer-une-annonce')
  ) {
    return [];
  }

  const isOwnListPath = pathname.includes('/mes-annonces');
  const origin = doc.location?.origin || 'https://www.leboncoin.fr';
  const links = doc.querySelectorAll<HTMLAnchorElement>(
    'a[href*="/ad/"], a[href*="/annonce/"], a[href*="/vi/"]',
  );
  const seenIds = new Set<string>();
  const cards: OwnLeboncoinListCard[] = [];
  const now = new Date().toISOString();

  for (const link of Array.from(links)) {
    if (link.closest(IGNORED_LBC_LIST_ANCESTORS)) continue;

    const href = link.getAttribute('href') || '';
    const fullUrl = href.startsWith('http')
      ? href
      : `${origin}${href.startsWith('/') ? '' : '/'}${href}`;
    const itemId = extractPlatformItemId(fullUrl, 'leboncoin');
    if (!itemId || seenIds.has(itemId)) continue;

    const card = link.closest<HTMLElement>(LBC_LIST_CARD_SELECTOR) || link;
    const hasOwnEditLink = Boolean(card.querySelector('a[href*="/annonce/"][href*="/editer"]'));
    if (!isOwnListPath && !hasOwnEditLink) continue;

    const entry = extractLeboncoinListCardEntry(card, link, fullUrl, itemId, now);
    if (!entry) continue;

    const img = card.querySelector<HTMLImageElement>('img');
    const overlayTarget =
      card.querySelector<HTMLElement>(
        '[data-qa-id*="image"], [class*="image" i], [class*="photo" i], figure',
      ) ??
      (img?.parentElement instanceof HTMLElement && card.contains(img.parentElement)
        ? img.parentElement
        : card);

    seenIds.add(itemId);
    cards.push({
      itemId,
      card,
      overlayTarget,
      entry,
    });
  }

  return cards;
}

export function extractLeboncoinListEntries(doc: Document = document): CatalogEntry[] {
  const origin = doc.location?.origin || 'https://www.leboncoin.fr';
  const links = doc.querySelectorAll<HTMLAnchorElement>(
    'a[href*="/ad/"], a[href*="/annonce/"], a[href*="/vi/"]',
  );
  const seenIds = new Set<string>();
  const entries: CatalogEntry[] = [];
  const now = new Date().toISOString();

  for (const link of Array.from(links)) {
    if (link.closest(IGNORED_LBC_LIST_ANCESTORS)) continue;

    const href = link.getAttribute('href') || '';
    const fullUrl = href.startsWith('http')
      ? href
      : `${origin}${href.startsWith('/') ? '' : '/'}${href}`;
    const itemId = extractPlatformItemId(fullUrl, 'leboncoin');
    if (!itemId || seenIds.has(itemId)) continue;

    const card = link.closest<HTMLElement>(LBC_LIST_CARD_SELECTOR) || link;
    const entry = extractLeboncoinListCardEntry(card, link, fullUrl, itemId, now);
    if (!entry) continue;

    seenIds.add(itemId);
    entries.push(entry);
  }

  return entries;
}
