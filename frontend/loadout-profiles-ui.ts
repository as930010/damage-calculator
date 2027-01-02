import { bossDefenseCutoff, migrateBossDefense } from '../features/buff-simulator/frontend/boss-defense-migration.ts';
import { refreshWhenVisible } from '../features/buff-simulator/frontend/storage-keys.ts';
import { LoadoutProfiles, profileBackupLimit, profilesKey, snapshot,
  type ProfileResult, type SavedLoadoutProfile } from './profile-store.ts';
import { parseArchiveJson } from './loadout-archive-format.ts';
import { ProfileDraft, affectsProfileDraft } from './profile-draft.ts';
import type { ImportedLoadout } from './loadout-transfer.ts';
import type { LoadoutState } from './state.ts';

type Working = {loadout: LoadoutState; baseline: LoadoutState | null};
type Options = {root: HTMLElement; mobileTransferActions: HTMLElement; draft: ProfileDraft; readOnly: boolean; working: () => Working;
  preferredOpen: (key: string, fallback: boolean) => boolean;
  readLoadout: (archive: Record<string, unknown>) => Promise<ImportedLoadout>;
  loadTransfer: () => Promise<typeof import('./loadout-transfer.ts')>;
  applyImport: (loadout: LoadoutState, baseline: LoadoutState | null) => void;
  validate: (profile: Pick<SavedLoadoutProfile, 'loadout' | 'baseline'>) => void | Promise<void>; apply: (profile: SavedLoadoutProfile) => void};
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node;
}

