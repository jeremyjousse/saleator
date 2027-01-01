import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  detectOwnVintedListCards,
  extractVintedListing,
  isOwnVintedListingPage,
} from '../src/services/extractor-vinted';
import { fillVintedForm } from '../src/services/form-filler-vinted';
import {
  catalogEntryFromListing,
  upsertCatalogEntries,
  upsertCatalogEntry,
} from '../src/services/catalog-storage';
import { mountVintedOverlays } from '../src/services/vinted-overlays';
import {
  findDescriptionEditorForPlatform,
  insertCompetitorRefIntoEditor,
} from '../src/services/sync-overlay';
import { extractPlatformItemId, formatCompetitorRefTag } from '../src/services/cross-ref';

function isVintedCacheablePath(pathname: string): boolean {
  return /\/items\/\d+/.test(pathname);
}

export default defineContentScript({
  matches: [
    '*://*.vinted.fr/*',
    '*://*.vinted.com/*',
    '*://*.vinted.es/*',
    '*://*.vinted.it/*',
    '*://*.vinted.de/*',
    '*://*.vinted.be/*',
    '*://*.vinted.nl/*',
    '*://*.vinted.pt/*',
    '*://*.vinted.lt/*',
  ],
  runAt: 'document_idle',
  main() {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message.type === 'PING') {
        sendResponse({ success: true, platform: 'vinted' });
        return true;
      }

      if (message.type === 'EXTRACT_LISTING') {
        const listing = extractVintedListing(document);
        if (listing) {
          const isOwnListing = isOwnVintedListingPage(document);
          if (isOwnListing) {
            const entry = catalogEntryFromListing(listing);
            if (entry) void upsertCatalogEntry(entry);
          }
          sendResponse({ success: true, listing, isOwnListing });
        } else {
          sendResponse({
            success: false,
            error: 'Impossible de détecter une annonce Vinted sur cette page.',
          });
        }
        return true;
      }

      if (message.type === 'SCAN_CATALOG_LIST') {
        (async () => {
          try {
            if (isVintedCacheablePath(window.location.pathname)) {
              if (!isOwnVintedListingPage(document)) {
                sendResponse({
                  success: false,
                  error:
                    "Cette annonce Vinted n'est pas la vôtre (boutons « Modifier l'annonce » et « Supprimer » requis, sans bouton « Acheter »).",
                });
                return;
              }
              const listing = extractVintedListing(document);
              const entry = listing ? catalogEntryFromListing(listing) : null;
              if (entry) {
                await upsertCatalogEntry(entry);
                sendResponse({ success: true, count: 1, platform: 'vinted' });
                return;
              }
            }
            const entries = detectOwnVintedListCards(document).map(({ entry }) => entry);
            if (entries.length > 0) {
              await upsertCatalogEntries(entries);
            }
            sendResponse({ success: true, count: entries.length, platform: 'vinted' });
          } catch (err) {
            sendResponse({
              success: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        })();
        return true;
      }

      if (message.type === 'FILL_FORM') {
        (async () => {
          const result = await fillVintedForm(message.listing, document);
          sendResponse(result);
        })();
        return true;
      }

      if (message.type === 'INSERT_COMPETITOR_REF') {
        const currentItemId = extractPlatformItemId(window.location.href, 'vinted');
        if (
          (message.expectedPlatform && message.expectedPlatform !== 'vinted') ||
          (message.expectedItemId && message.expectedItemId !== currentItemId)
        ) {
          sendResponse({
            success: false,
            message:
              "L'onglet actif ne correspond plus à l'annonce sélectionnée. Ouvrez son éditeur avant d'ajouter la référence.",
          });
          return true;
        }
        const editor = findDescriptionEditorForPlatform('vinted', document);
        if (!editor) {
          sendResponse({
            success: false,
            message:
              "Ouvrez la page d'édition (/items/.../edit) pour insérer la référence dans la description.",
          });
          return true;
        }
        insertCompetitorRefIntoEditor(editor, message.competitorPlatform, message.competitorId);
        const tag = formatCompetitorRefTag(message.competitorPlatform, message.competitorId);
        sendResponse({
          success: true,
          message: `Référence ${tag} ajoutée dans la description !`,
        });
        return true;
      }
    });

    mountVintedOverlays(document);
    initVintedAutoCache();
  },
});

function initVintedAutoCache(): void {
  let cacheTimer: ReturnType<typeof setTimeout> | null = null;
  let lastUrl = window.location.href;

  const scheduleCache = (delayMs = 500) => {
    if (!isVintedCacheablePath(window.location.pathname)) return;
    if (cacheTimer) clearTimeout(cacheTimer);
    cacheTimer = setTimeout(() => {
      if (!isOwnVintedListingPage(document)) return;
      if (
        /\/items\/\d+\/edit/.test(window.location.pathname) &&
        !document
          .querySelector<HTMLInputElement>(
            'input[name="title"], input[data-testid="item-title-input"], #title',
          )
          ?.value?.trim()
      ) {
        return;
      }
      const listing = extractVintedListing(document);
      const entry = listing ? catalogEntryFromListing(listing) : null;
      if (
        entry &&
        entry.title !== 'Annonce Vinted' &&
        entry.title.toLocaleLowerCase() !== 'vinted'
      ) {
        void upsertCatalogEntry(entry);
      }
    }, delayMs);
  };

  scheduleCache(400);

  window.addEventListener('popstate', () => scheduleCache(500), { passive: true });

  const isSaleatorMutationNode = (node: Node | null): boolean =>
    node instanceof Element &&
    (node.id.startsWith('saleator-') ||
      node.hasAttribute('data-saleator-uncached-item') ||
      node.hasAttribute('data-saleator-list-badge'));

  const navObserver = new MutationObserver((mutations) => {
    const allSelf = mutations.every((m) => {
      if (isSaleatorMutationNode(m.target)) return true;
      const added = Array.from(m.addedNodes);
      const removed = Array.from(m.removedNodes);
      if (added.length === 0 && removed.length === 0) return false;
      return added.every(isSaleatorMutationNode) && removed.every(isSaleatorMutationNode);
    });
    if (allSelf) return;

    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      scheduleCache(600);
      return;
    }

    if (isVintedCacheablePath(window.location.pathname)) {
      scheduleCache(700);
    }
  });
  navObserver.observe(document.documentElement, { childList: true, subtree: true });
}
