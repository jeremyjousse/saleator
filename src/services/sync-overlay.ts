import {
  buildComparisonReport,
  extractPlatformItemId,
  formatCompetitorRefTag,
  parseCompetitorRef,
  upsertCompetitorRefInDescription,
  type CatalogEntry,
  type ManualLink,
} from './cross-ref';
import {
  CATALOG_ENTRIES_KEY,
  MANUAL_LINKS_KEY,
  getCatalogEntries,
  getManualLinks,
  saveManualLink,
  upsertCatalogEntries,
} from './catalog-storage';
import { detectOwnLeboncoinListCards, isLeboncoinListingDisabled } from './extractor-leboncoin';
import type { CompetitorRef, ListingStatus, NormalizedListing, Platform } from '../types/listing';
import { getStoredHistory, getStoredListing, STORAGE_KEYS } from './storage';
import { renderMissingListingPopup } from './missing-listing-overlay';

export const LBC_SYNC_HOST_ID = 'saleator-lbc-sync-status';
export const LBC_LIST_CACHE_HOST_ID = 'saleator-lbc-list-cache-status';
export const LBC_MISSING_HOST_ID = 'saleator-lbc-missing-listing';
export const VINTED_SYNC_HOST_ID = 'saleator-vinted-sync-status';
export const LIST_STATUS_BADGE_ATTR = 'data-saleator-list-badge';

export interface RefCheckStatus {
  hasRefInDescription: boolean;
  foundRef: CompetitorRef | null;
  expectedCompetitorId?: string;
  expectedTag?: string;
  competitorPlatform: Platform;
  isMismatch: boolean;
}

export interface SyncStatusDisplay {
  ok: boolean;
  tone: 'ok' | 'warn' | 'alert';
  title: string;
  detail: string;
  competitorUrl?: string;
  competitorLabel?: string;
  suggestionPair?: { vintedId: string; leboncoinId: string };
  refCheck: RefCheckStatus;
}

function formatStatusFr(status: ListingStatus): string {
  switch (status) {
    case 'active':
      return 'En ligne';
    case 'paused':
      return 'En pause';
    case 'sold':
      return 'Vendue';
    case 'reserved':
      return 'Réservée';
    default:
      return 'Statut inconnu';
  }
}

export function findLeboncoinDescriptionEditor(
  doc: Document = document,
): HTMLTextAreaElement | null {
  return (
    doc.querySelector<HTMLTextAreaElement>('textarea[name="body"]') ||
    doc.querySelector<HTMLTextAreaElement>('textarea[name="description"]') ||
    doc.querySelector<HTMLTextAreaElement>('#body') ||
    doc.querySelector<HTMLTextAreaElement>('#description') ||
    doc.querySelector<HTMLTextAreaElement>('[data-qa-id="body"]') ||
    doc.querySelector<HTMLTextAreaElement>('textarea[placeholder*="description" i]') ||
    doc.querySelector<HTMLTextAreaElement>('main textarea')
  );
}

export function findVintedDescriptionEditor(doc: Document = document): HTMLTextAreaElement | null {
  return doc.querySelector<HTMLTextAreaElement>(
    'textarea[name*="description" i], textarea[id*="description" i], textarea[data-testid="item-description-input"], textarea',
  );
}

export function findDescriptionEditorForPlatform(
  platform: Platform,
  doc: Document = document,
): HTMLTextAreaElement | null {
  return platform === 'leboncoin'
    ? findLeboncoinDescriptionEditor(doc)
    : findVintedDescriptionEditor(doc);
}

export function getLiveDescriptionText(
  platform: Platform,
  doc: Document = document,
): string | undefined {
  const editor = findDescriptionEditorForPlatform(platform, doc);
  if (editor) return editor.value;

  if (platform === 'leboncoin') {
    const descEl = doc.querySelector('[data-qa-id="adview_description_container"]');
    return descEl?.textContent ?? undefined;
  }

  const vintedDesc =
    doc.querySelector('[itemprop="description"]') ||
    doc.querySelector('[data-testid="item-description"]');
  return vintedDesc?.textContent ?? undefined;
}

export function insertCompetitorRefIntoEditor(
  editor: HTMLTextAreaElement,
  competitorPlatform: Platform,
  competitorId: string,
): string {
  const nextValue = upsertCompetitorRefInDescription(
    editor.value,
    competitorPlatform,
    competitorId,
  );
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (setter) {
    setter.call(editor, nextValue);
  } else {
    editor.value = nextValue;
  }
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  editor.dispatchEvent(new Event('change', { bubbles: true }));
  return nextValue;
}

let cachedEntriesRef: CatalogEntry[] | null = null;
let cachedLinksRef: ManualLink[] | null = null;
let cachedReport: ReturnType<typeof buildComparisonReport> | null = null;

function getMemoizedComparisonReport(
  entries: CatalogEntry[],
  manualLinks: ManualLink[],
): ReturnType<typeof buildComparisonReport> {
  if (cachedReport && cachedEntriesRef === entries && cachedLinksRef === manualLinks) {
    return cachedReport;
  }
  const report = buildComparisonReport(entries, manualLinks);
  cachedEntriesRef = entries;
  cachedLinksRef = manualLinks;
  cachedReport = report;
  return report;
}