export function profileFilename(name: string, now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const time = pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + pad(now.getMinutes());
  // Even four-byte characters leave room for the timestamp and extension.
  let stem = Array.from(name.trim().replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')).slice(0, 56).join('')
    .replace(/(?:\.json|[. ])+$/i, '');
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  return (stem || '未命名') + ' ' + time + '.json';
}

function download(json: string, name: string) {
  const url = URL.createObjectURL(new Blob([json], {type: 'application/json'}));
  const link = element('a');
  link.href = url; link.download = profileFilename(name);
  link.click(); URL.revokeObjectURL(url);
}

export function mountProfileManager(options: Options) {
  const {root, mobileTransferActions, draft, readOnly, working} = options;
  let library = new LoadoutProfiles(undefined, readOnly);
  const panel = element('details', undefined, 'profile-panel'); panel.id = 'profile-manager';
  panel.setAttribute('aria-label', '我的角色與配裝');
  panel.dataset.disclosureKey = 'loadout-profiles';
  panel.open = options.preferredOpen(panel.dataset.disclosureKey, true);
  const heading = element('summary', undefined, 'profile-heading');
  const title = element('h2', '我的角色與配裝');
  const current = element('span', undefined, 'profile-current'); current.id = 'profile-current';
  heading.append(title, current);
  const actions = element('div', undefined, 'profile-actions');
  const message = element('p', undefined, 'profile-message'); message.setAttribute('role','status'); message.id = 'profile-message';
  const content = element('div', undefined, 'profile-content');
  const accordion = element('div', undefined, 'profile-management');
  const manageToggle = element('button', '管理已儲存配置', 'profile-manage-toggle');
  manageToggle.type = 'button';
  manageToggle.id = 'profile-manage';
  manageToggle.setAttribute('aria-expanded', 'false');
  manageToggle.setAttribute('aria-controls', 'profile-management');
  const arrow = element('span', undefined, 'profile-manage-arrow');
  arrow.setAttribute('aria-hidden', 'true');
  manageToggle.append(arrow);
  const chips = element('div', undefined, 'profile-chips');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', '切換已儲存配置');
  const empty = element('p', '尚無已儲存配置。按「儲存」保留目前配裝，或匯入配置。', 'profile-empty');
  const controls = element('div', undefined, 'profile-management-body');
  controls.id = 'profile-management';
  controls.setAttribute('role', 'region');
  controls.setAttribute('aria-labelledby', manageToggle.id);
  controls.hidden = true;
  accordion.append(manageToggle, controls);
  const targets = element('div', undefined, 'profile-chips');
  targets.setAttribute('role', 'group');
  const targetHeading = element('h4', '選擇要管理的配置');
  targetHeading.id = 'profile-management-heading';
  targets.setAttribute('aria-labelledby', targetHeading.id);
  const management = element('div', undefined, 'profile-management-actions');
  controls.append(targetHeading, targets, management);
  const savedProfiles = element('div');
  savedProfiles.append(chips, empty);
  content.append(actions, savedProfiles, accordion, message);
  panel.append(heading, content);
  root.before(panel);
  const notify = (text: string) => { message.textContent = text; };
  let loaded = false;
  let busy = false;
  let pendingImport: AbortController | undefined;
  function enableRescue() {
    if (!readOnly) {
      rescue.hidden = false;
      rescue.disabled = busy;
    }
  }
  function unwrap<T>(result: ProfileResult<T>): T {
    if (result.ok) return result.value;
    if (['read-failed','write-failed','quota-exceeded','conflict'].includes(result.error.code)) enableRescue();
    throw result.error;
  }
  function setBusy(value: boolean) {
    busy = value;
    panel.setAttribute('aria-busy', String(value));
    if (!busy && loaded) {
      syncList();
      refresh();
    } else updateControls();
  }
  let managedId = '';
  const targetActions: HTMLButtonElement[] = [];
  function updateControls() {
    const disabled = busy || readOnly || !loaded;
    panel.querySelectorAll('button').forEach(button => {
      if (button.disabled !== disabled) button.disabled = disabled;
    });
    importButton.disabled = (busy && !pendingImport) || (!readOnly && !loaded);
    mobileImport.disabled = importButton.disabled;
    mobileExport.disabled = busy;
    rescue.disabled = busy || !!rescue.hidden;
    for (const button of targetActions) button.disabled = disabled || !managedId;
  }

  type ChipKey = 'profileId' | 'manageId';
  function markSelected(button: HTMLButtonElement, selected: boolean) {
    const pressed = String(selected);
    if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
  }
  function findChip(list: HTMLElement, key: ChipKey, id: string | undefined) {
    for (const button of list.querySelectorAll('button')) if (button.dataset[key] === id) return button;
  }

  type ProfileLabel = Pick<SavedLoadoutProfile, 'id' | 'name'>;
  let listed: ProfileLabel[] = [];
  function chooseProfile(this: HTMLButtonElement, event: Event) {
    const id = this.dataset.profileId;
    if (!id || id === draft.profileId) return;
    return run(() => switchTo(id))(event);
  }
  function chooseTarget(this: HTMLButtonElement) {
    const id = this.dataset.manageId;
    if (!id || id === managedId) return;
    managedId = id;
    for (const button of targets.querySelectorAll('button')) markSelected(button, button === this);
  }
  // 配置名稱可以改，按鈕以永久 ID 對應，讓沒有變動的按鈕保留焦點。
  function syncChips(list: HTMLElement, key: ChipKey, selected: string | null, changed = true) {
    if (!changed) {
      for (const button of list.querySelectorAll('button')) markSelected(button, button.dataset[key] === selected);
      return;
    }
    const existing = new Map<string, HTMLButtonElement>();
    if (list.childElementCount) {
      const ids = new Set(listed.map(entry => entry.id));
      for (const chip of list.querySelectorAll('button')) {
        const id = chip.dataset[key]!;
        if (ids.has(id)) existing.set(id, chip);
        else chip.remove();
      }
    }
    let next = list.firstElementChild;
    for (const { id, name } of listed) {
      let chip = existing.get(id);
      if (!chip) {
        chip = element('button', undefined, 'profile-chip');
        chip.type = 'button';
        chip.dataset[key] = id;
        chip.append(element('span', name, 'profile-chip-label'));
        chip.title = name;
        chip.addEventListener('click', key === 'profileId' ? chooseProfile : chooseTarget);
      } else if (chip.title !== name) {
        chip.title = name;
        chip.firstElementChild!.textContent = name;
      }
      markSelected(chip, id === selected);
      if (chip === next) next = chip.nextElementSibling;
      else list.insertBefore(chip, next);
    }
  }
  const currentStatus = () => {
    if (!draft.profileId) return undefined;
    const {loadout, baseline} = working();
    const result = library.profileStatus(draft.profileId, loadout, baseline);
    return result.ok ? result.value : undefined;
  };
  const hasUnsavedChanges = () => currentStatus()?.dirty ?? true;
  function refresh() {
    if (!loaded) return;
    const p = currentStatus(), changed = p?.dirty;
    const text = `${p?.name ?? '未命名配置'}${p ? ' · ' + (changed ? '未儲存' : '已儲存') : ''}`;
    if (current.textContent !== text) current.textContent = text;
    const status = p ? changed ? 'dirty' : 'saved' : 'unnamed';
    if (current.dataset.status !== status) current.dataset.status = status;
    if (draft.error && rescue.hidden) {
      enableRescue();
      notify(draft.error);
    }
  }

  // Only library operations can change the choices. Editing the draft just refreshes its badge.
  let chipsReady = panel.open;
  if (!chipsReady) {
    // 收合時照常驗證配置庫、更新標題，首次展開才用最新清單建立切換按鈕。
    panel.addEventListener('toggle', function showChips() {
      if (!panel.open) return;
      panel.removeEventListener('toggle', showChips);
      chipsReady = true;
      syncChips(chips, 'profileId', draft.profileId);
      if (busy || readOnly || !loaded) updateControls();
    });
  }
  function syncList(entries = unwrap(library.listProfiles())) {
    const focused = document.activeElement as HTMLElement | null;
    const changed = entries.length !== listed.length || entries.some(({ id, name }, i) => listed[i].id !== id || listed[i].name !== name);
    if (changed) listed = entries;
    if (!listed.some(entry => entry.id === managedId)) managedId = draft.profileId ?? listed[0]?.id ?? '';
    empty.hidden = listed.length > 0;
    targetHeading.hidden = !listed.length;
    if (chipsReady) syncChips(chips, 'profileId', draft.profileId, changed);
    if (!controls.hidden) syncChips(targets, 'manageId', managedId, changed);
    updateControls();
    if (focused && focused !== document.activeElement && focused !== document.body) restoreFocus(focused);
  }

  function restoreFocus(previous: HTMLElement) {
    const replacement = previous.isConnected ? previous
      : findChip(chips, 'profileId', previous.dataset.profileId) ?? findChip(targets, 'manageId', previous.dataset.manageId);
    if (!panel.open && replacement && panel.contains(replacement)) {
      heading.focus();
    } else if (replacement && !replacement.matches(':disabled') && !replacement.closest('[hidden]')) {
      replacement.focus({preventScroll: true});
    } else {
      (panel.open ? manageToggle : heading).focus();
    }
  }

  const run = (action: () => void | Promise<void>, canExportDraft = false) => async (event: Event) => {
    if (busy || (!canExportDraft && (readOnly || !loaded))) return;
    const focus = event.currentTarget instanceof HTMLElement && event.currentTarget.tagName === 'BUTTON'
      ? event.currentTarget : document.activeElement as HTMLElement | null;
    setBusy(true);
    try { await action(); } catch (error) { notify(error instanceof Error ? error.message : '操作失敗；目前草稿仍保留。'); }
    finally {
      setBusy(false);
      if (focus) restoreFocus(focus);
    }
  };
  const button = (parent: HTMLElement, text: string, id: string, action: () => void | Promise<void>) => {
    const node = element('button',text); node.type='button'; node.id=id; node.disabled=readOnly;
    node.addEventListener('click',run(action)); parent.append(node); return node;
  };
  // One native modal, with validation errors kept beside the same input.
  async function ask(title: string, description: string, choices: string[], initial?: string | HTMLElement,
    perform?: (choice: string, name: string) => void): Promise<string | null> {
    const dialog = element('dialog',undefined,'profile-dialog'); dialog.setAttribute('aria-labelledby','profile-dialog-title');
    const h = element('h2',title); h.id='profile-dialog-title';
    const form = element('form'); const error = element('p',undefined,'input-warning'); error.setAttribute('role','alert');
    const name = element('input'); name.id='profile-name'; name.setAttribute('aria-label','配置名稱'); name.autocomplete='off';
    const buttons = element('div',undefined,'profile-dialog-actions');
    form.append(h,element('p',description));
    if (typeof initial === 'string') { name.value = initial; form.append(name); }
    else if (initial) form.append(initial);
    form.append(error,buttons); dialog.append(form); document.body.append(dialog);
    return new Promise(resolve => {
      const finish = (value: string | null) => { dialog.remove(); resolve(value); };
      pendingImport?.signal.addEventListener('abort', () => finish(null), {once: true});
      dialog.addEventListener('cancel',event=>{event.preventDefault();finish(null);});
      form.addEventListener('submit',event=>{event.preventDefault(); execute(choices[0]);});
      const execute = (choice: string) => {
        try { perform?.(choice,name.value); finish(choice); } catch (e) { error.textContent=e instanceof Error?e.message:'操作失敗。'; }
      };
      for (const choice of choices) { const b=element('button',choice); b.type='button'; b.addEventListener('click',()=>execute(choice));buttons.append(b); }
      const cancel=element('button','取消'); cancel.type='button';cancel.addEventListener('click',()=>finish(null));buttons.append(cancel);
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open','');
      if (typeof initial === 'string') {name.focus();name.select();}
      else if (initial) initial.querySelector('select')?.focus();
      else buttons.querySelector('button')?.focus();
    });
  }
  function checkDraftForSave() {
    if (draft.error || draft.conflicted) {
      enableRescue();
      throw Error(draft.error || '其他分頁已更新工作草稿。請先匯出目前草稿，再重新整理。');
    }
  }
  async function save(asNew = false): Promise<boolean> {
    const w = structuredClone(working());
    const p = !asNew && listed.find(entry => entry.id === draft.profileId);
    await options.validate(w);
    checkDraftForSave();
    if (p) { unwrap(library.saveProfile(p.id,w.loadout,w.baseline));notify('配置已儲存。');return true; }
    let created: SavedLoadoutProfile | undefined;
    const done=await ask(asNew?'另存為新配置':'儲存命名配置','保存目前草稿與比較基準。名稱最多 40 字元。',['儲存'], '', (_choice,name)=>{
      checkDraftForSave();
      created=unwrap(library.createProfile(name,w.loadout,w.baseline));
    });
    if (!done || !created) return false;
    if (!draft.write(w.loadout,w.baseline,created.id)) throw Error(`新配置已保存，但草稿關聯未更新：${draft.error}`);
    notify('已將目前草稿另存為新配置。');return true;
  }
  async function switchTo(id: string) {
    // Refresh is explicit after conflicts; never silently load a stale cached target.
    unwrap(library.checkCurrent());
    const target=unwrap(library.getProfile(id));await options.validate(target);
    if (hasUnsavedChanges()) {
      const choice=await ask('切換角色與配裝','目前有未儲存的草稿或比較基準；放棄後將載入目標的正式存檔。',['儲存並切換','放棄修改並切換']);
      if (!choice || choice === '儲存並切換' && !await save()) return;
    }
    // Reparse only if another tab changed the library while the dialog was open.
    const check = library.checkCurrent();
    if (!check.ok && check.error.code === 'conflict') {
      const latest = new LoadoutProfiles();
      unwrap(latest.load());
      if (!latest.hasSameProfile(id, library)) {
        enableRescue();
        throw Error('切換目標已變更。請先匯出目前草稿，再重新整理。');
      }
    } else unwrap(check);
    if (!draft.write(target.loadout,target.baseline??null,target.id)) throw Error(draft.error);
    options.apply(target);notify(`已載入「${target.name}」；復原歷史已從此配置重新開始。`);
  }
  manageToggle.addEventListener('click', () => {
    if (!controls.hidden && controls.contains(document.activeElement)) manageToggle.focus();
    controls.hidden = !controls.hidden;
    manageToggle.setAttribute('aria-expanded', String(!controls.hidden));
    if (!controls.hidden) {
      managedId = draft.profileId ?? managedId;
      syncChips(targets, 'manageId', managedId);
      updateControls();
      (findChip(targets, 'manageId', managedId) ?? manageToggle).focus();
    } else targets.replaceChildren();
  });
  controls.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || busy) return;
    event.preventDefault();
    manageToggle.click();
  });
  button(actions,'儲存','profile-save',async()=>{await save();});
  button(actions,'另存為新配置','profile-save-as',async()=>{await save(true);});
  const selected = () => {
    const entry = listed.find(item => item.id === managedId);
    if (!entry) throw Error('找不到指定配置。');
    return entry;
  };
  targetActions.push(button(management,'重新命名','profile-rename',async()=>{
    const p=selected();await ask('重新命名配置','名稱不影響配裝、比較基準及復原歷史。',['確認'],p.name,(_c,name)=>{unwrap(library.renameProfile(p.id,name));notify('配置已重新命名。');});
  }));
  targetActions.push(button(management,'複製','profile-duplicate',()=>{const p=unwrap(library.duplicateProfile(managedId));notify(`已複製正式存檔為「${p.name}」，目前草稿保持不變。`);}));
  targetActions.push(button(management,'刪除','profile-delete',async()=>{
    const p=selected();await ask('刪除已保存配置',`確定刪除「${p.name}」？無法直接復原。目前配置與比較基準會保留。`,['確認刪除'],undefined,()=>{
      unwrap(library.deleteProfile(p.id));
      if (draft.profileId===p.id) {
        const w=working();if (!draft.write(w.loadout,w.baseline,null)) {draft.profileId=null;throw Error('配置已刪除；草稿仍保留，但解除關聯尚未保存：'+draft.error);}
      }
      notify('已刪除正式配置；目前草稿與比較基準保持不變。');
    });
  }));
  const rescue = element('button', '匯出目前草稿');
  rescue.id = 'profile-export-draft';
  rescue.type = 'button';
  rescue.hidden = true;
  async function exportCurrent(name: string, report: (text: string) => void) {
    try {
      // 在等待下載前固定點擊當下的配裝。驗證已建立獨立快照，不必再複製一次。
      const current = snapshot(working().loadout);
      const { encodeSingle } = await options.loadTransfer();
      download(encodeSingle(current), name);
      report(`已匯出${name}，不含比較基準。`);
    } catch (error) {
      report('匯出失敗：' + (error instanceof Error ? error.message : '請重試。'));
    }
  }
  rescue.addEventListener('click', run(async () => {
    if (rescue.hidden || readOnly) return;
    await exportCurrent('目前草稿', notify);
  }, true));

  const file = element('input');
  file.type='file'; file.accept='.json,application/json'; file.hidden=true; file.id='profile-backup-file';
  panel.append(file);
  const importButton = element('button', '匯入配置');
  importButton.id = 'profile-restore';
  importButton.type = 'button';
  actions.append(importButton);
  button(actions, '匯出配置', 'profile-export-json', async () => {
    const source = element('select');
    source.setAttribute('aria-label', '匯出來源');
    const currentOption = element('option', '目前配置（含未儲存修改）');
    currentOption.value = '';
    const all = element('option', '全部配置');
    source.append(currentOption, all);
    for (const profile of listed) {
      const option = element('option', '正式配置 · ' + profile.name);
      option.value = profile.id;
      option.selected = profile.id === draft.profileId;
      source.append(option);
    }
    const fields = element('div', undefined, 'profile-export-fields');
    const hint = element('p');
    hint.id = 'export-source-hint';
    source.setAttribute('aria-describedby', hint.id);
    const filename = element('input');
    filename.id = 'profile-name';
    filename.setAttribute('aria-label','匯出檔名');
    filename.placeholder = '全部配置';
    filename.autocomplete = 'off';
    fields.append(source, hint, filename);
    const notice = hasUnsavedChanges() ? '未儲存草稿不包含在匯出中。' : '';
    const describe = () => {
      filename.hidden = !all.selected;
      hint.textContent = all.selected
        ? notice + '只匯出正式配置，不含全域戰鬥破防及隊伍設定。檔名留空使用「全部配置」。'
        : currentOption.selected ? '包含未儲存修改，不含比較基準。' : '只匯出此存檔的配裝及已儲存的比較基準。';
    };
    source.addEventListener('change', () => {
      describe();
      if (all.selected) filename.focus();
    });
    describe();
    if (!await ask('匯出配置', '選擇要匯出的配置', ['匯出'], fields)) return;
    if (currentOption.selected) return exportCurrent('當前配置', notify);
    unwrap(library.checkCurrent());
    const backup = library.exportBackup(all.selected ? undefined : source.value);
    download(backup.json, all.selected ? filename.value.trim() || backup.name : backup.name);
    if (all.selected) notify('已匯出全部正式配置。');
  });
  actions.append(rescue);
  const mobileImport = element('button', '匯入配置');
  mobileImport.type = 'button';
  mobileImport.id = 'mobile-import-configuration';
  const mobileExport = element('button', '匯出');
  mobileExport.append(element('span', '當前配置'));
  mobileExport.type = 'button';
  mobileExport.id = 'mobile-export-configuration';
  mobileExport.title = '匯出目前配置，包含未儲存修改，不含比較基準';
  const mobileStatus = element('p', undefined, 'mobile-transfer-status');
  mobileStatus.setAttribute('role', 'status');
  mobileTransferActions.append(mobileImport, mobileExport, mobileStatus);
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  const notifyMobile = (text: string) => {
    if (mobileTransferActions.hidden) return notify(text);
    window.clearTimeout(statusTimer);
    mobileStatus.textContent = text;
    statusTimer = window.setTimeout(() => { mobileStatus.textContent = ''; }, 6000);
  };
  mobileExport.addEventListener('click', run(() => exportCurrent('當前配置', notifyMobile), true));
  let importSource = importButton;
  const reportImport = (text: string) => (importSource === mobileImport ? notifyMobile : notify)(text);
  function cancelImport() {
    if (!pendingImport) return;
    pendingImport.abort();
    pendingImport = undefined;
    setBusy(false);
    reportImport('已取消匯入。');
  }
  for (const button of [importButton, mobileImport]) {
    button.addEventListener('click', () => {
      cancelImport();
      importSource = button;
      file.click();
    });
  }

  async function importArchive(archive: Record<string, unknown>, lastModified: number, check: () => void, signal: AbortSignal) {
    const applied = readOnly ? '已匯入並套用至當前配裝，範例模式不會儲存。' : '已匯入並套用至當前配裝，草稿已儲存。';
    if (archive.format === 'damage-calculator-loadout') {
      const imported = await options.readLoadout(archive);
      check();
      // Only historical standalone drafts lack any internal timestamp.
      if (archive.updatedAt === undefined && lastModified > 0 && lastModified < bossDefenseCutoff) {
        migrateBossDefense(imported.state);
      }
      const fields = [...new Set(imported.clearedFields)];
      const partial = fields.length ? fields.length + ' 個無法對應或重複的欄位已留空（' +
        fields.slice(0,5).join('、') + (fields.length > 5 ? '…' : '') + '）。' : '';
      const warning = partial + (imported.transformationWarnings?.join(' ') ?? '');
      const choice = await ask('匯入配置', '套用至當前配裝會保留目前比較基準。' + warning,
        readOnly ? ['套用至當前配裝'] : ['套用至當前配裝','匯入至存檔區']);
      if (!choice) return;
      check();
      if (choice === '匯入至存檔區') {
        if (!imported.exact) {
          await options.validate({loadout: imported.state});
          check();
        }
        const added = await ask('匯入至存檔區', '保留目前配置。名稱留空會自動命名。', ['新增'], '', (_, name) => {
          check();
          unwrap(library.createProfile(name, imported.state));
        });
        if (added) return '已匯入為新配置。' + warning;
        return;
      }
      options.applyImport(imported.state, working().baseline);
      return applied + warning;
    }
    const single = archive.format === 'damage-calculator-profile';
    if (!single && archive.format !== 'damage-calculator-profiles') throw Error('不支援的配置檔案格式。');
    if (readOnly && !single) throw Error('範例模式無法匯入整個配置庫。');
    const { readProfileArchive } = await options.loadTransfer();
    if (signal.aborted) return;
    const store = readProfileArchive(archive);
    for (const profile of store.profiles) {
      try { await options.validate(profile); }
      catch (error) { throw Error('「' + profile.name + '」' + (error instanceof Error ? error.message : '遊戲資料無效。') + ' 尚未匯入任何配置。'); }
      if (signal.aborted) return;
    }
    check();
    const ids = new Set(listed.map(entry => entry.id));
    const names = new Set(listed.map(entry => entry.name));
    const conflicts = store.profiles.reduce((count, p) => ids.has(p.id) || names.has(p.name) ? count + 1 : count, 0);
    const preview = '共 ' + store.profiles.length + ' 筆：' + store.profiles.map(p => p.name).join('、') + '。';
    const merge = readOnly ? '' : '匯入至存檔區時會處理 ' + conflicts + ' 筆名稱或 ID 衝突，保留目前草稿。';
    const action = single
      ? Object.hasOwn(store.profiles[0], 'baseline') ? '套用至當前配裝會一併載入檔案的比較基準。' : '套用至當前配裝會保留目前比較基準。'
      : '完整取代會刪除原正式配置庫，保留目前草稿。';
    const choice = await ask('匯入配置', preview + merge + action,
      readOnly ? ['套用至當前配裝'] : single ? ['匯入至存檔區','套用至當前配裝'] : ['匯入至存檔區','完整取代']);
    if (!choice) return;
    check();
    if (choice === '套用至當前配裝') {
      const [profile] = store.profiles;
      options.applyImport(profile.loadout, Object.hasOwn(profile,'baseline') ? profile.baseline ?? null : working().baseline);
      return applied;
    }
    if (choice === '完整取代') draft.replaceLibrary(() => unwrap(library.importProfiles(store,'replace')));
    else unwrap(library.importProfiles(store,'merge'));
    return '已匯入至存檔區，當前配裝與比較基準保持不變。';
  }

  file.addEventListener('cancel', cancelImport);
  file.addEventListener('change', async () => {
    if (busy && !pendingImport) return;
    cancelImport();
    const input = file.files?.[0];
    file.value = '';
    if (!input) return;
    const request = new window.AbortController();
    pendingImport = request;
    const before = JSON.stringify(working());
    const check = () => {
      if (request.signal.aborted) throw Error('已取消匯入。');
      if (before !== JSON.stringify(working())) throw Error('匯入期間草稿已變更，請重新選取檔案。');
      if (!readOnly) {
        checkDraftForSave();
        unwrap(library.checkCurrent());
      }
    };
    setBusy(true);
    reportImport('正在載入配置…');
    try {
      if (input.size > profileBackupLimit) throw Error('檔案上限為 5 MB。');
      const json = await input.text();
      check();
      const result = await importArchive(parseArchiveJson(json), input.lastModified, check, request.signal);
      if (!request.signal.aborted) reportImport(result ?? '已取消匯入。');
    } catch (error) {
      if (request.signal.aborted) return;
      if (draft.error) enableRescue();
      reportImport('匯入失敗：' + (error instanceof Error ? error.message : '檔案無法讀取。'));
    } finally {
      if (pendingImport === request) {
        pendingImport = undefined;
        setBusy(false);
        if (document.activeElement === document.body) {
          const source = importSource === mobileImport && mobileTransferActions.hidden ? importButton : importSource;
          source.focus({preventScroll:true});
        }
      }
    }
  });
  const initial = library.load();
  if (initial.ok) {
    loaded = true;
    const entries = unwrap(library.listProfiles());
    if (!readOnly && draft.profileId && !entries.some(entry => entry.id === draft.profileId)) {
      const w = working();
      draft.write(w.loadout, w.baseline, null);
      draft.profileId = null;
      notify('原關聯配置已不存在；已保留草稿，顯示為未命名配置。');
    } else {
      notify(readOnly ? '驗算範例模式：可套用至當前配裝，不會保存。' : draft.notice || '草稿自動保存；命名配置需手動儲存。');
    }
    syncList(entries);
    refresh();
  } else {
    enableRescue();
    updateControls();
    empty.hidden = true;
    notify(initial.error.message);
  }
  function warnLibraryConflict() {
    enableRescue();
    notify('配置庫已在其他分頁更新。請先匯出目前草稿，再重新整理。');
  }
  const syncProfiles = refreshWhenVisible(() => {
    const latest = new LoadoutProfiles();
    if (busy || !latest.load().ok || (draft.profileId && !latest.hasSameProfile(draft.profileId, library))) {
      warnLibraryConflict();
      return;
    }
    library = latest;
    loaded = true;
    syncList();
    refresh();
    // 延後的清單更新不能蓋掉草稿衝突警告。
    if (rescue.hidden) notify('已更新其他分頁保存的配置清單。');
  });
  window.addEventListener('storage',event=>{
    if (readOnly) return;
    if(event.key===profilesKey || event.key===null) {
      if (busy) warnLibraryConflict();
      else syncProfiles();
    }
    if (affectsProfileDraft(event.key) && draft.conflicted) {
      enableRescue();
      notify('其他分頁已更新共用草稿。請先匯出目前草稿，再重新整理。');
    }
  });
  return {refresh};
}
