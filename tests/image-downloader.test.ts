import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  PLATFORM_MAX_PHOTOS,
  createFileFromBlob,
  downloadListingPhotosAsFiles,
  populateFileInput,
} from '../src/services/image-downloader';

describe('Image Downloader Helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates File from Blob', () => {
    const blob = new Blob(['dummy content'], { type: 'image/jpeg' });
    const file = createFileFromBlob(blob, 'photo.jpg');

    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe('photo.jpg');
    expect(file.type).toBe('image/jpeg');
  });

  it('populates file input using DataTransfer', () => {
    const input = document.createElement('input');
    input.type = 'file';

    const file1 = new File(['test1'], 'img1.jpg', { type: 'image/jpeg' });
    const file2 = new File(['test2'], 'img2.jpg', { type: 'image/jpeg' });

    let changeTriggered = false;
    input.addEventListener('change', () => {
      changeTriggered = true;
    });

    const success = populateFileInput(input, [file1, file2]);
    expect(success).toBe(true);
    expect(input.files?.length).toBe(2);
    expect(changeTriggered).toBe(true);
  });

  it('enforces platform photo cap and preserves order via background DOWNLOAD_IMAGES', async () => {
    const photos = Array.from({ length: 24 }, (_, idx) => ({
      url: `https://images1.vinted.net/t/01_${idx}/f800/${idx}.jpg`,
    }));
    const dummyDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
    const sendMessage = vi.fn(async (msg: { type: string; urls: string[] }) => ({
      success: true,
      images: msg.urls.map((_, idx) => ({ name: `photo-${idx}.jpg`, dataUrl: dummyDataUrl })),
    }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const vintedFiles = await downloadListingPhotosAsFiles(photos, {
      maxPhotos: PLATFORM_MAX_PHOTOS.vinted,
      filenamePrefix: 'vinted',
    });
    expect(vintedFiles).toHaveLength(20);
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'DOWNLOAD_IMAGES',
      urls: photos.slice(0, 20).map((p) => p.url),
    });

    const lbcFiles = await downloadListingPhotosAsFiles(photos, {
      maxPhotos: PLATFORM_MAX_PHOTOS.leboncoin,
      filenamePrefix: 'leboncoin',
    });
    expect(lbcFiles).toHaveLength(10);
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'DOWNLOAD_IMAGES',
      urls: photos.slice(0, 10).map((p) => p.url),
    });
  });

  it('falls back to direct fetch when background DOWNLOAD_IMAGES fails', async () => {
    const photos = [
      { url: 'https://images1.vinted.net/t/01_a/f800/a.jpg' },
      { url: 'https://images1.vinted.net/t/01_b/f800/b.jpg' },
    ];
    const sendMessage = vi.fn(async () => {
      throw new Error('Background unavailable');
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    const fetchMock = vi.fn(async () => {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      return new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const files = await downloadListingPhotosAsFiles(photos, {
      maxPhotos: PLATFORM_MAX_PHOTOS.leboncoin,
      filenamePrefix: 'leboncoin',
    });

    expect(files).toHaveLength(2);
    expect(files[0]?.name).toBe('leboncoin-0.jpg');
    expect(files[1]?.name).toBe('leboncoin-1.jpg');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
