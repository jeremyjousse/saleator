import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  extractLeboncoinListEntries,
  extractLeboncoinListing,
} from '../src/services/extractor-leboncoin';
import {
  fillLeboncoinForm,
  detectLeboncoinStep,
  type LeboncoinWizardStep,
} from '../src/services/form-filler-leboncoin';
import {
  catalogEntryFromListing,
  upsertCatalogEntries,
  upsertCatalogEntry,
} from '../src/services/catalog-storage';
import {
  extractPlatformItemId,
  formatCompetitorRefTag,
  isRateLimitedOrBlockedDocument,
} from '../src/services/cross-ref';
import { getStoredListing, getTargetPlatform } from '../src/services/storage';
import {
  findDescriptionEditorForPlatform,
  insertCompetitorRefIntoEditor,
  mountLeboncoinSyncOverlay,
} from '../src/services/sync-overlay';

function isLeboncoinCacheablePath(pathname: string): boolean {
  return (
    pathname.includes('/ad/') ||
    pathname.includes('/vi/') ||
    /\/annonce\/\d+\/editer/.test(pathname) ||
    /\/annonce\/\d+\.html(?:\/|$)/.test(pathname)
  );
}

function isOwnLeboncoinListingPage(doc: Document): boolean {
  const pathname = doc.location?.pathname ?? window.location.pathname;
  if (/\/annonce\/\d+\/editer/.test(pathname)) return true;
  return Boolean(doc.querySelector('a[href*="/annonce/"][href*="/editer"]'));
}

