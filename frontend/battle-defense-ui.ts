import { combineDefenseRates, isDefensePercentageDraft, parseDefensePercentage } from '../calculation/battle-defense.ts';
import { NO_TEAM, findTeamDefenseSource, replaceTeamDefenseSource, teamRevision, teamSnapshotUpdateReason, type BattleDefenseStore } from './battle-defense-state.ts';
import { TEAM_STATE_KEY } from '../features/buff-simulator/frontend/storage-keys.ts';
import { loadTeamDefenseDataRevision, loadTeamDefenseReferences, type TeamDefenseDraft } from './team-defense-loader.ts';

const percentageText = (value: number, places: number) => (value * 100).toFixed(places).replace(/0+$/, '').replace(/\.$/, '');
const setText = (node: Element, text: string) => {
  if (node.textContent !== text) node.textContent = text;
};
const shown = (value: number | null, places = 4) => value === null ? '—' : percentageText(value, places) + '%';

const titles = ['裝備無視防禦', '裝備以外的破防來源', '最終有效破防率'];
const summaryMarkup = `<summary><span class="defense-title">戰鬥破防設定</span><span class="defense-summary-values">${titles.map(title => `<span><span>${title}</span><strong></strong></span>`).join('')}</span></summary>`;
function controlsMarkup() {
  return `
    <div class="defense-body"><p>設定裝備以外的破防來源，並與目前配裝的無視防禦合併計算。</p>
      <div class="mode-switch" role="tablist" aria-label="破防輸入模式">
        <button type="button" role="tab" data-defense-mode="manual">直接輸入</button>
        <button type="button" role="tab" data-defense-mode="sources">逐項設定</button>
      </div>
      <div data-defense-panel="manual" role="tabpanel"><label>裝備以外來源總破防率（%）<input type="text" inputmode="decimal" data-defense-manual aria-label="裝備以外來源總破防率（%）" autocomplete="off" spellcheck="false"></label><p class="defense-note">不包含裝備提供的無視防禦。</p></div>
      <div data-defense-panel="sources" role="tabpanel" hidden></div>
      <p id="battle-defense-error" class="defense-error" role="status"></p><dl class="defense-totals">${titles.map(title => `<div><dt>${title}</dt><dd></dd></div>`).join('')}</dl><p class="defense-note defense-additive-info"></p><p class="defense-note">此區塊獨立保存，不包含在匯入匯出設定中且不受復原、重做按鈕影響</p>
    </div>`;
}

function sourceControlsMarkup() {
  return `
        <div class="defense-sources"></div>
        <button type="button" class="site-button" data-defense-add>＋ 新增破防來源</button>
        <div data-defense-legacy hidden><p class="defense-note"></p><button type="button" class="site-button" data-defense-restore>加入舊版保留的手動來源</button></div>
        <details class="defense-reference"><summary>從隊伍配置引用</summary><p>從已保存的隊伍配置引用破防率快照；隊伍變更不會自動覆寫目前快照。</p><div class="mode-switch" role="tablist" aria-label="準備引用的隊伍模式"><button type="button" role="tab" data-reference-mode="single" id="battle-defense-reference-single" aria-controls="battle-defense-reference-options">單隊配置</button><button type="button" role="tab" data-reference-mode="challenge" id="battle-defense-reference-challenge" aria-controls="battle-defense-reference-options">挑戰雙隊配置</button></div><div id="battle-defense-reference-options" role="tabpanel"><p class="defense-reference-status" role="status"></p><label class="defense-target" hidden>引用目標<select aria-label="引用隊伍目標"><option value="">請選擇引用目標</option><option value="firstTeam">第一隊</option><option value="secondTeam">第二隊</option><option value="sharedArena">雙隊共用場地</option></select></label><button type="button" class="site-button" data-defense-import>引用隊伍增益破防量</button></div><p class="defense-import-status" role="status"></p></details>
        <p class="defense-note">請只填入可以同時生效的獨立破防來源，並避免重複計入已包含於隊伍引用內的相同破防效果。</p>
        <p class="defense-note">技能特性若只適用特定技能，計算結果僅適用相同條件，不代表所有技能均享有該破防。</p>`;
}

