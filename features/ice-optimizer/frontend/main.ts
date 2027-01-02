import { migrateStoredBossDefense } from '../../buff-simulator/frontend/boss-defense-migration.ts';
import { rightIceCooldown, type CooldownSource } from '../../../frontend/right-ice-cooldown.ts';
import { legacyCatalogId } from '../../../frontend/legacy-catalog.ts';
import { catalogLabel, catalogIdentity, rightIceDisplayGroup } from '../../../frontend/catalog-identity.ts';
import { createBattleDefenseStore } from '../../../frontend/battle-defense-state.ts';
import { loadGameData, formatNumber } from '../../../frontend/data.ts';
import { renderFinalDamageNumber } from '../../../frontend/damage-number.ts';
import { readState, stateKey as savedStateKey } from '../../../frontend/state.ts';
import { stageIceOptimizerHandoff, takeIceOptimizerHandoff } from '../../../frontend/ice-optimizer-handoff.ts';
import type { GameData } from '../../../frontend/data.ts';
import type { LoadoutState } from '../../../frontend/state.ts';
import { createIceCandidateCheck, describeIceSearchStatus, findFeasibleIceOutfit, isThreeSetIceCandidate, sameDamage } from './search-shared.ts';
import type { IceProgress, IceResultAlternative, IceSearchResult } from './search-shared.ts';
import { cooldownStep, cooldownUpperBound, cooldownUnavailable, iceSeriesOrder, snapshotIceSearchConstraints } from './search-policy.ts';
import type { IceSearchConstraints } from './search-policy.ts';
import { readSearchSnapshot, searchSnapshot } from './search-snapshot.ts';

const battleDefense = createBattleDefenseStore(window);
let searchDefenseRate: number | null = 0;
let searchDefenseAdditive: number | null = 0;
const savedSearchKey = 'dab-ice-optimizer-result-v1';
const conditionsKey = 'dab-ice-optimizer-conditions-v2';
const status = document.querySelector<HTMLElement>('#optimizer-status')!;
const emptyLoadout = document.querySelector<HTMLElement>('#optimizer-empty')!;
const progress = document.querySelector<HTMLElement>('#optimizer-progress')!;
const results = document.querySelector<HTMLElement>('#optimizer-results')!;
const titleNumberFormatter = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 5 });
const startButton = document.querySelector<HTMLButtonElement>('#optimizer-start')!;
const cancelButton = document.querySelector<HTMLButtonElement>('#optimizer-cancel')!;
const clearButton = document.querySelector<HTMLButtonElement>('#optimizer-clear')!;
const minimumSelect = document.querySelector<HTMLSelectElement>('#minimum-cooldown')!;
const fixedSlot = document.querySelector<HTMLSelectElement>('#fixed-slot')!;
const fixedItem = document.querySelector<HTMLSelectElement>('#fixed-item')!;
const fixedAdd = document.querySelector<HTMLButtonElement>('#fixed-add')!;
const setSelect = document.querySelector<HTMLSelectElement>('#required-set')!;
const setAdd = document.querySelector<HTMLButtonElement>('#set-add')!;
const fixedList = document.querySelector<HTMLElement>('#fixed-list')!;
const setList = document.querySelector<HTMLElement>('#set-list')!;
const conditionStatus = document.querySelector<HTMLElement>('#constraint-status')!;
const conditionSummary = document.querySelector<HTMLElement>('#condition-summary')!;
const conditionSummaryStatus = document.querySelector<HTMLElement>('#condition-summary-status')!;
const conditionClear = document.querySelector<HTMLButtonElement>('#constraint-clear')!;
const seriesOptions = document.querySelector<HTMLElement>('#series-options')!;
const rangeClear = document.querySelector<HTMLButtonElement>('#range-clear')!;
const rangeCount = document.querySelector<HTMLElement>('#range-count')!;
let conditions: IceSearchConstraints = { requiredItemIds: {}, requiredSetEffectIds: [] };
let conditionsValid = false;
let worker: Worker | null = null;
let gameData: GameData | null = null;
let searchBaseRaw: string | null = null;
let searchBaseState: LoadoutState | null = null;
let resultValid = false;
let completedRevision: string | undefined;
let searchSequence = 0;
startButton.innerHTML = '<span class="optimizer-start-label">開始搜尋</span><span class="optimizer-start-feedback" aria-hidden="true"></span>';
const startFeedback = startButton.querySelector<HTMLElement>('.optimizer-start-feedback')!;
const setStartState = (state: 'idle' | 'running') => {
  if (startButton.dataset.searchState === state) return;
  startButton.dataset.searchState = state;
  startButton.setAttribute('aria-label', state === 'running' ? '搜尋中' : '開始搜尋');
  startFeedback.innerHTML = state === 'running'
    ? '<span class="optimizer-spinner"></span>搜尋中' : '';
};
const resetStartState = () => setStartState('idle');
function setDisabled(button: HTMLButtonElement, disabled: boolean) {
  if (button.disabled !== disabled) button.disabled = disabled;
}
function setText(element: HTMLElement, text: string) {
  if (element.textContent !== text) element.textContent = text;
}

const readSavedRaw = () => {
  try { return localStorage.getItem(savedStateKey); }
  catch { return null; }
};
const dataRevision = () => {
  const path = document.querySelector<HTMLMetaElement>('meta[name="game-data-url"]')?.content ?? '';
  return path.split('/').pop() ?? '';
};
const workerUrl = () => document.querySelector<HTMLMetaElement>('meta[name="optimizer-worker-url"]')?.content ?? '';
const searchRevision = () => `boss-defense-v2|${dataRevision()}|${workerUrl()}|defense:${battleDefense.rate}${battleDefense.defenseIgnoreAdditive ? "|ignore:" + battleDefense.defenseIgnoreAdditive : ""}`;
const setRunning = (running: boolean) => {
  if (running && startButton.dataset.searchState !== 'running') setStartState('running');
  else if (!running && startButton.dataset.searchState === 'running') setStartState('idle');
  setDisabled(startButton, running || !gameData || !conditionsValid || !emptyLoadout.hidden);
  setDisabled(cancelButton, !running);
  setDisabled(clearButton, running || (!results.childElementCount && !completedRevision));
};
const stopWorker = () => {
  worker?.terminate();
  worker = null;
  setRunning(false);
};
function invalidateResults() {
  if (!resultValid) return;
  resultValid = false;
  completedRevision = undefined;
  results.querySelectorAll<HTMLButtonElement>('.optimizer-apply').forEach(button => { button.disabled = true; });
}
const relativeGain = (value: number, baseline: number) => {
  if (!(baseline > 0)) return '—';
  const rounded = ((value / baseline - 1) * 100).toFixed(3);
  return (rounded === '-0.000' ? '0.000' : rounded) + '%';
};

