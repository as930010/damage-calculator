import { migrateStoredBossDefense } from '../../buff-simulator/frontend/boss-defense-migration.ts';
import { rightIceCooldown, type CooldownSource } from '../../../frontend/right-ice-cooldown.ts';
import { legacyCatalogId } from '../../../frontend/legacy-catalog.ts';
import { catalogLabel, catalogIdentity, rightIceDisplayGroup } from '../../../frontend/catalog-identity.ts';
import { createBattleDefenseStore } from '../../../frontend/battle-defense-state.ts';
import { loadGameData, formatNumber } from '../../../frontend/data.ts';
import { renderFinalDamageNumber } from '../../../frontend/damage-summary-view.ts';
import { readState, stateKey as savedStateKey } from '../../../frontend/state.ts';
import { stageIceOptimizerHandoff, takeIceOptimizerHandoff } from '../../../frontend/ice-optimizer-handoff.ts';
import type { GameData } from '../../../frontend/data.ts';
import type { LoadoutState } from '../../../frontend/state.ts';
import { describeIceSearchStatus, generateThreeSetStructures, isThreeSetIceCandidate, sameDamage } from './search-shared.ts';
import type { IceProgress, IceResultAlternative, IceSearchResult } from './search-shared.ts';
import { cooldownStep, cooldownUpperBound, cooldownUnavailable, iceSeriesOrder, requiredIceSetNames, snapshotIceSearchConstraints } from './search-policy.ts';
import type { IceSearchConstraints } from './search-policy.ts';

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
  startButton.dataset.searchState = state;
  startButton.setAttribute('aria-label', state === 'running' ? '搜尋中' : '開始搜尋');
  startFeedback.innerHTML = state === 'running'
    ? '<span class="optimizer-spinner"></span>搜尋中' : '';
};
const resetStartState = () => setStartState('idle');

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
  startButton.disabled = running || !gameData || !conditionsValid || !emptyLoadout.hidden;
  cancelButton.disabled = !running;
  clearButton.disabled = running || (!results.childElementCount && !completedRevision);
};
const stopWorker = () => {
  worker?.terminate();
  worker = null;
  setRunning(false);
};
function invalidateResults() {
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
  };
  const series = new Map<string, string>();
  for (const effect of data.rightIceSets.effects) if (effect.active && !series.has(effect.seriesId)) series.set(effect.seriesId, effect.id);
  const available = iceSeriesOrder(data).filter(id => series.has(id));
  const displaySeries = [...available].reverse();
  const defaults = displaySeries.filter(id => id !== 'ice-series-01');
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
    if (minimumSelect.value) change({ ...conditions, minimumCooldownReductionPct: Number(minimumSelect.value) });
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

  function refreshFixed() {
    const fixed = conditions.requiredItemIds ?? {};
    const previousSlot = fixedSlot.value;
    fixedSlot.replaceChildren();
    for (const entry of selections.filter(entry => !(entry.selectionField in fixed))) {
      addOption(fixedSlot, labels.get(entry.selectionField) ?? entry.selectionField, entry.selectionField);
    }
    if ([...fixedSlot.options].some(option => option.value === previousSlot)) fixedSlot.value = previousSlot;
    refreshFixedItems();
    document.querySelector<HTMLElement>('#fixed-count')!.textContent = `${Object.keys(fixed).length}／11`;
    fixedList.replaceChildren();
    for (const [field, id] of Object.entries(fixed)) {
      const item = selections.some(entry => entry.selectionField === field) && identity.fields.get(field)?.get(id);
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `${labels.get(field) ?? field}：${item ? item.label : '無效裝備'}`;
      const remove = document.createElement('button');
      remove.type = 'button'; remove.textContent = '解除';
      remove.addEventListener('click', () => {
        const next = { ...conditions.requiredItemIds };
        delete next[field];
        change({ ...conditions, requiredItemIds: next });
      });
      row.append(label, remove); fixedList.append(row);
    }
  }

  function refreshSets(selected: readonly string[]) {
    const chosenNames = new Set(selected.map(id => data.rightIceSets.effects.find(effect => effect.id === id)?.seriesId).filter(Boolean));
    const previousSet = setSelect.value;
    setSelect.replaceChildren();
    for (const name of displaySeries) if (!chosenNames.has(name)) addOption(setSelect, identity.series.get(name)!.name, series.get(name)!);
    if ([...setSelect.options].some(option => option.value === previousSet)) setSelect.value = previousSet;
    setAdd.disabled = selected.length >= 3 || !setSelect.value;
    document.querySelector<HTMLElement>('#set-count')!.textContent = `${selected.length}／3`;
    setList.replaceChildren();
    for (const id of selected) {
      const name = data.rightIceSets.effects.find(effect => effect.id === id && effect.active)?.seriesId;
      const row = document.createElement('li');
      const label = document.createElement('span'); label.textContent = identity.series.get(name ?? '')?.name ?? `無效套效 ${id}`;
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '移除';
      remove.addEventListener('click', () => change({ ...conditions, requiredSetEffectIds: selected.filter(item => item !== id) }));
      row.append(label, remove); setList.append(row);
    }
  }

  function refresh(previous?: IceSearchConstraints) {
    const { allowedSeries: checked = defaults, requiredItemIds: fixed = {},
      requiredSetEffectIds: selected = [], minimumCooldownReductionPct: minimum = 0 } = conditions;
    if (!previous || checked !== previous.allowedSeries) {
      for (const box of boxes) box.checked = checked.includes(box.value);
      rangeClear.textContent = boxes.length && boxes.every(box => box.checked) ? '取消全選' : '全選';
      rangeCount.textContent = `（已選 ${checked.length} 組）`;
    }
    if (!previous || minimum !== previous.minimumCooldownReductionPct) {
      minimumSelect.querySelector('option[value=""]')?.remove();
      minimumSelect.value = String(minimum);
      if (!Number.isFinite(minimum) || minimumSelect.selectedIndex < 0) {
        addOption(minimumSelect, '需求無效，請重新選擇', '');
        minimumSelect.value = '';
      }
    }
    // An unrelated condition change must not reset a pending item or replace focused controls.
    if (fixed !== previous?.requiredItemIds) refreshFixed();
    if (selected !== previous?.requiredSetEffectIds) refreshSets(selected);
    conditionSummary.textContent = `已選套裝 ${available.filter(name => checked.includes(name)).length}／${available.length} 組 · 固定 ${Object.keys(fixed).length} · 必選套效 ${selected.length}${minimum ? ` · 冷卻減少至少 ${minimum}%` : ''}`;
    const autoSets = selected.map(id => data.rightIceSets.effects.find(effect => effect.active && effect.id === id)?.seriesId).filter((name): name is string => Boolean(name) && !checked.includes(name!));
    const notice = document.querySelector<HTMLElement>('#required-series-notice')!;
    notice.textContent = autoSets.length ? `必選套效納入：${autoSets.map(id => identity.series.get(id)!.name).join('、')}` : '';
    conditionClear.disabled = minimum === 0 && !Object.keys(fixed).length && !selected.length
      && checked.length === defaults.length && defaults.every(name => checked.includes(name));
  }

  function change(next: IceSearchConstraints) {
    if (conditionKey(next) === conditionKey(conditions)) return;
    const previous = conditions;
    conditions = next;
    if (worker) stopWorker();
    resetStartState();
    invalidateResults();
    try { sessionStorage.setItem(conditionsKey, JSON.stringify(conditions)); sessionStorage.removeItem(savedSearchKey); } catch { /* Storage is optional. */ }
    refresh(previous);
    validateConditions();
    status.textContent = results.childElementCount
      ? '搜尋條件已變更；原結果僅供檢視，請重新搜尋後再套用。'
      : '搜尋條件已更新。';
  }
  refresh();
}

