import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CATALOG_ENTRIES_KEY, MANUAL_LINKS_KEY } from '../src/services/catalog-storage';
import {
  LBC_LIST_CACHE_HOST_ID,
  LBC_SYNC_HOST_ID,
  LBC_MISSING_HOST_ID,
  LIST_STATUS_BADGE_ATTR,
  VINTED_SYNC_HOST_ID,
  computeSyncDisplayForItem,
  mountLeboncoinSyncOverlay,
} from '../src/services/sync-overlay';
import {
  NOGO_LISTING_HOST_ID,
  VINTED_DUPLICATE_HOST_ID,
  VINTED_LIST_CACHE_HOST_ID,
  VINTED_UNCACHED_BADGE_ATTR,
  mountVintedOverlays,
} from '../src/services/vinted-overlays';
import type { CatalogEntry, ManualLink } from '../src/services/cross-ref';

describe('Sync Overlay Status Display', () => {
  const makeEntry = (
    platform: 'vinted' | 'leboncoin',
    id: string,
    overrides: Partial<CatalogEntry> = {},
  ): CatalogEntry => ({
    key: `${platform}:${id}`,
    platform,
    platformItemId: id,
    url:
      platform === 'vinted'
        ? `https://www.vinted.fr/items/${id}`
        : `https://www.leboncoin.fr/ad/autres/${id}`,
    title: 'Téléphone Alcatel F530',
    price: 20,
    status: 'active',
    photosCount: 3,
    updatedAt: '2026-12-26T12:00:00.000Z',
    ...overrides,
  });

  it('returns ✅ ready when synced with [REF], 🚨 when [REF] missing, price diff, sold conflict, or unlinked', () => {
    const vEntry = makeEntry('vinted', '100', {
      competitorRef: { platform: 'leboncoin', id: '200' },
    });
    const lEntryWithRef = makeEntry('leboncoin', '200', {
      competitorRef: { platform: 'vinted', id: '100' },
    });
    const lEntryNoRef = makeEntry('leboncoin', '200');

    const okDisplay = computeSyncDisplayForItem(
      'vinted',
      '100',
      [vEntry, lEntryWithRef],
      [],
      'Description [REF:L200]',
    );
    expect(okDisplay.ok).toBe(true);
    expect(okDisplay.title).toContain('✅');
    expect(okDisplay.refCheck.hasRefInDescription).toBe(true);

    const missingRefDisplay = computeSyncDisplayForItem(
      'leboncoin',
      '200',
      [vEntry, lEntryNoRef],
      [],
      'Description sans tag',
    );
    expect(missingRefDisplay.ok).toBe(false);
    expect(missingRefDisplay.title).toContain('🚨');
    expect(missingRefDisplay.title).toContain('réf. absente du texte');
    expect(missingRefDisplay.refCheck.expectedTag).toBe('[REF:V100]');

    const priceDiffDisplay = computeSyncDisplayForItem(
      'leboncoin',
      '200',
      [
        vEntry,
        makeEntry('leboncoin', '200', {
          price: 25,
          competitorRef: { platform: 'vinted', id: '100' },
        }),
      ],
      [],
    );
    expect(priceDiffDisplay.ok).toBe(false);
    expect(priceDiffDisplay.title).toContain('🚨');
    expect(priceDiffDisplay.title).toContain('écart de prix');

    const soldDisplay = computeSyncDisplayForItem(
      'leboncoin',
      '200',
      [
        makeEntry('vinted', '100', {
          status: 'sold',
          competitorRef: { platform: 'leboncoin', id: '200' },
        }),
        lEntryWithRef,
      ],
      [],
    );
    expect(soldDisplay.ok).toBe(false);
    expect(soldDisplay.title).toContain('🚨');
    expect(soldDisplay.title).toContain('vendue sur Vinted');

    const unlinkedDisplay = computeSyncDisplayForItem('leboncoin', '200', [lEntryNoRef], []);
    expect(unlinkedDisplay.ok).toBe(false);
    expect(unlinkedDisplay.title).toContain('🚨');
    expect(unlinkedDisplay.title).toContain('non liée');
  });

  describe('DOM Overlays on LeBonCoin & Vinted', () => {
    let cleanup: (() => void) | null = null;

    beforeEach(() => {
      document.body.innerHTML = '';
      document.getElementById(LBC_SYNC_HOST_ID)?.remove();
      document.getElementById(LBC_LIST_CACHE_HOST_ID)?.remove();
      document.getElementById(VINTED_SYNC_HOST_ID)?.remove();
      document.getElementById(VINTED_LIST_CACHE_HOST_ID)?.remove();
      document.getElementById(NOGO_LISTING_HOST_ID)?.remove();
    });

    afterEach(() => {
      cleanup?.();
      cleanup = null;
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('offers confirmed cleanup instead of synchronization on a disabled LeBonCoin listing', async () => {
      history.replaceState(null, '', '/ad/autres/123');
      const store: Record<string, unknown> = {
        [CATALOG_ENTRIES_KEY]: { 'leboncoin:123': makeEntry('leboncoin', '123') },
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
      document.body.innerHTML = '<h1>Cette annonce est désactivée</h1>';
      const controller = mountLeboncoinSyncOverlay(document);
      cleanup = controller.destroy;
      await controller.refresh();
      expect(document.getElementById(LBC_SYNC_HOST_ID)).toBeNull();
      const button = document
        .getElementById(LBC_MISSING_HOST_ID)
        ?.shadowRoot?.querySelector('button');
      expect(button).toBeTruthy();
      vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
      button?.click();
      expect(set).not.toHaveBeenCalled();
      button?.click();
      await vi.waitFor(() => expect(store[CATALOG_ENTRIES_KEY]).toEqual({}));
      document.body.innerHTML = '<h1>Annonce disponible</h1>';
      await controller.refresh();
      expect(document.getElementById(LBC_MISSING_HOST_ID)).toBeNull();
      expect(document.getElementById(LBC_SYNC_HOST_ID)).not.toBeNull();
    });

    it('detects missing [REF] on LeBonCoin /annonce/<id>/editer and inserts [REF:V...] into description on button click', async () => {
      history.replaceState(null, '', '/annonce/3335532743/editer');

      const entries: Record<string, CatalogEntry> = {
        'leboncoin:3335532743': makeEntry('leboncoin', '3335532743'),
        'vinted:999888': makeEntry('vinted', '999888', {
          competitorRef: { platform: 'leboncoin', id: '3335532743' },
        }),
      };
      let links: ManualLink[] = [];

      vi.stubGlobal('chrome', {
        storage: {
          local: {
            get: vi.fn(async (key: string) => {
              if (key === CATALOG_ENTRIES_KEY) return { [CATALOG_ENTRIES_KEY]: entries };
              if (key === MANUAL_LINKS_KEY) return { [MANUAL_LINKS_KEY]: links };
              return {};
            }),
            set: vi.fn(async (obj: Record<string, unknown>) => {
              if (MANUAL_LINKS_KEY in obj) {
                links = obj[MANUAL_LINKS_KEY] as ManualLink[];
              }
            }),
          },
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      });

      document.body.innerHTML = '<textarea name="body">Téléphone en très bon état</textarea>';

      const controller = mountLeboncoinSyncOverlay(document);
      cleanup = controller.destroy;

      await vi.waitFor(() => {
        const text = document.getElementById(LBC_SYNC_HOST_ID)?.shadowRoot?.textContent ?? '';
        expect(text).toContain('🚨 Synchro Vinted : réf. absente du texte');
      });

      const addBtn = document
        .getElementById(LBC_SYNC_HOST_ID)
        ?.shadowRoot?.querySelector<HTMLButtonElement>('button');
      expect(addBtn?.textContent).toContain('Ajouter [REF:V999888]');

      addBtn?.click();

      const editor = document.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!;
      expect(editor.value).toBe('Téléphone en très bon état\n\n[REF:V999888]');

      await vi.waitFor(() => {
        const text = document.getElementById(LBC_SYNC_HOST_ID)?.shadowRoot?.textContent ?? '';
        expect(text).toContain('✅ Synchro Vinted : prête');
      });
    });

    it('renders combined NoGo + Sync status inside Vinted edit card and standalone sync on Vinted item detail', async () => {
      history.replaceState(null, '', '/items/999888/edit');

      const entries: Record<string, CatalogEntry> = {
        'vinted:999888': makeEntry('vinted', '999888'),
      };

      vi.stubGlobal('chrome', {
        storage: {
          local: {
            get: vi.fn(async (key: string) => {
              if (key === CATALOG_ENTRIES_KEY) return { [CATALOG_ENTRIES_KEY]: entries };
              if (key === MANUAL_LINKS_KEY) return { [MANUAL_LINKS_KEY]: [] };
              return {};
            }),
          },
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      });

      document.body.innerHTML = '<textarea id="description">🚨 PAS DE VINTED GO 🚨</textarea>';

      const controller = mountVintedOverlays(document);
      cleanup = controller.destroy;

      await vi.waitFor(() => {
        const text = document.getElementById(NOGO_LISTING_HOST_ID)?.shadowRoot?.textContent ?? '';
        expect(text).toContain('✅ Contrôle annonce : prête');
        expect(text).toContain('🚨 Synchro LeBonCoin : non liée');
      });
      expect(document.getElementById(VINTED_SYNC_HOST_ID)).toBeNull();

      // Navigate to item detail page -> standalone sync card appears above duplicate pill
      history.replaceState(null, '', '/items/999888-alcatel');
      await controller.refresh();

      await vi.waitFor(() => {
        expect(document.getElementById(NOGO_LISTING_HOST_ID)).toBeNull();
        expect(document.getElementById(VINTED_DUPLICATE_HOST_ID)).not.toBeNull();
        const text = document.getElementById(VINTED_SYNC_HOST_ID)?.shadowRoot?.textContent ?? '';
        expect(text).toContain('🚨 Synchro LeBonCoin : non liée');
      });
    });

    it('detects uncached and unsynced Vinted⇄LBC items in own Vinted list, updates card badges and summary on cache', async () => {
      history.replaceState(null, '', '/member/12345');

      let entries: Record<string, CatalogEntry> = {
        'vinted:999888': makeEntry('vinted', '999888', {
          competitorRef: { platform: 'leboncoin', id: '3335532743' },
        }),
        'leboncoin:3335532743': makeEntry('leboncoin', '3335532743', {
          competitorRef: { platform: 'vinted', id: '999888' },
        }),
        'vinted:777666': makeEntry('vinted', '777666', {
          title: 'Veste jean',
          price: 25,
        }),
      };

      vi.stubGlobal('chrome', {
        storage: {
          local: {
            get: vi.fn(async (key: string) => {
              if (key === CATALOG_ENTRIES_KEY) return { [CATALOG_ENTRIES_KEY]: entries };
              if (key === MANUAL_LINKS_KEY) return { [MANUAL_LINKS_KEY]: [] };
              return {};
            }),
            set: vi.fn(async (obj: Record<string, unknown>) => {
              if (CATALOG_ENTRIES_KEY in obj) {
                entries = obj[CATALOG_ENTRIES_KEY] as Record<string, CatalogEntry>;
              }
            }),
          },
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      });

      document.body.innerHTML = `
        <div class="HmDNda_feed-grid__item-content">
          <div class="l0NZ1G_new-item-box__container" data-testid="product-item-id-999888">
            <div class="u-position-relative l0NZ1G_new-item-box__image-container">
              <a href="/items/999888" title="Téléphone Alcatel F530, 20,00 €"></a>
            </div>
            <div data-testid="product-item-id-999888--footer">
              <button type="button" data-testid="bump-button">Booster</button>
            </div>
          </div>
          <div class="l0NZ1G_new-item-box__container" data-testid="product-item-id-777666">
            <div class="u-position-relative l0NZ1G_new-item-box__image-container">
              <a href="/items/777666" title="Veste jean, 25,00 €"></a>
            </div>
            <div data-testid="product-item-id-777666--footer">
              <button type="button" data-testid="bump-button">Booster</button>
            </div>
          </div>
          <div class="l0NZ1G_new-item-box__container" data-testid="product-item-id-11330599226">
            <div class="u-position-relative l0NZ1G_new-item-box__image-container">
              <div class="l0NZ1G_new-item-box__image">
                <img alt="" src="https://images1.vinted.net/t/02_017ee_gUmXmFCSqQVhdoD7z4HETL24/310x430/6a824361.jpeg?s=9db7bd66" />
              </div>
              <a href="https://www.vinted.fr/items/11330599226" data-testid="product-item-id-11330599226--overlay-link" aria-labelledby="_r_1_">
                <span id="_r_1_" hidden="">3 DVD de cours de scratch DJ, état: Très bon état, 9,00&nbsp;€</span>
                <div title="3 DVD de cours de scratch DJ, état: Très bon état, 9,00&nbsp;€" aria-hidden="true"></div>
              </a>
            </div>
            <div class="l0NZ1G_new-item-box__summary">
              <p data-testid="product-item-id-11330599226--description-title">0 vues</p>
              <span data-testid="product-item-id-11330599226--price-text">9,00&nbsp;€</span>
              <div data-testid="product-item-id-11330599226--footer">
                <button type="button" data-testid="bump-button">Booster</button>
              </div>
            </div>
          </div>
        </div>
      `;

      const controller = mountVintedOverlays(document);
      cleanup = controller.destroy;

      await vi.waitFor(() => {
        expect(document.querySelector(`[${LIST_STATUS_BADGE_ATTR}="999888"]`)).toBeNull();

        const unsyncedBadge = document.querySelector(`[${LIST_STATUS_BADGE_ATTR}="777666"]`);
        expect(unsyncedBadge?.shadowRoot?.textContent).toContain('Non synchro LBC');

        const uncachedBadge = document.querySelector(
          `[${VINTED_UNCACHED_BADGE_ATTR}="11330599226"]`,
        );
        expect(uncachedBadge?.shadowRoot?.textContent).toContain('Pas en cache');

        const summaryText =
          document.getElementById(VINTED_LIST_CACHE_HOST_ID)?.shadowRoot?.textContent ?? '';
        expect(summaryText).toContain('1 pas en cache • 1 non synchro LBC');
        expect(summaryText).toContain('1/3 synchro Vinted ⇄ LeBonCoin.');
        expect(summaryText).toContain('3 DVD de cours de scratch DJ (#11330599226)');
      });

      const cacheBtn = document
        .getElementById(VINTED_LIST_CACHE_HOST_ID)
        ?.shadowRoot?.querySelector<HTMLButtonElement>('button.primary');
      expect(cacheBtn?.textContent).toContain('Mettre en cache (1)');
      cacheBtn?.click();

      await vi.waitFor(() => {
        expect(entries['vinted:11330599226']?.title).toBe('3 DVD de cours de scratch DJ');
        expect(entries['vinted:11330599226']?.price).toBe(9);
        const nowUnsynced = document.querySelector(`[${LIST_STATUS_BADGE_ATTR}="11330599226"]`);
        expect(nowUnsynced?.shadowRoot?.textContent).toContain('Non synchro LBC');
        const summaryText =
          document.getElementById(VINTED_LIST_CACHE_HOST_ID)?.shadowRoot?.textContent ?? '';
        expect(summaryText).toContain('2 articles non synchro LBC');
        expect(summaryText).toContain('1/3 synchro Vinted ⇄ LeBonCoin.');
      });
    });

    it('detects uncached and unsynced Vinted⇄LBC items on LeBonCoin Mes annonces list', async () => {
      history.replaceState(null, '', '/compte/part/mes-annonces');

      let entries: Record<string, CatalogEntry> = {
        'vinted:999888': makeEntry('vinted', '999888', {
          title: 'Téléphone Alcatel F530',
          price: 20,
          competitorRef: { platform: 'leboncoin', id: '3335532743' },
        }),
        'leboncoin:3335532743': makeEntry('leboncoin', '3335532743', {
          title: 'Téléphone Alcatel F530',
          price: 20,
          competitorRef: { platform: 'vinted', id: '999888' },
        }),
        'leboncoin:444111': makeEntry('leboncoin', '444111', {
          title: 'Lampe laiton',
          price: 15,
        }),
        'vinted:888222': makeEntry('vinted', '888222', {
          title: 'Velo route',
          price: 120,
          competitorRef: { platform: 'leboncoin', id: '555222' },
        }),
        'leboncoin:555222': makeEntry('leboncoin', '555222', {
          title: 'Velo route',
          price: 140,
          competitorRef: { platform: 'vinted', id: '888222' },
        }),
      };

      vi.stubGlobal('chrome', {
        storage: {
          local: {
            get: vi.fn(async (key: string) => {
              if (key === CATALOG_ENTRIES_KEY) return { [CATALOG_ENTRIES_KEY]: entries };
              if (key === MANUAL_LINKS_KEY) return { [MANUAL_LINKS_KEY]: [] };
              return {};
            }),
            set: vi.fn(async (obj: Record<string, unknown>) => {
              if (CATALOG_ENTRIES_KEY in obj) {
                entries = obj[CATALOG_ENTRIES_KEY] as Record<string, CatalogEntry>;
              }
            }),
          },
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      });

      document.body.innerHTML = `
        <main>
          <article data-qa-id="adcard_1">
            <a href="/ad/telephonie/3335532743"><h3>Téléphone Alcatel F530</h3></a>
            <span>20 €</span>
          </article>
          <article data-qa-id="adcard_2">
            <a href="/ad/decoration/444111"><h3>Lampe laiton</h3></a>
            <span>15 €</span>
          </article>
          <article data-qa-id="adcard_3">
            <a href="/ad/velos/555222"><h3>Velo route</h3></a>
            <span>140 €</span>
          </article>
          <article data-qa-id="adcard_4">
            <a href="/ad/musique/666333"><h3>3 DVD scratch</h3></a>
            <span>9 €</span>
          </article>
        </main>
      `;

      const controller = mountLeboncoinSyncOverlay(document);
      cleanup = controller.destroy;

      await vi.waitFor(() => {
        expect(document.querySelector(`[${LIST_STATUS_BADGE_ATTR}="3335532743"]`)).toBeNull();
        expect(
          document.querySelector(`[${LIST_STATUS_BADGE_ATTR}="444111"]`)?.shadowRoot?.textContent,
        ).toContain('Non synchro Vinted');
        expect(
          document.querySelector(`[${LIST_STATUS_BADGE_ATTR}="555222"]`)?.shadowRoot?.textContent,
        ).toContain('Écart prix Vinted');
        expect(
          document.querySelector(`[${LIST_STATUS_BADGE_ATTR}="666333"]`)?.shadowRoot?.textContent,
        ).toContain('Pas en cache');

        const summaryText =
          document.getElementById(LBC_LIST_CACHE_HOST_ID)?.shadowRoot?.textContent ?? '';
        expect(summaryText).toContain('1 pas en cache • 2 non synchro Vinted');
        expect(summaryText).toContain('1/4 synchro Vinted ⇄ LeBonCoin.');
      });
    });

    it('does not show uncached list overlays on public catalog pages without own-listing signals', async () => {
      history.replaceState(null, '', '/catalog');

      vi.stubGlobal('chrome', {
        storage: {
          local: {
            get: vi.fn(async () => ({})),
          },
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      });

      document.body.innerHTML = `
        <div class="l0NZ1G_new-item-box__container" data-testid="product-item-id-11330599226">
          <a href="/items/11330599226" title="Article public, 9,00 €"></a>
        </div>
      `;

      const controller = mountVintedOverlays(document);
      cleanup = controller.destroy;

      await controller.refresh();
      expect(document.querySelector(`[${VINTED_UNCACHED_BADGE_ATTR}]`)).toBeNull();
      expect(document.getElementById(VINTED_LIST_CACHE_HOST_ID)).toBeNull();
    });
  });
});