const conditionKey = (value: IceSearchConstraints) => JSON.stringify(snapshotIceSearchConstraints(value));
function setupConditions(data: GameData) {
  const identity = catalogIdentity(data);
  const selections = identity.rightIceSelections;
  const labels = new Map(data.layout.slots.filter(slot => slot.selectionField).map(slot => [slot.selectionField!, slot.label]));
  const addOption = (select: HTMLSelectElement, label: string, value: string) => {
    const option = document.createElement('option'); option.textContent = label; option.value = value; select.add(option);
    return option;
  };
  const series = new Map<string, string>();
  for (const effect of data.rightIceSets.effects) if (effect.active && !series.has(effect.seriesId)) series.set(effect.seriesId, effect.id);
  const available = iceSeriesOrder(data).filter(id => series.has(id));
  const displaySeries = [...available].reverse();
  const slotOptions = selections.map(({ selectionField }) =>
    addOption(fixedSlot, labels.get(selectionField) ?? selectionField, selectionField));
  const setOptions = displaySeries.map(id => addOption(setSelect, identity.series.get(id)!.name, series.get(id)!));
  const defaults = displaySeries.filter(id => id !== 'ice-series-01');
  const notice = document.querySelector<HTMLElement>('#required-series-notice')!;
  conditions.allowedSeries ??= defaults;
  const boxes = displaySeries.map(name => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = name;
    input.addEventListener('change', () => {
      change({ ...conditions, allowedSeries: boxes.filter(box => box.checked).map(box => box.value) });
    });
    label.append(input, document.createTextNode(identity.series.get(name)!.name)); seriesOptions.append(label);
    return input;
  });
  rangeClear.disabled = !available.length;
  addOption(minimumSelect, '僅考慮傷害', '0');
  const upper = cooldownUpperBound(data);
  for (let value = cooldownStep; value <= upper; value += cooldownStep) {
    addOption(minimumSelect, `至少 ${value}%`, String(value));
  }
  minimumSelect.addEventListener('change', () => {
    const value = minimumSelect.value;
    if (value) change({ ...conditions, minimumCooldownReductionPct: Number(value) });
  });
  rangeClear.addEventListener('click', () => {
    change({ ...conditions, allowedSeries: boxes.every(box => box.checked) ? [] : available });
  });
  fixedSlot.addEventListener('change', refreshFixedItems);
  // Adding advances the selector. A double click must not also accept the next default option.
  fixedAdd.addEventListener('click', event => {
    if (event.detail > 1 || fixedAdd.disabled) return;
    change({ ...conditions, requiredItemIds: { ...conditions.requiredItemIds, [fixedSlot.value]: fixedItem.value } });
  });
  setAdd.addEventListener('click', event => {
    if (event.detail > 1 || setAdd.disabled) return;
    change({ ...conditions, requiredSetEffectIds: [...(conditions.requiredSetEffectIds ?? []), setSelect.value] });
  });
  conditionClear.addEventListener('click', () => change({
    requiredItemIds: {}, requiredSetEffectIds: [], allowedSeries: defaults,
  }));

  // 只取下已選的選項，解除時依原順序放回，保留尚未新增的選擇。
  function syncOptions(select: HTMLSelectElement, options: HTMLOptionElement[], excluded: Set<string>) {
    const previous = select.value;
    let next: HTMLOptionElement | null = null;
    for (let i = options.length - 1; i >= 0; i--) {
      const option = options[i];
      if (excluded.has(option.value)) {
        option.remove();
      } else {
        if (!option.parentNode) select.insertBefore(option, next);
        next = option;
      }
    }
    if (next && (!previous || excluded.has(previous))) select.selectedIndex = 0;
  }

  // 固定裝備與必選套效皆只會在尾端新增，移除時不重建其他列。
  function syncList(list: HTMLElement, keys: readonly string[], labelFor: (key: string) => string,
    action: string, onRemove: (key: string) => void) {
    for (const row of Array.from(list.children)) {
      if (!keys.includes(row.getAttribute('data-key')!)) row.remove();
    }
    for (let i = list.childElementCount; i < keys.length; i++) {
      const key = keys[i];
      const row = document.createElement('li');
      row.dataset.key = key;
      const label = document.createElement('span');
      label.textContent = labelFor(key);
      const remove = document.createElement('button');
      remove.type = 'button'; remove.textContent = action;
      remove.addEventListener('click', () => onRemove(key));
      row.append(label, remove); list.append(row);
    }
  }

  // 各部位共用同一組選項，最多只留選項最多的單一部位所需數量。
  const itemOptions: HTMLOptionElement[] = [];
  let itemSlot: string | undefined;
  function refreshFixedItems() {
    const slot = fixedSlot.value;
    if (slot !== itemSlot) {
      itemSlot = slot;
      const items = identity.fields.get(slot);
      const ordered = items ? [...items.values()].sort((a, b) =>
        rightIceDisplayGroup(a.item?.seriesId) - rightIceDisplayGroup(b.item?.seriesId)) : [];
      for (const [index, { id, label }] of ordered.entries()) {
        const option = itemOptions[index] ??= document.createElement('option');
        option.value = id;
        if (option.textContent !== label) option.textContent = label;
        if (!option.parentNode) fixedItem.add(option);
      }
      while (fixedItem.childElementCount > ordered.length) fixedItem.lastElementChild!.remove();
      if (ordered.length && fixedItem.selectedIndex !== 0) fixedItem.selectedIndex = 0;
    }
    fixedAdd.disabled = Object.keys(conditions.requiredItemIds ?? {}).length >= 11 || !fixedItem.value;
  }

  function refreshFixed() {
    const fixed = conditions.requiredItemIds ?? {};
    const fields = Object.keys(fixed);
    syncOptions(fixedSlot, slotOptions, new Set(fields));
    refreshFixedItems();
    document.querySelector<HTMLElement>('#fixed-count')!.textContent = `${fields.length}／11`;
    syncList(fixedList, fields, field => {
      const item = selections.some(entry => entry.selectionField === field) && identity.fields.get(field)?.get(fixed[field]);
      return `${labels.get(field) ?? field}：${item ? item.label : '無效裝備'}`;
    }, '解除', field => {
      const next = { ...conditions.requiredItemIds };
      delete next[field];
      change({ ...conditions, requiredItemIds: next });
    });
  }

  function refreshSets(selected: readonly string[]) {
    const excluded = new Set<string>();
    for (const id of selected) {
      const name = data.rightIceSets.effects.find(effect => effect.id === id)?.seriesId;
      if (name && series.has(name)) excluded.add(series.get(name)!);
    }
    syncOptions(setSelect, setOptions, excluded);
    setAdd.disabled = selected.length >= 3 || !setSelect.value;
    document.querySelector<HTMLElement>('#set-count')!.textContent = `${selected.length}／3`;
    syncList(setList, selected, id => {
      const name = data.rightIceSets.effects.find(effect => effect.id === id && effect.active)?.seriesId;
      return identity.series.get(name ?? '')?.name ?? `無效套效 ${id}`;
    }, '移除', id => change({ ...conditions, requiredSetEffectIds: conditions.requiredSetEffectIds?.filter(item => item !== id) }));
  }

  let selectedCount = 0;
  let invalidMinimum: HTMLOptionElement | undefined;
  function refresh(previous?: IceSearchConstraints) {
    const { allowedSeries: checked = defaults, requiredItemIds: fixed = {},
      requiredSetEffectIds: selected = [], minimumCooldownReductionPct: minimum = 0 } = conditions;
    if (!previous || checked !== previous.allowedSeries) {
      selectedCount = 0;
      for (const box of boxes) {
        const included = checked.includes(box.value);
        if (box.checked !== included) box.checked = included;
        if (included) selectedCount++;
      }
      setText(rangeClear, boxes.length && selectedCount === boxes.length ? '取消全選' : '全選');
      setText(rangeCount, `（已選 ${checked.length} 組）`);
    }
    const { minimumCooldownReductionPct: previousMinimum = 0 } = previous ?? {};
    if (!previous || minimum !== previousMinimum) {
      invalidMinimum?.remove();
      invalidMinimum = undefined;
      if (minimumSelect.value !== String(minimum)) minimumSelect.value = String(minimum);
      if (!Number.isFinite(minimum) || minimumSelect.selectedIndex < 0) {
        invalidMinimum = addOption(minimumSelect, '需求無效，請重新選擇', '');
        minimumSelect.value = '';
      }
    }
    // An unrelated condition change must not reset a pending item or replace focused controls.
    if (fixed !== previous?.requiredItemIds) refreshFixed();
    if (selected !== previous?.requiredSetEffectIds) refreshSets(selected);
    const fixedCount = Object.keys(fixed).length;
    setText(conditionSummary, `已選套裝 ${selectedCount}／${available.length} 組 · 固定 ${fixedCount} · 必選套效 ${selected.length}${minimum ? ` · 冷卻減少至少 ${minimum}%` : ''}`);
    if (selected !== previous?.requiredSetEffectIds || checked !== previous?.allowedSeries) {
      const autoSets = selected.map(id => data.rightIceSets.effects.find(effect => effect.active && effect.id === id)?.seriesId).filter((name): name is string => Boolean(name) && !checked.includes(name!));
      setText(notice, autoSets.length ? `必選套效納入：${autoSets.map(id => identity.series.get(id)!.name).join('、')}` : '');
    }
    setDisabled(conditionClear, minimum === 0 && !fixedCount && !selected.length
      && checked.length === defaults.length && defaults.every(name => checked.includes(name)));
  }

  // 以最後可行的穿搭為準。即使中間選過無解的門檻，調低後仍可沿用。
  function canReuseOutfit(next: IceSearchConstraints): boolean {
    if (!feasible) return false;
    const previous = feasible.conditions;
    if (next.requiredItemIds !== previous.requiredItemIds || next.requiredSetEffectIds !== previous.requiredSetEffectIds
      || next.fixedFields !== previous.fixedFields || next.fixedFields?.length) return false;
    const { minimumCooldownReductionPct: minimum = 0, allowedSeries } = next;
    if (!Number.isFinite(minimum) || minimum < 0 || minimum > upper || minimum % cooldownStep !== 0) return false;
    if (allowedSeries !== previous.allowedSeries && (!allowedSeries || !previous.allowedSeries
      || !allowedSeries.every(id => series.has(id)) || !previous.allowedSeries.every(id => allowedSeries.includes(id)))) return false;
    if (minimum <= (previous.minimumCooldownReductionPct ?? 0)) return true;
    const { choices, seriesIds } = feasible.outfit;
    feasible.cooldown ??= rightIceCooldown(data, choices, seriesIds);
    return minimum <= feasible.cooldown;
  }

  let currentKey = conditionKey(conditions);
  function change(next: IceSearchConstraints) {
    const key = conditionKey(next);
    if (key === currentKey) return;
    currentKey = key;
    if (feasible && canReuseOutfit(next)) feasible.conditions = next;
    const previous = conditions;
    conditions = next;
    if (worker) stopWorker();
    resetStartState();
    invalidateResults();
    try { sessionStorage.setItem(conditionsKey, JSON.stringify(conditions)); sessionStorage.removeItem(savedSearchKey); } catch { /* Storage is optional. */ }
    refresh(previous);
    validateConditions();
    setText(status, results.childElementCount
      ? '搜尋條件已變更；原結果僅供檢視，請重新搜尋後再套用。'
      : '搜尋條件已更新。');
  }
  refresh();
}

