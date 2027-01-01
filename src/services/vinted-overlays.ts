import {
  detectOwnVintedListCards,
  extractVintedListing,
  hasVintedBuyButton,
  isOwnVintedListingPage,
  isVintedListingNotFound,
} from './extractor-vinted';
import { fillVintedForm } from './form-filler-vinted';
import {
  detectVintedGo,
  findListingEditor,
  findListingText,
  hasRequiredPhrase,
  isVintedItemDetailPath,
  isVintedListingEditorPath,
  isVintedMessagePath,
} from './nogo-detection';
import { loadNoGoSettings, type NoGoSettings } from './nogo-settings';
import { getStoredHistory, getStoredListing, getTargetPlatform } from './storage';
import {
  getCatalogEntries,
  getManualLinks,
  saveManualLink,
  upsertCatalogEntries,
} from './catalog-storage';
import { extractPlatformItemId, type CatalogEntry, type ManualLink } from './cross-ref';
import {
  LIST_STATUS_BADGE_ATTR,
  SYNC_CARD_CSS,
  VINTED_SYNC_HOST_ID,
  buildSyncSectionElement,
  cardBackgroundForTone,
  computeListSyncStatuses,
  computeSyncDisplayForItem,
  findDescriptionEditorForPlatform,
  getLiveDescriptionText,
  insertCompetitorRefIntoEditor,
  removeListCardBadges,
  renderListSummaryShadowContent,
  syncListCardBadges,
} from './sync-overlay';
import type { NormalizedListing, Platform } from '../types/listing';
import { renderMissingListingPopup } from './missing-listing-overlay';

export const NOGO_LISTING_HOST_ID = 'saleator-nogo-listing-check';
export const NOGO_MESSAGE_HOST_ID = 'saleator-nogo-vinted-go-panel';
export const VINTED_FILL_HOST_ID = 'saleator-vinted-assistant';
export const VINTED_DUPLICATE_HOST_ID = 'saleator-vinted-duplicate';
export const VINTED_LIST_CACHE_HOST_ID = 'saleator-vinted-list-cache-status';
export const VINTED_MISSING_HOST_ID = 'saleator-vinted-missing-listing';
export const VINTED_UNCACHED_BADGE_ATTR = LIST_STATUS_BADGE_ATTR;

function createShadowHost(
  id: string,
  doc: Document = document,
): { host: HTMLDivElement; root: ShadowRoot } {
  const existing = doc.getElementById(id);
  if (existing instanceof HTMLDivElement) existing.remove();
  const host = doc.createElement('div');
  host.id = id;
  const root = host.attachShadow({ mode: 'open' });
  doc.documentElement.append(host);
  return { host, root };
}

function setFieldValue(editor: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  const prototype =
    editor instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (!setter) throw new Error('Impossible de modifier le champ Vinted');
  setter.call(editor, value);
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  editor.dispatchEvent(new Event('change', { bubbles: true }));
}

function insertPhraseIntoEditor(editor: HTMLTextAreaElement, phrase: string): void {
  if (window.confirm(`Insérer « ${phrase} » au début de la description ?`)) {
    const nextValue = editor.value.trim() ? `${phrase}\n\n${editor.value}` : phrase;
    setFieldValue(editor, nextValue);
  }
}

function findMessageComposer(doc: Document = document): HTMLElement | null {
  return doc.querySelector<HTMLElement>(
    'textarea[name*="message" i], textarea[placeholder*="message" i], [data-testid*="message" i] textarea, [data-testid*="composer" i] textarea, [contenteditable="true"][role="textbox"]',
  );
}