function refreshFixedItems() {
  if (!gameData) return;
  const items = catalogIdentity(gameData).fields.get(fixedSlot.value);
  fixedItem.replaceChildren();
  const ordered = items ? [...items.values()].sort((a, b) =>
    rightIceDisplayGroup(a.item?.seriesId) - rightIceDisplayGroup(b.item?.seriesId)) : [];
  for (const { id, label } of ordered) {
    const option = document.createElement('option');
    option.textContent = label; option.value = id; fixedItem.add(option);
  }
  fixedAdd.disabled = Object.keys(conditions.requiredItemIds ?? {}).length >= 11 || !fixedItem.value;
}

function validateConditions() {
  if (!gameData) return;
  const raw = readSavedRaw();
  emptyLoadout.hidden = Boolean(raw);
  let state: LoadoutState | undefined;
  try {
    requiredIceSetNames(gameData, conditions);
    state = readState(gameData.classes.classes.find(entry => entry.active)?.id ?? 'DaB');
    const { values } = state;
    const choices = Object.fromEntries(catalogIdentity(gameData).rightIceSelections
      .map(entry => [entry.selectionField, String(values[entry.selectionField] ?? '')]));
    if (!generateThreeSetStructures(gameData, choices, conditions, 1).seeds.length) {
      if (conditions.minimumCooldownReductionPct) throw new RangeError(cooldownUnavailable);
      throw new RangeError('目前勾選系列、固定裝備與必選套效無法同時達成三組至少 3set，請調整搜尋條件。');
    }
    conditionsValid = true;
    conditionStatus.textContent = '條件可成立';
  } catch (error) {
    conditionsValid = false;
    conditionStatus.textContent = error instanceof Error ? error.message : '搜尋條件無法成立。';
  }
  conditionStatus.dataset.invalid = String(!conditionsValid);
  conditionSummaryStatus.textContent = conditionsValid ? '' : ' · 條件無法成立';
  setRunning(Boolean(worker));
  if (conditionsValid && raw && state) return { raw, state };
}