export function computeSyncDisplayForItem(
  platform: Platform,
  platformItemId: string,
  entries: CatalogEntry[],
  manualLinks: ManualLink[],
  liveDescriptionText?: string,
): SyncStatusDisplay {
  const competitorPlatform: Platform = platform === 'vinted' ? 'leboncoin' : 'vinted';
  const competitorName = competitorPlatform === 'leboncoin' ? 'LeBonCoin' : 'Vinted';
  const localName = platform === 'vinted' ? 'Vinted' : 'LeBonCoin';

  const report = getMemoizedComparisonReport(entries, manualLinks);
  const pair = report.pairs.find((p) =>
    platform === 'vinted'
      ? p.vinted?.platformItemId === platformItemId
      : p.leboncoin?.platformItemId === platformItemId,
  );

  const localEntry = pair ? (platform === 'vinted' ? pair.vinted : pair.leboncoin) : undefined;
  const competitorEntry = pair ? (platform === 'vinted' ? pair.leboncoin : pair.vinted) : undefined;

  const foundRef =
    liveDescriptionText !== undefined
      ? parseCompetitorRef(liveDescriptionText)
      : (localEntry?.competitorRef ?? null);

  const expectedCompetitorId = competitorEntry?.platformItemId;
  const expectedTag = expectedCompetitorId
    ? formatCompetitorRefTag(competitorPlatform, expectedCompetitorId)
    : undefined;

  const hasMatchingPlatform = Boolean(foundRef && foundRef.platform === competitorPlatform);
  const isMismatch = Boolean(
    foundRef &&
    (foundRef.platform !== competitorPlatform ||
      (expectedCompetitorId && foundRef.id !== expectedCompetitorId)),
  );
  const hasRefInDescription = Boolean(hasMatchingPlatform && !isMismatch);

  const refCheck: RefCheckStatus = {
    hasRefInDescription,
    foundRef,
    expectedCompetitorId,
    expectedTag,
    competitorPlatform,
    isMismatch,
  };

  if (!pair) {
    return {
      ok: false,
      tone: 'warn',
      title: `🚨 Synchro ${competitorName} : non en cache`,
      detail: hasRefInDescription
        ? `Référence ${formatCompetitorRefTag(competitorPlatform, foundRef!.id)} détectée.`
        : 'Annonce non encore enregistrée et référence [REF] absente.',
      refCheck,
    };
  }

  if (!localEntry || !competitorEntry) {
    return {
      ok: false,
      tone: 'warn',
      title: `🚨 Synchro ${competitorName} : non liée`,
      detail: hasRefInDescription
        ? `Tag ${formatCompetitorRefTag(competitorPlatform, foundRef!.id)} présent, mais concurrent non en cache.`
        : `Référence inter-site [REF:${competitorPlatform === 'leboncoin' ? 'L' : 'V'}...] absente du texte.`,
      refCheck,
    };
  }

  const suggestionPair =
    pair.matchSource === 'title_suggestion' && pair.vinted && pair.leboncoin
      ? {
          vintedId: pair.vinted.platformItemId,
          leboncoinId: pair.leboncoin.platformItemId,
        }
      : undefined;

  if (pair.state === 'sold_conflict') {
    const soldSide = pair.vinted?.status === 'sold' ? 'Vinted' : 'LeBonCoin';
    const activeSide = soldSide === 'Vinted' ? 'LeBonCoin' : 'Vinted';
    const activeEntry = pair.vinted?.status === 'sold' ? pair.leboncoin : pair.vinted;
    return {
      ok: false,
      tone: 'alert',
      title: `🚨 Synchro ${competitorName} : vendue sur ${soldSide}`,
      detail: `Encore active sur ${activeSide} (${(activeEntry?.price ?? competitorEntry.price).toFixed(2)} €).`,
      competitorUrl: competitorEntry.url,
      competitorLabel: `Voir sur ${competitorName}`,
      suggestionPair,
      refCheck,
    };
  }

  if (pair.state === 'availability_diff') {
    return {
      ok: false,
      tone: 'warn',
      title: `⚠️ Synchro ${competitorName} : disponibilité différente`,
      detail: `${localName} : ${formatStatusFr(localEntry.status)} • ${competitorName} : ${formatStatusFr(competitorEntry.status)}`,
      competitorUrl: competitorEntry.url,
      competitorLabel: `Voir sur ${competitorName}`,
      suggestionPair,
      refCheck,
    };
  }

  if (pair.state === 'price_diff') {
    return {
      ok: false,
      tone: 'warn',
      title: `🚨 Synchro ${competitorName} : écart de prix`,
      detail: `${localName} ${localEntry.price.toFixed(2)} € vs ${competitorName} ${competitorEntry.price.toFixed(2)} €`,
      competitorUrl: competitorEntry.url,
      competitorLabel: `Voir sur ${competitorName}`,
      suggestionPair,
      refCheck,
    };
  }

  if (suggestionPair) {
    return {
      ok: false,
      tone: 'warn',
      title: `🚨 Synchro ${competitorName} : lien suggéré`,
      detail: `${competitorEntry.title.slice(0, 38)} (${competitorEntry.price.toFixed(2)} €)`,
      competitorUrl: competitorEntry.url,
      competitorLabel: `Voir sur ${competitorName}`,
      suggestionPair,
      refCheck,
    };
  }

  if (!hasRefInDescription) {
    return {
      ok: false,
      tone: 'warn',
      title: `🚨 Synchro ${competitorName} : réf. absente du texte`,
      detail: isMismatch
        ? `Tag différent dans l'annonce ; attendu : ${expectedTag}.`
        : `Ajoutez ${expectedTag} dans la description pour sécuriser le lien.`,
      competitorUrl: competitorEntry.url,
      competitorLabel: `Voir sur ${competitorName}`,
      refCheck,
    };
  }

  return {
    ok: true,
    tone: 'ok',
    title: `✅ Synchro ${competitorName} : prête`,
    detail: `${expectedTag ?? ''} • ${competitorEntry.price.toFixed(2)} € • ${formatStatusFr(competitorEntry.status)}`,
    competitorUrl: competitorEntry.url,
    competitorLabel: `Voir sur ${competitorName}`,
    refCheck,
  };
}

