import { defineBackground } from 'wxt/utils/define-background';
import {
  addToHistory,
  setSourcePlatform,
  setStoredListing,
  setTargetPlatform,
} from '../src/services/storage';
import { downloadImageAsBlob } from '../src/services/image-downloader';

function getVintedNewItemUrl(originalUrl?: string): string {
  if (originalUrl) {
    try {
      const parsed = new URL(originalUrl);
      if (parsed.hostname.includes('vinted.')) {
        return `${parsed.origin}/items/new`;
      }
    } catch {
      // Invalid URL, fall back to vinted.fr
    }
  }
  return 'https://www.vinted.fr/items/new';
}

export default defineBackground(() => {
  // Enable opening side panel when clicking the extension action icon
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
      console.warn('Saleator: SidePanel setPanelBehavior error', err);
    });
  }

  // Listen to background messages
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === 'OPEN_TARGET_PLATFORM') {
      const { target, listing } = message;
      (async () => {
        try {
          await setStoredListing(listing);
          await setTargetPlatform(target);

          const targetUrl =
            target === 'vinted'
              ? getVintedNewItemUrl(listing?.originalUrl)
              : 'https://www.leboncoin.fr/deposer-une-annonce';

          const tab = await chrome.tabs.create({ url: targetUrl });
          sendResponse({ success: true, tabId: tab.id });
        } catch (cause) {
          sendResponse({
            success: false,
            error:
              cause instanceof Error ? cause.message : 'Impossible d’ouvrir la plateforme cible.',
          });
        }
      })();
      return true;
    }

    if (message.type === 'DUPLICATE_VINTED_LISTING') {
      const { listing } = message;
      (async () => {
        try {
          await setStoredListing(listing);
          await addToHistory(listing);
          await setSourcePlatform('vinted');
          await setTargetPlatform('vinted');

          const tab = await chrome.tabs.create({
            url: getVintedNewItemUrl(listing?.originalUrl),
          });
          sendResponse({ success: true, tabId: tab.id });
        } catch (cause) {
          sendResponse({
            success: false,
            error: cause instanceof Error ? cause.message : 'Impossible de dupliquer l’annonce.',
          });
        }
      })();
      return true;
    }

    if (message.type === 'DOWNLOAD_IMAGES') {
      const urls = Array.isArray(message.urls) ? (message.urls as string[]) : [];
      (async () => {
        const settled = await Promise.allSettled(
          urls.map(async (url, idx) => {
            const downloaded = await downloadImageAsBlob(url, `saleator-${idx}.jpg`);
            return { name: downloaded.name, dataUrl: downloaded.dataUrl };
          }),
        );

        const images: { name: string; dataUrl: string }[] = [];
        for (const [idx, result] of settled.entries()) {
          if (result.status === 'fulfilled') {
            images.push(result.value);
          } else {
            console.warn('Saleator background: failed to download image', urls[idx], result.reason);
          }
        }
        sendResponse({ success: true, images });
      })();
      return true;
    }
  });
});