function prefillRefusalMessage(settings: NoGoSettings, doc: Document = document): void {
  const composer = findMessageComposer(doc);
  if (!composer) return;

  const current =
    composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement
      ? composer.value
      : (composer.textContent ?? '');

  if (
    current.trim() &&
    !window.confirm('Un brouillon existe déjà. Le remplacer par le message de refus configuré ?')
  ) {
    return;
  }

  if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
    setFieldValue(composer, settings.refusalMessage);
  } else {
    composer.textContent = settings.refusalMessage;
    composer.dispatchEvent(new InputEvent('input', { bubbles: true }));
  }
  composer.focus();
}

function isSaleatorNode(node: Node | null): boolean {
  if (!(node instanceof Element)) return false;
  return Boolean(
    node.closest(
      `#${VINTED_MISSING_HOST_ID}, #${NOGO_LISTING_HOST_ID}, #${NOGO_MESSAGE_HOST_ID}, #${VINTED_FILL_HOST_ID}, #${VINTED_DUPLICATE_HOST_ID}, #${VINTED_SYNC_HOST_ID}, #${VINTED_LIST_CACHE_HOST_ID}, [${LIST_STATUS_BADGE_ATTR}]`,
    ),
  );
}

export interface VintedOverlayController {
  refresh: () => Promise<void>;
  destroy: () => void;
}