// 只保留目前這份草稿，搜尋前仍從儲存空間比對原文。
let draft: { raw: string; state: LoadoutState } | undefined;
function currentDraft(data: GameData, raw: string | null) {
  if (draft?.raw !== raw) {
    draft = undefined;
    if (raw) draft = { raw, state: readState(data.classes.classes.find(entry => entry.active)?.id ?? 'DaB', raw) };
  }
  return draft;
}

type FeasibleOutfit = Pick<IceResultAlternative, 'choices' | 'seriesIds'>;
let feasible: { conditions: IceSearchConstraints; outfit: FeasibleOutfit; cooldown?: number } | undefined;
function validateConditions(raw = readSavedRaw()) {
  if (!gameData) return;
  if (emptyLoadout.hidden !== Boolean(raw)) emptyLoadout.hidden = Boolean(raw);
  let current: ReturnType<typeof currentDraft>;
  try {
    current = currentDraft(gameData, raw);
    // 沿用目前部位時仍要核對草稿。條件有變就先檢查上次可行的穿搭，失效才重新找。
    if (conditions !== feasible?.conditions || conditions.fixedFields?.length) {
      const values = current?.state.values ?? {};
      const previous = (feasible?.cooldown ?? Infinity) < (conditions.minimumCooldownReductionPct ?? 0)
        ? undefined : feasible?.outfit;
      const outfit = findFeasibleIceOutfit(gameData, values, conditions, previous);
      if (!outfit) {
        if (conditions.minimumCooldownReductionPct) throw new RangeError(cooldownUnavailable);
        throw new RangeError('目前勾選系列、固定裝備與必選套效無法同時達成三組至少 3set，請調整搜尋條件。');
      }
      feasible = { conditions, outfit };
    }
    conditionsValid = true;
    setText(conditionStatus, '條件可成立');
  } catch (error) {
    conditionsValid = false;
    setText(conditionStatus, error instanceof Error ? error.message : '搜尋條件無法成立。');
  }
  if (conditionStatus.dataset.invalid !== String(!conditionsValid)) conditionStatus.dataset.invalid = String(!conditionsValid);
  setText(conditionSummaryStatus, conditionsValid ? '' : ' · 條件無法成立');
  setRunning(Boolean(worker));
  if (conditionsValid) return current;
}

