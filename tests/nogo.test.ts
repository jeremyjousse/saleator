import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectVintedGo,
  hasRequiredPhrase,
  isVintedItemDetailPath,
  isVintedListingEditorPath,
  isVintedMessagePath,
} from '../src/services/nogo-detection';
import {
  DEFAULT_NOGO_SETTINGS,
  NOGO_STORAGE_KEY,
  loadNoGoSettings,
  saveNoGoSettings,
} from '../src/services/nogo-settings';
import {
  NOGO_LISTING_HOST_ID,
  NOGO_MESSAGE_HOST_ID,
  VINTED_DUPLICATE_HOST_ID,
  VINTED_MISSING_HOST_ID,
  mountVintedOverlays,
} from '../src/services/vinted-overlays';

describe('NoGo Detection & Paths', () => {
  it('matches required phrase across case, accents, and extra whitespace', () => {
    expect(hasRequiredPhrase('URGENT — 🚨 pas de   VINTÉD GO 🚨', '🚨 Pas de Vinted Go 🚨')).toBe(
      true,
    );
    expect(hasRequiredPhrase('PAS DE VINTED GO', '🚨 PAS DE VINTED GO 🚨')).toBe(false);
    expect(hasRequiredPhrase('Envoi rapide', '')).toBe(false);
    expect(hasRequiredPhrase('Envoi Mondial Relay uniquement', '🚨 PAS DE VINTED GO 🚨')).toBe(
      false,
    );
  });

  it('detects Vinted Go mentions only inside delivery or order UI', () => {
    const doc = document.implementation.createHTMLDocument('Inbox');
    doc.body.innerHTML = '<div>Je n’utilise pas Vinted Go</div>';
    expect(detectVintedGo(doc)).toBe(false);

    doc.body.innerHTML =
      '<div data-testid="delivery-method">Livraison Vinted Go sélectionnée</div>';
    expect(detectVintedGo(doc)).toBe(true);

    doc.body.innerHTML = '<div data-testid="delivery-method">Livraison Mondial Relay</div>';
    expect(detectVintedGo(doc)).toBe(false);
  });

  it('classifies Vinted routes accurately', () => {
    expect(isVintedItemDetailPath('/items/123456-veste-cuir')).toBe(true);
    expect(isVintedItemDetailPath('/items/new')).toBe(false);
    expect(isVintedItemDetailPath('/items/123456/edit')).toBe(false);

    expect(isVintedListingEditorPath('/items/new')).toBe(true);
    expect(isVintedListingEditorPath('/items/123456/edit')).toBe(true);
    expect(isVintedListingEditorPath('/member/dressing')).toBe(true);

    expect(isVintedMessagePath('/inbox/9988')).toBe(true);
    expect(isVintedMessagePath('/messages')).toBe(true);
    expect(isVintedMessagePath('/items/123456')).toBe(false);
  });
});

describe('NoGo Settings', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads default settings and falls back safely on invalid storage payloads', async () => {
    const get = vi.fn(async () => ({ [NOGO_STORAGE_KEY]: { enabled: 123 } }));
    vi.stubGlobal('chrome', { storage: { local: { get, set: vi.fn() } } });

    const loaded = await loadNoGoSettings();
    expect(loaded).toEqual(DEFAULT_NOGO_SETTINGS);
  });

  it('validates and persists settings with Zod', async () => {
    const set = vi.fn(async () => undefined);
    vi.stubGlobal('chrome', { storage: { local: { get: vi.fn(), set } } });

    const saved = await saveNoGoSettings({
      enabled: false,
      requiredPhrase: 'PAS DE VINTED GO SVP',
      refusalMessage: 'Merci de choisir Mondial Relay.',
    });

    expect(saved.enabled).toBe(false);
    expect(set).toHaveBeenCalledWith({ [NOGO_STORAGE_KEY]: saved });
  });
});

