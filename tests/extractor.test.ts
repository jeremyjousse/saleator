import { describe, it, expect } from 'vitest';
import {
  extractVintedListing,
  extractVintedListEntries,
  detectOwnVintedListCards,
  cleanAndFilterVintedPhotoUrl,
  isOwnVintedListingPage,
} from '../src/services/extractor-vinted';
import {
  extractLeboncoinListing,
  extractLeboncoinListEntries,
  detectOwnLeboncoinListCards,
  isLeboncoinListingDisabled,
} from '../src/services/extractor-leboncoin';

describe('Extractors', () => {
  it('detects the disabled LeBonCoin heading without reading translation scripts', () => {
    const doc = document.implementation.createHTMLDocument('LeBonCoin');
    Object.defineProperty(doc, 'location', {
      value: { href: 'https://www.leboncoin.fr/ad/autres/123' },
    });
    doc.body.innerHTML = '<h1>Cette annonce est désactivée</h1>';
    expect(isLeboncoinListingDisabled(doc)).toBe(true);
    expect(extractLeboncoinListing(doc)).toBeNull();
    doc.body.innerHTML =
      '<h1>Article actif</h1><script type="application/json">{"text":"Cette annonce est désactivée"}</script>';
    expect(isLeboncoinListingDisabled(doc)).toBe(false);
  });
  describe('cleanAndFilterVintedPhotoUrl', () => {
    it('keeps confirmed /f800/ item photo url', () => {
      const url =
        'https://images1.vinted.net/t/06_00e03_V6nkXmpivkT89PGKn21DTbyA/f800/1794410375.webp?s=3fb5ffe3';
      expect(cleanAndFilterVintedPhotoUrl(url)).toBe(url);
    });

    it('upgrades thumbnail /thumb/ or /f300/ url to /f800/', () => {
      const thumbUrl =
        'https://images1.vinted.net/t/06_00e03_V6nkXmpivkT89PGKn21DTbyA/thumb/1794410375.webp?s=3fb5ffe3';
      const expected =
        'https://images1.vinted.net/t/06_00e03_V6nkXmpivkT89PGKn21DTbyA/f800/1794410375.webp?s=3fb5ffe3';
      expect(cleanAndFilterVintedPhotoUrl(thumbUrl)).toBe(expected);

      const f300Url =
        'https://images1.vinted.net/t/06_00e03_V6nkXmpivkT89PGKn21DTbyA/f300/1794410375.webp?s=3fb5ffe3';
      expect(cleanAndFilterVintedPhotoUrl(f300Url)).toBe(expected);
    });

    it('discards avatar dimensions like 50x50 or 100x100 even inside /t/', () => {
      expect(
        cleanAndFilterVintedPhotoUrl(
          'https://images1.vinted.net/t/02_021e2_wrUcWBKyyopsuM8DCh8ew1f7/50x50/736463e6.jpeg?s=d5862ef',
        ),
      ).toBeNull();
      expect(
        cleanAndFilterVintedPhotoUrl(
          'https://images1.vinted.net/t/02_021e2_wrUcWBKyyopsuM8DCh8ew1f7/100x100/736463e6.jpeg?s=d5862ef',
        ),
      ).toBeNull();
    });

    it('discards avatar, logo, and user profile pictures', () => {
      expect(
        cleanAndFilterVintedPhotoUrl(
          'https://images1.vinted.net/users/12345/avatars/f50/profile.jpg',
        ),
      ).toBeNull();
      expect(cleanAndFilterVintedPhotoUrl('https://images1.vinted.net/assets/logo.svg')).toBeNull();
      expect(
        cleanAndFilterVintedPhotoUrl('https://images1.vinted.net/badges/verified.png'),
      ).toBeNull();
    });

    it('discards non-vinted domains', () => {
      expect(cleanAndFilterVintedPhotoUrl('https://external-ad.com/banner.jpg')).toBeNull();
    });
  });

  describe('extractVintedListing', () => {
    it('ignores status controls and sold recommendations on an active listing page', () => {
      const doc = document.implementation.createHTMLDocument('Active Vinted Item');
      Object.defineProperty(doc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/12345-book',
          pathname: '/items/12345-book',
          origin: 'https://www.vinted.fr',
        },
      });
      doc.body.innerHTML = `
        <h1 data-testid="item-title">Livre</h1>
        <div data-testid="item-status">
          <button>Masquer l'annonce</button>
          <button>Marquer comme vendu</button>
        </div>
        <section data-testid="similar-items">
          <span data-testid="item-status--sold">Vendu</span>
          <span data-testid="item-sold-banner">Vendu</span>
        </section>
      `;

      expect(extractVintedListing(doc)?.status).toBe('active');
    });

    it('ignores a sold banner in a recommended listing', () => {
      const doc = document.implementation.createHTMLDocument('Active Vinted Item');
      doc.body.innerHTML = `
        <h1 data-testid="item-title">Livre</h1>
        <div data-testid="product-item-id-98765">
          <span data-testid="item-sold-banner">Vendu</span>
        </div>
      `;

      expect(extractVintedListing(doc)?.status).toBe('active');
    });

    it.each([
      ['Vendu', 'sold'],
      ['Masqué', 'paused'],
      ['Réservé', 'reserved'],
    ])('still detects an actual listing status: %s', (text, status) => {
      const doc = document.implementation.createHTMLDocument('Vinted Item');
      doc.body.innerHTML = `
        <h1 data-testid="item-title">Livre</h1>
        <span data-testid="item-status-badge">${text}</span>
      `;

      expect(extractVintedListing(doc)?.status).toBe(status);
    });

    it('extracts all 5 gallery photos when JSON-LD only contains 1 cover photo', () => {
      const doc = document.implementation.createHTMLDocument('Vinted Item Multi Photos');

      // JSON-LD with only 1 single cover photo (standard Vinted behavior)
      const script = doc.createElement('script');
      script.type = 'application/ld+json';
      script.textContent = JSON.stringify({
        '@type': 'Product',
        name: 'Ligature clarinette Si bémol Rovner Dark 1R',
        description: 'Ligature clarinette en très bon état avec couvre-bec',
        image: 'https://images1.vinted.net/t/01_abc/f800/photo1.webp',
        offers: {
          price: '25.00',
          priceCurrency: 'EUR',
        },
      });
      doc.head.appendChild(script);

      // DOM Gallery holding all 5 photos
      const gallery = doc.createElement('div');
      gallery.setAttribute('data-testid', 'item-photos');
      gallery.innerHTML = `
        <div data-testid="item-photo-0">
          <a href="https://images1.vinted.net/t/01_abc/f800/photo1.webp"><img src=".../thumb1.webp"></a>
        </div>
        <div data-testid="item-photo-1">
          <a href="https://images1.vinted.net/t/02_def/f800/photo2.webp"><img src=".../thumb2.webp"></a>
        </div>
        <div data-testid="item-photo-2">
          <a href="https://images1.vinted.net/t/03_ghi/f800/photo3.webp"><img src=".../thumb3.webp"></a>
        </div>
        <div data-testid="item-photo-3">
          <a href="https://images1.vinted.net/t/04_jkl/f800/photo4.webp"><img src=".../thumb4.webp"></a>
        </div>
        <div data-testid="item-photo-4">
          <a href="https://images1.vinted.net/t/05_mno/f800/photo5.webp"><img src=".../thumb5.webp"></a>
        </div>
      `;
      doc.body.appendChild(gallery);

      const listing = extractVintedListing(doc);
      expect(listing).not.toBeNull();
      expect(listing?.title).toBe('Ligature clarinette Si bémol Rovner Dark 1R');
      expect(listing?.price).toBe(25);
      expect(listing?.photos.length).toBe(5);
      expect(listing?.photos[0]?.url).toBe('https://images1.vinted.net/t/01_abc/f800/photo1.webp');
      expect(listing?.photos[4]?.url).toBe('https://images1.vinted.net/t/05_mno/f800/photo5.webp');
    });

    it('ignores user-menu-button header avatar and similar items in DOM extraction', () => {
      const doc = document.implementation.createHTMLDocument('Vinted Item');

      // User menu button with header avatar (matching user screenshot)
      const userMenu = doc.createElement('button');
      userMenu.id = 'user-menu-button';
      userMenu.setAttribute('data-testid', 'user-menu-button');
      userMenu.innerHTML = `
        <div class="u-flexbox u-align-items-center">
          <figure class="_8npoGG_header-avatar">
            <div class="web_ui__Image__image web_ui__Image__circle">
              <img src="https://images1.vinted.net/t/02_021e2_wrUcWBKyyopsuM8DCh8ew1f7/50x50/736463e6.jpeg?s=d5862ef" alt="anne1435" class="web_ui__Image__content">
            </div>
          </figure>
        </div>
      `;
      doc.body.appendChild(userMenu);

      // Main item view & title
      const h1 = doc.createElement('h1');
      h1.setAttribute('data-testid', 'item-title');
      h1.textContent = 'Pull en cachemire';
      doc.body.appendChild(h1);

      const price = doc.createElement('div');
      price.setAttribute('data-testid', 'item-price');
      price.textContent = '35,00 €';
      doc.body.appendChild(price);

      // Main item gallery
      const gallery = doc.createElement('div');
      gallery.setAttribute('data-testid', 'item-photos');
      gallery.innerHTML = `
        <div data-testid="item-photo">
          <a href="https://images1.vinted.net/t/03_ghi/f800/pull.webp?s=abcdef">
            <img src="https://images1.vinted.net/t/03_ghi/thumb/pull.webp?s=abcdef">
          </a>
        </div>
      `;
      doc.body.appendChild(gallery);

      // Other clients items below (similar items)
      const similar = doc.createElement('div');
      similar.setAttribute('data-testid', 'similar-items');
      similar.innerHTML = `
        <div data-testid="item-photo">
          <a href="https://images1.vinted.net/t/04_jkl/f800/other_client_item.webp"></a>
        </div>
      `;
      doc.body.appendChild(similar);

      const listing = extractVintedListing(doc);
      expect(listing).not.toBeNull();
      expect(listing?.title).toBe('Pull en cachemire');
      expect(listing?.price).toBe(35);
      // Strictly 1 photo: the main item's photo
      expect(listing?.photos.length).toBe(1);
      expect(listing?.photos[0]?.url).toBe(
        'https://images1.vinted.net/t/03_ghi/f800/pull.webp?s=abcdef',
      );
    });

    it('extracts brand, size, color and condition from Vinted attributes', () => {
      const doc = document.implementation.createHTMLDocument('Vinted Item Attributes');

      const h1 = doc.createElement('h1');
      h1.setAttribute('data-testid', 'item-title');
      h1.textContent = 'Veste en jean';
      doc.body.appendChild(h1);

      const attrs = doc.createElement('div');
      attrs.setAttribute('data-testid', 'item-attributes');
      attrs.innerHTML = `
        <div class="details-list__item">
          <div class="details-list__item-title">Marque</div>
          <div class="details-list__item-value">Levi's</div>
        </div>
        <div class="details-list__item">
          <div class="details-list__item-title">Taille</div>
          <div class="details-list__item-value">M</div>
        </div>
        <div class="details-list__item">
          <div class="details-list__item-title">Couleur</div>
          <div class="details-list__item-value">Bleu</div>
        </div>
        <div class="details-list__item">
          <div class="details-list__item-title">État</div>
          <div class="details-list__item-value">Neuf sans étiquette</div>
        </div>
      `;
      doc.body.appendChild(attrs);

      const listing = extractVintedListing(doc);
      expect(listing).not.toBeNull();
      expect(listing?.brand).toBe("Levi's");
      expect(listing?.size).toBe('M');
      expect(listing?.color).toBe('Bleu');
      expect(listing?.condition).toBe('new_without_tag');
    });

    it('extracts Vinted edit page (/items/<id>/edit) with [REF:L...] and dressing list entries', () => {
      const editDoc = document.implementation.createHTMLDocument('Vinted Edit');
      Object.defineProperty(editDoc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/987654/edit',
          origin: 'https://www.vinted.fr',
        },
      });
      editDoc.body.innerHTML = `
        <input name="title" value="Veste denim" />
        <textarea name="description">Parfait état\n\n[REF:L3335528001]</textarea>
        <input name="price" value="45" />
        <div data-testid="dropzone">
          <img src="https://images1.vinted.net/t/01_abc/f800/veste.webp" />
        </div>
      `;

      const editListing = extractVintedListing(editDoc);
      expect(editListing?.platformItemId).toBe('987654');
      expect(editListing?.title).toBe('Veste denim');
      expect(editListing?.price).toBe(45);
      expect(editListing?.competitorRef).toEqual({ platform: 'leboncoin', id: '3335528001' });
      expect(editListing?.photos).toEqual([
        { url: 'https://images1.vinted.net/t/01_abc/f800/veste.webp', isCover: true },
      ]);

      const dressingDoc = document.implementation.createHTMLDocument('Vinted Dressing');
      Object.defineProperty(dressingDoc, 'location', {
        value: { href: 'https://www.vinted.fr/member/12345', origin: 'https://www.vinted.fr' },
      });
      dressingDoc.body.innerHTML = `
        <div data-testid="grid-item">
          <a href="/items/111222-pull-laine" title="Pull laine, Prix: 22,00 €">
            <img src="https://images1.vinted.net/t/02/f300/pull.webp" alt="Pull laine" />
          </a>
          <span data-testid="item-status-badge">Vendu</span>
          <span data-testid="item-price">22,00 €</span>
        </div>
      `;

      const listEntries = extractVintedListEntries(dressingDoc);
      expect(listEntries).toHaveLength(1);
      expect(listEntries[0]?.platformItemId).toBe('111222');
      expect(listEntries[0]?.status).toBe('sold');
      expect(listEntries[0]?.price).toBe(22);
    });

    it('extracts modern Vinted new-item-box cards (product-item-id-*) and detects own list cards via Booster button', () => {
      const ownListDoc = document.implementation.createHTMLDocument('Own Dressing');
      Object.defineProperty(ownListDoc, 'location', {
        value: {
          href: 'https://www.vinted.fr/member/12345',
          pathname: '/member/12345',
          origin: 'https://www.vinted.fr',
        },
      });
      ownListDoc.body.innerHTML = `
        <div data-testid="feed-grid">
          <div class="HmDNda_feed-grid__item-content">
            <div class="l0NZ1G_new-item-box__container" data-testid="product-item-id-11330599226">
              <div class="u-position-relative l0NZ1G_new-item-box__image-container">
                <div class="l0NZ1G_new-item-box__image">
                  <img alt="" src="https://images1.vinted.net/t/02_017ee_gUmXmFCSqQVhdoD7z4HETL24/310x430/6a824361.jpeg?s=9db7bd66" />
                </div>
                <a href="/items/11330599226" data-testid="product-item-id-11330599226--overlay-link" aria-labelledby="_r_1_">
                  <span id="_r_1_" hidden="">3 DVD de cours de scratch DJ, état: Très bon état, 9,00\u00a0€</span>
                  <div title="3 DVD de cours de scratch DJ, état: Très bon état, 9,00\u00a0€" aria-hidden="true"></div>
                </a>
              </div>
              <div class="l0NZ1G_new-item-box__summary">
                <p data-testid="product-item-id-11330599226--description-title">0 vues</p>
                <span data-testid="product-item-id-11330599226--price-text">9,00\u00a0€</span>
                <div data-testid="product-item-id-11330599226--footer">
                  <button type="button" data-testid="bump-button">Booster</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;

      const entries = extractVintedListEntries(ownListDoc);
      expect(entries).toHaveLength(1);
      expect(entries[0]?.platformItemId).toBe('11330599226');
      expect(entries[0]?.title).toBe('3 DVD de cours de scratch DJ');
      expect(entries[0]?.price).toBe(9);
      expect(entries[0]?.coverUrl).toBe(
        'https://images1.vinted.net/t/02_017ee_gUmXmFCSqQVhdoD7z4HETL24/f800/6a824361.jpeg?s=9db7bd66',
      );

      const ownCards = detectOwnVintedListCards(ownListDoc);
      expect(ownCards).toHaveLength(1);
      expect(ownCards[0]?.itemId).toBe('11330599226');
      expect(ownCards[0]?.overlayTarget.className).toContain(
        'l0NZ1G_new-item-box__image-container',
      );

      const publicCatalogDoc = document.implementation.createHTMLDocument('Public Catalog');
      Object.defineProperty(publicCatalogDoc, 'location', {
        value: {
          href: 'https://www.vinted.fr/catalog',
          pathname: '/catalog',
          origin: 'https://www.vinted.fr',
        },
      });
      publicCatalogDoc.body.innerHTML = `
        <div class="l0NZ1G_new-item-box__container" data-testid="product-item-id-55555">
          <a href="/items/55555" title="Article tiers, 15,00 €"></a>
          <span data-testid="product-item-id-55555--price-text">15,00 €</span>
        </div>
      `;
      expect(detectOwnVintedListCards(publicCatalogDoc)).toHaveLength(0);
    });

    it('detects ownership on Vinted detail pages via Modifier l’annonce + Supprimer and rejects Acheter or rate-limited pages', () => {
      const ownDetailDoc = document.implementation.createHTMLDocument('Own Vinted Item');
      Object.defineProperty(ownDetailDoc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/555111-veste',
          pathname: '/items/555111-veste',
          origin: 'https://www.vinted.fr',
        },
      });
      ownDetailDoc.body.innerHTML = `
        <aside>
          <a href="/items/555111/edit">Modifier l’annonce</a>
          <button type="button">Supprimer</button>
        </aside>
      `;
      expect(isOwnVintedListingPage(ownDetailDoc)).toBe(true);

      const buyerDetailDoc = document.implementation.createHTMLDocument('Other Vinted Item');
      Object.defineProperty(buyerDetailDoc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/777222-pull',
          pathname: '/items/777222-pull',
          origin: 'https://www.vinted.fr',
        },
      });
      buyerDetailDoc.body.innerHTML = `
        <aside>
          <button type="button" data-testid="item-buy-button">Acheter</button>
          <button type="button">Faire une offre</button>
        </aside>
      `;
      expect(isOwnVintedListingPage(buyerDetailDoc)).toBe(false);

      const missingDeleteDoc = document.implementation.createHTMLDocument('Incomplete Item');
      Object.defineProperty(missingDeleteDoc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/777333-pull',
          pathname: '/items/777333-pull',
          origin: 'https://www.vinted.fr',
        },
      });
      missingDeleteDoc.body.innerHTML = `<a href="/items/777333/edit">Modifier l'annonce</a>`;
      expect(isOwnVintedListingPage(missingDeleteDoc)).toBe(false);

      const rateLimitedDoc = document.implementation.createHTMLDocument('You are rate limited');
      Object.defineProperty(rateLimitedDoc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/555111/edit',
          pathname: '/items/555111/edit',
          origin: 'https://www.vinted.fr',
        },
      });
      rateLimitedDoc.body.innerHTML = `<h1>You are rate limited</h1><p>Please retry later.</p>`;
      expect(isOwnVintedListingPage(rateLimitedDoc)).toBe(false);
      expect(extractVintedListing(rateLimitedDoc)).toBeNull();
    });

    it('extracts all 12 photos in order from split Next.js flight chunks beyond 5 visible DOM thumbnails', () => {
      const doc = document.implementation.createHTMLDocument('Vinted 12 Photos');
      Object.defineProperty(doc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/10590400585-veste-vintage',
          pathname: '/items/10590400585-veste-vintage',
          origin: 'https://www.vinted.fr',
        },
      });

      const ldScript = doc.createElement('script');
      ldScript.type = 'application/ld+json';
      ldScript.textContent = JSON.stringify({
        '@type': 'Product',
        name: 'Veste vintage',
        image: 'https://images1.vinted.net/t/01_p01/f800/p01.webp?s=ld',
        offers: { price: '39.99', priceCurrency: 'EUR' },
      });
      doc.head.appendChild(ldScript);

      const photoEntries = Array.from({ length: 12 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        return {
          id: `01_p${num}`,
          is_main: idx === 0,
          url: `https://images1.vinted.net/t/01_p${num}/f800/p${num}.webp?s=flight`,
          thumbnails: [
            {
              type: 'thumb70x100',
              url: `https://images1.vinted.net/t/01_p${num}/70x100/p${num}.webp?s=thumb`,
            },
            {
              type: 'thumb310x430',
              url: `https://images1.vinted.net/t/01_p${num}/310x430/p${num}.webp?s=mid`,
            },
          ],
        };
      });

      const descriptionText = 'Description longue\navec saut de ligne';
      const flightStream =
        `2:T${Buffer.byteLength(descriptionText, 'utf8').toString(16)},${descriptionText}` +
        `1c:${JSON.stringify(photoEntries)}\n` +
        `1a:${JSON.stringify([
          '$',
          '$L1b',
          null,
          {
            plugins: [
              {
                name: 'gallery',
                data: {
                  data: {
                    item_id: '10590400585',
                    photos: '$1c',
                  },
                },
              },
            ],
            user: {
              id: 777,
              photo: { url: 'https://images1.vinted.net/t/09_avatar/f800/avatar.webp' },
            },
            similar_items: [
              {
                id: 9999999,
                photos: [{ url: 'https://images1.vinted.net/t/99_sim/f800/similar.webp' }],
              },
            ],
          },
        ])}\n`;

      const splitPoint = Math.floor(flightStream.length / 2);
      const scriptA = doc.createElement('script');
      scriptA.textContent = `self.__next_f.push([1,${JSON.stringify(flightStream.slice(0, splitPoint))}])`;
      const scriptB = doc.createElement('script');
      scriptB.textContent = `(self.__next_f=self.__next_f||[]).push([1,${JSON.stringify(flightStream.slice(splitPoint))}])`;
      doc.body.append(scriptA, scriptB);

      // Visible DOM collage only shows the first 5 photos (+7 badge on 5th)
      const gallery = doc.createElement('div');
      gallery.setAttribute('data-testid', 'item-photos');
      gallery.innerHTML = Array.from({ length: 5 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        return `<div data-testid="item-photo-${idx + 1}"><img data-testid="item-photo-${idx + 1}--img" src="https://images1.vinted.net/t/01_p${num}/f800/p${num}.webp?s=dom" /></div>`;
      }).join('');
      doc.body.appendChild(gallery);

      const listing = extractVintedListing(doc);
      expect(listing).not.toBeNull();
      expect(listing?.photos).toHaveLength(12);
      expect(listing?.photos[0]).toEqual({
        url: 'https://images1.vinted.net/t/01_p01/f800/p01.webp?s=ld',
        isCover: true,
      });
      expect(listing?.photos.map((p) => p.url.split('?')[0])).toEqual(
        Array.from({ length: 12 }, (_, idx) => {
          const num = String(idx + 1).padStart(2, '0');
          return `https://images1.vinted.net/t/01_p${num}/f800/p${num}.webp`;
        }),
      );
      expect(listing?.photos.slice(1).every((p) => !p.isCover)).toBe(true);
    });

    it('enforces cover-first order and Vinted 20-photo limit when payload has more than 20 photos', () => {
      const doc = document.implementation.createHTMLDocument('Vinted 24 Photos');
      Object.defineProperty(doc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/555666777-lot',
          pathname: '/items/555666777-lot',
          origin: 'https://www.vinted.fr',
        },
      });

      const photos = Array.from({ length: 24 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        return {
          url: `https://images1.vinted.net/t/02_p${num}/f800/img${num}.webp`,
          is_main: idx === 2,
        };
      });

      const flightChunk = `0:${JSON.stringify({
        value: { id: 555666777, title: 'Lot 24 photos', photos },
      })}\n`;
      const script = doc.createElement('script');
      script.textContent = `self.__next_f.push([1,${JSON.stringify(flightChunk)}])`;
      doc.body.appendChild(script);

      const listing = extractVintedListing(doc);
      expect(listing?.photos).toHaveLength(20);
      expect(listing?.photos[0]).toEqual({
        url: 'https://images1.vinted.net/t/02_p03/f800/img03.webp',
        isCover: true,
      });
      expect(listing?.photos[1]?.url).toBe('https://images1.vinted.net/t/02_p01/f800/img01.webp');
      expect(listing?.photos[2]?.url).toBe('https://images1.vinted.net/t/02_p02/f800/img02.webp');
      expect(listing?.photos[3]?.url).toBe('https://images1.vinted.net/t/02_p04/f800/img04.webp');
      expect(listing?.photos[19]?.url).toBe('https://images1.vinted.net/t/02_p20/f800/img20.webp');
    });

    it('ignores stale Next.js flight payload for another item ID and reads open modal DOM gallery', () => {
      const doc = document.implementation.createHTMLDocument('Vinted SPA Navigation');
      Object.defineProperty(doc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/222222-nouveau',
          pathname: '/items/222222-nouveau',
          origin: 'https://www.vinted.fr',
        },
      });

      const staleChunk = `0:${JSON.stringify({
        plugins: [
          {
            data: {
              data: {
                item_id: '111111',
                photos: [
                  { url: 'https://images1.vinted.net/t/99_stale/f800/stale1.webp', is_main: true },
                ],
              },
            },
          },
        ],
      })}\n`;
      const script = doc.createElement('script');
      script.textContent = `self.__next_f.push([1,${JSON.stringify(staleChunk)}])`;
      doc.body.appendChild(script);

      doc.body.innerHTML += `
        <h1 data-testid="item-title">Nouveau sac</h1>
        <div data-testid="item-photos">
          ${Array.from(
            { length: 5 },
            (_, idx) =>
              `<div data-testid="item-photo-${idx + 1}"><img src="https://images1.vinted.net/t/03_p0${idx + 1}/f800/p0${idx + 1}.webp" /></div>`,
          ).join('')}
        </div>
        <div role="dialog">
          <div data-testid="gallery-carousel">
            ${Array.from(
              { length: 8 },
              (_, idx) =>
                `<img src="https://images1.vinted.net/t/03_p0${idx + 1}/f800/p0${idx + 1}.webp" />`,
            ).join('')}
          </div>
        </div>
      `;

      const listing = extractVintedListing(doc);
      expect(listing?.photos).toHaveLength(8);
      expect(listing?.photos.map((p) => p.url)).toEqual(
        Array.from(
          { length: 8 },
          (_, idx) => `https://images1.vinted.net/t/03_p0${idx + 1}/f800/p0${idx + 1}.webp`,
        ),
      );
    });

    it('extracts >5 photos in order on /items/<id>/edit from both dropzone DOM and initialItemUploadData', () => {
      // Case 1: 10 photos in edit dropzone DOM (mix of img, 310x430 upgrade, background-image)
      const editDomDoc = document.implementation.createHTMLDocument('Vinted Edit 10 Photos');
      Object.defineProperty(editDomDoc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/444555/edit',
          pathname: '/items/444555/edit',
          origin: 'https://www.vinted.fr',
        },
      });

      const dropzoneItems = Array.from({ length: 10 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        if (idx === 9) {
          return `<div style="background-image: url('https://images1.vinted.net/t/04_e${num}/f800/e${num}.webp')"></div>`;
        }
        const size = idx % 2 === 0 ? 'f800' : '310x430';
        return `<img src="https://images1.vinted.net/t/04_e${num}/${size}/e${num}.webp" />`;
      }).join('');

      editDomDoc.body.innerHTML = `
        <input name="title" value="Manteau laine" />
        <textarea name="description">Très chaud</textarea>
        <input name="price" value="60" />
        <div data-testid="photo-uploader">${dropzoneItems}</div>
      `;

      const editDomListing = extractVintedListing(editDomDoc);
      expect(editDomListing?.photos).toHaveLength(10);
      expect(editDomListing?.photos.map((p) => p.url)).toEqual(
        Array.from({ length: 10 }, (_, idx) => {
          const num = String(idx + 1).padStart(2, '0');
          return `https://images1.vinted.net/t/04_e${num}/f800/e${num}.webp`;
        }),
      );

      // Case 2: edit page where DOM shows 5 thumbs and initialItemUploadData holds all 12
      const editScriptDoc = document.implementation.createHTMLDocument('Vinted Edit Flight');
      Object.defineProperty(editScriptDoc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/444556/edit',
          pathname: '/items/444556/edit',
          origin: 'https://www.vinted.fr',
        },
      });
      const uploadPhotos = Array.from({ length: 12 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        return {
          id: 900 + idx,
          url: `https://images1.vinted.net/t/05_u${num}/f800/u${num}.webp`,
        };
      });
      const uploadChunk = `0:${JSON.stringify({
        initialItemUploadData: {
          itemEditModel: { id: 444556, isDraft: false },
          photos: uploadPhotos,
        },
      })}\n`;
      editScriptDoc.body.innerHTML = `
        <input name="title" value="Chaussures cuir" />
        <textarea name="description">Pointure 42</textarea>
        <input name="price" value="55" />
        <div data-testid="dropzone">
          ${Array.from(
            { length: 5 },
            (_, idx) =>
              `<img src="https://images1.vinted.net/t/05_u0${idx + 1}/f800/u0${idx + 1}.webp" />`,
          ).join('')}
        </div>
      `;
      const uploadScript = editScriptDoc.createElement('script');
      uploadScript.textContent = `self.__next_f.push([1,${JSON.stringify(uploadChunk)}])`;
      editScriptDoc.body.appendChild(uploadScript);

      const editScriptListing = extractVintedListing(editScriptDoc);
      expect(editScriptListing?.photos).toHaveLength(12);
      expect(editScriptListing?.photos.map((p) => p.url)).toEqual(uploadPhotos.map((p) => p.url));
    });

    it('retains out-of-order $ref RSC object chunks and falls back to srcset when src is rejected', () => {
      const doc = document.implementation.createHTMLDocument('Vinted Out-of-order $ref');
      Object.defineProperty(doc, 'location', {
        value: {
          href: 'https://www.vinted.fr/items/888999-veste',
          pathname: '/items/888999-veste',
          origin: 'https://www.vinted.fr',
        },
      });

      const galleryPhotos = Array.from({ length: 8 }, (_, idx) => ({
        url: `https://images1.vinted.net/t/06_r0${idx + 1}/f800/r0${idx + 1}.webp`,
        is_main: idx === 0,
      }));
      // Child object chunk "2" emitted BEFORE parent chunk "0" alongside a cover-only matched chunk "1"
      const flightStream =
        `2:${JSON.stringify({ photos: galleryPhotos })}\n` +
        `1:${JSON.stringify({ id: 888999, title: 'Veste', photos: [galleryPhotos[0]] })}\n` +
        `0:${JSON.stringify({ item_id: '888999', gallery: '$2' })}\n`;

      const script = doc.createElement('script');
      script.textContent = `self.__next_f.push([1,${JSON.stringify(flightStream)}])`;
      doc.body.appendChild(script);

      const listing = extractVintedListing(doc);
      expect(listing?.photos).toHaveLength(8);
      expect(listing?.photos.map((p) => p.url)).toEqual(galleryPhotos.map((p) => p.url));

      // DOM srcset fallback when img[src] is a rejected 70x100 thumbnail
      const srcsetDoc = document.implementation.createHTMLDocument('Vinted Srcset');
      srcsetDoc.body.innerHTML = `
        <h1 data-testid="item-title">Pull</h1>
        <div data-testid="item-photos">
          <img
            src="https://images1.vinted.net/t/07_s01/70x100/s01.webp"
            srcset="https://images1.vinted.net/t/07_s01/70x100/s01.webp 70w, https://images1.vinted.net/t/07_s01/f800/s01.webp 800w"
          />
        </div>
      `;
      const srcsetListing = extractVintedListing(srcsetDoc);
      expect(srcsetListing?.photos).toEqual([
        { url: 'https://images1.vinted.net/t/07_s01/f800/s01.webp', isCover: true },
      ]);
    });
  });

  describe('extractLeboncoinListing', () => {
    it('extracts listing from __NEXT_DATA__ json', () => {
      const doc = document.implementation.createHTMLDocument('LBC Item');
      const script = doc.createElement('script');
      script.id = '__NEXT_DATA__';
      script.type = 'application/json';
      script.textContent = JSON.stringify({
        props: {
          pageProps: {
            ad: {
              list_id: 12345678,
              subject: 'Table basse vintage scandinave',
              body: 'Superbe table basse en teck des années 60',
              price: [80],
              category_name: 'Ameublement',
              images: {
                urls: ['https://img.leboncoin.fr/ad-image/table.jpg'],
              },
              location: {
                city: 'Lyon',
                zipcode: '69002',
              },
              attributes: [{ key: 'item_condition', value_label: 'Bon état' }],
            },
          },
        },
      });
      doc.head.appendChild(script);

      const listing = extractLeboncoinListing(doc);
      expect(listing).not.toBeNull();
      expect(listing?.title).toBe('Table basse vintage scandinave');
      expect(listing?.price).toBe(80);
      expect(listing?.condition).toBe('good');
      expect(listing?.location).toBe('Lyon');
      expect(listing?.category.normalized).toBe('home');
      expect(listing?.source).toBe('leboncoin');
    });

    it('extracts strictly the 5 carousel photos in DOM fallback and ignores similar ads and avatars', () => {
      const doc = document.implementation.createHTMLDocument('LBC SPA Navigation');

      // Stale __NEXT_DATA__ from a previous ad (different list_id)
      const staleNextData = doc.createElement('script');
      staleNextData.id = '__NEXT_DATA__';
      staleNextData.type = 'application/json';
      staleNextData.textContent = JSON.stringify({
        props: {
          pageProps: {
            ad: {
              list_id: 99999999,
              subject: 'Ancienne annonce',
              body: 'Ancienne description',
              price: [10],
              images: { urls: ['https://img.leboncoin.fr/ad-image/old.jpg'] },
            },
          },
        },
      });
      doc.head.appendChild(staleNextData);

      // Simulate current URL with different ad ID via base/location-like href or fallback without stale match
      Object.defineProperty(doc, 'location', {
        value: { href: 'https://www.leboncoin.fr/ad/electromenager/2379755091' },
      });

      const similarImgs = Array.from({ length: 25 }, (_, idx) => {
        return `<div data-qa-id="adcard"><img src="https://img.leboncoin.fr/api/v1/lbcpb1/images/sim/sim-${idx}.jpg?rule=ad-thumb"></div>`;
      }).join('');

      doc.body.innerHTML = `
        <main id="mainContent">
          <article id="grid">
            <article class="pxHLVq_main">
              <div data-qa-id="classified-carousel">
                <img src="https://img.leboncoin.fr/api/v1/lbcpb1/images/3f/77/d5/photo1.jpg?rule=ad-large" />
                <img src="https://img.leboncoin.fr/api/v1/lbcpb1/images/2d/98/86/photo2.jpg?rule=ad-large" />
                <img src="https://img.leboncoin.fr/api/v1/lbcpb1/images/e4/80/ca/photo3.jpg?rule=ad-large" />
                <img src="https://img.leboncoin.fr/api/v1/lbcpb1/images/d2/b6/a2/photo4.jpg?rule=ad-large" />
                <img src="https://img.leboncoin.fr/api/v1/lbcpb1/images/c5/ee/1e/photo5.jpg?rule=ad-large" />
              </div>
              <h1 data-qa-id="adview_title">Bloque moteur sorbetière Magimix 505161</h1>
              <div data-qa-id="adview_price"><p>35 €</p></div>
              <div data-qa-id="adview_description_container"><p>Je vends le bloque moteur.</p></div>
              <div data-qa-id="criteria_item_condition"><p>État</p><p>Très bon état</p></div>
              <div data-qa-id="criteria_item_home_appliance_brand"><p>Marque</p><p>Magimix</p></div>
            </article>
            <section class="pxHLVq_references">
              <div data-qa-id="adview_profile_part">
                <img src="https://img.leboncoin.fr/api/v1/tenants/abc/images/profile/pictures/avatar.jpg?rule=pp-small" />
              </div>
              ${similarImgs}
            </section>
          </article>
        </main>
      `;

      const listing = extractLeboncoinListing(doc);
      expect(listing).not.toBeNull();
      expect(listing?.title).toBe('Bloque moteur sorbetière Magimix 505161');
      expect(listing?.price).toBe(35);
      expect(listing?.brand).toBe('Magimix');
      expect(listing?.condition).toBe('very_good');
      expect(listing?.photos.length).toBe(5);
      expect(listing?.photos[0]?.url).toContain('photo1.jpg');
      expect(listing?.photos[4]?.url).toContain('photo5.jpg');
    });

    it('extracts LeBonCoin edit page (/annonce/<id>/editer) with [REF:V...] and ignores __NEXT_DATA__ i18n sold strings', () => {
      const editDoc = document.implementation.createHTMLDocument('LBC Edit');
      Object.defineProperty(editDoc, 'location', {
        value: {
          href: 'https://www.leboncoin.fr/annonce/3335532743/editer',
          origin: 'https://www.leboncoin.fr',
        },
      });
      editDoc.body.innerHTML = `
        <main id="mainContent">
          <input name="subject" value="Téléphone fix sans fil Alcatel F530" />
          <textarea name="body">Comme neuf\n\n[REF:V987654]</textarea>
          <input inputmode="numeric" aria-label="Votre prix de vente" value="18 €" />
        </main>
        <script id="__NEXT_DATA__" type="application/json">
          {"props":{"pageProps":{"messages":{"classified-ad":{"common":{"error-not-found":{"alt":"Cette annonce est désactivée"},"error-not-found-causes-ad-already-sold":{"text":"Le bien a déjà été vendu"}}}}}}}
        </script>
      `;

      const editListing = extractLeboncoinListing(editDoc);
      expect(editListing?.platformItemId).toBe('3335532743');
      expect(editListing?.title).toBe('Téléphone fix sans fil Alcatel F530');
      expect(editListing?.price).toBe(18);
      expect(editListing?.status).toBe('active');
      expect(editListing?.competitorRef).toEqual({ platform: 'vinted', id: '987654' });

      const listDoc = document.implementation.createHTMLDocument('LBC Mes annonces');
      Object.defineProperty(listDoc, 'location', {
        value: {
          href: 'https://www.leboncoin.fr/compte/part/mes-annonces',
          pathname: '/compte/part/mes-annonces',
          origin: 'https://www.leboncoin.fr',
        },
      });
      listDoc.body.innerHTML = `
        <article>
          <a href="/ad/electromenager/2379755091">
            <h3>Bloque moteur sorbetière</h3>
          </a>
          <span data-qa-id="adcard_price">35 €</span>
          <span data-qa-id="adcard_status">En pause</span>
        </article>
      `;

      const listEntries = extractLeboncoinListEntries(listDoc);
      expect(listEntries).toHaveLength(1);
      expect(listEntries[0]?.platformItemId).toBe('2379755091');
      expect(listEntries[0]?.status).toBe('paused');
      expect(listEntries[0]?.price).toBe(35);

      const ownLbcCards = detectOwnLeboncoinListCards(listDoc);
      expect(ownLbcCards).toHaveLength(1);
      expect(ownLbcCards[0]?.itemId).toBe('2379755091');

      const searchDoc = document.implementation.createHTMLDocument('LBC Recherche');
      Object.defineProperty(searchDoc, 'location', {
        value: {
          href: 'https://www.leboncoin.fr/recherche?text=sorbetiere',
          pathname: '/recherche',
          origin: 'https://www.leboncoin.fr',
        },
      });
      searchDoc.body.innerHTML = listDoc.body.innerHTML;
      expect(detectOwnLeboncoinListCards(searchDoc)).toHaveLength(0);
    });

    it('returns null when LeBonCoin page is rate-limited or blocked', () => {
      const blockedDoc = document.implementation.createHTMLDocument('You are rate limited');
      Object.defineProperty(blockedDoc, 'location', {
        value: {
          href: 'https://www.leboncoin.fr/annonce/3335532743/editer',
          pathname: '/annonce/3335532743/editer',
          origin: 'https://www.leboncoin.fr',
        },
      });
      blockedDoc.body.innerHTML = '<main><h1>You are rate limited</h1></main>';
      expect(extractLeboncoinListing(blockedDoc)).toBeNull();
    });
  });
});