export function cardBackgroundForTone(tone: SyncStatusDisplay['tone']): string {
  switch (tone) {
    case 'ok':
      return '#effaf4';
    case 'alert':
      return '#fff1f2';
    default:
      return '#fff8e8';
  }
}

export interface SyncSectionCallbacks {
  onConfirmSuggestion?: () => void;
  onInsertRef?: (competitorId: string) => void;
  competitorCandidates?: CatalogEntry[];
}

export function buildSyncSectionElement(
  doc: Document,
  display: SyncStatusDisplay,
  localPlatform: Platform,
  localItemId: string,
  callbacks: SyncSectionCallbacks = {},
): HTMLDivElement {
  const wrap = doc.createElement('div');
  wrap.className = 'sync-section';

  const titleEl = doc.createElement('strong');
  titleEl.textContent = display.title;

  const detailEl = doc.createElement('small');
  detailEl.textContent = display.detail;

  wrap.append(titleEl, detailEl);

  if (display.suggestionPair && callbacks.onConfirmSuggestion) {
    const confirmBtn = doc.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.textContent = 'Confirmer le lien';
    confirmBtn.addEventListener('click', callbacks.onConfirmSuggestion);
    wrap.append(confirmBtn);
  }

  const editor = findDescriptionEditorForPlatform(localPlatform, doc);
  const { refCheck } = display;

  if (!refCheck.hasRefInDescription) {
    if (editor && callbacks.onInsertRef) {
      if (refCheck.expectedCompetitorId) {
        const expectedId = refCheck.expectedCompetitorId;
        const insertBtn = doc.createElement('button');
        insertBtn.type = 'button';
        insertBtn.textContent = `Ajouter ${refCheck.expectedTag}`;
        insertBtn.addEventListener('click', () => callbacks.onInsertRef?.(expectedId));
        wrap.append(insertBtn);
      } else {
        const controls = doc.createElement('div');
        controls.className = 'ref-controls';

        const candidates = callbacks.competitorCandidates ?? [];
        const selectEl = doc.createElement('select');
        selectEl.setAttribute(
          'aria-label',
          `Choisir l'annonce ${refCheck.competitorPlatform === 'leboncoin' ? 'LeBonCoin' : 'Vinted'}`,
        );

        const defaultOpt = doc.createElement('option');
        defaultOpt.value = '';
        defaultOpt.textContent =
          candidates.length > 0 ? 'Choisir dans le catalogue…' : 'ID concurrent (ex: 123456)…';
        selectEl.append(defaultOpt);

        for (const cand of candidates) {
          const opt = doc.createElement('option');
          opt.value = cand.platformItemId;
          opt.textContent = `${cand.title.slice(0, 26)} (${cand.price} €)`;
          selectEl.append(opt);
        }

        const idInput = doc.createElement('input');
        idInput.type = 'text';
        idInput.inputMode = 'numeric';
        idInput.placeholder = `ID ${refCheck.competitorPlatform === 'leboncoin' ? 'LeBonCoin' : 'Vinted'}`;
        idInput.setAttribute('aria-label', 'Identifiant de l’annonce concurrente');

        selectEl.addEventListener('change', () => {
          if (selectEl.value) idInput.value = selectEl.value;
        });

        const addBtn = doc.createElement('button');
        addBtn.type = 'button';
        addBtn.textContent = 'Ajouter [REF] à la description';
        addBtn.addEventListener('click', () => {
          const targetId = (idInput.value || selectEl.value).replaceAll(/\D/g, '').trim();
          if (!targetId) {
            detailEl.textContent = 'Sélectionnez une annonce ou saisissez un ID numérique.';
            return;
          }
          callbacks.onInsertRef?.(targetId);
        });

        if (candidates.length > 0) {
          controls.append(selectEl);
        }
        controls.append(idInput, addBtn);
        wrap.append(controls);
      }
    } else if (refCheck.expectedTag) {
      const copyBtn = doc.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'secondary';
      copyBtn.textContent = `Copier ${refCheck.expectedTag}`;
      copyBtn.addEventListener('click', () => {
        void navigator.clipboard
          ?.writeText(refCheck.expectedTag!)
          .then(() => {
            detailEl.textContent = `${refCheck.expectedTag} copié !`;
          })
          .catch(() => {
            detailEl.textContent = `Copiez manuellement : ${refCheck.expectedTag}`;
          });
      });
      wrap.append(copyBtn);
    } else if (!editor) {
      const ownTag = formatCompetitorRefTag(localPlatform, localItemId);
      const copyOwnBtn = doc.createElement('button');
      copyOwnBtn.type = 'button';
      copyOwnBtn.className = 'secondary';
      copyOwnBtn.textContent = `Copier ${ownTag}`;
      copyOwnBtn.addEventListener('click', () => {
        void navigator.clipboard
          ?.writeText(ownTag)
          .then(() => {
            detailEl.textContent = `${ownTag} copié pour l'annonce concurrente !`;
          })
          .catch(() => {
            detailEl.textContent = `Copiez manuellement : ${ownTag}`;
          });
      });
      wrap.append(copyOwnBtn);
    }
  }

  if (display.competitorUrl && display.competitorLabel) {
    const linkBtn = doc.createElement('a');
    linkBtn.className = 'link-btn';
    linkBtn.href = display.competitorUrl;
    linkBtn.target = '_blank';
    linkBtn.rel = 'noopener noreferrer';
    linkBtn.textContent = display.competitorLabel;
    wrap.append(linkBtn);
  }

  return wrap;
}