interface AlternativeDisplayGroup {
  alternatives: IceResultAlternative[];
  differingField: string | null;
}

function groupSameSlotAlternatives(
  alternatives: IceResultAlternative[],
  fields: string[],
): AlternativeDisplayGroup[] {
  const remaining = new Set(alternatives);
  const groups: AlternativeDisplayGroup[] = [];
  for (const field of fields) {
    const buckets = new Map<string, IceResultAlternative[]>();
    for (const alternative of remaining) {
      const sharedChoices: [string, string][] = fields.filter(candidate => candidate !== field)
        .map(candidate => [candidate, alternative.choices[candidate] ?? '']);
      const key = JSON.stringify([alternative.seriesIds, sharedChoices]);
      const bucket = buckets.get(key) ?? [];
      bucket.push(alternative);
      buckets.set(key, bucket);
    }
    for (const bucket of buckets.values()) {
      const variants = new Set(bucket.map(alternative => alternative.choices[field] ?? ''));
      if (bucket.length < 2 || variants.size < 2) continue;
      groups.push({ alternatives: bucket, differingField: field });
      bucket.forEach(alternative => remaining.delete(alternative));
    }
  }
  for (const alternative of remaining) groups.push({ alternatives: [alternative], differingField: null });
  return groups;
}

// UI identity uses outfit content, never its rank, damage or display label.
// Keep this separate from search ranking and persisted result data.
const resultControlKeys = new WeakMap<HTMLElement, string[]>();
const outfitUiKey = (item: IceResultAlternative) => JSON.stringify([
  Object.entries(item.choices).sort(([a], [b]) => a.localeCompare(b, 'en')),
  [...item.seriesIds].sort((a, b) => a.localeCompare(b, 'zh-Hant')),
]);

