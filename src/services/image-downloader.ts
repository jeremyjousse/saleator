import type { ListingPhoto, Platform } from '../types/listing';

export interface DownloadedImage {
  name: string;
  blob: Blob;
  dataUrl: string;
  mimeType: string;
}

export interface DownloadListingPhotoOptions {
  maxPhotos: number;
  filenamePrefix?: string;
}

export const PLATFORM_MAX_PHOTOS: Record<Platform, number> = {
  vinted: 20,
  leboncoin: 10,
};

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 15_000;

const SUPPORTED_IMAGE_HOST_RE = /(?:^|\.)(?:vinted\.net|vinted\.fr|vinted\.com|leboncoin\.fr)$/i;

export function isSupportedImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return SUPPORTED_IMAGE_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

async function blobToDataUrl(blob: Blob, mimeType: string): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

export async function downloadImageAsBlob(
  url: string,
  filename?: string,
): Promise<DownloadedImage> {
  if (!isSupportedImageUrl(url)) {
    throw new Error(`Unsupported image host: ${url}`);
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`Failed to fetch image from ${url}: ${response.statusText}`);
  }

  const headerContentType = response.headers
    .get('content-type')
    ?.split(';')[0]
    ?.trim()
    .toLowerCase();
  if (headerContentType && !headerContentType.startsWith('image/')) {
    throw new Error(`Unexpected content-type for image: ${headerContentType}`);
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
      throw new Error(`Image exceeds maximum allowed size (${MAX_IMAGE_BYTES} bytes)`);
    }
  }

  const blob = await response.blob();
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error(`Image exceeds maximum allowed size (${MAX_IMAGE_BYTES} bytes)`);
  }

  const mimeType = blob.type || headerContentType || 'image/jpeg';
  if (!mimeType.startsWith('image/')) {
    throw new Error(`Downloaded payload is not an image: ${mimeType}`);
  }

  const name = filename || `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.jpg`;
  const dataUrl = await blobToDataUrl(blob, mimeType);

  return { name, blob, dataUrl, mimeType };
}

export function createFileFromBlob(blob: Blob, filename: string): File {
  return new File([blob], filename, { type: blob.type || 'image/jpeg' });
}

export function dataUrlToFile(dataUrl: string, filename: string): File {
  const arr = dataUrl.split(',');
  const mime = arr[0]?.match(/:(.*?);/)?.[1] || 'image/jpeg';
  const bstr = atob(arr[1] || '');
  let n = bstr.length;
  const u8arr = new Uint8Array(n);
  while (n--) {
    u8arr[n] = bstr.charCodeAt(n);
  }
  return new File([u8arr], filename, { type: mime });
}

export function populateFileInput(input: HTMLInputElement, files: File[]): boolean {
  try {
    const dataTransfer = new DataTransfer();
    for (const file of files) {
      dataTransfer.items.add(file);
    }
    input.files = dataTransfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
    input.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
    return true;
  } catch (err) {
    console.error('Saleator: Error populating file input', err);
    return false;
  }
}

export function injectFilesToDropzone(container: HTMLElement | Document, files: File[]): boolean {
  const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
  const dropzone =
    container.querySelector<HTMLElement>(
      '[data-qa-id="dropzone"], [data-testid="dropzone"], div[role="button"], div[class*="dropzone"], .dropzone',
    ) || fileInput?.closest<HTMLElement>('div, label, section');

  const dataTransfer = new DataTransfer();
  for (const f of files) {
    dataTransfer.items.add(f);
  }

  let injected = false;

  if (fileInput) {
    try {
      fileInput.files = dataTransfer.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
      fileInput.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
      injected = true;
    } catch (e) {
      console.warn('Saleator: Error setting input.files directly', e);
    }
  }

  if (dropzone) {
    try {
      dropzone.dispatchEvent(
        new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer }),
      );
      dropzone.dispatchEvent(
        new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }),
      );
      dropzone.dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }),
      );
      injected = true;
    } catch (e) {
      console.warn('Saleator: Error dispatching drop event', e);
    }
  }

  return injected;
}

export async function downloadListingPhotosAsFiles(
  photos: readonly Pick<ListingPhoto, 'url'>[],
  options: DownloadListingPhotoOptions,
): Promise<File[]> {
  const maxPhotos = Math.max(0, options.maxPhotos);
  const targetPhotos = photos.slice(0, maxPhotos);
  if (targetPhotos.length === 0) return [];

  // 1. Background service worker fetch (bypasses content-script CORS)
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      const res: unknown = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_IMAGES',
        urls: targetPhotos.map((p) => p.url),
      });
      if (
        res &&
        typeof res === 'object' &&
        'success' in res &&
        res.success === true &&
        'images' in res &&
        Array.isArray(res.images)
      ) {
        const files: File[] = [];
        for (const img of res.images.slice(0, maxPhotos)) {
          if (
            img &&
            typeof img === 'object' &&
            'dataUrl' in img &&
            'name' in img &&
            typeof img.dataUrl === 'string' &&
            typeof img.name === 'string'
          ) {
            files.push(dataUrlToFile(img.dataUrl, img.name));
          }
        }
        if (files.length > 0) return files;
      }
    } catch (err) {
      console.warn('Saleator: Background image download failed, trying direct fetch', err);
    }
  }

  // 2. Direct fetch fallback (unit tests or environments without background worker)
  const prefix = options.filenamePrefix ?? 'photo';
  const settled = await Promise.allSettled(
    targetPhotos.map(async (photo, idx) => {
      const downloaded = await downloadImageAsBlob(photo.url, `${prefix}-${idx}.jpg`);
      return createFileFromBlob(downloaded.blob, downloaded.name);
    }),
  );

  const files: File[] = [];
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      files.push(result.value);
    } else {
      console.warn('Saleator: Could not download image', result.reason);
    }
  }
  return files;
}
