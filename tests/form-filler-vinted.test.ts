import { afterEach, describe, expect, it, vi } from 'vitest';
import { fillVintedForm } from '../src/services/form-filler-vinted';
import type { NormalizedListing } from '../src/types/listing';

describe('Vinted Form Filler', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const sampleListing: NormalizedListing = {
    id: 'vinted-123',
    source: 'vinted',
    originalUrl: 'https://www.vinted.fr/items/123456-veste-vintage',
    title: 'Veste en jean Levi’s',
    description: 'Très peu portée, coupe droite.',
    price: 42.5,
    currency: 'EUR',
    condition: 'very_good',
    brand: "Levi's",
    size: 'M',
    color: 'Bleu',
    photos: [
      { url: 'https://images1.vinted.net/t/01/f800/1.jpg', isCover: true },
      { url: 'https://images1.vinted.net/t/02/f800/2.jpg', isCover: false },
    ],
    category: {
      sourceCategory: 'Hommes > Vêtements > Vestes',
      normalized: 'clothing_men',
      targetCategoryName: 'Vêtements',
    },
    createdAt: new Date().toISOString(),
  };

  it('fills title, description, price, photos via background DOWNLOAD_IMAGES, and native selects', async () => {
    const doc = document.implementation.createHTMLDocument('Vinted New Item');
    doc.body.innerHTML = `
      <form>
        <input name="title" />
        <textarea name="description"></textarea>
        <input name="price" />
        <div data-testid="dropzone"><input type="file" multiple /></div>
        <select name="status_id">
          <option value="">Choisir</option>
          <option value="2">Très bon état</option>
        </select>
        <select name="color_ids">
          <option value="">Choisir</option>
          <option value="blue">Bleu</option>
        </select>
      </form>
    `;

    const dummyDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
    const sendMessage = vi.fn(async () => ({
      success: true,
      images: [
        { name: 'saleator-0.jpg', dataUrl: dummyDataUrl },
        { name: 'saleator-1.jpg', dataUrl: dummyDataUrl },
      ],
    }));

    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
    });

    const result = await fillVintedForm(sampleListing, doc);

    expect(result.success).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'DOWNLOAD_IMAGES',
      urls: sampleListing.photos.map((p) => p.url),
    });

    expect(doc.querySelector<HTMLInputElement>('input[name="title"]')?.value).toBe(
      'Veste en jean Levi’s',
    );
    expect(doc.querySelector<HTMLTextAreaElement>('textarea[name="description"]')?.value).toBe(
      'Très peu portée, coupe droite.',
    );
    expect(doc.querySelector<HTMLInputElement>('input[name="price"]')?.value).toBe('42.5');
    expect(doc.querySelector<HTMLInputElement>('input[type="file"]')?.files?.length).toBe(2);
    expect(doc.querySelector<HTMLSelectElement>('select[name="status_id"]')?.value).toBe('2');
    expect(doc.querySelector<HTMLSelectElement>('select[name="color_ids"]')?.value).toBe('blue');
    expect(result.filled).toContain('2 photos');
    expect(result.manualCheck).toContain("Marque (Levi's)");
    expect(result.manualCheck).toContain('Taille (M)');
  });

  it('returns failure when no Vinted form inputs exist on the page', async () => {
    const doc = document.implementation.createHTMLDocument('Empty');
    const result = await fillVintedForm(sampleListing, doc);

    expect(result.success).toBe(false);
    expect(result.filled).toEqual([]);
  });

  it('appends [REF:L...] when cross-posting from LeBonCoin with refTag enabled', async () => {
    const doc = document.implementation.createHTMLDocument('Vinted New');
    doc.body.innerHTML = `<textarea name="description"></textarea>`;

    const lbcListing: NormalizedListing = {
      ...sampleListing,
      id: 'leboncoin-2379755091',
      source: 'leboncoin',
      originalUrl: 'https://www.leboncoin.fr/ad/electromenager/2379755091',
      platformItemId: '2379755091',
    };

    const result = await fillVintedForm(lbcListing, doc);
    expect(result.success).toBe(true);
    expect(doc.querySelector<HTMLTextAreaElement>('textarea[name="description"]')?.value).toBe(
      'Très peu portée, coupe droite.\n\n[REF:L2379755091]',
    );
  });

  it('caps uploaded Vinted photos at 20 while preserving order', async () => {
    const doc = document.implementation.createHTMLDocument('Vinted 24 Photos');
    doc.body.innerHTML = `<div data-testid="dropzone"><input type="file" multiple /></div>`;

    const photos = Array.from({ length: 24 }, (_, idx) => ({
      url: `https://images1.vinted.net/t/01_${idx}/f800/${idx}.jpg`,
      isCover: idx === 0,
    }));
    const dummyDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
    const sendMessage = vi.fn(async (msg: { type: string; urls: string[] }) => ({
      success: true,
      images: msg.urls.map((_, idx) => ({ name: `vinted-${idx}.jpg`, dataUrl: dummyDataUrl })),
    }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const result = await fillVintedForm({ ...sampleListing, photos }, doc);

    expect(result.success).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'DOWNLOAD_IMAGES',
      urls: photos.slice(0, 20).map((p) => p.url),
    });
    expect(doc.querySelector<HTMLInputElement>('input[type="file"]')?.files?.length).toBe(20);
    expect(result.filled).toContain('20 photos');
  });
});
