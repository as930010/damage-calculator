import { attributeLabel } from './attribute-label.ts';
export interface PickerOption { value: string; label: string; detail?: string }
let sequence = 0;
let mobileQuery: MediaQueryList | undefined;
let mobilePickerDialog: HTMLDialogElement | null = null;
let mobilePickerTitle: HTMLElement | null = null;
let mobilePickerSearchToggle: HTMLButtonElement | null = null;
let mobilePickerSearch: HTMLInputElement | null = null;
let mobilePickerList: HTMLElement | null = null;
let mobilePickerReturnTarget: HTMLElement | null = null;
let activeMobileSuggestionsRepositioner: (() => void) | null = null;
let mobileSuggestionsResizeListenerInstalled = false;
type OutsideCommitPicker = { root: HTMLElement; commitOrClose: () => void };
const outsideCommitPickers = new Set<OutsideCommitPicker>();
let outsideCommitListenerInstalled = false;
const pickerHandles = new WeakMap<HTMLElement, {
  update(value: string, resetDraft: boolean, choices?: readonly PickerOption[]): void;
  focusClosed(): void;
  dispose(): void;
}>();

/** Synchronize a committed value without replacing a control or its event listeners. */
export function updatePicker(root: HTMLElement, value: string, resetDraft = false) {
  pickerHandles.get(root)?.update(value, resetDraft);
}

/** Replace dependent choices without detaching the combobox or its label. */
export function replacePickerOptions(root: HTMLElement, choices: readonly PickerOption[], value: string) {
  pickerHandles.get(root)?.update(value, true, choices);
}

/** Owners call this before replacing their control subtree. It is safe to call twice. */
export function disposePickers(container: HTMLElement) {
  pickerHandles.get(container)?.dispose();
  container.querySelectorAll<HTMLElement>('.picker').forEach(root => pickerHandles.get(root)?.dispose());
}

function releaseMobilePickerContent() {
  mobilePickerReturnTarget = null;
  if (mobilePickerSearch) mobilePickerSearch.oninput = null;
  if (mobilePickerSearchToggle) mobilePickerSearchToggle.onclick = null;
  if (mobilePickerList) {
    mobilePickerList.onclick = null;
    mobilePickerList.replaceChildren();
  }
}

function normalizeSearchText(text: string) { return text.toLocaleLowerCase(); }

function setActiveMobileSuggestionsRepositioner(reposition: () => void) {
  activeMobileSuggestionsRepositioner = reposition;
  if (mobileSuggestionsResizeListenerInstalled) return;
  const sync = () => activeMobileSuggestionsRepositioner?.();
  window.addEventListener('resize', sync, { passive: true });
  window.visualViewport?.addEventListener('resize', sync, { passive: true });
  mobileSuggestionsResizeListenerInstalled = true;
}

function clearActiveMobileSuggestionsRepositioner(reposition: (() => void) | null) {
  if (reposition && activeMobileSuggestionsRepositioner === reposition) activeMobileSuggestionsRepositioner = null;
}

function registerOutsidePointerCommit(picker: OutsideCommitPicker) {
  if (!outsideCommitListenerInstalled) {
    document.addEventListener("pointerdown", event => {
      // A commit can replace a subtree and register new controls during this event.
      for (const entry of [...outsideCommitPickers]) {
        if (!outsideCommitPickers.has(entry)) continue;
        if (!entry.root.isConnected) { outsideCommitPickers.delete(entry); continue; }
        if (!entry.root.contains(event.target as Node | null)) entry.commitOrClose();
      }
    }, true);
    outsideCommitListenerInstalled = true;
  }
  outsideCommitPickers.add(picker);
}

function getMobilePickerDialog() {
  if (mobilePickerDialog) return mobilePickerDialog;
  const dialog = document.createElement('dialog');
  dialog.className = 'mobile-picker-dialog';
  dialog.setAttribute('aria-labelledby', 'mobile-picker-title');
  const shell = document.createElement('div'); shell.className = 'mobile-picker-shell';
  const header = document.createElement('header'); header.className = 'mobile-picker-header';
  const title = document.createElement('h2'); title.id = 'mobile-picker-title';
  const actions = document.createElement('div'); actions.className = 'mobile-picker-actions';
  const searchToggle = document.createElement('button'); searchToggle.type = 'button'; searchToggle.className = 'mobile-picker-search-toggle'; searchToggle.textContent = '搜尋';
  const close = document.createElement('button'); close.type = 'button'; close.className = 'mobile-picker-close'; close.setAttribute('aria-label', '關閉選項'); close.textContent = '×';
  actions.append(searchToggle, close); header.append(title, actions);
  const search = document.createElement('input'); search.type = 'search'; search.className = 'mobile-picker-search'; search.placeholder = '輸入關鍵字篩選'; search.setAttribute('aria-label', '搜尋選項'); search.hidden = true;
  const list = document.createElement('div'); list.className = 'mobile-picker-options'; list.setAttribute('role', 'listbox');
  shell.append(header, search, list); dialog.append(shell); document.body.append(dialog);
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => {
    // A previous close event can arrive after the shared dialog was reopened.
    if (dialog.open) return;
    const target = mobilePickerReturnTarget;
    releaseMobilePickerContent();
    if (target?.isConnected) { target.setAttribute('aria-expanded', 'false'); target.focus(); }
  });
  mobilePickerDialog = dialog; mobilePickerTitle = title; mobilePickerSearchToggle = searchToggle; mobilePickerSearch = search; mobilePickerList = list;
  return dialog;
}