interface AlternativeDisplayGroup {
  alternatives: IceResultAlternative[];
  differingField: string | null;
}

function groupSameSlotAlternatives(
  alternatives: IceResultAlternative[],
  fields: string[],
): AlternativeDisplayGroup[] {
  if (alternatives.length === 1) return [{ alternatives, differingField: null }];
  const remaining = new Set(alternatives);
  const groups: AlternativeDisplayGroup[] = [];
  for (const field of fields) {
    if (remaining.size < 2) break;
    const buckets = new Map<string, IceResultAlternative[]>();
    const sharedFields = fields.filter(candidate => candidate !== field);
    for (const alternative of remaining) {
      const sharedChoices = sharedFields.map(candidate => alternative.choices[candidate] ?? '');
      const key = JSON.stringify([alternative.seriesIds, sharedChoices]);
      const bucket = buckets.get(key) ?? [];
      bucket.push(alternative);
      buckets.set(key, bucket);
    }
    for (const bucket of buckets.values()) {
      if (bucket.length < 2 || bucket.every(item => item.choices[field] === bucket[0].choices[field])) continue;
      groups.push({ alternatives: bucket, differingField: field });
      bucket.forEach(alternative => remaining.delete(alternative));
    }
  }
  for (const alternative of remaining) groups.push({ alternatives: [alternative], differingField: null });
  return groups;
}

// UI identity uses outfit content, never its rank, damage or display label.
// Keep this separate from search ranking and persisted result data.
const controlOutfits = new WeakMap<HTMLElement, IceResultAlternative[]>();
const outfitKeys = new WeakMap<IceResultAlternative, string>();
function controlKeys(control: HTMLElement) {
  return controlOutfits.get(control)?.map(item => {
    let key = outfitKeys.get(item);
    if (!key) {
      key = JSON.stringify([
        Object.entries(item.choices).sort(([a], [b]) => a.localeCompare(b, 'en')),
        [...item.seriesIds].sort((a, b) => a.localeCompare(b, 'zh-Hant')),
      ]);
      outfitKeys.set(item, key);
    }
    return key;
  });
}

const pendingOutfits = new WeakMap<Element, () => void>();
function fillOutfit(detail: Element) {
  const build = pendingOutfits.get(detail);
  if (!build) return;
  build();
  pendingOutfits.delete(detail);
}

// 點擊或鍵盤啟用時先補齊內容。原生展開及排名更新後自動展開也走同一條路徑。
results.addEventListener('click', event => {
  const detail = event.target instanceof HTMLElement && event.target.closest('summary')?.parentElement;
  if (detail) fillOutfit(detail);
});
results.addEventListener('toggle', event => {
  const detail = event.target;
  if (detail instanceof HTMLElement && detail.hasAttribute('open')) fillOutfit(detail);
}, true);

function fillOutfitRows(data: GameData, labels: ReadonlyMap<string, string>, list: HTMLDListElement,
  group: AlternativeDisplayGroup, cooldowns: readonly { detail: string }[]) {
  const identity = catalogIdentity(data);
  const { alternatives, differingField: field } = group;
  const first = alternatives[0];
  const variantName = (item: IceResultAlternative) => (field && catalogLabel(data, field, item.choices[field])) || '未裝備';
  const rows: HTMLElement[] = [];
  const add = (label: string, value: string) => {
    const term = document.createElement('dt');
    term.textContent = label;
    const description = document.createElement('dd');
    description.textContent = value || '未裝備';
    rows.push(term, description);
  };
  for (const { selectionField } of identity.rightIceSelections) {
    const value = selectionField === field
      ? alternatives.map(item => variantName(item) + (item.isBaseline ? '（目前配裝）' : '')).join(' / ')
      : catalogLabel(data, selectionField, first.choices[selectionField]);
    add(labels.get(selectionField) ?? selectionField, value);
  }
  add('啟用套效', first.seriesIds.map(id => identity.series.get(id)!.name).join('、') || '無');
  const sameCooldown = cooldowns.every(entry => entry.detail === cooldowns[0].detail);
  add('冷卻減少', sameCooldown ? cooldowns[0].detail :
    alternatives.map((item, index) => `${variantName(item)}：${cooldowns[index].detail}`).join(' / '));
  list.append(...rows);
}

function preserveResultView() {
  const summaries = [...results.querySelectorAll<HTMLElement>('details[open] > summary')];
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && results.contains(active) ? active : null;
  if (!summaries.length && !focused) return;
  const openKeys = new Set(summaries.flatMap(summary => controlKeys(summary) ?? []));
  const focusKeys = focused ? controlKeys(focused) : undefined;
  // Anchor only a visible control or an expanded outfit being read. Geometry
  // reads stay before/after rendering, never interleaved with building cards.
  const visible = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  };
  const anchor = focused && visible(focused) ? focused : summaries.find(summary => visible(summary.parentElement!));
  const anchorKeys = anchor && controlKeys(anchor);
  const anchorTop = anchor?.getBoundingClientRect().top;
  return () => {
    const controls = [...results.querySelectorAll<HTMLElement>('summary, .optimizer-apply')];
    for (const summary of controls.filter(control => control.tagName === 'SUMMARY')) {
      const detail = summary.parentElement as HTMLDetailsElement;
      const open = (controlKeys(summary) ?? []).some(key => openKeys.has(key));
      if (open) fillOutfit(detail);
      if (detail.open !== open) detail.open = open;
    }
    const counterpart = (keys: string[] | undefined, tag: string | undefined) => {
      for (const key of keys ?? []) {
        const control = controls.find(control => control.tagName === tag
          && controlKeys(control)?.includes(key));
        if (control) return control;
      }
    };
    if (focused) {
      const target = counterpart(focusKeys, focused.tagName);
      if (!target) {
        status.tabIndex = -1;
        status.focus({ preventScroll: true });
      } else if (target !== document.activeElement) target.focus({ preventScroll: true });
    }
    const nextAnchor = counterpart(anchorKeys, anchor?.tagName);
    if (nextAnchor && anchorTop !== undefined) {
      const delta = nextAnchor.getBoundingClientRect().top - anchorTop;
      if (delta) window.scrollBy({ top: delta, behavior: 'instant' });
    }
  };
}