/** 收合時仍需同步摘要。展開後保留輸入框、游標和未完成的編輯。 */
export function createBattleDefenseEditor(store: BattleDefenseStore, teamUrl: URL,
  preferredOpen: (key: string, fallback: boolean) => boolean) {
  const root = document.createElement('details');
  root.className = 'global-source-panel battle-defense';
  root.dataset.disclosureKey = 'battle-defense-context';
  root.open = preferredOpen(root.dataset.disclosureKey, false);
  root.innerHTML = root.open ? summaryMarkup + controlsMarkup() : summaryMarkup;
  const summary = root.querySelectorAll('.defense-summary-values strong');
  let details: NodeListOf<Element> | undefined;
  let additiveInfo: Element | undefined;
  let equipment: number[] = [];
  let renderedRate: number | null | undefined, renderedAdditive: number | null | undefined;
  const renderTotals = (equipmentChanged = false) => {
    const rate = store.rate, additive = store.defenseIgnoreAdditive;
    if (!equipmentChanged && rate === renderedRate && additive === renderedAdditive) return;
    renderedRate = rate; renderedAdditive = additive;
    const displayRates = (values: number[]) => !values.length ? '—' : values.every(v => v === values[0]) ? shown(values[0]) : values.map((v, i) => `${i === 0 ? '下衣' : '強/排褲'} ${shown(v)}`).join('／');
    let effective = '—';
    try { if (rate !== null && additive !== null) effective = displayRates(equipment.map(value => combineDefenseRates(value, rate, additive))); } catch { effective = '無法計算'; }
    const equipmentText = displayRates(equipment);
    if (additiveInfo) setText(additiveInfo, additive && equipment.length
      ? `原始裝備 ${equipmentText} + 隊伍無視防禦加算 ${shown(additive)} = 加算後 ${displayRates(equipment.map(value => value + additive))}` : '');
    const values = [equipmentText, shown(rate), effective];
    values.forEach((value, i) => {
      setText(summary[i], value);
      if (details) setText(details[i], value);
    });
  };

  function mount() {
    details = root.querySelectorAll('.defense-totals dd');
    additiveInfo = root.querySelector('.defense-additive-info')!;
    renderedRate = undefined;
    return bindControls(root, store, teamUrl, renderTotals);
  }
  let release: () => void;
  function firstOpen() {
    if (!root.open) return;
    root.removeEventListener('toggle', firstOpen);
    release();
    root.insertAdjacentHTML('beforeend', controlsMarkup());
    release = mount();
  }
  if (!root.open) {
    renderTotals();
    release = store.subscribe(() => renderTotals());
    root.addEventListener('toggle', firstOpen);
  } else release = mount();

  return {
    root,
    setEquipment(values: number[]) {
      if (values.length === equipment.length && values.every((value, i) => value === equipment[i])) return;
      equipment = values.slice();
      renderTotals(true);
    },
    dispose() {
      root.removeEventListener('toggle', firstOpen);
      release();
    },
  };
}

