const STORAGE_KEY = 'damage-calculator.disclosures.v1';

/** Persist disclosure choices separately from the saved loadout. */
export function createDisclosurePreferences(root: Document) {
  let saved: Record<string, boolean> | undefined;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw && JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === 'boolean') (saved ??= {})[key] = value;
      }
    }
  } catch { /* Storage may be unavailable or contain invalid data. */ }

  root.addEventListener('toggle', event => {
    const detail = event.target;
    if (!(detail instanceof HTMLDetailsElement) || !detail.isConnected) return;
    const key = detail.dataset.disclosureKey;
    if (!key || saved?.[key] === detail.open) return;
    (saved ??= {})[key] = detail.open;
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); }
    catch { /* Disclosure controls still work without persistent storage. */ }
  }, true);

  window.addEventListener('pagehide', () => {
    for (const detail of root.querySelectorAll<HTMLDetailsElement>('details[data-disclosure-key]')) {
      (saved ??= {})[detail.dataset.disclosureKey!] = detail.open;
    }
    if (!saved) return;
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); }
    catch { /* Closing the page must not affect the loadout or navigation. */ }
  });

  const preferredOpen = (key: string, fallback: boolean) => saved?.[key] ?? fallback;
  const restoreOne = (detail: HTMLDetailsElement) => {
    const value = saved?.[detail.dataset.disclosureKey!];
    if (typeof value === 'boolean' && detail.open !== value) detail.open = value;
  };
  const restore = (scope: ParentNode) => {
    if (!saved) return;
    if (scope instanceof HTMLDetailsElement) restoreOne(scope);
    for (const detail of scope.querySelectorAll<HTMLDetailsElement>('details[data-disclosure-key]')) restoreOne(detail);
  };
  return { preferredOpen, restore };
}