function preserveResultView() {
  const summaries = [...results.querySelectorAll<HTMLElement>('details > summary')];
  const openKeys = new Set(summaries.filter(summary => (summary.parentElement as HTMLDetailsElement).open)
    .flatMap(summary => resultControlKeys.get(summary) ?? []));
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && results.contains(active) ? active : null;
  const focusKeys = focused ? resultControlKeys.get(focused) : undefined;
  // Anchor only a visible control or an expanded outfit being read. Geometry
  // reads stay before/after rendering, never interleaved with building cards.
  const visible = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  };
  const anchor = focused && visible(focused) ? focused : summaries.find(summary =>
    (summary.parentElement as HTMLDetailsElement).open && visible(summary.parentElement!));
  const anchorKeys = anchor && resultControlKeys.get(anchor);
  const anchorTop = anchor?.getBoundingClientRect().top;
  return () => {
    const controls = [...results.querySelectorAll<HTMLElement>('summary, .optimizer-apply')];
    for (const summary of controls.filter(control => control.tagName === 'SUMMARY')) {
      (summary.parentElement as HTMLDetailsElement).open =
        (resultControlKeys.get(summary) ?? []).some(key => openKeys.has(key));
    }
    const counterpart = (keys: string[] | undefined, tag: string | undefined) => {
      for (const key of keys ?? []) {
        const control = controls.find(control => control.tagName === tag
          && resultControlKeys.get(control)?.includes(key));
        if (control) return control;
      }
    };
    if (focused) {
      const target = counterpart(focusKeys, focused.tagName);
      if (target) target.focus({ preventScroll: true });
      else {
        status.tabIndex = -1;
        status.focus({ preventScroll: true });
      }
    }
    const nextAnchor = counterpart(anchorKeys, anchor?.tagName);
    if (nextAnchor && anchorTop !== undefined) {
      const delta = nextAnchor.getBoundingClientRect().top - anchorTop;
      if (delta) window.scrollBy({ top: delta, behavior: 'instant' });
    }
  };
}

