import type { NormalizedListing } from '../types/listing';
import {
  PLATFORM_MAX_PHOTOS,
  downloadListingPhotosAsFiles,
  injectFilesToDropzone,
} from './image-downloader';
import { CATEGORY_DEFINITIONS, getConditionTargetLabel } from './mapping';
import { getRefTagEnabled } from './catalog-storage';
import { extractPlatformItemId, upsertCompetitorRefInDescription } from './cross-ref';

export interface VintedFillResult {
  success: boolean;
  message: string;
  filled: string[];
  manualCheck: string[];
}

function normalizeLabel(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/\p{Mark}/gu, '')
    .toLocaleLowerCase()
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  try {
    element.focus();
  } catch {
    // Ignore focus errors in headless/synthetic DOMs
  }
  const prototype = Object.getPrototypeOf(element) as object;
  const nativeSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(element, value);
  } else {
    element.value = value;
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  element.dispatchEvent(new Event('blur', { bubbles: true }));
}

function findVintedFileInput(doc: Document): HTMLInputElement | null {
  const inputs = doc.querySelectorAll<HTMLInputElement>('input[type="file"]');
  for (const input of Array.from(inputs)) {
    if (!input.closest('header, nav, [data-testid="user-menu-button"]')) {
      return input;
    }
  }
  return null;
}