// Desktop listboxes are anchored to their field. Fit the popup to the visible viewport.
function desktopMenuPosition(input: HTMLElement) {
  const rect = input.getBoundingClientRect();
  const bottom = window.innerHeight - rect.bottom - 8;
  const top = rect.top - 8;
  const opensAbove = bottom < 240 && top > bottom;
  return { opensAbove, maxHeight: `${Math.max(0, Math.min(320, opensAbove ? top : bottom))}px` };
}

/** Only explicit selections are saved; desktop typing filters the list. */
export interface PickerDirectEntry {
  sanitize: (value: string) => string;
  resolve: (value: string) => string | null;
  onInvalid: (value: string) => void;
  onInput?: () => void;
  allowCharacter?: (character: string) => boolean;
  isAvailable?: (value: string) => boolean;
}
function displayOptions(options: readonly PickerOption[]) {
  let renamed: PickerOption[] | undefined;
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    const label = attributeLabel(option.label);
    if (label !== option.label) {
      renamed ??= options.slice();
      renamed[i] = { ...option, label };
    }
  }
  return renamed ?? options;
}

// 在外層捕捉第一次操作。事件抵達輸入框或清除按鈕前就會完成綁定，不重送事件。
const firstUseEvents = ['focus', 'pointerdown', 'mousedown', 'click', 'keydown', 'beforeinput', 'paste', 'input'];
function stopWaiting(root: HTMLElement, bind: () => void) {
  for (const type of firstUseEvents) root.removeEventListener(type, bind, true);
}