function renderResults(data: GameData,
  search: Pick<IceSearchResult, 'baselineDamage' | 'baselineInScope' | 'results'>,
  base: LoadoutState, running = false) {
  const restoreView = preserveResultView();
  results.replaceChildren();
  const identity = catalogIdentity(data);
  const ice = identity.rightIceSelections;
  const labels = new Map(data.layout.slots
    .filter(slot => slot.selectionField)
    .map(slot => [slot.selectionField!, slot.label]));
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
  const baseline = document.createElement('p');
  baseline.className = 'optimizer-caveat optimizer-baseline';
  const baselineCooldown = document.createElement('span');
  baselineCooldown.textContent = `冷卻減少 ${rightIceCooldown(data, base.values)}%`;
  baseline.append(`目前配裝基準傷害：${formatNumber(search.baselineDamage)} `, baselineCooldown);
  results.append(baseline);
  for (const [index, item] of search.results.entries()) {
    const alternatives = item.alternatives?.length ? item.alternatives : [item];
    const card = document.createElement('article');
    card.className = 'optimizer-result site-card';
    const header = document.createElement('div');
    header.className = 'optimizer-result-header';
    const title = document.createElement('h2');
    const damage = renderFinalDamageNumber(item.damage, titleNumberFormatter);
    title.innerHTML = `第 ${index + 1} 名${alternatives.length > 1 ? `（並列 ${alternatives.length} 組）` : ''} · ${damage}`;
    const baselineBest = index === 0 && search.baselineInScope
      && alternatives.some(alternative => alternative.isBaseline)
      && !search.results.some(candidate => candidate.damage > search.baselineDamage
        && !sameDamage(candidate.damage, search.baselineDamage));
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
      const relative = relativeGain(item.damage, search.baselineDamage);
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
    if (alternatives.length > 1) {
      const note = document.createElement('p');
      note.className = 'optimizer-caveat';
      note.textContent = '這些穿搭在完整傷害比較容差內為並列解，皆可使用。';
      card.append(header, note);
    } else card.append(header);

    const createApplyButton = (alternative: IceResultAlternative, text: string) => {
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'site-button optimizer-apply';
      apply.disabled = !resultValid;
      apply.textContent = text;
      resultControlKeys.set(apply, [outfitUiKey(alternative)]);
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
    };
    const displayGroups = groupSameSlotAlternatives(alternatives, ice.map(entry => entry.selectionField));
    for (const group of displayGroups) {
      const grouped = group.alternatives;
      const alternative = grouped[0];
      const enabledSets = alternative.seriesIds.map(id => identity.series.get(id)!.name).join('、') || '無';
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
      resultControlKeys.set(summary, grouped.map(outfitUiKey));
      const list = document.createElement('dl');
      const add = (label: string, value: string) => {
        const term = document.createElement('dt');
        term.textContent = label;
        const description = document.createElement('dd');
        description.textContent = value || '未裝備';
        list.append(term, description);
      };
      if (group.differingField) {
        const field = group.differingField;
        const changedLabel = labels.get(field) ?? field;
        const variantName = (item: IceResultAlternative) => catalogLabel(data, field, item.choices[field]) || '未裝備';
        summary.textContent = `查看穿搭（${changedLabel}有 ${grouped.length} 種等傷害替代）`;
        summary.append(preview);
        for (const entry of ice) {
          const value = entry.selectionField === field
            ? grouped.map(item => variantName(item) + (item.isBaseline ? '（目前配裝）' : '')).join(' / ')
            : catalogLabel(data, entry.selectionField, alternative.choices[entry.selectionField]);
          add(labels.get(entry.selectionField) ?? entry.selectionField, value);
        }
        add('啟用套效', enabledSets);
        const sameCooldown = cooldowns.every(entry => entry.detail === cooldowns[0].detail);
        add('冷卻減少', sameCooldown ? cooldowns[0].detail :
          grouped.map((item, index) => `${variantName(item)}：${cooldowns[index].detail}`).join(' / '));
        detail.append(summary, list);

        const differenceRows = grouped.filter(item => item.attributeChanges);
        if (differenceRows.length) {
          const heading = document.createElement('h3');
          heading.textContent = '與比較基準的屬性差異';
          detail.append(heading);
          const uniqueChanges = new Set(differenceRows.map(row => row.attributeChanges));
          if (uniqueChanges.size === 1) {
            const differenceText = document.createElement('p');
            differenceText.className = 'optimizer-caveat';
            differenceText.textContent = differenceRows[0].attributeChanges!;
            detail.append(differenceText);
          } else {
            const differences = document.createElement('ul');
            differences.className = 'optimizer-variant-differences';
            for (const row of differenceRows) {
              const item = document.createElement('li');
              item.textContent = `${variantName(row)}：${row.attributeChanges}`;
              differences.append(item);
            }
            detail.append(differences);
          }
        }
        const applicable = grouped.filter(item => !item.isBaseline);
        if (applicable.length) {
          const actions = document.createElement('div');
          actions.className = 'optimizer-alternative-actions';
          for (const item of applicable) {
            const label = applicable.length > 1
              ? `套用「${catalogLabel(data, group.differingField, item.choices[group.differingField]) || '未裝備'}」` : '套用此穿搭';
            actions.append(createApplyButton(item, label));
          }
          detail.append(actions);
        }
        card.append(detail);
        continue;
      }

      const alternativeIndex = alternatives.indexOf(alternative);
      summary.textContent = alternatives.length > 1
        ? `方案 ${alternativeIndex + 1}${alternative.isBaseline ? '（目前配裝）' : ''} · 查看完整穿搭`
        : alternative.isBaseline ? '查看目前配裝' : '查看完整穿搭';
      summary.append(preview);
      for (const entry of ice) add(labels.get(entry.selectionField) ?? entry.selectionField,
        catalogLabel(data, entry.selectionField, alternative.choices[entry.selectionField]));
      add('啟用套效', enabledSets);
      add('冷卻減少', cooldowns[0].detail);
      detail.append(summary, list);
      if (alternative.attributeChanges) {
        const heading = document.createElement('h3');
        heading.textContent = '與比較基準的屬性差異';
        const differenceText = document.createElement('p');
        differenceText.className = 'optimizer-caveat';
        differenceText.textContent = alternative.attributeChanges;
        detail.append(heading, differenceText);
      }
      if (!alternative.isBaseline && alternatives.length === 1) {
        card.append(detail, createApplyButton(alternative, '套用此穿搭'));
      } else {
        if (!alternative.isBaseline) detail.append(createApplyButton(alternative, '套用此穿搭'));
        card.append(detail);
      }
    }
    results.append(card);
  }
  if (!search.results.length && !search.baselineInScope) {
    const note = document.createElement('p');
    note.className = 'optimizer-caveat';
    note.textContent = running
      ? '尚無優於目前配裝的合法推薦，搜尋仍在進行中…'
      : '尚無優於目前配裝的合法推薦；搜尋尚未窮舉。';
    if (conditions.minimumCooldownReductionPct && rightIceCooldown(data, base.values) < conditions.minimumCooldownReductionPct) {
      note.textContent = running ? '尚未找到符合需求的配置，搜尋仍在進行中…' : '本輪搜尋未找到符合需求的配置。';
    }
    results.append(note);
  }
  setRunning(Boolean(worker));
  restoreView();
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
  results.replaceChildren();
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
          sessionStorage.setItem(savedSearchKey, JSON.stringify({ revision: searchRevision(),
            baseRaw: searchBaseRaw, baseState: searchBaseState, result: message.result }));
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
  results.replaceChildren();
  progress.textContent = '';
  setRunning(false);
  status.textContent = '搜尋已取消；原配裝未變更。';
});
clearButton.addEventListener('click', () => {
  if (clearButton.disabled) return;
  results.replaceChildren();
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
  validateConditions();
  setRunning(false);
  const raw = readSavedRaw();
  status.textContent = raw ? '已讀取目前配裝，左冰維持原設定。' : '';
  try {
    const saved = JSON.parse(sessionStorage.getItem(savedSearchKey) ?? 'null') as {
      revision?: string; baseRaw?: string; baseState?: LoadoutState; result?: IceSearchResult;
    } | null;
    const floorApplies = !conditions.minimumCooldownReductionPct || !saved?.baseState?.values
      || rightIceCooldown(data, saved.baseState.values) >= conditions.minimumCooldownReductionPct;
    if (conditionsValid && saved?.revision === searchRevision() && typeof saved.baseRaw === 'string'
      && saved.baseState?.values
      && saved.result?.scope === 'three-set-3x3-bounded'
      && Number.isFinite(saved.result.baselineDamage)
      && saved.result.baseline && Number.isFinite(saved.result.baseline.damage)
      && typeof saved.result.baselineInScope === 'boolean'
      && saved.result.globallyOptimalProven === false
      && conditionKey(saved.result.candidatePolicy ?? {}) === conditionKey(conditions)
      && (saved.result.baselineMeetsCooldown ?? true) === floorApplies
      && Array.isArray(saved.result.results)
      && saved.result.results.every(item => Number.isFinite(item.damage)
        && Array.isArray(item.alternatives) && item.alternatives.length > 0
        && [item, ...item.alternatives].every(alternative => Number.isFinite(alternative.damage)
          && sameDamage(item.damage, alternative.damage)
          && (!floorApplies
            || alternative.damage >= saved.result!.baselineDamage || sameDamage(alternative.damage, saved.result!.baselineDamage))
          && alternative.choices
          && Object.keys(alternative.choices).length === catalogIdentity(data).rightIceSelections.length
          && Array.isArray(alternative.seriesIds)
          && isThreeSetIceCandidate(data, alternative.choices, alternative.seriesIds,
            saved.result!.candidatePolicy, saved.baseState!.values)))) {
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
    } else if (saved) {
      sessionStorage.removeItem(savedSearchKey);
    }
  } catch { /* Ignore an unavailable or invalid saved search. */ }
}).catch(error => {
  status.textContent = '無法讀取正式遊戲資料：' + (error instanceof Error ? error.message : '請重新整理後重試。');
});