interface ResultCard {
  node: HTMLElement;
  lists: HTMLDListElement[];
  rank: number;
  damage: number;
  alternatives: IceResultAlternative[];
  baselineBest: boolean;
}

let displayed: {
  baseline: HTMLElement;
  baselineDamage: number;
  baselineCooldown: number;
  baselineInScope: boolean;
  labels: Map<string, string>;
  running: boolean;
  cards: ResultCard[];
} | undefined;

function clearResults() {
  displayed = undefined;
  results.replaceChildren();
}

// 背景搜尋每次傳回新物件。穿搭及套用時的精確傷害都相同，才能沿用按鈕。
function sameOutfits(previous: IceResultAlternative[], next: IceResultAlternative[]) {
  return previous.length === next.length && previous.every((item, index) => {
    const other = next[index];
    if (item.damage !== other.damage || item.isBaseline !== other.isBaseline
      || item.seriesIds.length !== other.seriesIds.length
      || !item.seriesIds.every((id, i) => id === other.seriesIds[i])) return false;
    const fields = Object.keys(item.choices);
    return fields.length === Object.keys(other.choices).length
      && fields.every(field => item.choices[field] === other.choices[field]);
  });
}

// 搜尋結束時才取得屬性差異。保留原穿搭、冷卻明細和套用按鈕，只更新清單下方的說明。
function showDifferences(data: GameData, list: Element, group: AlternativeDisplayGroup) {
  const previous = list.nextElementSibling;
  if (previous?.tagName === 'H3') {
    previous.nextElementSibling?.remove();
    previous.remove();
  }
  const rows = group.alternatives.filter(item => item.attributeChanges);
  if (!rows.length) return;
  const heading = document.createElement('h3');
  heading.textContent = '與比較基準的屬性差異';
  const field = group.differingField;
  if (!field || rows.every(row => row.attributeChanges === rows[0].attributeChanges)) {
    const text = document.createElement('p');
    text.className = 'optimizer-caveat';
    text.textContent = rows[0].attributeChanges!;
    list.after(heading, text);
  } else {
    const differences = document.createElement('ul');
    differences.className = 'optimizer-variant-differences';
    for (const row of rows) {
      const item = document.createElement('li');
      const name = catalogLabel(data, field, row.choices[field]) || '未裝備';
      item.textContent = `${name}：${row.attributeChanges}`;
      differences.append(item);
    }
    list.after(heading, differences);
  }
}

const rankLabel = (index: number, count: number) =>
  `第 ${index + 1} 名${count > 1 ? `（並列 ${count} 組）` : ''} · `;

function resultHeader(index: number, score: number, count: number, baselineDamage: number, baselineBest: boolean, running: boolean) {
  const header = document.createElement('div');
  header.className = 'optimizer-result-header';
  const title = document.createElement('h2');
  const damage = renderFinalDamageNumber(score, titleNumberFormatter);
  title.innerHTML = rankLabel(index, count) + damage;
  const gain = document.createElement('span');
  if (baselineBest) {
    const state = document.createElement('div');
    state.className = running ? 'optimizer-result-progress' : 'optimizer-result-state';
    gain.textContent = running
      ? '當前配裝為目前已知最佳解，搜尋仍在進行中…'
      : '當前配裝是目前已知最佳解';
    const detail = document.createElement('small');
    detail.textContent = running ? '尚未找到更高傷害配置' : '未找到更高傷害配置';
    state.append(gain, detail);
    header.append(title, state);
  } else {
    const relative = relativeGain(score, baselineDamage);
    gain.textContent = '相對目前配裝 ';
    const percentage = document.createElement('span');
    percentage.textContent = relative;
    if (relative.startsWith('-')) percentage.className = 'optimizer-loss';
    gain.append(percentage);
    if (index === 0) {
      const state = document.createElement('div');
      state.className = 'optimizer-result-state';
      const detail = document.createElement('small');
      detail.textContent = '當前已知最佳解';
      state.append(gain, detail);
      header.append(title, state);
    } else header.append(title, gain);
  }
  return header;
}

function createApplyButton(data: GameData, alternative: IceResultAlternative, text: string) {
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'site-button optimizer-apply';
  apply.disabled = !resultValid;
  apply.textContent = text;
  controlOutfits.set(apply, [alternative]);
  apply.addEventListener('click', () => {
    if (apply.disabled || !results.contains(apply)) return;
    if (!resultValid || !searchBaseRaw || readSavedRaw() !== searchBaseRaw || battleDefense.rate !== searchDefenseRate || battleDefense.defenseIgnoreAdditive !== searchDefenseAdditive) {
      status.textContent = '主頁配裝已變更；請重新搜尋後再套用。';
      return;
    }
    if (!searchBaseState || !isThreeSetIceCandidate(data, alternative.choices, alternative.seriesIds,
      conditions, searchBaseState.values)) {
      status.textContent = '此穿搭不符合目前搜尋條件，請重新搜尋。';
      return;
    }
    try {
      if (worker) stopWorker();
      stageIceOptimizerHandoff({
        format: 'ice-optimizer-selection', version: 2,
        baseRaw: searchBaseRaw, dataRevision: dataRevision(),
        choices: alternative.choices, seriesIds: alternative.seriesIds, expectedDamage: alternative.damage, externalDefenseBreakRate: searchDefenseRate ?? 0, defenseIgnoreAdditive: searchDefenseAdditive ?? 0,
      });
      try { location.assign('../'); }
      catch (error) { takeIceOptimizerHandoff(); throw error; }
      invalidateResults();
    } catch {
      status.textContent = '瀏覽器無法保留本次套用要求；原配裝未變更。';
    }
  });
  return apply;
}