export const SYNC_CARD_CSS = `
  .sync-divider {
    height: 1px;
    margin: 10px 0;
    background: rgba(23, 33, 29, 0.1);
  }
  .sync-section strong {
    display: block;
    margin-bottom: 3px;
  }
  .sync-section small {
    display: block;
    color: #55635c;
    word-break: break-word;
  }
  .sync-section .ref-controls {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 8px;
  }
  .sync-section select,
  .sync-section input {
    width: 100%;
    box-sizing: border-box;
    border: 1px solid rgba(23, 33, 29, 0.18);
    border-radius: 9px;
    padding: 7px 9px;
    background: #ffffff;
    color: #17211d;
    font: 500 12px/1.3 Inter, system-ui, -apple-system, sans-serif;
  }
  .sync-section a.link-btn {
    display: block;
    width: 100%;
    box-sizing: border-box;
    margin-top: 8px;
    border-radius: 10px;
    padding: 8px 10px;
    background: #edf2ef;
    color: #1f2d27;
    font-weight: 700;
    text-align: center;
    text-decoration: none;
  }
  .sync-section a.link-btn:hover {
    background: #dfe7e2;
  }
  .sync-section a.link-btn:focus-visible {
    outline: 3px solid rgba(25, 169, 116, 0.3);
    outline-offset: 2px;
  }
`;

export type ListItemSyncKind =
  | 'uncached'
  | 'sold_conflict'
  | 'price_diff'
  | 'unlinked'
  | 'suggestion'
  | 'missing_ref'
  | 'synced';

export interface ListCardCandidate {
  itemId: string;
  card: HTMLElement;
  overlayTarget: HTMLElement;
  entry: CatalogEntry;
}

export interface ListCardSyncStatus {
  itemId: string;
  card: HTMLElement;
  overlayTarget: HTMLElement;
  entry: CatalogEntry;
  kind: ListItemSyncKind;
  badgeText: string;
  badgeColors: { bg: string; border: string };
  ariaLabel: string;
  issuePriority: number;
}

export function computeListSyncStatuses(
  platform: Platform,
  cards: ListCardCandidate[],
  entries: CatalogEntry[],
  manualLinks: ManualLink[],
): ListCardSyncStatus[] {
  if (cards.length === 0) return [];

  const competitorPlatform: Platform = platform === 'vinted' ? 'leboncoin' : 'vinted';
  const competitorShort = platform === 'vinted' ? 'LBC' : 'Vinted';
  const competitorName = platform === 'vinted' ? 'LeBonCoin' : 'Vinted';

  const report = getMemoizedComparisonReport(entries, manualLinks);
  const pairByLocalId = new Map<string, (typeof report.pairs)[number]>();
  for (const pair of report.pairs) {
    const local = platform === 'vinted' ? pair.vinted : pair.leboncoin;
    if (local) {
      pairByLocalId.set(local.platformItemId, pair);
    }
  }

  return cards.map((candidate) => {
    const pair = pairByLocalId.get(candidate.itemId);
    const localEntry = pair ? (platform === 'vinted' ? pair.vinted : pair.leboncoin) : undefined;
    const competitorEntry = pair
      ? platform === 'vinted'
        ? pair.leboncoin
        : pair.vinted
      : undefined;

    if (!pair || !localEntry) {
      return {
        ...candidate,
        kind: 'uncached',
        badgeText: '⚠️ Pas en cache',
        badgeColors: { bg: '#b45309', border: '#fde68a' },
        ariaLabel: 'Article pas en cache dans le comparateur de stocks',
        issuePriority: 1,
      };
    }

    if (!competitorEntry) {
      return {
        ...candidate,
        kind: 'unlinked',
        badgeText: `🔗 Non synchro ${competitorShort}`,
        badgeColors: { bg: '#4338ca', border: '#c7d2fe' },
        ariaLabel: `Article non synchronisé avec ${competitorName}`,
        issuePriority: 3,
      };
    }

    if (pair.state === 'sold_conflict') {
      return {
        ...candidate,
        kind: 'sold_conflict',
        badgeText: `🚨 Conflit vendu ${competitorShort}`,
        badgeColors: { bg: '#be123c', border: '#fecdd3' },
        ariaLabel: `Conflit de disponibilité entre Vinted et LeBonCoin`,
        issuePriority: 0,
      };
    }

    if (pair.state === 'price_diff') {
      return {
        ...candidate,
        kind: 'price_diff',
        badgeText: `💶 Écart prix ${competitorShort}`,
        badgeColors: { bg: '#c2410c', border: '#fed7aa' },
        ariaLabel: `Écart de prix entre Vinted et LeBonCoin`,
        issuePriority: 2,
      };
    }

    if (pair.matchSource === 'title_suggestion') {
      return {
        ...candidate,
        kind: 'suggestion',
        badgeText: `🔗 Lien ${competitorShort} à confirmer`,
        badgeColors: { bg: '#0369a1', border: '#bae6fd' },
        ariaLabel: `Correspondance ${competitorName} suggérée à confirmer`,
        issuePriority: 4,
      };
    }

    const localMissingRef = Boolean(
      localEntry.listing &&
      (!localEntry.competitorRef ||
        localEntry.competitorRef.platform !== competitorPlatform ||
        localEntry.competitorRef.id !== competitorEntry.platformItemId),
    );
    const competitorMissingRef = Boolean(
      competitorEntry.listing &&
      (!competitorEntry.competitorRef ||
        competitorEntry.competitorRef.platform !== platform ||
        competitorEntry.competitorRef.id !== localEntry.platformItemId),
    );

    if (localMissingRef || competitorMissingRef) {
      return {
        ...candidate,
        kind: 'missing_ref',
        badgeText: localMissingRef
          ? `🏷️ Réf. ${competitorShort} absente`
          : `🏷️ Réf. absente sur ${competitorShort}`,
        badgeColors: { bg: '#92400e', border: '#fde68a' },
        ariaLabel: 'Référence [REF] manquante dans la description',
        issuePriority: 5,
      };
    }

    return {
      ...candidate,
      kind: 'synced',
      badgeText: '',
      badgeColors: { bg: '#047857', border: '#a7f3d0' },
      ariaLabel: `Article synchronisé Vinted et LeBonCoin`,
      issuePriority: 99,
    };
  });
}