describe('Vinted Overlays (NoGo + Duplication)', () => {
  let cleanup: (() => void) | null = null;

  beforeEach(() => {
    document.body.innerHTML = '';
    document.getElementById(NOGO_LISTING_HOST_ID)?.remove();
    document.getElementById(NOGO_MESSAGE_HOST_ID)?.remove();
    document.getElementById(VINTED_DUPLICATE_HOST_ID)?.remove();
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('replaces normal CTAs on a missing item page and requires cleanup confirmation', async () => {
    history.replaceState(null, '', '/items/123');
    const store: Record<string, unknown> = {
      saleator_catalog_entries: {
        'vinted:123': {
          key: 'vinted:123',
          platform: 'vinted',
          platformItemId: '123',
          url: 'https://www.vinted.fr/items/123',
          title: 'Livre',
          price: 2,
          status: 'active',
          photosCount: 0,
          updatedAt: '2026-12-26T10:00:00.000Z',
        },
      },
    };
    const set = vi.fn(async (values: Record<string, unknown>) => {
      Object.assign(store, values);
    });
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: store[key] })),
          set,
        },
      },
    });
    document.body.innerHTML = '<h1>Page not found</h1>';
    const controller = mountVintedOverlays(document);
    cleanup = controller.destroy;
    await controller.refresh();
    expect(document.getElementById(VINTED_DUPLICATE_HOST_ID)).toBeNull();
    expect(document.getElementById('saleator-vinted-sync-card')).toBeNull();
    const button = document
      .getElementById(VINTED_MISSING_HOST_ID)
      ?.shadowRoot?.querySelector('button');
    expect(button).toBeTruthy();
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    button?.click();
    expect(set).not.toHaveBeenCalled();
    button?.click();
    await vi.waitFor(() => expect(store.saleator_catalog_entries).toEqual({}));
    document.body.innerHTML = '<h1>Livre</h1>';
    await controller.refresh();
    expect(document.getElementById(VINTED_MISSING_HOST_ID)).toBeNull();
    expect(document.getElementById(VINTED_DUPLICATE_HOST_ID)).not.toBeNull();
  });

  it('shows French safeguard card on /items/edit and inserts phrase on confirmation', async () => {
    history.replaceState(null, '', '/items/123/edit');
    let enabled = true;
    const listeners: Array<(changes: Record<string, unknown>, area: string) => void> = [];

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => {
            if (key === NOGO_STORAGE_KEY) {
              return { [NOGO_STORAGE_KEY]: { enabled, requiredPhrase: 'PAS DE VINTED GO' } };
            }
            return {};
          }),
        },
        onChanged: {
          addListener: (fn: (changes: Record<string, unknown>, area: string) => void) => {
            listeners.push(fn);
          },
          removeListener: vi.fn(),
        },
      },
    });

    document.body.innerHTML =
      '<input name="title" value="Vinyle"><textarea id="description">Album neuf</textarea>';

    const controller = mountVintedOverlays(document);
    cleanup = controller.destroy;

    await vi.waitFor(() => {
      const text = document.getElementById(NOGO_LISTING_HOST_ID)?.shadowRoot?.textContent ?? '';
      expect(text).toContain('phrase manquante');
    });

    const insertBtn = document
      .getElementById(NOGO_LISTING_HOST_ID)
      ?.shadowRoot?.querySelector('button');
    expect(insertBtn).not.toBeNull();

    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);

    insertBtn?.click();
    const editor = document.querySelector<HTMLTextAreaElement>('#description')!;
    expect(editor.value).toBe('Album neuf');

    insertBtn?.click();
    expect(editor.value).toBe('PAS DE VINTED GO\n\nAlbum neuf');

    await vi.waitFor(() => {
      const text = document.getElementById(NOGO_LISTING_HOST_ID)?.shadowRoot?.textContent ?? '';
      expect(text).toContain('Contrôle annonce : prête');
    });

    enabled = false;
    listeners[0]?.({}, 'local');
    await vi.waitFor(() => {
      expect(document.getElementById(NOGO_LISTING_HOST_ID)).toBeNull();
    });
  });

  it('shows French Vinted Go panel on /inbox and pre-fills refusal message with confirmation', async () => {
    history.replaceState(null, '', '/inbox/555');

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => {
            if (key === NOGO_STORAGE_KEY) {
              return {
                [NOGO_STORAGE_KEY]: {
                  enabled: true,
                  refusalMessage: 'Pas de Vinted Go merci.',
                },
              };
            }
            return {};
          }),
        },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });

    document.body.innerHTML = `
      <div data-testid="delivery-method">Mode de livraison : Vinted Go</div>
      <textarea name="message" placeholder="Votre message"></textarea>
    `;

    const controller = mountVintedOverlays(document);
    cleanup = controller.destroy;

    await vi.waitFor(() => {
      const text = document.getElementById(NOGO_MESSAGE_HOST_ID)?.shadowRoot?.textContent ?? '';
      expect(text).toContain('Vinted Go détecté');
    });

    const prefillBtn = document
      .getElementById(NOGO_MESSAGE_HOST_ID)
      ?.shadowRoot?.querySelector<HTMLButtonElement>('button.primary');
    prefillBtn?.click();

    const composer = document.querySelector<HTMLTextAreaElement>('textarea[name="message"]')!;
    expect(composer.value).toBe('Pas de Vinted Go merci.');
  });

  it('shows duplicate pill on Vinted item detail page', async () => {
    history.replaceState(null, '', '/items/987654-pull-laine');

    vi.stubGlobal('chrome', {
      storage: {
        local: { get: vi.fn(async () => ({})) },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });

    const controller = mountVintedOverlays(document);
    cleanup = controller.destroy;

    await vi.waitFor(() => {
      const text = document.getElementById(VINTED_DUPLICATE_HOST_ID)?.shadowRoot?.textContent ?? '';
      expect(text).toContain('Dupliquer sur Vinted');
    });
  });
});