function renderResults(data: GameData,
  search: Pick<IceSearchResult, 'baselineDamage' | 'baselineInScope' | 'results'>,
  base: LoadoutState, running = false) {
  const previous = displayed;
  const available = previous?.cards.slice() ?? [];
  const ranks = search.results.map((item, index) => {
    const alternatives = item.alternatives?.length ? item.alternatives : [item];
    const baselineBest = index === 0 && search.baselineInScope
      && alternatives.some(alternative => alternative.isBaseline)
      && !search.results.some(candidate => candidate.damage > search.baselineDamage
        && !sameDamage(candidate.damage, search.baselineDamage));
    const match = available.findIndex(card => card.damage === item.damage && sameOutfits(card.alternatives, alternatives));
    const retained = match < 0 ? undefined : available.splice(match, 1)[0];
    const differencesChanged = retained && alternatives.some((alternative, i) =>
      alternative.attributeChanges !== retained.alternatives[i].attributeChanges);
    return { damage: item.damage, alternatives, baselineBest, retained, differencesChanged };
  });
  const sameBaseline = previous?.baselineDamage === search.baselineDamage;
  if (previous && sameBaseline && previous.baselineInScope === search.baselineInScope && previous.running === running
    && !available.length && ranks.every(({ retained, differencesChanged }, index) => retained?.rank === index && !differencesChanged)) return;

  const restoreView = previous && preserveResultView();
  const identity = catalogIdentity(data);
  const ice = identity.rightIceSelections;
  const labels = previous?.labels ?? new Map(data.layout.slots
    .filter(slot => slot.selectionField)
    .map(slot => [slot.selectionField!, slot.label]));
  const fields = ice.map(entry => entry.selectionField);
  const describeCooldown = (outfit: IceResultAlternative) => {
    const sources: CooldownSource[] = [];
    const total = rightIceCooldown(data, outfit.choices, outfit.seriesIds, sources);
    const sets: string[] = [];
    const pieces: string[] = [];
    for (const source of sources) {
      if (source.effect) {
        const series = identity.series.get(source.effect.seriesId)!;
        sets.push(`${series.name}${source.effect.requiredPieces.count}set`);
      } else {
        const name = catalogLabel(data, source.field, source.sourceId);
        pieces.push(`${name} ${labels.get(source.field) ?? source.field}`);
      }
    }
    const names = [...sets, ...pieces];
    return { total, detail: names.length ? `${total}%　${names.join('、')}` : `${total}%` };
  };
  const cooldown = previous?.baselineCooldown ?? rightIceCooldown(data, base.values);
  const baseline = previous?.baseline ?? document.createElement('p');
  if (!sameBaseline) {
    baseline.className = 'optimizer-caveat optimizer-baseline';
    const baselineCooldown = document.createElement('span');
    baselineCooldown.textContent = `冷卻減少 ${cooldown}%`;
    baseline.replaceChildren(`目前配裝基準傷害：${formatNumber(search.baselineDamage)} `, baselineCooldown);
  }
  const cards: ResultCard[] = [];
  const nodes = [baseline];
  for (const [index, { damage, alternatives, baselineBest, retained, differencesChanged }] of ranks.entries()) {
    const card = retained?.node ?? document.createElement('article');
    const lists = retained?.lists ?? [];
    nodes.push(card);
    cards.push({ node: card, lists, rank: index, damage, baselineBest,
      alternatives: retained && !differencesChanged ? retained.alternatives : alternatives });
    if (retained) {
      if (sameBaseline && index > 0 && retained.rank > 0 && retained.rank !== index) {
        card.querySelector('h2')!.firstChild!.nodeValue = rankLabel(index, alternatives.length);
      } else if (!sameBaseline || retained.rank !== index || retained.baselineBest !== baselineBest
        || (baselineBest && previous?.running !== running)) {
        card.firstElementChild!.replaceWith(resultHeader(index, damage, alternatives.length, search.baselineDamage, baselineBest, running));
      }
      if (differencesChanged) {
        groupSameSlotAlternatives(alternatives, fields).forEach((group, i) => showDifferences(data, lists[i], group));
      }
      continue;
    }
    const header = resultHeader(index, damage, alternatives.length, search.baselineDamage, baselineBest, running);
    card.className = 'optimizer-result site-card';
    if (alternatives.length > 1) {
      const note = document.createElement('p');
      note.className = 'optimizer-caveat';
      note.textContent = '這些穿搭在完整傷害比較容差內為並列解，皆可使用。';
      card.append(header, note);
    } else card.append(header);

    const displayGroups = groupSameSlotAlternatives(alternatives, fields);
    for (const group of displayGroups) {
      const grouped = group.alternatives;
      const alternative = grouped[0];
      const detail = document.createElement('details');
      const summary = document.createElement('summary');
      const cooldowns = grouped.map(describeCooldown);
      const totals = [...new Set(cooldowns.map(entry => entry.total + '%'))];
      const preview = document.createElement('span');
      preview.className = 'optimizer-cooldown';
      preview.textContent = '冷卻減少 ' + totals.join(' / ');
      if (conditions.minimumCooldownReductionPct) {
        const minimum = document.createElement('small');
        minimum.textContent = `需求 ≥ ${conditions.minimumCooldownReductionPct}%`;
        preview.append(minimum);
      }
      controlOutfits.set(summary, grouped);
      const list = document.createElement('dl');
      lists.push(list);
      if (group.differingField) {
        const changedLabel = labels.get(group.differingField) ?? group.differingField;
        summary.textContent = `查看穿搭（${changedLabel}有 ${grouped.length} 種等傷害替代）`;
      } else {
        summary.textContent = alternatives.length > 1
          ? `方案 ${alternatives.indexOf(alternative) + 1}${alternative.isBaseline ? '（目前配裝）' : ''} · 查看完整穿搭`
          : alternative.isBaseline ? '查看目前配裝' : '查看完整穿搭';
      }
      summary.append(preview);
      detail.append(summary, list);
      pendingOutfits.set(detail, fillOutfitRows.bind(null, data, labels, list, group, cooldowns));
      showDifferences(data, list, group);
      if (group.differingField) {
        const applicable = grouped.filter(item => !item.isBaseline);
        if (applicable.length) {
          const actions = document.createElement('div');
          actions.className = 'optimizer-alternative-actions';
          for (const item of applicable) {
            const label = applicable.length > 1
              ? `套用「${catalogLabel(data, group.differingField, item.choices[group.differingField]) || '未裝備'}」` : '套用此穿搭';
            actions.append(createApplyButton(data, item, label));
          }
          detail.append(actions);
        }
      } else if (!alternative.isBaseline && alternatives.length > 1) {
        detail.append(createApplyButton(data, alternative, '套用此穿搭'));
      }
      card.append(detail);
      if (!alternative.isBaseline && alternatives.length === 1) card.append(createApplyButton(data, alternative, '套用此穿搭'));
    }
  }
  if (!search.results.length && !search.baselineInScope) {
    const note = document.createElement('p');
    note.className = 'optimizer-caveat';
    note.textContent = running
      ? '尚無優於目前配裝的合法推薦，搜尋仍在進行中…'
      : '尚無優於目前配裝的合法推薦；搜尋尚未窮舉。';
    if (conditions.minimumCooldownReductionPct && cooldown < conditions.minimumCooldownReductionPct) {
      note.textContent = running ? '尚未找到符合需求的配置，搜尋仍在進行中…' : '本輪搜尋未找到符合需求的配置。';
    }
    nodes.push(note);
  }
  // 保留仍在原位置的節點，僅移動或替換變動的名次。
  for (const [index, node] of nodes.entries()) {
    const current = results.children.item(index);
    if (current !== node) results.insertBefore(node, current);
  }
  while (results.childElementCount > nodes.length) results.lastElementChild!.remove();
  displayed = { baseline, labels, baselineDamage: search.baselineDamage, baselineCooldown: cooldown,
    baselineInScope: search.baselineInScope, running, cards };
  setRunning(Boolean(worker));
  restoreView?.();
}

