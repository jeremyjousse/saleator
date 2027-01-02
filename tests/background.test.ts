import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedListing } from '../src/types/listing';
import { PENDING_RENEWAL_KEY } from '../src/services/catalog-storage';
import { STORAGE_KEYS } from '../src/services/storage';

const background = vi.hoisted(() => ({
  initialize: undefined as (() => void) | undefined,
}));

vi.mock('wxt/utils/define-background', () => ({
  defineBackground: (initialize: () => void) => {
    background.initialize = initialize;
    return { main: initialize };
  },
}));

describe('Renewal background messages', () => {
  const onMessage =
    vi.fn<
      (
        listener: (
          message: unknown,
          sender: chrome.runtime.MessageSender,
          sendResponse: (response: unknown) => void,
        ) => boolean | void,
      ) => void
    >();
  const set = vi.fn(async (_values: Record<string, unknown>) => {});
  const create = vi.fn(async (_options: chrome.tabs.CreateProperties) => ({ id: 42 }));
  const listing: NormalizedListing = {
    id: 'vinted-123',
    source: 'vinted',
    originalUrl: 'https://www.vinted.fr/items/123',
    platformItemId: '123',
    title: 'Livre',
    description: '',
    price: 5,
    currency: 'EUR',
    condition: 'good',
    category: { sourceCategory: 'Livres', normalized: 'books' },
    photos: [{ url: 'https://images.example.com/book.jpg', isCover: true }],
    createdAt: '2026-12-26T10:00:00.000Z',
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal('chrome', {
      runtime: { onMessage: { addListener: onMessage } },
      storage: { local: { set }, session: { set } },
      tabs: { create },
    });
    await import('../entrypoints/background');
    if (!background.initialize) throw new Error('Background initialization was not registered');
    background.initialize();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function sendRenewal(payload: Record<string, unknown>): Promise<unknown> {
    const listener = onMessage.mock.calls[0]?.[0];
    if (!listener) throw new Error('Background message listener was not registered');
    return new Promise((resolve) => {
      listener({ type: 'OPEN_RENEWAL_PLATFORM', ...payload }, {}, resolve);
    });
  }

  it.each([
    { target: 'unsupported' },
    { target: 'vinted', listing: { title: 'Incomplete' } },
    { target: 'leboncoin', listing },
  ])('rejects invalid payload before storage or tab creation: %j', async (payload) => {
    expect(await sendRenewal(payload)).toEqual({
      success: false,
      error: expect.any(String),
    });
    expect(set).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('opens a valid renewal form and saves its validated listing and pending renewal session', async () => {
    expect(await sendRenewal({ target: 'vinted', listing })).toEqual({
      success: true,
      tabId: 42,
    });
    expect(create).toHaveBeenCalledWith({ url: 'https://www.vinted.fr/items/new' });
    expect(set).toHaveBeenCalledWith({ [STORAGE_KEYS.CURRENT_LISTING]: listing });
    expect(set).toHaveBeenCalledWith({
      [PENDING_RENEWAL_KEY]: {
        platform: 'vinted',
        oldItemId: '123',
        startedAt: expect.any(String),
      },
    });
    expect(set).toHaveBeenCalledWith({
      saleator_pending_tab_42: { target: 'vinted', listing },
    });
  });

  it('still opens a form for a summary-only entry, clears stale selection, and records pending renewal', async () => {
    expect(await sendRenewal({ target: 'leboncoin', oldItemId: '3335528001' })).toEqual({
      success: true,
      tabId: 42,
    });
    expect(set).toHaveBeenCalledWith({ [STORAGE_KEYS.CURRENT_LISTING]: null });
    expect(set).toHaveBeenCalledWith({
      [PENDING_RENEWAL_KEY]: {
        platform: 'leboncoin',
        oldItemId: '3335528001',
        startedAt: expect.any(String),
      },
    });
    expect(create).toHaveBeenCalledWith({
      url: 'https://www.leboncoin.fr/deposer-une-annonce',
    });
  });
});