export default defineContentScript({
  matches: ['*://*.leboncoin.fr/*'],
  runAt: 'document_idle',
  main() {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message.type === 'PING') {
        sendResponse({ success: true, platform: 'leboncoin' });
        return true;
      }

      if (message.type === 'EXTRACT_LISTING') {
        const listing = extractLeboncoinListing(document);
        if (listing) {
          const entry = catalogEntryFromListing(listing);
          if (entry) void upsertCatalogEntry(entry);
          sendResponse({ success: true, listing });
        } else {
          sendResponse({
            success: false,
            error: 'Impossible de détecter une annonce LeBonCoin sur cette page.',
          });
        }
        return true;
      }

      if (message.type === 'SCAN_CATALOG_LIST') {
        (async () => {
          try {
            if (isLeboncoinCacheablePath(window.location.pathname)) {
              const listing = extractLeboncoinListing(document);
              const entry = listing ? catalogEntryFromListing(listing) : null;
              if (entry) {
                await upsertCatalogEntry(entry);
                sendResponse({ success: true, count: 1, platform: 'leboncoin' });
                return;
              }
            }
            const entries = extractLeboncoinListEntries(document);
            if (entries.length > 0) {
              await upsertCatalogEntries(entries);
            }
            sendResponse({ success: true, count: entries.length, platform: 'leboncoin' });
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
          const result = await fillLeboncoinForm(message.listing, document, message.step);
          sendResponse(result);
        })();
        return true;
      }

      if (message.type === 'INSERT_COMPETITOR_REF') {
        const currentItemId = extractPlatformItemId(window.location.href, 'leboncoin');
        if (
          (message.expectedPlatform && message.expectedPlatform !== 'leboncoin') ||
          (message.expectedItemId && message.expectedItemId !== currentItemId)
        ) {
          sendResponse({
            success: false,
            message:
              "L'onglet actif ne correspond plus à l'annonce sélectionnée. Ouvrez son éditeur avant d'ajouter la référence.",
          });
          return true;
        }
        const editor = findDescriptionEditorForPlatform('leboncoin', document);
        if (!editor) {
          sendResponse({
            success: false,
            message:
              "Ouvrez la page d'édition (/annonce/.../editer) pour insérer la référence dans la description.",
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

    if (window.location.pathname.includes('/deposer-une-annonce')) {
      void initLeboncoinWizardAssistant();
    }

    initLeboncoinAutoCache();
    mountLeboncoinSyncOverlay(document);
  },
});

function initLeboncoinAutoCache(): void {
  let cacheTimer: ReturnType<typeof setTimeout> | null = null;
  let lastUrl = window.location.href;

  const scheduleCache = (delayMs = 500) => {
    if (!isLeboncoinCacheablePath(window.location.pathname)) return;
    if (cacheTimer) clearTimeout(cacheTimer);
    cacheTimer = setTimeout(() => {
      if (isRateLimitedOrBlockedDocument(document)) return;
      if (!isOwnLeboncoinListingPage(document)) return;
      if (
        /\/annonce\/\d+\/editer/.test(window.location.pathname) &&
        !(
          document.querySelector<HTMLInputElement>('input[name="subject"]')?.value?.trim() ||
          document.querySelector<HTMLInputElement>('input[name="title"]')?.value?.trim() ||
          document.querySelector<HTMLInputElement>('#subject')?.value?.trim() ||
          document.querySelector<HTMLInputElement>('[data-qa-id="subject"]')?.value?.trim()
        )
      ) {
        return;
      }
      const listing = extractLeboncoinListing(document);
      const entry = listing ? catalogEntryFromListing(listing) : null;
      if (
        entry &&
        entry.title !== 'Annonce LeBonCoin' &&
        !entry.title.toLowerCase().startsWith('leboncoin')
      ) {
        void upsertCatalogEntry(entry);
      }
    }, delayMs);
  };

  scheduleCache(500);

  window.addEventListener('popstate', () => scheduleCache(500), { passive: true });

  const isSaleatorMutationNode = (node: Node | null): boolean =>
    node instanceof Element &&
    (node.id.startsWith('saleator-') || node.hasAttribute('data-saleator-list-badge'));

  const navObserver = new MutationObserver((mutations) => {
    const isSelf = mutations.every((m) => {
      if (isSaleatorMutationNode(m.target)) return true;
      const added = Array.from(m.addedNodes);
      const removed = Array.from(m.removedNodes);
      if (added.length === 0 && removed.length === 0) return false;
      return added.every(isSaleatorMutationNode) && removed.every(isSaleatorMutationNode);
    });
    if (isSelf) return;

    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      scheduleCache(600);
      return;
    }

    if (isLeboncoinCacheablePath(window.location.pathname)) {
      scheduleCache(700);
    }
  });
  navObserver.observe(document.documentElement, { childList: true, subtree: true });
}

async function initLeboncoinWizardAssistant() {
  const listing = await getStoredListing();
  const target = await getTargetPlatform();

  if (!listing || target !== 'leboncoin') return;

  let banner = document.getElementById('saleator-lbc-assistant');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'saleator-lbc-assistant';
    banner.style.cssText = `
      position: fixed;
      bottom: 24px;
      left: 24px;
      z-index: 999999;
      background: #f97316;
      color: white;
      padding: 12px 18px;
      border-radius: 9999px;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 14px;
      font-weight: 600;
      box-shadow: 0 10px 25px -5px rgba(249, 115, 22, 0.5);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      transition: transform 0.2s, background-color 0.2s;
    `;
    banner.addEventListener('mouseenter', () => (banner!.style.transform = 'scale(1.04)'));
    banner.addEventListener('mouseleave', () => (banner!.style.transform = 'scale(1)'));
    document.body.appendChild(banner);
  }

  let cachedStep: LeboncoinWizardStep | null = null;
  let isActionRunning = false;

  const updateBannerText = () => {
    if (!banner || isActionRunning) return;
    const step = detectLeboncoinStep(document);

    // Prevent unnecessary DOM writes that trigger re-render
    if (step === cachedStep) return;
    cachedStep = step;

    if (step === 'title') {
      banner.innerHTML = `<span>✨ Remplir Titre : "${escapeHtml(listing.title.slice(0, 20))}..."</span>`;
    } else if (step === 'photos') {
      banner.innerHTML = `<span>📸 Déposer les ${listing.photos.length} photos</span>`;
    } else if (step === 'details') {
      banner.innerHTML = `<span>📝 Remplir Description & Prix (${listing.price} €)</span>`;
    } else {
      banner.innerHTML = `<span>✨ Remplir avec Saleator (${escapeHtml(listing.title.slice(0, 18))}...)</span>`;
    }
  };

  updateBannerText();

  banner.onclick = async () => {
    if (!banner || isActionRunning) return;
    isActionRunning = true;
    banner.innerText = '⏳ Injection en cours...';

    try {
      const res = await fillLeboncoinForm(listing, document);
      banner.innerText = res.success ? `✅ ${res.message}` : `⚠️ ${res.message}`;
    } catch (e) {
      banner.innerText = `⚠️ Erreur: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      setTimeout(() => {
        isActionRunning = false;
        cachedStep = null; // force fresh refresh after action
        updateBannerText();
      }, 2000);
    }
  };

  // Debounced step change watcher (prevents infinite DOM mutation loops)
  let debounceTimeout: ReturnType<typeof setTimeout> | null = null;
  const debouncedUpdate = () => {
    if (debounceTimeout) clearTimeout(debounceTimeout);
    debounceTimeout = setTimeout(() => {
      updateBannerText();
    }, 300);
  };

  // Listen to user clicks (e.g. clicking "Continuer" or tab switches)
  document.addEventListener('click', debouncedUpdate, { passive: true });

  // Listen to popstate (back/forward or Next.js shallow routing)
  window.addEventListener('popstate', debouncedUpdate, { passive: true });

  // Light, debounced mutation observer strictly ignoring self-mutations
  const observer = new MutationObserver((mutations) => {
    // If all mutations are from our banner, ignore completely
    const isSelf = mutations.every(
      (m) => m.target === banner || (banner && banner.contains(m.target as Node)),
    );
    if (isSelf) return;

    debouncedUpdate();
  });

  const mainContainer = document.querySelector('main') || document.body;
  observer.observe(mainContainer, { childList: true, subtree: true });
}

function escapeHtml(str: string): string {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