function selectNativeOption(selectEl: HTMLSelectElement, targetLabel: string): boolean {
  const normalizedTarget = normalizeLabel(targetLabel);
  if (!normalizedTarget) return false;

  const options = Array.from(selectEl.options);
  const match = options.find(
    (opt) => normalizeLabel(opt.textContent ?? opt.value) === normalizedTarget,
  );

  if (!match) return false;
  selectEl.value = match.value;
  selectEl.dispatchEvent(new Event('input', { bubbles: true }));
  selectEl.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

async function trySelectVintedDropdown(
  doc: Document,
  selectors: string[],
  targetLabel: string | undefined,
): Promise<boolean> {
  if (!targetLabel?.trim()) return false;
  const normalizedTarget = normalizeLabel(targetLabel);

  const trigger = selectors.map((sel) => doc.querySelector<HTMLElement>(sel)).find(Boolean);
  if (!trigger) return false;

  if (trigger instanceof HTMLSelectElement) {
    return selectNativeOption(trigger, targetLabel);
  }

  trigger.click();
  await new Promise((resolve) => setTimeout(resolve, 80));

  const optionCandidates = Array.from(
    doc.querySelectorAll<HTMLElement>(
      '[role="listbox"] [role="option"], [data-testid*="dropdown-option"], .web_ui__Cell__cell[role="button"], ul[role="listbox"] li',
    ),
  );

  const exactMatch = optionCandidates.find(
    (el) => normalizeLabel(el.textContent ?? '') === normalizedTarget,
  );
  if (exactMatch) {
    exactMatch.click();
    return true;
  }

  // Close opened dropdown if no match to leave the UI tidy
  if (trigger instanceof HTMLElement) {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }
  return false;
}

export async function fillVintedForm(
  listing: NormalizedListing,
  doc: Document = document,
): Promise<VintedFillResult> {
  try {
    const filled: string[] = [];
    const manualCheck: string[] = [];

    // 1. Title
    const titleInput = doc.querySelector<HTMLInputElement>(
      'input[name="title"], input[data-testid="item-title-input"], #title, input[placeholder*="titre" i]',
    );
    if (titleInput) {
      setNativeValue(titleInput, listing.title);
      filled.push('Titre');
    }

    // 2. Description
    const descInput = doc.querySelector<HTMLTextAreaElement>(
      'textarea[name="description"], textarea[data-testid="item-description-input"], #description, textarea[placeholder*="description" i]',
    );
    if (descInput) {
      let descriptionValue = listing.description;
      const sourceId =
        listing.platformItemId || extractPlatformItemId(listing.originalUrl, listing.source);
      if (listing.source === 'leboncoin' && sourceId && (await getRefTagEnabled())) {
        descriptionValue = upsertCompetitorRefInDescription(
          descriptionValue,
          'leboncoin',
          sourceId,
        );
      }
      setNativeValue(descInput, descriptionValue);
      filled.push('Description');
    }

    // 3. Price
    const priceInput = doc.querySelector<HTMLInputElement>(
      'input[name="price"], input[data-testid="item-price-input"], #price',
    );
    if (priceInput && listing.price > 0) {
      setNativeValue(priceInput, listing.price.toString());
      filled.push('Prix');
    }

    // 4. Photos (up to 20 via background download + dropzone injection)
    const fileInput = findVintedFileInput(doc);
    const photoUploaderEl = doc.querySelector<HTMLElement>(
      '[data-testid*="dropzone"], [data-testid*="photo-uploader"]',
    );
    const uploaderContainer =
      photoUploaderEl ?? fileInput?.closest<HTMLElement>('div, section, form') ?? null;

    if (uploaderContainer && listing.photos.length > 0) {
      const files = await downloadListingPhotosAsFiles(listing.photos, {
        maxPhotos: PLATFORM_MAX_PHOTOS.vinted,
        filenamePrefix: 'vinted',
      });
      if (files.length > 0) {
        const injected = injectFilesToDropzone(uploaderContainer, files);
        if (injected) {
          filled.push(`${files.length} photo${files.length > 1 ? 's' : ''}`);
        } else {
          manualCheck.push('Photos');
        }
      } else {
        manualCheck.push('Photos');
      }
    }

    // 5. Best-effort Vinted attribute dropdowns (category, condition, brand, size, color)
    const mappedVintedCategory = CATEGORY_DEFINITIONS.find(
      (cat) => cat.normalized === listing.category.normalized,
    )?.vintedDefault;
    const rawTargetCategory =
      listing.source === 'leboncoin'
        ? mappedVintedCategory ||
          listing.category.targetCategoryName ||
          listing.category.sourceCategory
        : listing.category.sourceCategory || listing.category.targetCategoryName;
    const targetCategory = rawTargetCategory?.split('>').at(-1)?.trim();
    const categorySelected = await trySelectVintedDropdown(
      doc,
      [
        'select[name="catalog_id"]',
        '#catalog_id',
        '[data-testid="catalog-select-dropdown-input"]',
        'input[name="category"]',
      ],
      targetCategory,
    );
    if (categorySelected) {
      filled.push('Catégorie');
    } else if (targetCategory) {
      manualCheck.push('Catégorie');
    }

    const conditionLabel = getConditionTargetLabel(listing.condition, 'vinted');
    const conditionSelected = await trySelectVintedDropdown(
      doc,
      [
        'select[name="status_id"]',
        '#status_id',
        '#status',
        '[data-testid="condition-select-dropdown-input"]',
      ],
      conditionLabel,
    );
    if (conditionSelected) {
      filled.push('État');
    } else {
      manualCheck.push('État');
    }

    if (listing.brand) {
      const brandSelected = await trySelectVintedDropdown(
        doc,
        ['select[name="brand_id"]', '#brand_id', '[data-testid="brand-select-dropdown-input"]'],
        listing.brand,
      );
      if (brandSelected) {
        filled.push('Marque');
      } else {
        manualCheck.push(`Marque (${listing.brand})`);
      }
    }

    if (listing.size) {
      const sizeSelected = await trySelectVintedDropdown(
        doc,
        ['select[name="size_id"]', '#size_id', '[data-testid="size-select-dropdown-input"]'],
        listing.size,
      );
      if (sizeSelected) {
        filled.push('Taille');
      } else {
        manualCheck.push(`Taille (${listing.size})`);
      }
    }

    if (listing.color) {
      const colorSelected = await trySelectVintedDropdown(
        doc,
        ['select[name="color_ids"]', '#color', '[data-testid="color-select-dropdown-input"]'],
        listing.color,
      );
      if (colorSelected) {
        filled.push('Couleur');
      } else {
        manualCheck.push(`Couleur (${listing.color})`);
      }
    }

    if (filled.length === 0) {
      return {
        success: false,
        message: 'Aucun champ Vinted détecté sur cette page.',
        filled,
        manualCheck,
      };
    }

    const summary = `Rempli : ${filled.join(', ')}.`;
    const verifyNote = manualCheck.length > 0 ? ` À vérifier : ${manualCheck.join(', ')}.` : '';

    return {
      success: true,
      message: `${summary}${verifyNote}`,
      filled,
      manualCheck,
    };
  } catch (err) {
    return {
      success: false,
      message: `Erreur lors du pré-remplissage Vinted: ${err instanceof Error ? err.message : String(err)}`,
      filled: [],
      manualCheck: [],
    };
  }
}