function bindControls(root: HTMLDetailsElement, store: BattleDefenseStore, teamUrl: URL, renderTotals: () => void) {
  const manual = root.querySelector<HTMLInputElement>('[data-defense-manual]')!;
  let sourceArea: HTMLElement | undefined;
  const error = root.querySelector<HTMLElement>('.defense-error')!;
  let describedInput: HTMLInputElement | undefined;
  const showError = (message: string, input?: HTMLInputElement) => {
    if (input !== describedInput) {
      describedInput?.removeAttribute('aria-describedby');
      input?.setAttribute('aria-describedby', error.id);
      describedInput = input;
    }
    setText(error, message);
  };
  type ReferenceMode = 'single' | 'challenge';
  let importStatus: HTMLElement, target: HTMLSelectElement, importButton: HTMLButtonElement;
  let referenceTabs: HTMLButtonElement[], referenceStatus: HTMLElement;
  // Only a preselection hint; actual imports use the simulator's validated parser.
  type TeamHint = TeamDefenseDraft & { mode?: string; single?: boolean; challenge?: boolean; revision?: string };
  let lastHint: TeamHint | undefined;
  const savedReference = () => {
    let raw: string | null;
    try { raw = localStorage.getItem(TEAM_STATE_KEY); }
    catch { return; }
    if (lastHint?.raw === raw) return lastHint;
    const hint: TeamHint = { raw };
    if (raw) {
      try {
        const saved = JSON.parse(raw);
        hint.mode = saved?.mode;
        if (saved?.version === 1) {
          const hasMembers = (names: unknown) => Array.isArray(names) && names.some(name => typeof name === 'string' && name.trim());
          hint.single = hasMembers(saved.membersByTeam?.single);
          hint.challenge = hasMembers(saved.membersByTeam?.first) || hasMembers(saved.membersByTeam?.second);
        }
      } catch { /* An invalid roster has no selectable teams. */ }
    }
    lastHint = hint;
    return hint;
  };
  const currentTeam = () => findTeamDefenseSource(store.value.sources);
  let referenceMode: ReferenceMode = 'single';
  const referenceTargets: Record<ReferenceMode, string> = { single: 'single', challenge: '' };
  let renderedTeam: ReturnType<typeof currentTeam>, renderedMode: typeof store.value.mode | undefined;
  let importRequest = 0;
  const cancelImport = () => { importRequest++; importButton.disabled = false; importStatus.textContent = ''; };
  const targetLabels: Record<string, string> = { single: '單隊', firstTeam: '第一隊', secondTeam: '第二隊', sharedArena: '雙隊共用場地' };
  let displayedMode: ReferenceMode | undefined;
  const renderReferenceSelection = (saved = savedReference()) => {
    if (displayedMode !== referenceMode) {
      displayedMode = referenceMode;
      referenceTabs.forEach(button => {
        const selected = button.dataset.referenceMode === referenceMode;
        button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1;
      });
      root.querySelector('#battle-defense-reference-options')!.setAttribute('aria-labelledby', 'battle-defense-reference-' + referenceMode);
      target.parentElement!.hidden = referenceMode === 'single';
    }
    const selection = referenceMode === 'challenge' ? referenceTargets.challenge : '';
    if (target.value !== selection) target.value = selection;
    const label = referenceMode === 'single' ? '單隊配置' : '挑戰雙隊配置';
    const hasMembers = saved?.[referenceMode];
    setText(referenceStatus, hasMembers === undefined
      ? '目前沒有可引用的有效隊伍配置。請先至隊伍增益模擬完成設定。'
      : !hasMembers ? `目前尚無已保存的${label}。`
      : `準備引用：${label}${referenceMode === 'challenge' ? ' · ' + (targetLabels[referenceTargets.challenge] ?? '請選擇引用目標') : ''}。按下引用後才生效。`);
  };
  const rows = new Map<string, {
    row: HTMLElement; name: HTMLInputElement; percentage: HTMLInputElement; remove: HTMLButtonElement;
    position?: number;
  }>();
  const percentages = new WeakMap<HTMLInputElement, { value: string; start: number | null; end: number | null }>();
  const rememberPercentage = (input: HTMLInputElement) => percentages.set(input, { value: input.value, start: input.selectionStart, end: input.selectionEnd });
  // 有未完成的小數時，只更新編輯中的欄位。切換模式或重建來源時才逐欄同步。
  function syncPercentage(input: HTMLInputElement) {
    rememberPercentage(input);
    const active = input === manual ? store.value.mode === 'manual' : store.value.mode === 'sources';
    const invalid = active && store.rate === null && !store.hasReadError
      && input.value.trim() !== '' && parseDefensePercentage(input.value) === null;
    if (invalid === input.hasAttribute('aria-invalid')) return;
    if (invalid) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
  function syncError() {
    // 多筆未完成時，依畫面順序讓第一筆朗讀錯誤說明。
    const first = store.rate === null ? root.querySelector<HTMLInputElement>('input[aria-invalid="true"]') : null;
    showError(store.error, first ?? undefined);
  }
  const isPercentageInput = (target: EventTarget | null): target is HTMLInputElement => target instanceof HTMLInputElement && !target.readOnly && target.matches('[data-defense-manual], [data-source-percentage]');
  const rejectedPercentage = (input: HTMLInputElement) => showError('請只輸入 0～100 的數字與小數點，最多八位小數，不需輸入 %；未接受的內容不會變更原值。', input);
  const canInsertPercentage = (input: HTMLInputElement, text: string) => isDefensePercentageDraft(
    input.value.slice(0, input.selectionStart ?? 0) + text + input.value.slice(input.selectionEnd ?? input.value.length));
  root.addEventListener('beforeinput', event => {
    if (!isPercentageInput(event.target)) return;
    const input = event as InputEvent;
    rememberPercentage(event.target);
    if (input.inputType.startsWith('insert') && input.data !== null && !canInsertPercentage(event.target, input.data)) {
      event.preventDefault(); rejectedPercentage(event.target);
    }
  });
  root.addEventListener('paste', event => {
    if (!isPercentageInput(event.target)) return;
    const text = (event as ClipboardEvent).clipboardData?.getData('text/plain');
    rememberPercentage(event.target);
    if (text !== undefined && !canInsertPercentage(event.target, text)) { event.preventDefault(); rejectedPercentage(event.target); }
  });
  let currentDataRevision: string | undefined, checkedSnapshotRevision: string | undefined;
  let versionRequest: Promise<string> | undefined, disposed = false, versionCheckFailed = false;
  const updateSnapshotNotice = (saved = savedReference()) => {
    const team = currentTeam();
    if (!team) return;
    const snapshotStatus = rows.get(team.id)?.row.querySelector<HTMLElement>('.defense-snapshot-status');
    if (!snapshotStatus) return;
    const { snapshot } = team;
    const sourceRevision = saved ? saved.revision ??= teamRevision(saved.raw) : snapshot.sourceRevision;
    const reason = teamSnapshotUpdateReason(snapshot, sourceRevision, currentDataRevision);
    setText(snapshotStatus, reason === 'data' ? '隊伍效果資料已有更新，請重新引用破防量。目前仍使用原快照。'
      : reason === 'team' ? '隊伍配置已有更新，可重新引用破防量。目前仍使用原快照。'
      : versionCheckFailed ? '目前無法確認隊伍效果資料版本，仍使用原快照；可稍後重新引用。' : '');
  };
  const checkSnapshotVersion = async (force = false) => {
    const snapshot = currentTeam()?.snapshot;
    if (!snapshot || disposed || versionRequest || (!force && checkedSnapshotRevision === snapshot.dataRevision)) return;
    checkedSnapshotRevision = snapshot.dataRevision;
    const request = loadTeamDefenseDataRevision(teamUrl);
    versionRequest = request;
    try {
      const revision = await request;
      if (disposed || versionRequest !== request) return;
      currentDataRevision = revision;
      versionCheckFailed = false;
    } catch {
      if (disposed || versionRequest !== request) return;
      versionCheckFailed = true;
    } finally {
      if (versionRequest === request) versionRequest = undefined;
    }
    if (root.open && store.value.mode === 'sources') updateSnapshotNotice();
  };

  const renderSources = (sourceArea: HTMLElement, modeChanged: boolean) => {
    const value = store.value;
    const team = currentTeam();
    const teamChanged = team?.id !== renderedTeam?.id || (team?.snapshot !== renderedTeam?.snapshot
      && JSON.stringify(team?.snapshot) !== JSON.stringify(renderedTeam?.snapshot));
    // Keep the saved input order for calculation; only the view puts the team last.
    const visibleSources = team ? [...value.sources.filter(source => source !== team), team] : value.sources;
    if (rows.size) {
      const sourceIds = new Set(visibleSources.map(source => source.id));
      for (const [id, { row }] of rows) if (!sourceIds.has(id)) { row.remove(); rows.delete(id); }
    }
    visibleSources.forEach((source, i) => {
      let controls = rows.get(source.id);
      if (!controls || controls.row.dataset.sourceKind !== source.kind) {
        controls?.row.remove();
        const row = document.createElement('div'); row.className = 'defense-source-row';
        row.dataset.sourceId = source.id; row.dataset.sourceKind = source.kind;
        row.innerHTML = '<input type="text" data-source-name placeholder="破防來源名稱（選填）"><input type="text" inputmode="decimal" data-source-percentage placeholder="破防率（%）"><button type="button" data-source-remove>×</button>';
        const percentage = row.querySelector<HTMLInputElement>('[data-source-percentage]')!;
        if (source.kind === 'team') {
          percentage.readOnly = true;
          row.insertAdjacentHTML('beforeend', '<div class="defense-team-info defense-note"><p class="defense-team-classes"></p><p class="defense-team-options"></p><p class="defense-team-additive"></p><p class="defense-team-sources"></p><p class="defense-import-status defense-snapshot-status" role="status"></p></div>');
        }
        controls = { row, percentage, name: row.querySelector<HTMLInputElement>('[data-source-name]')!, remove: row.querySelector('button')! };
        rows.set(source.id, controls);
      }
      const { row, name, percentage, remove } = controls;
      if (sourceArea.children[i] !== row) sourceArea.insertBefore(row, sourceArea.children[i] ?? null);
      if (source.kind === 'team') {
        // 增刪手動來源不會改變隊伍快照。自訂名稱可獨立更新。
        if (!teamChanged) {
          const displayName = source.name ?? name.placeholder;
          if (name.value !== displayName) name.value = displayName;
          return;
        }
        const { snapshot } = source;
        const label = snapshot.mode === 'single' ? '單隊配置' : '挑戰雙隊 · ' + targetLabels[snapshot.target];
        const defaultName = '隊伍引用 · ' + label;
        name.placeholder = defaultName;
        name.setAttribute('aria-label', '隊伍引用的顯示名稱 · ' + label);
        percentage.setAttribute('aria-label', '隊伍快照破防率（%，唯讀）');
        remove.setAttribute('aria-label', '刪除隊伍引用');
        const displayName = source.name ?? defaultName;
        if (name.value !== displayName) name.value = displayName;
        const formattedRate = percentageText(snapshot.rate, 12);
        if (percentage.value !== formattedRate) percentage.value = formattedRate;
        const contributions = snapshot.contributions;
        const groups = [
          ['class', '.defense-team-classes', '職業'],
          ['loadout', '.defense-team-options', '配置效果'],
          ['defense-ignore', '.defense-team-additive', '裝備無視防禦加算'],
        ] as const;
        for (const [category, selector, heading] of groups) {
          const items = contributions?.filter(item => item.category === category).map(item => item.label + ' ' + shown(item.rate, 12)) ?? [];
          if (!contributions && category === 'defense-ignore') items.push(...(snapshot.defenseIgnoreSources ?? []));
          setText(row.querySelector(selector)!, items.length ? heading + '：' + items.join('、') : '');
        }
        const legacy = snapshot.sources?.join('、');
        setText(row.querySelector('.defense-team-sources')!, contributions
          ? contributions.some(item => item.category !== 'defense-ignore') ? '' : '無額外破防來源'
          : (legacy ? '引用來源：' + legacy + '。' : '') + '舊快照未保存個別百分比，重新引用後可查看。');
        return;
      }
      if (controls.position !== i) {
        controls.position = i;
        name.setAttribute('aria-label', '破防來源 ' + (i + 1) + ' 名稱（選填）');
        percentage.setAttribute('aria-label', '破防來源 ' + (i + 1) + ' 破防率（%）');
        remove.setAttribute('aria-label', '刪除破防來源 ' + (i + 1));
      }
      if (name.value !== source.name) name.value = source.name;
      if (percentage.value !== source.percentage) percentage.value = source.percentage;
      syncPercentage(percentage);
    });
    const legacy = root.querySelector<HTMLElement>('[data-defense-legacy]')!;
    const legacyCount = value.legacyManualSources?.length ?? 0;
    if (legacy.hidden !== (legacyCount === 0)) legacy.hidden = legacyCount === 0;
    if (legacyCount) setText(legacy.querySelector('p')!, '已保留舊版隊伍模式中未生效的 ' + legacyCount + ' 筆手動來源。按下加入後才納入計算。');
    renderedTeam = team;
    if (teamChanged || modeChanged) {
      if (renderedMode !== undefined) cancelImport();
      if (teamChanged && team) {
        referenceMode = team.snapshot.mode;
        referenceTargets[referenceMode] = team.snapshot.target;
      }
      if (root.open && value.mode === 'sources') refreshSnapshotVersion();
      else lastHint = undefined;
      setText(importButton, team ? '重新引用' : '引用隊伍增益破防量');
    }
  };

  const render = () => {
    const value = store.value;
    const modeChanged = renderedMode !== value.mode;
    if (modeChanged) {
      tabs.forEach((button, i) => {
        const active = button.dataset.defenseMode === value.mode;
        button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1;
        panels[i].hidden = !active;
      });
    }
    if (manual.value !== value.manualPercentage) manual.value = value.manualPercentage;
    syncPercentage(manual);
    if (!sourceArea && value.mode === 'sources') sourceArea = mountSources();
    if (sourceArea) renderSources(sourceArea, modeChanged);
    renderedMode = value.mode;
    syncError();
    renderTotals();
  };
  root.addEventListener('input', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.readOnly) return;
    if (isPercentageInput(input) && !isDefensePercentageDraft(input.value)) {
      const previous = percentages.get(input);
      input.value = previous?.value ?? '';
      input.setSelectionRange(previous?.start ?? input.value.length, previous?.end ?? input.value.length);
      rejectedPercentage(input); return;
    }
    if (input === manual) store.editField({ field: 'manualPercentage', text: input.value });
    else {
      const id = input.closest<HTMLElement>('[data-source-id]')?.dataset.sourceId;
      const isName = input.hasAttribute('data-source-name');
      if (!id) return;
      store.editField({ field: isName ? 'name' : 'percentage', id, text: input.value });
    }
  });
  root.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.dataset.referenceMode && button.dataset.referenceMode !== referenceMode) {
      cancelImport();
      referenceMode = button.dataset.referenceMode as ReferenceMode;
      renderReferenceSelection();
    }
    const mode = button.dataset.defenseMode;
    if (mode === 'manual' || mode === 'sources') store.selectMode(mode);
    if (button.hasAttribute('data-defense-add')) {
      const id = window.crypto.randomUUID();
      store.addManualSource(id);
      rows.get(id)?.name.focus();
    }
    if (button.hasAttribute('data-defense-restore')) {
      const first = store.restoreManualSources();
      if (first !== undefined) rows.get(first)?.name.focus();
    }
    if (button.hasAttribute('data-source-remove')) {
      const row = button.closest<HTMLElement>('[data-source-id]')!;
      const neighbor = row.nextElementSibling ?? row.previousElementSibling;
      store.removeSource(row.dataset.sourceId!);
      const next = neighbor?.querySelector<HTMLElement>('[data-source-name]') ?? root.querySelector<HTMLButtonElement>('[data-defense-add]')!;
      next.focus();
    }
  });
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-defense-mode]')];
  const panels = tabs.map(button => {
    const mode = button.dataset.defenseMode!; button.id = 'battle-defense-tab-' + mode; button.setAttribute('aria-controls', 'battle-defense-panel-' + mode);
    const panel = root.querySelector<HTMLElement>(`[data-defense-panel="${mode}"]`)!; panel.id = 'battle-defense-panel-' + mode; panel.setAttribute('aria-labelledby', button.id);
    return panel;
  });
  function bindTabKeys(buttons: HTMLButtonElement[]) {
    buttons[0].parentElement!.addEventListener('keydown', event => {
      const key = (event as KeyboardEvent).key;
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
      event.preventDefault(); const current = buttons.findIndex(t => t.getAttribute('aria-selected') === 'true');
      const index = key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 : (current + (key === 'ArrowLeft' ? buttons.length - 1 : 1)) % buttons.length;
      buttons[index].click(); buttons[index].focus();
    });
  }
  bindTabKeys(tabs);
  function changeTarget() {
    if (target.value === referenceTargets.challenge) return;
    cancelImport();
    referenceTargets.challenge = target.value; renderReferenceSelection();
  }
  async function importReference() {
    if (store.value.mode !== 'sources') return;
    const mode = referenceMode, selectedTarget = referenceTargets[mode];
    if (mode === 'challenge' && !selectedTarget) { importStatus.textContent = '請明確選擇第一隊、第二隊或雙隊共用場地，再按引用。'; target.focus(); return; }
    const restoreFocus = document.activeElement === importButton;
    const request = ++importRequest; importButton.disabled = true; importStatus.textContent = '正在讀取隊伍…';
    let imported = false;
    try {
      const refs = await loadTeamDefenseReferences(savedReference() ?? null, teamUrl, mode);
      if (request !== importRequest || disposed) return;
      const ref = refs.refs.find(ref => ref.target === selectedTarget);
      if (!ref) { importStatus.textContent = `目前尚無已保存的${targetLabels[selectedTarget] ?? '隊伍'}配置。`; target.focus(); return; }
      // Older checks may still be in flight when an explicit import completes.
      versionRequest = undefined;
      versionCheckFailed = false; currentDataRevision = checkedSnapshotRevision = refs.dataRevision;
      store.set({ ...store.value, sources: replaceTeamDefenseSource(store.value, { mode: refs.mode, target: ref.target, rate: ref.rate, contributions: ref.contributions,
        sourceRevision: refs.sourceRevision, dataRevision: refs.dataRevision, defenseIgnoreAdditive: ref.defenseIgnoreAdditive ?? 0, importedAt: new Date().toISOString() }) });
      imported = true;
      importStatus.textContent = '已引用破防率快照。隊伍變更後可按「重新引用」。';
    } catch (error) {
      if (request !== importRequest || disposed) return;
      importStatus.textContent = error instanceof Error && error.message.startsWith('目前') ? error.message : NO_TEAM;
    } finally {
      if (request === importRequest && !disposed) importButton.disabled = false;
      if (!disposed && root.open && (imported || request === importRequest) && restoreFocus && document.activeElement === document.body) {
        importButton.focus({ preventScroll: true });
      }
    }
  }
  const refreshSnapshotVersion = (event?: Event) => {
    if (!root.open || store.value.mode !== 'sources') return;
    if (event?.type === 'pageshow' && 'persisted' in event && event.persisted === false && !versionCheckFailed) return;
    const saved = savedReference();
    if (!displayedMode && !currentTeam() && saved?.mode === 'challenge') referenceMode = 'challenge';
    updateSnapshotNotice(saved);
    renderReferenceSelection(saved);
    // A roster write changes local team data, not the deployed catalog revision.
    if (event?.type !== 'storage') checkSnapshotVersion(!!event);
  };
  const stale = (event: StorageEvent) => {
    if (event.key === TEAM_STATE_KEY || event.key === null) refreshSnapshotVersion(event);
  };
  // 初次建立時已核對版本。收合期間跳過隊伍查詢，再次展開才同步。
  let wasOpen: boolean;
  const onToggle = (event: Event) => {
    if (root.open && !wasOpen) refreshSnapshotVersion(event);
    wasOpen = root.open;
  };
  // 直接輸入不需要逐項設定的欄位。首次切換或還原逐項設定時同步建立，之後沿用同一組控制項。
  function mountSources() {
    const panel = root.querySelector<HTMLElement>('[data-defense-panel="sources"]')!;
    panel.innerHTML = sourceControlsMarkup();
    importStatus = panel.querySelector<HTMLElement>('.defense-reference .defense-import-status')!;
    target = panel.querySelector<HTMLSelectElement>('.defense-target select')!;
    importButton = panel.querySelector<HTMLButtonElement>('[data-defense-import]')!;
    referenceTabs = [...panel.querySelectorAll<HTMLButtonElement>('[data-reference-mode]')];
    referenceStatus = panel.querySelector<HTMLElement>('.defense-reference-status')!;
    bindTabKeys(referenceTabs);
    target.addEventListener('change', changeTarget);
    importButton.addEventListener('click', importReference);
    window.addEventListener('storage', stale);
    window.addEventListener('pageshow', refreshSnapshotVersion);
    window.addEventListener('focus', refreshSnapshotVersion);
    wasOpen = root.open;
    root.addEventListener('toggle', onToggle);
    return panel.querySelector<HTMLElement>('.defense-sources')!;
  }
  const unsubscribe = store.subscribe(edit => {
    if (!edit) return render();
    const input = edit.field === 'manualPercentage' ? manual
      : rows.get(edit.id)?.[edit.field];
    // 尚未切換到逐項設定時，背景分頁的來源編輯只要保留在 store。
    if (input && input.value !== edit.text) input.value = edit.text;
    if (edit.field !== 'name') {
      if (input) syncPercentage(input);
      renderTotals();
    }
    if (store.error || error.firstChild) syncError();
  });
  render();
  return () => {
    disposed = true;
    importRequest++;
    unsubscribe();
    window.removeEventListener('storage', stale);
    window.removeEventListener('pageshow', refreshSnapshotVersion);
    window.removeEventListener('focus', refreshSnapshotVersion);
    root.removeEventListener('toggle', onToggle);
  };
}