export function removeListCardBadges(doc: Document): void {
  for (const badge of Array.from(doc.querySelectorAll(`[${LIST_STATUS_BADGE_ATTR}]`))) {
    const parent = badge.parentElement;
    badge.remove();
    if (parent?.hasAttribute('data-saleator-rel-applied')) {
      parent.style.position = '';
      parent.removeAttribute('data-saleator-rel-applied');
    }
  }
}

function createListCardBadgeElement(doc: Document, status: ListCardSyncStatus): HTMLDivElement {
  const host = doc.createElement('div');
  host.setAttribute(LIST_STATUS_BADGE_ATTR, status.itemId);
  host.setAttribute('data-saleator-list-kind', status.kind);
  host.setAttribute('data-saleator-list-label', status.badgeText);
  const root = host.attachShadow({ mode: 'open' });

  const style = doc.createElement('style');
  style.textContent = `
    :host {
      all: initial;
      position: absolute;
      top: 8px;
      left: 8px;
      z-index: 10;
      pointer-events: none;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 8px;
      border-radius: 9999px;
      background: ${status.badgeColors.bg};
      color: #ffffff;
      border: 1px solid ${status.badgeColors.border};
      font: 700 11px/1.2 Inter, system-ui, -apple-system, sans-serif;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
      white-space: nowrap;
    }
  `;

  const badge = doc.createElement('span');
  badge.className = 'badge';
  badge.setAttribute('role', 'status');
  badge.setAttribute('aria-label', status.ariaLabel);
  badge.textContent = status.badgeText;

  root.append(style, badge);
  return host;
}

export function syncListCardBadges(doc: Document, statuses: ListCardSyncStatus[]): void {
  const desiredByTarget = new Map<HTMLElement, ListCardSyncStatus>();
  for (const status of statuses) {
    if (status.kind !== 'synced') {
      desiredByTarget.set(status.overlayTarget, status);
    }
  }

  for (const existing of Array.from(doc.querySelectorAll(`[${LIST_STATUS_BADGE_ATTR}]`))) {
    const parent = existing.parentElement;
    const itemId = existing.getAttribute(LIST_STATUS_BADGE_ATTR);
    const label = existing.getAttribute('data-saleator-list-label');
    const desired = parent ? desiredByTarget.get(parent) : undefined;
    if (!desired || desired.itemId !== itemId || desired.badgeText !== label) {
      existing.remove();
      if (parent?.hasAttribute('data-saleator-rel-applied')) {
        parent.style.position = '';
        parent.removeAttribute('data-saleator-rel-applied');
      }
    }
  }

  for (const status of desiredByTarget.values()) {
    const existing = Array.from(status.overlayTarget.children).find(
      (child) =>
        child.getAttribute(LIST_STATUS_BADGE_ATTR) === status.itemId &&
        child.getAttribute('data-saleator-list-label') === status.badgeText,
    );
    if (existing) continue;

    if (
      status.overlayTarget.style.position === '' &&
      typeof window !== 'undefined' &&
      typeof window.getComputedStyle === 'function' &&
      window.getComputedStyle(status.overlayTarget).position === 'static'
    ) {
      status.overlayTarget.style.position = 'relative';
      status.overlayTarget.setAttribute('data-saleator-rel-applied', 'true');
    }

    status.overlayTarget.append(createListCardBadgeElement(doc, status));
  }
}

export interface ListSummaryRenderOptions {
  platform: Platform;
  statuses: ListCardSyncStatus[];
  bottomOffset: number;
  isCaching: boolean;
  onDismiss: () => void;
  onCacheUncached: (entries: CatalogEntry[]) => void;
}

