import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  fillLeboncoinForm,
  detectLeboncoinStep,
  findTitleInput,
} from '../src/services/form-filler-leboncoin';
import type { NormalizedListing } from '../src/types/listing';

describe('Leboncoin Form Filler', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const dummyListing: NormalizedListing = {
    id: 'lbc-test',
    source: 'vinted',
    originalUrl: 'https://vinted.fr/items/123',
    title: 'Ligature clarinette Si bémol Rovner Dark 1R',
    description: 'Très bon état avec couvre bec',
    price: 30,
    currency: 'EUR',
    condition: 'very_good',
    photos: [{ url: 'https://images1.vinted.net/t/01/f800/1.jpg', isCover: true }],
    category: {
      sourceCategory: 'Instruments',
      normalized: 'other',
      targetCategoryName: 'Autres',
    },
    createdAt: new Date().toISOString(),
  };

  it('detects and fills Step 1 (Title)', async () => {
    const doc = document.implementation.createHTMLDocument('LBC Step 1');
    const input = doc.createElement('input');
    input.setAttribute('name', 'subject');
    input.setAttribute('placeholder', 'Quel est le titre de votre annonce ?');
    doc.body.appendChild(input);

    expect(detectLeboncoinStep(doc)).toBe('title');
    expect(findTitleInput(doc)).toBe(input);

    const result = await fillLeboncoinForm(dummyListing, doc);
    expect(result.success).toBe(true);
    expect(input.value).toBe('Ligature clarinette Si bémol Rovner Dark 1R');
  });

  it('detects Step 2 (Photos) when dropzone / file input exists', async () => {
    const doc = document.implementation.createHTMLDocument('LBC Step 2');
    const fileInput = doc.createElement('input');
    fileInput.type = 'file';
    doc.body.appendChild(fileInput);

    expect(detectLeboncoinStep(doc)).toBe('photos');
  });

  it('detects and fills Step 3 (Details & Price)', async () => {
    const doc = document.implementation.createHTMLDocument('LBC Step 3');
    const desc = doc.createElement('textarea');
    desc.setAttribute('name', 'body');
    doc.body.appendChild(desc);

    const price = doc.createElement('input');
    price.setAttribute('name', 'price');
    doc.body.appendChild(price);

    expect(detectLeboncoinStep(doc)).toBe('details');

    const result = await fillLeboncoinForm(dummyListing, doc);
    expect(result.success).toBe(true);
    expect(desc.value).toBe('Très bon état avec couvre bec\n\n[REF:V123]');
    expect(price.value).toBe('30');
  });

  it('caps uploaded LeBonCoin photos at 10 via shared downloader helper', async () => {
    const doc = document.implementation.createHTMLDocument('LBC Step 2');
    doc.body.innerHTML = `<div data-qa-id="dropzone"><input type="file" multiple /></div>`;

    const photos = Array.from({ length: 15 }, (_, idx) => ({
      url: `https://images1.vinted.net/t/01_${idx}/f800/${idx}.jpg`,
      isCover: idx === 0,
    }));
    const dummyDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
    const sendMessage = vi.fn(async (msg: { type: string; urls: string[] }) => ({
      success: true,
      images: msg.urls.map((_, idx) => ({ name: `lbc-${idx}.jpg`, dataUrl: dummyDataUrl })),
    }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const result = await fillLeboncoinForm({ ...dummyListing, photos }, doc, 'photos');

    expect(result.success).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'DOWNLOAD_IMAGES',
      urls: photos.slice(0, 10).map((p) => p.url),
    });
    expect(doc.querySelector<HTMLInputElement>('input[type="file"]')?.files?.length).toBe(10);
  });
});
