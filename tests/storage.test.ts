import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getSourcePlatform,
  getStoredHistory,
  getStoredListing,
  getTargetPlatform,
} from '../src/services/storage';

describe('Storage boundary validation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects invalid stored listings and history entries', async () => {
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({
            [key]:
              key === 'saleator_history' ? [{ id: 'invalid' }, null] : { id: 'invalid', title: '' },
          })),
        },
      },
    });

    await expect(getStoredListing()).resolves.toBeNull();
    await expect(getStoredHistory()).resolves.toEqual([]);
  });

  it('falls back for invalid stored platform values', async () => {
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: 'invalid-platform' })),
        },
      },
    });

    await expect(getSourcePlatform()).resolves.toBe('vinted');
    await expect(getTargetPlatform()).resolves.toBe('leboncoin');
  });
});