export function renderListSummaryShadowContent(
  doc: Document,
  root: ShadowRoot,
  options: ListSummaryRenderOptions,
): void {
  const { platform, statuses, bottomOffset, isCaching, onDismiss, onCacheUncached } = options;
  const competitorShort = platform === 'vinted' ? 'LBC' : 'Vinted';

  const uncached = statuses.filter((s) => s.kind === 'uncached');
  const unsynced = statuses.filter((s) => s.kind !== 'uncached' && s.kind !== 'synced');
  const syncedCount = statuses.length - uncached.length - unsynced.length;
  const issues = [...uncached, ...unsynced].toSorted((a, b) => a.issuePriority - b.issuePriority);
  const hasSoldConflict = issues.some((i) => i.kind === 'sold_conflict');
  const tone: SyncStatusDisplay['tone'] =
    issues.length === 0 ? 'ok' : hasSoldConflict ? 'alert' : 'warn';

  let headingText: string;
  if (issues.length === 0) {
    headingText = `✅ Liste synchro (${syncedCount}/${statuses.length})`;
  } else if (uncached.length > 0 && unsynced.length > 0) {
    headingText = `🚨 ${uncached.length} pas en cache • ${unsynced.length} non synchro ${competitorShort}`;
  } else if (uncached.length > 0) {
    headingText = `🚨 ${uncached.length} article${uncached.length > 1 ? 's' : ''} pas en cache`;
  } else {
    headingText = `🚨 ${unsynced.length} article${unsynced.length > 1 ? 's' : ''} non synchro ${competitorShort}`;
  }

  root.replaceChildren();

  const style = doc.createElement('style');
  style.textContent = `
    :host { all: initial; }
    .card {
      position: fixed;
      z-index: 2147483645;
      left: 20px;
      bottom: ${bottomOffset}px;
      width: 310px;
      box-sizing: border-box;
      border: 1px solid rgba(23, 33, 29, 0.14);
      border-radius: 16px;
      padding: 12px;
      background: ${cardBackgroundForTone(tone)};
      color: #17211d;
      box-shadow: 0 16px 40px rgba(35, 70, 53, 0.18);
      font: 13px/1.45 Inter, system-ui, -apple-system, sans-serif;
    }
    .head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    strong { display: block; margin-bottom: 3px; }
    small { display: block; color: #55635c; word-break: break-word; }
    .close {
      flex-shrink: 0;
      border: 0;
      border-radius: 8px;
      width: 24px;
      height: 24px;
      padding: 0;
      margin: 0;
      background: rgba(23, 33, 29, 0.08);
      color: #3f5048;
      font: 700 14px/1 Inter, system-ui, sans-serif;
      cursor: pointer;
    }
    .close:hover { background: rgba(23, 33, 29, 0.14); }
    ul {
      list-style: none;
      margin: 8px 0 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 12px;
    }
    li a {
      color: #92400e;
      font-weight: 600;
      text-decoration: none;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    li a:hover { text-decoration: underline; }
    .meta {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .tag {
      padding: 1px 6px;
      border-radius: 9999px;
      color: #ffffff;
      font-size: 10px;
      font-weight: 700;
      white-space: nowrap;
    }
    .price {
      color: #55635c;
      font-size: 11px;
      font-weight: 600;
    }
    .more {
      margin-top: 4px;
      font-size: 11px;
      color: #6b7280;
    }
    .primary {
      width: 100%;
      margin-top: 10px;
      border: 0;
      border-radius: 10px;
      padding: 9px 10px;
      background: #b45309;
      color: #ffffff;
      font-weight: 700;
      cursor: pointer;
    }
    .primary:hover:not(:disabled) { background: #92400e; }
    .primary:disabled { opacity: 0.7; cursor: wait; }
    .primary:focus-visible, .close:focus-visible, li a:focus-visible {
      outline: 3px solid rgba(180, 83, 9, 0.35);
      outline-offset: 2px;
    }
  `;

  const card = doc.createElement('section');
  card.className = 'card';
  card.setAttribute('aria-label', 'État du comparateur de stocks sur la liste');

  const head = doc.createElement('div');
  head.className = 'head';

  const titleWrap = doc.createElement('div');
  const titleEl = doc.createElement('strong');
  titleEl.textContent = headingText;

  const detailEl = doc.createElement('small');
  detailEl.textContent =
    issues.length === 0
      ? 'Tous les articles sont en cache et synchronisés Vinted ⇄ LeBonCoin.'
      : `${syncedCount}/${statuses.length} synchro Vinted ⇄ LeBonCoin.`;

  titleWrap.append(titleEl, detailEl);

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'close';
  closeBtn.setAttribute('aria-label', 'Fermer le résumé liste');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', onDismiss);

  head.append(titleWrap, closeBtn);
  card.append(head);

  if (issues.length > 0) {
    const list = doc.createElement('ul');
    for (const item of issues.slice(0, 4)) {
      const li = doc.createElement('li');
      const link = doc.createElement('a');
      link.href = item.entry.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = `${item.entry.title} (#${item.itemId})`;
      link.textContent = `${item.entry.title} (#${item.itemId})`;

      const meta = doc.createElement('span');
      meta.className = 'meta';

      const tag = doc.createElement('span');
      tag.className = 'tag';
      tag.style.background = item.badgeColors.bg;
      tag.textContent = item.badgeText;

      const priceSpan = doc.createElement('span');
      priceSpan.className = 'price';
      priceSpan.textContent = `${item.entry.price.toFixed(2)} €`;

      meta.append(tag, priceSpan);
      li.append(link, meta);
      list.append(li);
    }
    card.append(list);

    if (issues.length > 4) {
      const more = doc.createElement('div');
      more.className = 'more';
      more.textContent = `+${issues.length - 4} autre(s) article(s) à traiter`;
      card.append(more);
    }

    if (uncached.length > 0) {
      const cacheBtn = doc.createElement('button');
      cacheBtn.type = 'button';
      cacheBtn.className = 'primary';
      cacheBtn.disabled = isCaching;
      cacheBtn.textContent = isCaching
        ? '⏳ Mise en cache...'
        : `Mettre en cache (${uncached.length})`;
      cacheBtn.addEventListener('click', () => {
        onCacheUncached(uncached.map((u) => u.entry));
      });
      card.append(cacheBtn);
    }
  }

  root.append(style, card);
}

