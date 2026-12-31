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

  let changed = false;
  function remember(detail: HTMLDetailsElement) {
    const key = detail.dataset.disclosureKey;
    if (!key || saved?.[key] === detail.open) return false;
    (saved ??= {})[key] = detail.open;
    changed = true;
    return true;
  }
  function persist() {
    if (!changed) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      changed = false;
    } catch { /* 儲存失敗時保留變動，離頁前仍可重試。 */ }
  }
  root.addEventListener('toggle', event => {
    const detail = event.target;
    if (detail instanceof HTMLDetailsElement && detail.isConnected && remember(detail)) persist();
  }, true);

  window.addEventListener('pagehide', () => {
    // 快速離頁仍需接住尚未送出 toggle 的操作。
    for (const detail of root.querySelectorAll<HTMLDetailsElement>('details[data-disclosure-key]')) {
      remember(detail);
    }
    persist();
  });

  const preferredOpen = (key: string, fallback: boolean) => saved?.[key] ?? fallback;
  const restoreOne = (detail: HTMLDetailsElement) => {
    const value = saved?.[detail.dataset.disclosureKey!];
    if (typeof value === 'boolean') {
      if (detail.open !== value) detail.open = value;
    } else if (detail.open) {
      // 初次建立的預設展開狀態不必逐一寫入，留待使用者操作或離頁時一起儲存。
      remember(detail);
    }
  };
  const restore = (scope: ParentNode) => {
    if (!saved && scope !== root) return;
    if (scope instanceof HTMLDetailsElement) restoreOne(scope);
    const selector = saved ? 'details[data-disclosure-key]' : 'details[open][data-disclosure-key]';
    for (const detail of scope.querySelectorAll<HTMLDetailsElement>(selector)) restoreOne(detail);
  };
  return { preferredOpen, restore, remember };
}