export function mountVintedOverlays(doc: Document = document): VintedOverlayController {
  let noGoSettings: NoGoSettings | null = null;
  let storedListing: NormalizedListing | null = null;
  let tabBoundListing: NormalizedListing | null = null;
  let tabBoundTarget: Platform | null = null;
  let targetPlatform: Platform = 'leboncoin';
  let catalogEntries: CatalogEntry[] = [];
  let manualLinks: ManualLink[] = [];
  let history: NormalizedListing[] = [];
  let missingHost: HTMLDivElement | null = null;
  let missingRenderKey = '';

  let listingHost: HTMLDivElement | null = null;
  let syncHost: HTMLDivElement | null = null;
  let listCacheHost: HTMLDivElement | null = null;
  let messageHost: HTMLDivElement | null = null;
  let fillHost: HTMLDivElement | null = null;
  let duplicateHost: HTMLDivElement | null = null;

  let listingRenderKey = '';
  let syncRenderKey = '';
  let listCacheRenderKey = '';
  let listCacheSignature = '';
  let listCacheDismissed = false;
  let fillRenderKey = '';
  let duplicateRenderKey = '';
  let messageDetected = false;
  let messageDismissed = false;
  let isFillRunning = false;
  let isDuplicateRunning = false;
  let isListCaching = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  function renderDuplicatePill(): boolean {
    const pathname = doc.location?.pathname ?? window.location.pathname;
    const active = isVintedItemDetailPath(pathname);

    if (!active) {
      duplicateHost?.remove();
      duplicateHost = null;
      duplicateRenderKey = '';
      return false;
    }

    if (duplicateHost?.isConnected && duplicateRenderKey === pathname) return true;
    if (!duplicateHost?.isConnected) {
      const created = createShadowHost(VINTED_DUPLICATE_HOST_ID, doc);
      duplicateHost = created.host;
    }

    const root = duplicateHost.shadowRoot;
    if (!root) return false;
    duplicateRenderKey = pathname;
    root.replaceChildren();

    const style = doc.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .pill {
        position: fixed;
        bottom: 20px;
        left: 20px;
        z-index: 2147483645;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 12px 18px;
        border: 0;
        border-radius: 9999px;
        background: #0284c7;
        color: #ffffff;
        font: 600 14px/1.2 Inter, system-ui, -apple-system, sans-serif;
        box-shadow: 0 10px 25px -5px rgba(2, 132, 199, 0.45);
        cursor: pointer;
        transition: transform 0.15s ease, background-color 0.15s ease;
      }
      .pill:hover:not(:disabled) { transform: scale(1.04); background: #0369a1; }
      .pill:disabled { opacity: 0.75; cursor: wait; }
      .pill:focus-visible { outline: 3px solid rgba(14, 165, 233, 0.45); outline-offset: 2px; }
    `;

    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'pill';
    button.textContent = '📋 Dupliquer sur Vinted';

    button.addEventListener('click', async () => {
      if (isDuplicateRunning) return;
      isDuplicateRunning = true;
      button.disabled = true;
      button.textContent = '⏳ Extraction en cours...';

      try {
        const listing = extractVintedListing(doc);
        if (!listing) {
          button.textContent = '⚠️ Annonce non détectée';
          return;
        }

        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          const response: unknown = await chrome.runtime.sendMessage({
            type: 'DUPLICATE_VINTED_LISTING',
            listing,
          });
          if (
            response &&
            typeof response === 'object' &&
            'success' in response &&
            response.success === true
          ) {
            button.textContent = '✅ Nouvel onglet ouvert !';
          } else {
            const errMsg =
              response &&
              typeof response === 'object' &&
              'error' in response &&
              typeof response.error === 'string'
                ? response.error
                : 'Erreur lors de la duplication';
            button.textContent = `⚠️ ${errMsg}`;
          }
        } else {
          button.textContent = '⚠️ Extension indisponible';
        }
      } catch (err) {
        console.error('Saleator: Error duplicating Vinted listing', err);
        button.textContent = '⚠️ Erreur lors de la duplication';
      } finally {
        setTimeout(() => {
          isDuplicateRunning = false;
          button.disabled = false;
          button.textContent = '📋 Dupliquer sur Vinted';
        }, 3000);
      }
    });

    root.append(style, button);
    return true;
  }

  function renderFillPill(): boolean {
    const pathname = doc.location?.pathname ?? window.location.pathname;
    const effectiveListing = tabBoundListing ?? storedListing;
    const effectiveTarget = tabBoundTarget ?? targetPlatform;
    const shouldShow =
      pathname.includes('/items/new') && Boolean(effectiveListing) && effectiveTarget === 'vinted';

    if (!shouldShow || !effectiveListing) {
      fillHost?.remove();
      fillHost = null;
      fillRenderKey = '';
      return false;
    }

    const key = `${pathname}|${effectiveListing.id}|${effectiveListing.title}`;
    if (fillHost?.isConnected && fillRenderKey === key) return true;

    if (!fillHost?.isConnected) {
      const created = createShadowHost(VINTED_FILL_HOST_ID, doc);
      fillHost = created.host;
    }

    const root = fillHost.shadowRoot;
    if (!root) return false;
    fillRenderKey = key;
    root.replaceChildren();

    const style = doc.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .pill {
        position: fixed;
        bottom: 20px;
        left: 20px;
        z-index: 2147483645;
        max-width: 340px;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 12px 18px;
        border: 0;
        border-radius: 9999px;
        background: #0ea5e9;
        color: #ffffff;
        font: 600 13px/1.3 Inter, system-ui, -apple-system, sans-serif;
        box-shadow: 0 10px 25px -5px rgba(14, 165, 233, 0.5);
        cursor: pointer;
        transition: transform 0.15s ease, background-color 0.15s ease;
      }
      .pill:hover:not(:disabled) { transform: scale(1.03); background: #0284c7; }
      .pill:disabled { opacity: 0.75; cursor: wait; }
      .pill:focus-visible { outline: 3px solid rgba(14, 165, 233, 0.45); outline-offset: 2px; }
    `;

    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'pill';
    const preview = effectiveListing.title.slice(0, 22);
    const defaultLabel = `✨ Remplir avec Saleator (${preview}${effectiveListing.title.length > 22 ? '…' : ''})`;
    button.textContent = defaultLabel;

    button.addEventListener('click', async () => {
      if (isFillRunning) return;
      const latestListing = tabBoundListing ?? storedListing;
      if (!latestListing) return;
      isFillRunning = true;
      button.disabled = true;
      button.textContent = '⏳ Remplissage en cours...';

      try {
        const res = await fillVintedForm(latestListing, doc);
        button.textContent = res.success ? `✅ ${res.message}` : `⚠️ ${res.message}`;
      } catch (err) {
        button.textContent = `⚠️ ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        setTimeout(() => {
          isFillRunning = false;
          button.disabled = false;
          button.textContent = defaultLabel;
        }, 5000);
      }
    });

    root.append(style, button);
    return true;
  }

  function renderListingSafeguard(hasBottomPill: boolean): boolean {
    const pathname = doc.location?.pathname ?? window.location.pathname;
    if (!noGoSettings?.enabled || !isVintedListingEditorPath(pathname)) {
      listingHost?.remove();
      listingHost = null;
      listingRenderKey = '';
      return false;
    }

    const activeSettings = noGoSettings;
    const text = findListingText(doc);
    const compliant = hasRequiredPhrase(text, activeSettings.requiredPhrase);
    const editor = findListingEditor(doc);
    const bottomOffset = hasBottomPill ? 82 : 20;

    const href = doc.location?.href ?? window.location.href;
    const itemId = extractPlatformItemId(href, 'vinted');
    const liveDesc = getLiveDescriptionText('vinted', doc);
    const syncDisplay = itemId
      ? computeSyncDisplayForItem('vinted', itemId, catalogEntries, manualLinks, liveDesc)
      : null;
    const lbcCandidates = catalogEntries.filter((e) => e.platform === 'leboncoin');

    const key = JSON.stringify([
      itemId,
      compliant,
      activeSettings.requiredPhrase,
      Boolean(editor),
      bottomOffset,
      syncDisplay,
      lbcCandidates.length,
    ]);

    if (listingHost?.isConnected && listingRenderKey === key) return true;
    if (!listingHost?.isConnected) {
      const created = createShadowHost(NOGO_LISTING_HOST_ID, doc);
      listingHost = created.host;
    }

    const root = listingHost.shadowRoot;
    if (!root) return false;
    listingRenderKey = key;
    root.replaceChildren();

    const cardBg = compliant
      ? syncDisplay
        ? cardBackgroundForTone(syncDisplay.tone)
        : '#effaf4'
      : '#fff8e8';

    const style = doc.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .card {
        position: fixed;
        z-index: 2147483646;
        left: 20px;
        bottom: ${bottomOffset}px;
        width: 280px;
        box-sizing: border-box;
        border: 1px solid rgba(23, 33, 29, 0.12);
        border-radius: 16px;
        padding: 12px;
        background: ${cardBg};
        color: #17211d;
        box-shadow: 0 16px 40px rgba(35, 70, 53, 0.18);
        font: 13px/1.45 Inter, system-ui, -apple-system, sans-serif;
      }
      strong { display: block; margin-bottom: 3px; }
      small { display: block; color: #55635c; word-break: break-word; }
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
      button:disabled { opacity: 0.55; cursor: not-allowed; }
      button.secondary { background: #edf2ef; color: #3f5048; }
      button:focus-visible { outline: 3px solid rgba(25, 169, 116, 0.3); outline-offset: 2px; }
      ${SYNC_CARD_CSS}
    `;

    const card = doc.createElement('div');
    card.className = 'card';

    const title = doc.createElement('strong');
    title.textContent = compliant
      ? '✅ Contrôle annonce : prête'
      : '🚨 Contrôle annonce : phrase manquante';

    const detail = doc.createElement('small');
    detail.textContent = compliant
      ? 'La phrase requise est présente.'
      : `Attendue : ${activeSettings.requiredPhrase}`;

    card.append(title, detail);

    if (!compliant) {
      const insertBtn = doc.createElement('button');
      insertBtn.type = 'button';
      insertBtn.textContent = 'Insérer la phrase';
      insertBtn.disabled = !editor;
      insertBtn.addEventListener('click', () => {
        const currentEditor = findListingEditor(doc);
        if (currentEditor) {
          insertPhraseIntoEditor(currentEditor, activeSettings.requiredPhrase);
        }
      });

      const copyBtn = doc.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'secondary';
      copyBtn.textContent = 'Copier la phrase';
      copyBtn.addEventListener('click', () => {
        void navigator.clipboard
          ?.writeText(activeSettings.requiredPhrase)
          .then(() => {
            detail.textContent = 'Phrase copiée dans le presse-papiers !';
          })
          .catch((err: unknown) => {
            console.error('Saleator NoGo: failed to copy phrase', err);
            detail.textContent = 'Impossible de copier la phrase. Copiez-la manuellement.';
          });
      });

      card.append(insertBtn, copyBtn);
    }

    if (syncDisplay && itemId) {
      const divider = doc.createElement('div');
      divider.className = 'sync-divider';
      const syncSection = buildSyncSectionElement(doc, syncDisplay, 'vinted', itemId, {
        competitorCandidates: lbcCandidates,
        onConfirmSuggestion: syncDisplay.suggestionPair
          ? () => {
              const pair = syncDisplay.suggestionPair;
              if (!pair) return;
              void saveManualLink(pair.vintedId, pair.leboncoinId).then(() => refresh());
            }
          : undefined,
        onInsertRef: (leboncoinId: string) => {
          const descEditor = findDescriptionEditorForPlatform('vinted', doc);
          if (!descEditor) return;
          insertCompetitorRefIntoEditor(descEditor, 'leboncoin', leboncoinId);
          void saveManualLink(itemId, leboncoinId).then(() => refresh());
        },
      });
      card.append(divider, syncSection);
    }

    root.append(style, card);
    return true;
  }

  function renderStandaloneSyncCard(hasBottomPill: boolean, hasListingCard: boolean): void {
    const href = doc.location?.href ?? window.location.href;
    const itemId = extractPlatformItemId(href, 'vinted');
    const isCached = Boolean(
      itemId &&
      catalogEntries.some(
        (entry) => entry.platform === 'vinted' && entry.platformItemId === itemId,
      ),
    );
    const canShowSync =
      Boolean(itemId) &&
      !hasListingCard &&
      (isOwnVintedListingPage(doc) || (isCached && !hasVintedBuyButton(doc)));

    if (!itemId || !canShowSync) {
      syncHost?.remove();
      syncHost = null;
      syncRenderKey = '';
      return;
    }

    const liveDesc = getLiveDescriptionText('vinted', doc);
    const display = computeSyncDisplayForItem(
      'vinted',
      itemId,
      catalogEntries,
      manualLinks,
      liveDesc,
    );
    const lbcCandidates = catalogEntries.filter((e) => e.platform === 'leboncoin');
    const bottomOffset = hasBottomPill ? 78 : 20;
    const key = JSON.stringify([itemId, bottomOffset, display, lbcCandidates.length]);

    if (syncHost?.isConnected && syncRenderKey === key) return;
    if (!syncHost?.isConnected) {
      const created = createShadowHost(VINTED_SYNC_HOST_ID, doc);
      syncHost = created.host;
    }

    const root = syncHost.shadowRoot;
    if (!root) return;
    syncRenderKey = key;
    root.replaceChildren();

    const style = doc.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .card {
        position: fixed;
        z-index: 2147483645;
        left: 20px;
        bottom: ${bottomOffset}px;
        width: 280px;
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
      button:focus-visible { outline: 3px solid rgba(25, 169, 116, 0.3); outline-offset: 2px; }
      ${SYNC_CARD_CSS}
    `;

    const card = doc.createElement('div');
    card.className = 'card';
    const syncSection = buildSyncSectionElement(doc, display, 'vinted', itemId, {
      competitorCandidates: lbcCandidates,
      onConfirmSuggestion: display.suggestionPair
        ? () => {
            const pair = display.suggestionPair;
            if (!pair) return;
            void saveManualLink(pair.vintedId, pair.leboncoinId).then(() => refresh());
          }
        : undefined,
      onInsertRef: (leboncoinId: string) => {
        const descEditor = findDescriptionEditorForPlatform('vinted', doc);
        if (!descEditor) return;
        insertCompetitorRefIntoEditor(descEditor, 'leboncoin', leboncoinId);
        void saveManualLink(itemId, leboncoinId).then(() => refresh());
      },
    });
    card.append(syncSection);
    root.append(style, card);
  }

  function renderMessagePanel(): void {
    const pathname = doc.location?.pathname ?? window.location.pathname;
    const detected =
      noGoSettings?.enabled === true && isVintedMessagePath(pathname) && detectVintedGo(doc);

    if (!detected) {
      if (messageDetected) messageDismissed = false;
      messageDetected = false;
      messageHost?.remove();
      messageHost = null;
      return;
    }

    if (!messageDetected) messageDismissed = false;
    messageDetected = true;
    if (messageDismissed) return;
    if (messageHost?.isConnected) return;

    const created = createShadowHost(NOGO_MESSAGE_HOST_ID, doc);
    messageHost = created.host;
    const root = messageHost.shadowRoot;
    if (!root) return;
    root.replaceChildren();

    const style = doc.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .panel {
        position: fixed;
        z-index: 2147483647;
        left: 20px;
        bottom: 20px;
        width: 320px;
        box-sizing: border-box;
        border: 1px solid rgba(23, 33, 29, 0.12);
        border-radius: 18px;
        overflow: hidden;
        background: #ffffff;
        color: #17211d;
        box-shadow: 0 18px 50px rgba(35, 70, 53, 0.22);
        font: 13px/1.45 Inter, system-ui, -apple-system, sans-serif;
      }
      .head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px;
        background: #fff4d6;
      }
      .title { display: flex; align-items: center; gap: 8px; }
      .badge { width: 8px; height: 8px; border-radius: 50%; background: #e59a12; }
      h2 { margin: 0; font-size: 14px; }
      .icon {
        border: 0;
        border-radius: 8px;
        width: 30px;
        height: 30px;
        color: #64716b;
        background: rgba(255, 255, 255, 0.7);
        cursor: pointer;
      }
      .body { padding: 14px; }
      p { margin: 0 0 12px; color: #5d6b64; }
      .primary {
        width: 100%;
        border: 0;
        border-radius: 11px;
        padding: 11px;
        background: #087f5b;
        color: #ffffff;
        font-weight: 700;
        cursor: pointer;
      }
      .primary:focus-visible, .icon:focus-visible {
        outline: 3px solid rgba(25, 169, 116, 0.3);
        outline-offset: 2px;
      }
      .hint { display: block; margin-top: 10px; color: #718078; font-size: 12px; }
    `;

    const panel = doc.createElement('section');
    panel.className = 'panel';

    const head = doc.createElement('div');
    head.className = 'head';

    const titleWrap = doc.createElement('div');
    titleWrap.className = 'title';
    const badge = doc.createElement('span');
    badge.className = 'badge';
    const heading = doc.createElement('h2');
    heading.textContent = 'Vinted Go détecté';
    titleWrap.append(badge, heading);

    const closeBtn = doc.createElement('button');
    closeBtn.className = 'icon';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Fermer le panneau');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      messageDismissed = true;
      messageHost?.remove();
      messageHost = null;
    });

    head.append(titleWrap, closeBtn);

    const body = doc.createElement('div');
    body.className = 'body';
    const desc = doc.createElement('p');
    desc.textContent =
      'Cette conversation utilise Vinted Go. Vérifiez la commande avant de continuer.';

    const prefillBtn = doc.createElement('button');
    prefillBtn.className = 'primary';
    prefillBtn.type = 'button';
    prefillBtn.textContent = 'Pré-remplir le message de refus';
    prefillBtn.addEventListener('click', () => {
      if (noGoSettings) {
        prefillRefusalMessage(noGoSettings, doc);
      }
    });

    const hint = doc.createElement('small');
    hint.className = 'hint';
    hint.textContent =
      "Annulez la commande manuellement dans Vinted. L'extension n'envoie et n'annule jamais automatiquement.";

    body.append(desc, prefillBtn, hint);
    panel.append(head, body);
    root.append(style, panel);
  }

  function renderListCacheOverlays(hasBottomPill: boolean, hasListingCard: boolean): void {
    const ownCards = detectOwnVintedListCards(doc);
    if (ownCards.length === 0) {
      removeListCardBadges(doc);
      listCacheHost?.remove();
      listCacheHost = null;
      listCacheRenderKey = '';
      listCacheSignature = '';
      listCacheDismissed = false;
      return;
    }

    const statuses = computeListSyncStatuses('vinted', ownCards, catalogEntries, manualLinks);
    syncListCardBadges(doc, statuses);

    const pathname = doc.location?.pathname ?? window.location.pathname;
    const nextSignature = `${pathname}|${statuses
      .filter((s) => s.kind !== 'synced')
      .map((s) => `${s.itemId}:${s.kind}`)
      .join(',')}`;
    if (nextSignature !== listCacheSignature) {
      listCacheSignature = nextSignature;
      if (statuses.some((s) => s.kind !== 'synced')) {
        listCacheDismissed = false;
      }
    }

    if (listCacheDismissed) {
      listCacheHost?.remove();
      listCacheHost = null;
      listCacheRenderKey = '';
      return;
    }

    const bottomOffset = hasListingCard ? 160 : hasBottomPill ? 78 : 20;
    const key = JSON.stringify([
      bottomOffset,
      statuses.map((s) => `${s.itemId}:${s.kind}:${s.entry.title}:${s.entry.price}`),
      isListCaching,
    ]);

    if (listCacheHost?.isConnected && listCacheRenderKey === key) return;
    if (!listCacheHost?.isConnected) {
      const created = createShadowHost(VINTED_LIST_CACHE_HOST_ID, doc);
      listCacheHost = created.host;
    }

    const root = listCacheHost.shadowRoot;
    if (!root) return;
    listCacheRenderKey = key;

    renderListSummaryShadowContent(doc, root, {
      platform: 'vinted',
      statuses,
      bottomOffset,
      isCaching: isListCaching,
      onDismiss: () => {
        listCacheDismissed = true;
        listCacheHost?.remove();
        listCacheHost = null;
        listCacheRenderKey = '';
      },
      onCacheUncached: (uncachedEntries) => {
        if (isListCaching) return;
        isListCaching = true;
        renderListCacheOverlays(hasBottomPill, hasListingCard);
        void upsertCatalogEntries(uncachedEntries)
          .catch((err: unknown) => {
            console.error('Saleator: Failed to cache uncached Vinted list items', err);
          })
          .finally(() => {
            isListCaching = false;
            void refresh();
          });
      },
    });
  }

  function updateUI(): void {
    if (isVintedListingNotFound(doc)) {
      listingHost?.remove();
      syncHost?.remove();
      duplicateHost?.remove();
      fillHost?.remove();
      listCacheHost?.remove();
      messageHost?.remove();
      removeListCardBadges(doc);
      const itemId = extractPlatformItemId(doc.location?.href ?? window.location.href, 'vinted');
      const cached = catalogEntries.some(
        (entry) => entry.platform === 'vinted' && entry.platformItemId === itemId,
      );
      const matches = (listing: NormalizedListing): boolean =>
        listing.source === 'vinted' &&
        (listing.platformItemId ?? extractPlatformItemId(listing.originalUrl, 'vinted')) === itemId;
      if (
        !itemId ||
        !(cached || history.some(matches) || (storedListing && matches(storedListing)))
      ) {
        missingHost?.remove();
        missingHost = null;
        missingRenderKey = '';
        return;
      }
      if (missingHost?.isConnected && missingRenderKey === itemId) return;
      const created = createShadowHost(VINTED_MISSING_HOST_ID, doc);
      missingHost = created.host;
      missingRenderKey = itemId;
      renderMissingListingPopup(created.root, {
        platform: 'vinted',
        itemId,
        onremoved: refresh,
      });
      return;
    }
    missingHost?.remove();
    missingHost = null;
    missingRenderKey = '';
    const hasDuplicatePill = renderDuplicatePill();
    const hasFillPill = renderFillPill();
    const hasBottomPill = hasDuplicatePill || hasFillPill;
    const hasListingCard = renderListingSafeguard(hasBottomPill);
    renderStandaloneSyncCard(hasBottomPill, hasListingCard);
    renderListCacheOverlays(hasBottomPill, hasListingCard);
    renderMessagePanel();
  }

  async function refresh(): Promise<void> {
    try {
      const [loadedNoGo, loadedListing, loadedTarget, loadedEntries, loadedLinks, loadedHistory] =
        await Promise.all([
          loadNoGoSettings(),
          getStoredListing(),
          getTargetPlatform(),
          getCatalogEntries(),
          getManualLinks(),
          getStoredHistory(),
        ]);
      noGoSettings = loadedNoGo;
      storedListing = loadedListing;
      targetPlatform = loadedTarget;
      catalogEntries = loadedEntries;
      manualLinks = loadedLinks;
      history = loadedHistory;

      if (
        tabBoundListing === null &&
        typeof chrome !== 'undefined' &&
        chrome.runtime?.sendMessage
      ) {
        try {
          const pendingRes: unknown = await chrome.runtime.sendMessage({
            type: 'GET_PENDING_TAB_LISTING',
          });
          if (
            pendingRes &&
            typeof pendingRes === 'object' &&
            'success' in pendingRes &&
            pendingRes.success === true &&
            'payload' in pendingRes &&
            pendingRes.payload &&
            typeof pendingRes.payload === 'object' &&
            'listing' in pendingRes.payload &&
            'target' in pendingRes.payload
          ) {
            tabBoundListing = (pendingRes.payload as { listing: NormalizedListing }).listing;
            tabBoundTarget = (pendingRes.payload as { target: Platform }).target;
          }
        } catch {
          // Background tab-bound lookup unavailable; fall back to global stored listing
        }
      }

      updateUI();
    } catch (err) {
      console.error('Saleator: Failed to refresh Vinted overlays state', err);
    }
  }

  const scheduleUpdate = (): void => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      updateUI();
    }, 80);
  };

  const handleStorageChange = (
    _changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName === 'local') {
      void refresh();
    }
  };

  const observer = new MutationObserver((mutations) => {
    const allSelf = mutations.every((m) => {
      if (isSaleatorNode(m.target)) return true;
      const added = Array.from(m.addedNodes);
      const removed = Array.from(m.removedNodes);
      if (added.length === 0 && removed.length === 0) return false;
      return added.every(isSaleatorNode) && removed.every(isSaleatorNode);
    });
    if (allSelf) return;
    scheduleUpdate();
  });

  observer.observe(doc.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  const controller = new AbortController();
  doc.addEventListener('input', updateUI, { signal: controller.signal });
  window.addEventListener('popstate', scheduleUpdate, { signal: controller.signal });

  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener(handleStorageChange);
  }

  void refresh();

  return {
    refresh,
    destroy: () => {
      observer.disconnect();
      controller.abort();
      if (debounceTimer) clearTimeout(debounceTimer);
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
      removeListCardBadges(doc);
      listingHost?.remove();
      syncHost?.remove();
      listCacheHost?.remove();
      messageHost?.remove();
      fillHost?.remove();
      duplicateHost?.remove();
      missingHost?.remove();
    },
  };
}