export function mountLeboncoinSyncOverlay(doc: Document = document): {
  refresh: () => Promise<void>;
  destroy: () => void;
} {
  let entries: CatalogEntry[] = [];
  let manualLinks: ManualLink[] = [];
  let host: HTMLDivElement | null = null;
  let listHost: HTMLDivElement | null = null;
  let renderKey = '';
  let listRenderKey = '';
  let listSignature = '';
  let listDismissed = false;
  let isListCaching = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let missingHost: HTMLDivElement | null = null;
  let missingItemId = '';
  let history: NormalizedListing[] = [];
  let currentListing: NormalizedListing | null = null;

  function renderListOverlay(): void {
    const ownCards = detectOwnLeboncoinListCards(doc);
    if (ownCards.length === 0) {
      removeListCardBadges(doc);
      listHost?.remove();
      listHost = null;
      listRenderKey = '';
      listSignature = '';
      listDismissed = false;
      return;
    }

    const statuses = computeListSyncStatuses('leboncoin', ownCards, entries, manualLinks);
    syncListCardBadges(doc, statuses);

    const pathname = doc.location?.pathname ?? window.location.pathname;
    const nextSignature = `${pathname}|${statuses
      .filter((s) => s.kind !== 'synced')
      .map((s) => `${s.itemId}:${s.kind}`)
      .join(',')}`;
    if (nextSignature !== listSignature) {
      listSignature = nextSignature;
      if (statuses.some((s) => s.kind !== 'synced')) {
        listDismissed = false;
      }
    }

    if (listDismissed) {
      listHost?.remove();
      listHost = null;
      listRenderKey = '';
      return;
    }

    const key = JSON.stringify([
      statuses.map((s) => `${s.itemId}:${s.kind}:${s.entry.title}:${s.entry.price}`),
      isListCaching,
    ]);
    if (listHost?.isConnected && listRenderKey === key) return;

    if (!listHost?.isConnected) {
      const existing = doc.getElementById(LBC_LIST_CACHE_HOST_ID);
      if (existing instanceof HTMLDivElement) existing.remove();
      const created = doc.createElement('div');
      created.id = LBC_LIST_CACHE_HOST_ID;
      created.attachShadow({ mode: 'open' });
      doc.documentElement.append(created);
      listHost = created;
    }

    const root = listHost.shadowRoot;
    if (!root) return;
    listRenderKey = key;

    renderListSummaryShadowContent(doc, root, {
      platform: 'leboncoin',
      statuses,
      bottomOffset: 20,
      isCaching: isListCaching,
      onDismiss: () => {
        listDismissed = true;
        listHost?.remove();
        listHost = null;
        listRenderKey = '';
      },
      onCacheUncached: (uncachedEntries) => {
        if (isListCaching) return;
        isListCaching = true;
        renderListOverlay();
        void upsertCatalogEntries(uncachedEntries)
          .catch((err: unknown) => {
            console.error('Saleator: Failed to cache uncached LeBonCoin list items', err);
          })
          .finally(() => {
            isListCaching = false;
            void refresh();
          });
      },
    });
  }

  function render(): void {
    const href = doc.location?.href ?? window.location.href;
    const itemId = extractPlatformItemId(href, 'leboncoin');
    if (itemId && isLeboncoinListingDisabled(doc)) {
      host?.remove();
      host = null;
      renderKey = '';
      listHost?.remove();
      listHost = null;
      removeListCardBadges(doc);
      const matches = (listing: NormalizedListing): boolean =>
        listing.source === 'leboncoin' &&
        (listing.platformItemId ?? extractPlatformItemId(listing.originalUrl, 'leboncoin')) ===
          itemId;
      const hasLocalItem =
        entries.some(
          (entry) => entry.platform === 'leboncoin' && entry.platformItemId === itemId,
        ) ||
        history.some(matches) ||
        Boolean(currentListing && matches(currentListing));
      if (!hasLocalItem) {
        missingHost?.remove();
        missingHost = null;
        missingItemId = '';
        return;
      }
      if (missingHost?.isConnected && missingItemId === itemId) return;
      missingHost?.remove();
      missingHost = doc.createElement('div');
      missingHost.id = LBC_MISSING_HOST_ID;
      const root = missingHost.attachShadow({ mode: 'open' });
      doc.documentElement.append(missingHost);
      missingItemId = itemId;
      renderMissingListingPopup(root, { platform: 'leboncoin', itemId, onremoved: refresh });
      return;
    }
    missingHost?.remove();
    missingHost = null;
    missingItemId = '';
    if (!itemId) {
      host?.remove();
      host = null;
      renderKey = '';
      renderListOverlay();
      return;
    }

    removeListCardBadges(doc);
    listHost?.remove();
    listHost = null;
    listRenderKey = '';

    const liveDesc = getLiveDescriptionText('leboncoin', doc);
    const display = computeSyncDisplayForItem('leboncoin', itemId, entries, manualLinks, liveDesc);
    const hasEditor = Boolean(findDescriptionEditorForPlatform('leboncoin', doc));
    const vintedCandidates = entries.filter((e) => e.platform === 'vinted');
    const key = JSON.stringify([itemId, display, hasEditor, vintedCandidates.length]);

    if (host?.isConnected && renderKey === key) return;

    if (!host?.isConnected) {
      const existing = doc.getElementById(LBC_SYNC_HOST_ID);
      if (existing instanceof HTMLDivElement) existing.remove();
      const created = doc.createElement('div');
      created.id = LBC_SYNC_HOST_ID;
      created.attachShadow({ mode: 'open' });
      doc.documentElement.append(created);
      host = created;
    }

    const root = host.shadowRoot;
    if (!root) return;
    renderKey = key;
    root.replaceChildren();

    const style = doc.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .card {
        position: fixed;
        z-index: 2147483645;
        left: 20px;
        bottom: 20px;
        width: 290px;
        box-sizing: border-box;
        border: 1px solid rgba(23, 33, 29, 0.12);
        border-radius: 16px;
        padding: 12px;
        background: ${cardBackgroundForTone(display.tone)};
        color: #17211d;
        box-shadow: 0 16px 40px rgba(35, 70, 53, 0.18);
        font: 13px/1.45 Inter, system-ui, -apple-system, sans-serif;
      }
      button {
        width: 100%;
        margin-top: 9px;
        border: 0;
        border-radius: 10px;
        padding: 9px 10px;
        background: #087f5b;
        color: #ffffff;
        font-weight: 700;
        cursor: pointer;
      }
      button.secondary { background: #edf2ef; color: #3f5048; }
      button:focus-visible {
        outline: 3px solid rgba(25, 169, 116, 0.3);
        outline-offset: 2px;
      }
      ${SYNC_CARD_CSS}
    `;

    const card = doc.createElement('div');
    card.className = 'card';
    const section = buildSyncSectionElement(doc, display, 'leboncoin', itemId, {
      competitorCandidates: vintedCandidates,
      onConfirmSuggestion: display.suggestionPair
        ? () => {
            const pair = display.suggestionPair;
            if (!pair) return;
            void saveManualLink(pair.vintedId, pair.leboncoinId).then(() => refresh());
          }
        : undefined,
      onInsertRef: (vintedId: string) => {
        const editor = findDescriptionEditorForPlatform('leboncoin', doc);
        if (!editor) return;
        insertCompetitorRefIntoEditor(editor, 'vinted', vintedId);
        void saveManualLink(vintedId, itemId).then(() => refresh());
      },
    });

    card.append(section);
    root.append(style, card);
  }

  async function refresh(): Promise<void> {
    try {
      const [loadedEntries, loadedLinks, loadedHistory, loadedListing] = await Promise.all([
        getCatalogEntries(),
        getManualLinks(),
        getStoredHistory(),
        getStoredListing(),
      ]);
      entries = loadedEntries;
      manualLinks = loadedLinks;
      history = loadedHistory;
      currentListing = loadedListing;
      render();
    } catch (err) {
      console.error('Saleator: Failed to refresh LeBonCoin sync overlay', err);
    }
  }

  const scheduleRender = (): void => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      render();
    }, 100);
  };

  const handleStorageChange = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'local') return;
    if (
      CATALOG_ENTRIES_KEY in changes ||
      MANUAL_LINKS_KEY in changes ||
      STORAGE_KEYS.HISTORY in changes ||
      STORAGE_KEYS.CURRENT_LISTING in changes
    ) {
      void refresh();
    }
  };

  const isOwnOverlayNode = (node: Node | null): boolean =>
    node instanceof Element &&
    Boolean(
      node.closest(
        `#${LBC_MISSING_HOST_ID}, #${LBC_SYNC_HOST_ID}, #${LBC_LIST_CACHE_HOST_ID}, [${LIST_STATUS_BADGE_ATTR}]`,
      ),
    );

  let lastHref = doc.location?.href ?? window.location.href;
  const observer = new MutationObserver((mutations) => {
    const allSelf = mutations.every((m) => {
      if (isOwnOverlayNode(m.target)) return true;
      const added = Array.from(m.addedNodes);
      const removed = Array.from(m.removedNodes);
      if (added.length === 0 && removed.length === 0) return false;
      return added.every(isOwnOverlayNode) && removed.every(isOwnOverlayNode);
    });
    if (allSelf) return;
    const nextHref = doc.location?.href ?? window.location.href;
    if (
      nextHref !== lastHref ||
      /\/annonce\/\d+\/editer/.test(nextHref) ||
      nextHref.includes('/mes-annonces') ||
      Boolean(extractPlatformItemId(nextHref, 'leboncoin'))
    ) {
      lastHref = nextHref;
      scheduleRender();
    }
  });
  observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });

  const controller = new AbortController();
  doc.addEventListener('input', scheduleRender, { signal: controller.signal });
  window.addEventListener('popstate', scheduleRender, { signal: controller.signal });

  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener(handleStorageChange);
  }

  void refresh();

  return {
    refresh,
    destroy: () => {
      missingHost?.remove();
      observer.disconnect();
      controller.abort();
      if (debounceTimer) clearTimeout(debounceTimer);
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
      removeListCardBadges(doc);
      host?.remove();
      listHost?.remove();
    },
  };
}