export function createPicker(label: string, options: readonly PickerOption[], value: string, onChange: (value: string) => void, directEntry?: PickerDirectEntry, preserveEmpty = false): HTMLElement {
  label = attributeLabel(label);
  let clearedValue = '';
  let labelsReady = false;
  function setOptions(choices: readonly PickerOption[], selected: string) {
    options = choices;
    labelsReady = false;
    clearedValue = !preserveEmpty && options.some(option => option.value === '無關傷害') ? '無關傷害' : '';
    return clearedValue && !options.some(option => option.value === selected) ? clearedValue : selected;
  }
  value = setOptions(options, value);
  let disposed = false;
  const root = document.createElement('div'); root.className = 'picker field';
  const displayValue = (selected: string) => {
    const option = options.find(option => option.value === selected);
    return option ? attributeLabel(option.label) : selected;
  };
  const caption = document.createElement('label'); caption.textContent = label;
  const input = document.createElement('input'); input.id = `picker-${++sequence}`; caption.htmlFor = input.id;
  input.setAttribute('aria-label', label);
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false');
  input.autocomplete = 'off'; input.placeholder = '搜尋或選擇…'; input.value = displayValue(value);
  const control = document.createElement('div'); control.className = 'picker-control';
  const list = document.createElement('div'); list.id = `${input.id}-list`; list.className = 'picker-list'; list.role = 'listbox'; list.hidden = true;
  const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'picker-clear'; clear.textContent = '×'; clear.title = '清除目前選擇'; clear.setAttribute('aria-label', `清除${label}`); clear.hidden = value === '';
  input.setAttribute('aria-controls', list.id);
  let index = -1, committed = value;
  let directEntryDirty = false;
  let returningFocus = false;
  let desktopSearchTexts: string[] | undefined, mobileSearchTexts: string[] | undefined;
  let desktopRows: ReturnType<typeof optionRows> | undefined;

  // Rows live only while this menu is open. The original option index stays
  // stable when filtering, including options with the same display label.
  function optionRows(menu: HTMLElement, mobile: boolean, equipment: boolean) {
    if (!labelsReady) {
      options = displayOptions(options);
      labelsReady = true;
    }
    const rows: HTMLButtonElement[] = [];
    let visible: HTMLButtonElement[] | undefined;
    const rightIce = mobile && root.classList.contains('right-ice-set-picker');
    function createRow(option: PickerOption, i: number) {
      const row = document.createElement('button');
      row.type = 'button';
      row.role = 'option';
      row.value = String(i);
      if (mobile) {
        row.className = 'mobile-picker-option';
        if (rightIce && option.detail) row.classList.add('right-ice-set-count-option');
      } else {
        row.id = list.id + '-' + i;
        row.tabIndex = -1;
      }
      if (mobile || equipment) row.setAttribute('aria-selected', String(option.value === committed));
      if (equipment && option.value === committed) row.setAttribute('data-current', '');
      const name = document.createElement('span');
      name.textContent = option.label;
      row.append(name);
      if (option.detail) {
        const detail = document.createElement('small');
        detail.textContent = option.detail;
        row.append(detail);
      }
      return row;
    }
    return (query: string) => {
      const normalized = query && normalizeSearchText(query);
      const texts = !query ? undefined : mobile
        ? mobileSearchTexts ??= options.map(option => normalizeSearchText(option.label + ' ' + (option.detail ?? '')))
        : desktopSearchTexts ??= options.map(option => normalizeSearchText(option.label + (directEntry ? ' ' + option.value : '')));
      const available = directEntry?.isAvailable;
      const next: HTMLButtonElement[] = [];
      for (let i = 0; i < options.length; i++) {
        if (texts && !texts[i].includes(normalized)) continue;
        if (available && !available(options[i].value)) continue;
        next.push(rows[i] ??= createRow(options[i], i));
      }
      const previous = visible;
      if (previous && next.length === previous.length && next.every((row, i) => row === previous[i])) return previous;
      if (next.length) menu.replaceChildren(...next);
      else {
        const empty = document.createElement('p');
        if (mobile) empty.className = 'mobile-picker-empty';
        empty.textContent = '找不到符合的選項';
        menu.replaceChildren(empty);
      }
      visible = next;
      return next;
    };
  }
  let matches: HTMLButtonElement[] = [];
  let repositionMobileSuggestions: (() => void) | null = null;
  let menuViewport: AbortController | undefined;
  const stopMenuTracking = () => { menuViewport?.abort(); menuViewport = undefined; };
  const close = () => {
    stopMenuTracking();
    list.hidden = true;
    // Keep the search index, but release closed rows. Disposal removes the whole subtree.
    if (!disposed && list.firstChild) list.replaceChildren();
    desktopRows = undefined;
    matches = [];
    index = -1;
    clearActiveMobileSuggestionsRepositioner(repositionMobileSuggestions);
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    input.value = displayValue(committed);
    clear.hidden = committed === '';
  };
  const notifyChange = (value: string, returnFocus: boolean) => {
    const scope = returnFocus ? root.closest('[data-equipment-fields]') : null;
    const key = root.dataset.fieldId ?? root.dataset.equipmentFocus;
    onChange(value);
    // A dependent field can rebuild its subtree. Return to the replacement control
    // without reopening suggestions or stealing focus on an outside/blur commit.
    if (scope && key && !input.isConnected) {
      const replacement = [...scope.querySelectorAll<HTMLElement>('.picker')].find(
        picker => (picker.dataset.fieldId ?? picker.dataset.equipmentFocus) === key,
      );
      if (replacement) pickerHandles.get(replacement)?.focusClosed();
    }
  };
  const commit = (option: PickerOption, returnFocus = true) => {
    directEntryDirty = false;
    if (directEntry?.isAvailable && !directEntry.isAvailable(option.value)) {
      directEntry.onInvalid(option.value);
      close();
      return;
    }
    committed = option.value;
    close();
    notifyChange(option.value, returnFocus);
  };
  const commitDirectEntry = (returnFocus = false) => {
    if (!directEntry || disposed) return;
    if (!directEntryDirty) { if (!list.hidden) close(); return; }
    const typedValue = input.value;
    const resolved = directEntry.resolve(typedValue);
    const option = resolved ? options.find(entry => entry.value === resolved) ?? { value: resolved, label: resolved } : undefined;
    directEntryDirty = false;
    if (option) commit(option, returnFocus);
    else { directEntry.onInvalid(typedValue); close(); }
  };
  const outsideEntry = directEntry && { root, commitOrClose: commitDirectEntry };
  if (outsideEntry) registerOutsidePointerCommit(outsideEntry);
  let controller: AbortController | undefined;
  function bind() {
    stopWaiting(root, bind);
    const mobile = mobileQuery ??= window.matchMedia('(max-width: 700px)');
    controller = new window.AbortController();
    const { signal } = controller;
    const listen = <K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, handler: (event: HTMLElementEventMap[K]) => void) =>
      target.addEventListener(type, handler, { signal });
    const readMobilePosition = () => {
      const actionBar = document.querySelector<HTMLElement>('.toolbar-actions');
      const inputRect = input.getBoundingClientRect();
      const visualViewport = window.visualViewport;
      const visibleTop = visualViewport?.offsetTop ?? 0;
      const visibleBottom = Math.min(window.innerHeight, visibleTop + (visualViewport?.height ?? window.innerHeight));
      const actionBarTop = Math.min(actionBar?.getBoundingClientRect().top ?? visibleBottom, visibleBottom);
      const spaceBelow = Math.max(0, actionBarTop - inputRect.bottom - 8);
      const spaceAbove = Math.max(0, inputRect.top - visibleTop - 8);
      const opensAbove = spaceBelow < 200 && spaceAbove > spaceBelow;
      const availableSpace = opensAbove ? spaceAbove : spaceBelow;
      return { opensAbove, maxHeight: `${Math.max(96, Math.min(300, availableSpace))}px` };
    };
    const applyMenuPosition = (position: ReturnType<typeof readMobilePosition>) => {
      list.classList.toggle('opens-above', position.opensAbove);
      list.style.maxHeight = position.maxHeight;
    };
    repositionMobileSuggestions = () => {
      if (!list.isConnected || list.hidden || disposed) {
        clearActiveMobileSuggestionsRepositioner(repositionMobileSuggestions); return;
      }
      if (mobile.matches && directEntry) applyMenuPosition(readMobilePosition());
    };
    const trackDesktopMenu = () => {
      if (menuViewport) return;
      menuViewport = new window.AbortController();
      const reposition = (event: Event) => {
        if (event.target instanceof Node && list.contains(event.target)) return;
        applyMenuPosition(desktopMenuPosition(input));
      };
      const signal = menuViewport.signal;
      // Closing a disclosure programmatically can leave focus on its now-hidden control.
      for (let details = root.closest('details'); details; details = details.parentElement?.closest('details') ?? null) {
        const owner = details;
        owner.addEventListener('toggle', () => { if (!owner.open) close(); }, { signal });
      }
      const options = { capture: true, passive: true, signal };
      window.addEventListener('scroll', reposition, options);
      window.addEventListener('resize', reposition, options);
    };
    const draw = (query: string) => {
      if (disposed) return;
      // These measurements depend on the anchor/toolbar, not on the candidate rows.
      const scope = root.closest('[data-equipment-fields]');
      const position = mobile.matches && directEntry ? readMobilePosition()
        : scope && !mobile.matches ? desktopMenuPosition(input) : null;
      if (index >= 0) matches[index].removeAttribute(scope ? 'data-active' : 'aria-selected');
      index = -1;
      input.removeAttribute('aria-activedescendant');
      desktopRows ??= optionRows(list, false, !!scope);
      matches = desktopRows(query);
      list.hidden = false; input.setAttribute('aria-expanded', 'true');
      if (position) {
        applyMenuPosition(position);
        if (mobile.matches && repositionMobileSuggestions) setActiveMobileSuggestionsRepositioner(repositionMobileSuggestions);
        else trackDesktopMenu();
      }
      else { list.classList.remove('opens-above'); list.style.removeProperty('max-height'); }
    };
    listen(list, 'mousedown', event => {
      if (event.target instanceof window.Element && event.target.closest('button')) event.preventDefault();
    });
    listen(list, 'click', event => {
      const row = event.target instanceof window.Element ? event.target.closest('button') : null;
      if (row?.parentElement === list) commit(options[Number(row.value)]);
    });
    const openMobilePicker = () => {
      const dialog = getMobilePickerDialog();
      const menu = mobilePickerList!;
      mobilePickerReturnTarget?.setAttribute('aria-expanded', 'false');
      mobilePickerReturnTarget = input;
      input.setAttribute('aria-haspopup', 'dialog');
      input.setAttribute('aria-expanded', 'true');
      mobilePickerTitle!.textContent = label;
      mobilePickerSearchToggle!.hidden = options.length <= 28;
      mobilePickerSearch!.hidden = true;
      mobilePickerSearch!.value = '';
      const drawMobileOptions = optionRows(menu, true, false);
      menu.onclick = event => {
        const row = event.target instanceof window.Element ? event.target.closest('button') : null;
        if (!dialog.open || row?.parentElement !== menu) return;
        const option = options[Number(row.value)];
        if (!option) return;
        dialog.close();
        commit(option);
      };
      drawMobileOptions('');
      mobilePickerSearch!.oninput = () => drawMobileOptions(mobilePickerSearch!.value);
      mobilePickerSearchToggle!.onclick = () => {
        mobilePickerSearch!.hidden = false;
        mobilePickerSearch!.focus();
      };
      if (!dialog.open) dialog.showModal();
    };
    listen(input, 'pointerdown', () => { input.readOnly = mobile.matches && !directEntry; });
    listen(input, 'focus', () => {
      if (returningFocus) return;
      directEntryDirty = false;
      if (mobile.matches && !directEntry) { input.readOnly = true; return; }
      input.readOnly = false; input.select(); draw('');
    });
    listen(input, 'click', () => {
      if (mobile.matches && !directEntry) { input.readOnly = true; openMobilePicker(); }
      else if (!directEntry && list.hidden) draw('');
    });
    const allowCharacter = directEntry?.allowCharacter;
    if (allowCharacter) {
      listen(input, 'keydown', event => {
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !allowCharacter(event.key)) event.preventDefault();
      });
      listen(input, 'beforeinput', event => {
        const data = (event as InputEvent).data;
        if (data && [...data].some(c => !allowCharacter(c))) event.preventDefault();
      });
      listen(input, 'paste', event => {
        const text = event.clipboardData?.getData('text') ?? '';
        if ([...text].some(c => !allowCharacter(c))) event.preventDefault();
      });
    }
    listen(input, 'input', () => { if (directEntry) { directEntryDirty = true; const sanitized = directEntry.sanitize(input.value); if (sanitized !== input.value) input.value = sanitized; directEntry.onInput?.(); } if (!mobile.matches || directEntry) draw(input.value); });
    listen(root, 'focusout', event => { if (!root.contains(event.relatedTarget as Node | null)) { if (directEntry && directEntryDirty) commitDirectEntry(); else close(); } });
    listen(input, 'keydown', event => {
      if (mobile.matches && !directEntry && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openMobilePicker(); return; }
      if (event.key === 'Escape') { directEntryDirty = false; close(); return; }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); if (list.hidden) draw(''); if (!matches.length) return;
        const previous = matches[index];
        index = event.key === 'ArrowDown' ? (index + 1) % matches.length : index <= 0 ? matches.length - 1 : index - 1;
        const active = matches[index];
        if (root.closest('[data-equipment-fields]')) {
          previous?.removeAttribute('data-active');
          active.setAttribute('data-active', '');
        } else {
          previous?.setAttribute('aria-selected', 'false');
          active.setAttribute('aria-selected', 'true');
        }
        input.setAttribute('aria-activedescendant', active.id);
        active.scrollIntoView?.({ block: 'nearest' });
      } else if (event.key === 'Enter' && !list.hidden && index >= 0) { event.preventDefault(); commit(options[Number(matches[index].value)]); } else if (event.key === 'Enter' && directEntry) { event.preventDefault(); commitDirectEntry(true); }
    });
    listen(clear, 'mousedown', event => event.preventDefault());
    listen(clear, 'click', () => { directEntryDirty = false; committed = clearedValue; close(); notifyChange(clearedValue, true); });
  }
  for (const type of firstUseEvents) root.addEventListener(type, bind, true);
  pickerHandles.set(root, {
    focusClosed() {
      returningFocus = true;
      try { input.focus({ preventScroll: true }); }
      finally { returningFocus = false; }
    },
    update(value, resetDraft, choices) {
      if (disposed || !resetDraft && committed === value && !directEntryDirty) return;
      if (choices) {
        value = setOptions(choices, value);
        desktopSearchTexts = mobileSearchTexts = undefined;
      }
      committed = value; directEntryDirty = false; close();
      if (mobilePickerReturnTarget === input && mobilePickerDialog?.open) { releaseMobilePickerContent(); mobilePickerDialog.close(); }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (controller) controller.abort();
      else stopWaiting(root, bind);
      if (outsideEntry) outsideCommitPickers.delete(outsideEntry);
      stopMenuTracking();
      clearActiveMobileSuggestionsRepositioner(repositionMobileSuggestions);
      if (mobilePickerReturnTarget === input) { releaseMobilePickerContent(); mobilePickerDialog?.close(); }
      desktopRows = undefined; matches = []; desktopSearchTexts = undefined; mobileSearchTexts = undefined;
      // The owner removes the subtree. Clearing connected option rows here causes
      // a second style invalidation during inspector replacement.
      if (!list.hidden) close();
      pickerHandles.delete(root);
    },
  });
  control.append(input, list, clear); root.append(caption, control); return root;
}