// Warm only the worker's additional modules. The browser still resolves the
// worker's own imports normally if the HTTP cache or the early request fails.
let canWarmModules = false;
function prepareWorkerModules() {
  if (!canWarmModules || startButton.disabled || completedRevision) return;
  canWarmModules = false;
  for (const hint of document.querySelectorAll<HTMLMetaElement>('meta[name="optimizer-worker-dependency"]')) {
    void fetch(hint.content, { cache: 'force-cache' }).catch(() => {});
  }
}

function startSearch() {
  if (!gameData || worker) return;
  // The search is deterministic. An unchanged completed run can be reused until explicitly cleared.
  if (resultValid && completedRevision === searchRevision() && searchBaseRaw === readSavedRaw()) {
    const notice = '條件未變，沿用本次搜尋結果。';
    if (!progress.textContent?.startsWith(notice)) progress.prepend(notice);
    return;
  }
  resetStartState();
  const validated = validateConditions();
  if (!validated) return;
  const { raw, state } = validated;
  const searchConditions = snapshotIceSearchConstraints(conditions);
  const source = workerUrl();
  if (!source || !dataRevision()) {
    status.textContent = '正式搜尋資源尚未準備完成。';
    return;
  }
  if (readSavedRaw() !== raw) {
    status.textContent = '讀取配裝期間資料已變更，請重新開始搜尋。';
    return;
  }
  if (battleDefense.rate === null) { status.textContent = '戰鬥破防設定尚未完成，請先完成設定。'; return; }
  searchDefenseRate = battleDefense.rate; searchDefenseAdditive = battleDefense.defenseIgnoreAdditive;
  searchBaseRaw = raw;
  searchBaseState = state;
  resultValid = true;
  completedRevision = undefined;
  clearResults();
  try { sessionStorage.removeItem(savedSearchKey); } catch { /* Search remains usable without persistence. */ }
  progress.textContent = '';
  setRunning(false);
  status.textContent = '正在搜尋；計算會在背景執行，主頁配裝不會被修改。';
  try {
    const searchId = `${++searchSequence}:${searchRevision()}`;
    prepareWorkerModules();
    const current = new Worker(new URL(source, location.href), { type: 'module' });
    worker = current;
    setRunning(true);
    current.addEventListener('message', (event: MessageEvent<{
      type: 'progress' | 'complete' | 'error';
      searchId: string; progress?: IceProgress; result?: IceSearchResult; message?: string;
    }>) => {
      if (worker !== current || event.data.searchId !== searchId) return;
      if (readSavedRaw() !== searchBaseRaw || searchRevision() !== searchId.slice(searchId.indexOf(':') + 1)) {
        stopWorker();
        invalidateResults();
        status.textContent = '搜尋期間配裝或資料版本已變更；請重新搜尋後再套用。';
        return;
      }
      const message = event.data;
      if (message.type === 'progress' && message.progress) {
        const item = message.progress;
        progress.textContent = `完整傷害計算 ${formatNumber(item.evaluated + (item.completedEvaluated ?? 0))} 次；已搜尋 ${formatNumber(item.budgetUsed + (item.completedBudget ?? 0))} / 100,000；${item.strategy ?? 'A'}：${item.phase}；目前最佳傷害 ${item.bestDamage === null ? '尚未找到' : formatNumber(item.bestDamage)}。`;
        if (item.results && searchBaseState) {
          renderResults(gameData!, { baselineDamage: item.baselineDamage,
            baselineInScope: item.baselineInScope, results: item.results }, searchBaseState, true);
          status.textContent = '搜尋中；以下為目前已知的合法候選排名，尚未窮舉。';
        }
      } else if (message.type === 'complete' && message.result) {
        stopWorker();
        completedRevision = searchRevision();
        renderResults(gameData!, message.result, searchBaseState!);
        try {
          sessionStorage.setItem(savedSearchKey, JSON.stringify(searchSnapshot(completedRevision, raw, message.result)));
        } catch { /* Keep the visible result even when session storage is unavailable. */ }
        status.textContent = describeIceSearchStatus(message.result);
        progress.textContent = `完整傷害計算 ${formatNumber(message.result.evaluated)} 次；已搜尋 ${formatNumber(message.result.budgetUsed)} / 100,000。`;
      } else if (message.type === 'error') {
        stopWorker();
        status.textContent = message.message ?? '搜尋失敗。';
      }
    });
    current.addEventListener('error', () => {
      if (worker !== current) return;
      stopWorker();
      status.textContent = '搜尋背景程式無法載入或執行，請重新整理後重試。';
    });
    current.postMessage({ type: 'start', searchId, data: gameData, state, constraints: searchConditions, externalDefenseBreakRate: searchDefenseRate, defenseIgnoreAdditive: searchDefenseAdditive });
  } catch {
    stopWorker();
    status.textContent = '無法啟動背景搜尋；原配裝未變更。';
  }
}

