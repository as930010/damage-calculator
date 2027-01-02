import { attributeLabel } from './attribute-label.ts';
export interface PickerOption { value: string; label: string; detail?: string }
type PickerRow = HTMLButtonElement & { optionIndex: number };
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
const waitingForFirstUse = new WeakMap<EventTarget, () => void>();
let pickerListenersInstalled = false;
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

// 所有選單共用首次操作的捕捉事件。在事件抵達欄位前綁定，不重送事件。
function preparePicker(event: Event) {
  if (event.type === 'pointerdown' && outsideCommitPickers.size) {
    // 一次提交可能替換整組控制項，先處理舊欄位，再確認目標是否仍待綁定。
    for (const entry of [...outsideCommitPickers]) {
      if (!outsideCommitPickers.has(entry)) continue;
      if (!entry.root.isConnected) { outsideCommitPickers.delete(entry); continue; }
      if (!entry.root.contains(event.target as Node | null)) entry.commitOrClose();
    }
  }
  if (event.target) waitingForFirstUse.get(event.target)?.();
}

function installPickerListeners() {
  if (pickerListenersInstalled) return;
  for (const type of ['focus', 'pointerdown', 'mousedown', 'click', 'keydown', 'beforeinput', 'paste', 'input']) {
    document.addEventListener(type, preparePicker, true);
  }
  pickerListenersInstalled = true;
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

// 固定結構只建立一次。每個欄位的識別碼、名稱和選取值都在複製後才填入。
let pickerTemplate: HTMLDivElement | undefined;
function pickerField() {
  if (!pickerTemplate) {
    pickerTemplate = document.createElement('div');
    pickerTemplate.className = 'picker field';
    const control = document.createElement('div');
    control.className = 'picker-control';
    const input = document.createElement('input');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.autocomplete = 'off';
    input.placeholder = '搜尋或選擇…';
    const list = document.createElement('div');
    list.className = 'picker-list';
    list.role = 'listbox';
    list.hidden = true;
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'picker-clear';
    clear.title = '清除目前選擇';
    clear.textContent = '×';
    control.append(input, list, clear);
    pickerTemplate.append(document.createElement('label'), control);
  }
  return pickerTemplate.cloneNode(true) as HTMLDivElement;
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
  const root = pickerField();
  const caption = root.firstElementChild as HTMLLabelElement;
  const control = root.lastElementChild!;
  const input = control.firstElementChild as HTMLInputElement;
  const list = input.nextElementSibling as HTMLDivElement;
  const clear = control.lastElementChild as HTMLButtonElement;
  const displayValue = (selected: string) => {
    const option = options.find(option => option.value === selected);
    return option ? attributeLabel(option.label) : selected;
  };
  const id = `picker-${++sequence}`;
  caption.textContent = label;
  caption.htmlFor = id;
  input.id = id;
  input.setAttribute('aria-label', label);
  input.value = displayValue(value);
  list.id = id + '-list';
  input.setAttribute('aria-controls', list.id);
  clear.setAttribute('aria-label', `清除${label}`);
  clear.hidden = value === '';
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
    const rows: PickerRow[] = [];
    let visible: PickerRow[] | undefined;
    const rightIce = mobile && root.classList.contains('right-ice-set-picker');
    const template = document.createElement('button');
    template.type = 'button';
    template.role = 'option';
    if (mobile) template.className = 'mobile-picker-option';
    else template.tabIndex = -1;
    if (mobile || equipment) template.setAttribute('aria-selected', 'false');
    template.append(document.createElement('span'));
    function createRow(option: PickerOption, i: number) {
      const row = template.cloneNode(true) as PickerRow;
      // 只在鍵盤移到此列時才需要 DOM 識別碼。滑鼠與觸控直接使用原始選項索引。
      row.optionIndex = i;
      if ((mobile || equipment) && option.value === committed) {
        row.setAttribute('aria-selected', 'true');
        if (equipment) row.setAttribute('data-current', '');
      }
      row.firstElementChild!.textContent = option.label;
      if (option.detail) {
        const detail = document.createElement('small');
        detail.textContent = option.detail;
        row.append(detail);
        if (rightIce) row.classList.add('right-ice-set-count-option');
      }
      return row;
    }
    return (query: string) => {
      const normalized = query && normalizeSearchText(query);
      const texts = !query ? undefined : mobile
        ? mobileSearchTexts ??= options.map(option => normalizeSearchText(option.label + ' ' + (option.detail ?? '')))
        : desktopSearchTexts ??= options.map(option => normalizeSearchText(option.label + (directEntry ? ' ' + option.value : '')));
      const available = directEntry?.isAvailable;
      const next: PickerRow[] = [];
      // 篩選不改變原始順序。沿用仍符合的按鈕，只移除消失的項目或插回新增的項目。
      let cursor = 0;
      for (let i = 0; i < options.length; i++) {
        const before = visible?.[cursor];
        const retained = before && before === rows[i];
        if (retained) cursor++;
        if ((texts && !texts[i].includes(normalized)) || (available && !available(options[i].value))) {
          if (retained) before.remove();
          continue;
        }
        const row = rows[i] ??= createRow(options[i], i);
        if (visible?.length && !retained) menu.insertBefore(row, before ?? null);
        next.push(row);
      }
      if (!next.length) {
        if (visible && !visible.length) return visible;
        const empty = document.createElement('p');
        if (mobile) empty.className = 'mobile-picker-empty';
        empty.textContent = '找不到符合的選項';
        menu.replaceChildren(empty);
      } else if (mobile && !visible && !menu.firstChild) {
        // 手機對話框尚未顯示，可直接填入空清單。快速重開時仍要替換上一次的內容。
        for (const row of next) menu.appendChild(row);
      } else if (!visible?.length) {
        menu.replaceChildren(...next);
      }
      visible = next;
      return next;
    };
  }
  let matches: PickerRow[] = [];
  let repositionMobileSuggestions: (() => void) | null = null;
  let menuViewport: AbortController | undefined;
  const stopMenuTracking = () => { menuViewport?.abort(); menuViewport = undefined; };
  const close = () => {
    stopMenuTracking();
    if (outsideEntry) outsideCommitPickers.delete(outsideEntry);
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
  let controller: AbortController | undefined;
  function stopWaiting() {
    waitingForFirstUse.delete(input);
    waitingForFirstUse.delete(clear);
  }
  function bind() {
    stopWaiting();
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
      if (index >= 0) {
        matches[index].removeAttribute(scope ? 'data-active' : 'aria-selected');
        index = -1;
        input.removeAttribute('aria-activedescendant');
      }
      desktopRows ??= optionRows(list, false, !!scope);
      matches = desktopRows(query);
      if (list.hidden) {
        // 只有正在輸入或顯示建議的欄位需要處理點擊外部的事件。
        if (outsideEntry) outsideCommitPickers.add(outsideEntry);
        list.hidden = false;
        input.setAttribute('aria-expanded', 'true');
      }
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
    function clickedOption(event: MouseEvent, menu: HTMLElement) {
      const row = event.target instanceof window.Element ? event.target.closest<PickerRow>('button') : null;
      return row?.parentElement === menu ? options[row.optionIndex] : undefined;
    }
    listen(list, 'click', event => {
      const option = clickedOption(event, list);
      if (option) commit(option);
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
        if (!dialog.open) return;
        const option = clickedOption(event, menu);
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
        if (!active.id) active.id = list.id + '-' + active.optionIndex;
        input.setAttribute('aria-activedescendant', active.id);
        active.scrollIntoView?.({ block: 'nearest' });
      } else if (event.key === 'Enter' && !list.hidden && index >= 0) { event.preventDefault(); commit(options[matches[index].optionIndex]); } else if (event.key === 'Enter' && directEntry) { event.preventDefault(); commitDirectEntry(true); }
    });
    listen(clear, 'mousedown', event => event.preventDefault());
    listen(clear, 'click', () => { directEntryDirty = false; committed = clearedValue; close(); notifyChange(clearedValue, true); });
  }
  installPickerListeners();
  waitingForFirstUse.set(input, bind);
  waitingForFirstUse.set(clear, bind);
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
      else stopWaiting();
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
  return root;
}
