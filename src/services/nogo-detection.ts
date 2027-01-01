function normalizeForMatch(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/\p{Mark}/gu, '')
    .toLocaleLowerCase()
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

export function hasRequiredPhrase(text: string, phrase: string): boolean {
  const normalizedPhrase = normalizeForMatch(phrase);
  return normalizedPhrase.length > 0 && normalizeForMatch(text).includes(normalizedPhrase);
}

export function findListingEditor(doc: Document = document): HTMLTextAreaElement | null {
  return doc.querySelector<HTMLTextAreaElement>(
    'textarea[name*="description" i], textarea[id*="description" i], textarea[data-testid="item-description-input"], textarea',
  );
}

export function findListingText(doc: Document = document): string {
  const title = doc.querySelector<HTMLInputElement>(
    'input[name*="title" i], input[id*="title" i], input[data-testid="item-title-input"]',
  );
  const description = findListingEditor(doc);
  return [title?.value ?? '', description?.value ?? ''].join('\n');
}

export function detectVintedGo(root: Document | Element | DocumentFragment = document): boolean {
  const target = 'body' in root ? (root.body ?? root) : root;
  const rawText = target.textContent ?? '';
  return /\bvinted\s*go\b/.test(rawText.toLocaleLowerCase());
}

export function isVintedListingEditorPath(pathname: string): boolean {
  return (
    pathname.includes('/items/new') ||
    pathname.includes('/new') ||
    pathname.includes('/edit') ||
    pathname.includes('/dressing')
  );
}

export function isVintedMessagePath(pathname: string): boolean {
  return /\/(inbox|messages)(\/|$)/.test(pathname);
}

export function isVintedItemDetailPath(pathname: string): boolean {
  return /\/items\/\d+/.test(pathname) && !pathname.includes('/edit') && !pathname.includes('/new');
}