startButton.addEventListener('pointerdown', event => {
  if (event.button === 0) prepareWorkerModules();
});
startButton.addEventListener('click', startSearch);
cancelButton.addEventListener('click', () => {
  if (!worker) return;
  stopWorker();
  resultValid = false;
  clearResults();
  progress.textContent = '';
  setRunning(false);
  status.textContent = '搜尋已取消；原配裝未變更。';
});
clearButton.addEventListener('click', () => {
  if (clearButton.disabled) return;
  clearResults();
  progress.textContent = '';
  searchBaseRaw = null;
  searchBaseState = null;
  invalidateResults();
  try { sessionStorage.removeItem(savedSearchKey); } catch { /* Storage may be unavailable. */ }
  status.textContent = '試算已清空；原配裝未變更。';
  setRunning(false);
});
window.addEventListener('pageshow', event => {
  if (event.persisted) validateConditions();
});
window.addEventListener('storage', event => {
  if (event.key !== savedStateKey && event.key !== null) return;
  if (worker) stopWorker();
  resetStartState();
  invalidateResults();
  status.textContent = results.childElementCount
    ? '配裝已變更。原試算仍可檢視，請重新搜尋後再套用。'
    : '配裝已更新。';
  validateConditions();
});

battleDefense.subscribeCalculation(() => {
  if (worker) stopWorker();
  invalidateResults();
  status.textContent = '戰鬥破防環境已變更；請重新搜尋後再套用。';
});

function validSavedCandidates(data: GameData, base: LoadoutState,
  result: Pick<IceSearchResult, 'results' | 'candidatePolicy' | 'baselineDamage'>, floorApplies: boolean, legacy: boolean) {
  if (!Array.isArray(result.results)) return false;
  if (!result.results.length) return true;
  const check = createIceCandidateCheck(data, base.values, result.candidatePolicy);
  const fieldCount = catalogIdentity(data).rightIceSelections.length;
  const valid = (item: IceResultAlternative, damage: number) => Number.isFinite(item.damage)
    && sameDamage(damage, item.damage)
    && (!floorApplies || item.damage >= result.baselineDamage || sameDamage(item.damage, result.baselineDamage))
    && item.choices && Object.keys(item.choices).length === fieldCount
    && Array.isArray(item.seriesIds) && check(item.choices, item.seriesIds);
  return result.results.every(item => Array.isArray(item.alternatives) && item.alternatives.length > 0
    && (!legacy || valid(item, item.damage)) && item.alternatives.every(alternative => valid(alternative, item.damage)));
}

function loadSavedSearch(data: GameData, raw: string | null) {
  try {
    const stored = sessionStorage.getItem(savedSearchKey);
    if (!stored) return;
    const saved = readSearchSnapshot(stored, searchRevision(), currentDraft(data, raw));
    if (saved?.result?.scope === 'three-set-3x3-bounded'
      && Number.isFinite(saved.result.baselineDamage)
      && typeof saved.result.baselineInScope === 'boolean'
      && saved.result.globallyOptimalProven === false
      && conditionKey(saved.result.candidatePolicy ?? {}) === conditionKey(conditions)) {
      const floorApplies = !conditions.minimumCooldownReductionPct
        || rightIceCooldown(data, saved.baseState.values) >= conditions.minimumCooldownReductionPct;
      if ((saved.result.baselineMeetsCooldown ?? true) === floorApplies
        && validSavedCandidates(data, saved.baseState, saved.result, floorApplies, saved.format === undefined)) return saved;
    }
    sessionStorage.removeItem(savedSearchKey);
  } catch { /* 無法還原時，仍可用目前配裝重新搜尋。 */ }
}

loadGameData(headers => {
  // The local no-store preview cannot reuse a page request in a worker.
  const policy = headers?.get('cache-control') ?? '';
  canWarmModules = /(?:^|,)\s*max-age\s*=\s*[1-9]/i.test(policy) && !/\bno-(store|cache)\b/i.test(policy);
}).then(data => {
  migrateStoredBossDefense();
  gameData = data;
  try {
    const current = sessionStorage.getItem(conditionsKey);
    const savedConditions = JSON.parse(current ?? sessionStorage.getItem('dab-ice-optimizer-conditions-v1') ?? 'null') as IceSearchConstraints | null;
    if (savedConditions && savedConditions.requiredItemIds && typeof savedConditions.requiredItemIds === 'object'
      && !Array.isArray(savedConditions.requiredItemIds)
      && Object.values(savedConditions.requiredItemIds).every(value => typeof value === 'string')
      && Array.isArray(savedConditions.requiredSetEffectIds)
      && savedConditions.requiredSetEffectIds.every(value => typeof value === 'string')) {
      conditions = { minimumCooldownReductionPct: savedConditions.minimumCooldownReductionPct,
        requiredItemIds: savedConditions.requiredItemIds, requiredSetEffectIds: savedConditions.requiredSetEffectIds,
        allowedSeries: Array.isArray(savedConditions.allowedSeries)
          ? savedConditions.allowedSeries.map(value => current === null ? String(legacyCatalogId(data.rightIceSets.selectionFields[0], value)) : value).filter(name => typeof name === 'string' && data.rightIceSets.effects.some(effect => effect.active && effect.seriesId === name))
          : undefined };
    }
  } catch { /* 無效的搜尋條件使用預設值。 */ }
  setupConditions(data);
  const raw = readSavedRaw();
  const saved = loadSavedSearch(data, raw);
  // 同一份草稿的合法排名已證明條件可行。過期或空白排名仍走一般檢查。
  if (saved && saved.baseRaw === raw && saved.result.results.length) {
    const { choices, seriesIds } = saved.result.results[0];
    feasible = { conditions, outfit: { choices, seriesIds } };
  }
  validateConditions(raw);
  status.textContent = raw ? '已讀取目前配裝，左冰維持原設定。' : '';
  if (!saved || !conditionsValid) return;
  try {
    searchBaseRaw = saved.baseRaw;
    searchBaseState = saved.baseState;
    searchDefenseRate = battleDefense.rate; searchDefenseAdditive = battleDefense.defenseIgnoreAdditive;
    resultValid = raw === saved.baseRaw;
    if (resultValid) completedRevision = saved.revision;
    renderResults(data, saved.result, saved.baseState);
    progress.textContent = `完整傷害計算 ${formatNumber(saved.result.evaluated)} 次；已搜尋 ${formatNumber(saved.result.budgetUsed ?? 0)} / ${saved.result.hybrid ? '100,000' : '50,000'}。`;
    status.textContent = resultValid
      ? `已還原試算結果。${describeIceSearchStatus(saved.result)}`
      : '已還原先前試算供檢視；配裝已變更，請重新搜尋後再套用。';
  } catch { /* Ignore an unavailable or invalid saved search. */ }
}).catch(error => {
  status.textContent = '無法讀取正式遊戲資料：' + (error instanceof Error ? error.message : '請重新整理後重試。');
});
