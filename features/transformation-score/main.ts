import { migrateStoredBossDefense } from '../buff-simulator/frontend/boss-defense-migration.ts';
import { createBattleDefenseStore } from '../../frontend/battle-defense-state.ts';
import { createBattleDefenseEditor } from '../../frontend/battle-defense-ui.ts';
import { createDisclosurePreferences } from '../../frontend/disclosure-preferences.ts';
import { escapeHtml, loadGameData } from '../../frontend/data.ts';
import type { GameData } from '../../frontend/data.ts';
import { readCommittedDraft, refreshWhenVisible, shouldReadDraft } from '../buff-simulator/frontend/storage-keys.ts';
import type { LoadoutState } from '../../frontend/state.ts';
import type { Selection } from './scoring.ts';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = byId('loadout-status');
const workspace = byId('score-workspace');
const editor = byId('transform-lines');
const output = byId('score-output');
const preview = byId('score-preview');
const [previewScore, previewGain] = preview.querySelectorAll('strong');
const comparisons = byId('roll-comparisons');
const rollDisclosure = byId<HTMLDetailsElement>('roll-disclosure');
const rollFilter = byId('roll-filter');
const filterStatus = byId('roll-filter-status');
const rollToggle = byId<HTMLButtonElement>('roll-toggle');
const reload = byId<HTMLButtonElement>('reload-loadout');
const battleDefense = createBattleDefenseStore(window);
const disclosures = createDisclosurePreferences(document);
const teamUrl = new URL(document.querySelector<HTMLAnchorElement>('.site-tabs a[href*="buff-simulator"]')!.href);
const defenseEditor = createBattleDefenseEditor(battleDefense, teamUrl, disclosures.preferredOpen);
status.parentElement!.append(defenseEditor.root);
let formatter: Intl.NumberFormat | undefined;
const pct = (gain: number | null) => gain === null ? '無法計算' : (gain * 100).toFixed(2) + '%';
const message = (err: unknown) => err instanceof Error ? err.message : '無法讀取目前配裝。';
type RatingEngine = typeof import('./loadout.ts');
type Context = ReturnType<RatingEngine['readRatingLoadout' | 'readArmorRatingLoadout']>;
let mode: 'weapon' | 'armor' = 'weapon';
let part = 'upper';
let state: LoadoutState | undefined;
const drafts = new Map<string, Selection[]>();
const draftKey = () => mode === 'weapon' ? mode : 'armor:' + part;
let data: GameData | undefined;
let engine: RatingEngine | undefined;
let context: Context | undefined;
let pendingDefense: Context | undefined;
let simulation: Selection[] = [];
let savedRaw: string | null | undefined;

function writeText(node: Element, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

function showScore() {
  if (!context || !engine) return;
  const normalized = engine.normalizeTransformationSelections(simulation);
  const changed = normalized.some((line, i) => line.choice !== simulation[i].choice || line.roll !== simulation[i].roll);
  simulation = normalized;
  if (changed) {
    status.textContent += ' 重複或無關詞條的相依數值已清空。';
    syncSimulation();
  }
  try {
    const score = engine.scoreConfiguration(context, simulation);
    if (!output.firstElementChild) {
      output.innerHTML = `<div class="score-verdict">
      <div><span>變換分數</span><small>相對頂變換的提升比例</small></div>
      <strong></strong>
      <p class="score-grade"></p>
    </div><dl class="score-metrics"><dt>目前提升幅度</dt><dd></dd></dl>`;
    }
    const points = score.pr.toFixed(2), gain = pct(score.gain);
    writeText(previewScore, points);
    writeText(previewGain, gain);
    writeText(output.querySelector('strong')!, points);
    writeText(output.querySelector('.score-grade')!, score.grade);
    writeText(output.querySelector('dd')!, gain);
    if (preview.hidden) preview.hidden = false;
  } catch (error) {
    preview.hidden = true;
    output.textContent = message(error);
  }
}
function rollLabel(rule: Context['rules'][number], value: number) {
  const digits = String(rule.step).split('.')[1]?.length ?? 0;
  const text = value.toFixed(digits);
  return text + (rule.valueMultiplier === 1 ? '' : '%');
}
function valueOptions(line: Selection) {
  const rule = context?.rules.find(item => item.choice === line.choice);
  if (!rule) return '<option value="">—</option>';
  const found = rule.rolls.find(value => Math.abs(value - (line.roll ?? NaN)) < 1e-8);
  return (found === undefined ? '<option value="">請選有效數值</option>' : '') +
    [...rule.rolls].reverse().map(value => `<option value="${value}"${value === found ? ' selected' : ''}>${rollLabel(rule, value)}</option>`).join('');
}
function syncSimulation(changedIndex?: number) {
  if (!context || !engine) return;
  const { UNRELATED_TRANSFORMATION } = engine;
  const { rules } = context;
  const occupied = new Set(simulation.map(item => item.choice));
  simulation.forEach((line, i) => {
    const select = editor.querySelector<HTMLSelectElement>(`select[data-choice="${i}"]`)!;
    const available = rules.filter(rule => rule.choice === line.choice || !occupied.has(rule.choice));
    if (changedIndex === undefined) {
      select.replaceChildren(new Option('未設定', ''), ...available.map(rule => new Option(rule.label, rule.choice)),
        new Option(UNRELATED_TRANSFORMATION, UNRELATED_TRANSFORMATION));
      select.value = line.choice;
    } else if (i !== changedIndex) {
      // Keep the current selection, all other tiers and the two repeatable options.
      const taken = simulation[changedIndex].choice;
      if (taken && taken !== UNRELATED_TRANSFORMATION) {
        [...select.options].find(option => option.value === taken)?.remove();
      }
      available.forEach((rule, j) => {
        if (select.options[j + 1]?.value !== rule.choice) select.add(new Option(rule.label, rule.choice), j + 1);
      });
      return;
    }
    const roll = editor.querySelector<HTMLSelectElement>(`select[data-roll="${i}"]`)!;
    roll.innerHTML = valueOptions(line);
    roll.disabled = !rules.some(rule => rule.choice === line.choice);
  });
}
function referenceGroup(title: string, lines: readonly Selection[], gain: number | null) {
  const rows = lines.map(line => {
    const rule = context?.rules.find(item => item.choice === line.choice);
    return `<div><dt>${escapeHtml(rule?.label ?? line.choice)}</dt><dd>${rule && line.roll !== null ? rollLabel(rule, line.roll) : '—'}</dd></div>`;
  }).join('');
  return `<section><h3>${title}</h3><dl>${rows}</dl><p>參考提升幅度：${pct(gain)}</p></section>`;
}
let rollInputs: HTMLInputElement[] = [];
let rollCards: HTMLDetailsElement[] = [];
const visibleCards: HTMLDetailsElement[] = [];

function syncRollTable(card: HTMLDetailsElement, refreshValues = false) {
  // Keep the summary and open state. Reuse the computed gains when the rows are shown again.
  const table = card.querySelector('table');
  if (!rollDisclosure.open || !card.open || card.hidden || !context) {
    table?.remove();
    return;
  }
  if (table && !refreshValues) return;
  const comparison = context.comparisons.find(item => item.rule.choice === card.dataset.rollChoice);
  if (!comparison) return;
  const { rule, gains } = comparison;
  if (table) {
    const rows = table.tBodies[0].rows;
    gains.forEach((gain, i) => {
      const cell = rows[rows.length - 1 - i].cells[1];
      const value = pct(gain);
      if (cell.textContent !== value) cell.textContent = value;
    });
    return;
  }
  const rows = rule.rolls.map((roll, i) => `<tr><td>${rollLabel(rule, roll)}</td><td>${pct(gains[i])}</td></tr>`).reverse();
  card.insertAdjacentHTML('beforeend', `<table><caption>${escapeHtml(rule.label)}</caption><thead><tr><th scope="col">數值</th><th scope="col">提升幅度</th></tr></thead><tbody>${rows.join('')}</tbody></table>`);
}
function syncRollToggle() {
  const disabled = !visibleCards.length;
  if (rollToggle.disabled !== disabled) rollToggle.disabled = disabled;
  const label = !disabled && visibleCards.every(card => card.open) ? '全部收合' : '全部展開';
  if (rollToggle.textContent !== label) rollToggle.textContent = label;
}
rollToggle.addEventListener('click', () => {
  const expand = visibleCards.some(card => !card.open);
  for (const card of visibleCards) {
    card.open = expand;
    syncRollTable(card);
  }
  syncRollToggle();
});
comparisons.addEventListener('toggle', event => {
  if (event.target instanceof HTMLDetailsElement) syncRollTable(event.target);
  syncRollToggle();
}, true);
rollDisclosure.addEventListener('toggle', () => visibleCards.forEach(card => syncRollTable(card)));

function filterRollComparisons() {
  // Inputs and cards are built in the same rule order. A change event can
  // cover multiple checkboxes, but only changed cards need their table synced.
  visibleCards.length = 0;
  for (let i = 0; i < rollCards.length; i++) {
    const card = rollCards[i];
    const checked = rollInputs[i].checked;
    if (checked) visibleCards.push(card);
    const hidden = !checked;
    if (card.hidden === hidden) continue;
    card.hidden = hidden;
    if (card.open) syncRollTable(card);
  }
  comparisons.toggleAttribute('data-filtered', visibleCards.length === 1);
  writeText(filterStatus, `已選 ${visibleCards.length}／${rollCards.length}`);
  syncRollToggle();
}

rollFilter.addEventListener('change', filterRollComparisons);

function showLoadout(next: Context) {
  // Keep the user's focus and expanded tables when only the gains have changed.
  const sameCatalog = context?.rules.length === next.rules.length && context.rules.every((rule, i) => {
    const nextRule = next.rules[i];
    return rule.choice === nextRule.choice && rule.label === nextRule.label && rule.step === nextRule.step
      && rule.valueMultiplier === nextRule.valueMultiplier && rule.rolls.length === nextRule.rolls.length
      && rule.rolls.every((value, j) => value === nextRule.rolls[j]);
  });
  const lines = drafts.get(draftKey()) ?? next.actual;
  const sameSelection = sameCatalog && lines.length === simulation.length && lines.every((line, i) =>
    line.choice === simulation[i].choice && line.roll === simulation[i].roll);
  context = next;
  simulation = lines.map(line => ({ ...line }));
  const { job, rules } = next;
  formatter ??= new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 });
  status.textContent = `${job.name} · ${'targetLabel' in next ? next.targetLabel + ' 內布隆' : '武器'} +${next.enhancement} · ${mode === 'weapon' ? '不含武器變換' : '不含目標防具變換'}攻擊力等級 ${formatter.format(next.attackLevel)} · 強烈 ${formatter.format(next.weighting.strongSharePct)}%／超越 ${formatter.format(next.weighting.transcendenceSharePct)}% · Boss 防禦 ${next.bossDefense}%`;
  if (next.warnings.length) status.textContent += ' ' + next.warnings.join(' ');
  const fields = editor.querySelectorAll('fieldset');
  fields.forEach((field, i) => { (field as HTMLFieldSetElement).hidden = i >= simulation.length; });
  simulation.forEach((_, index) => {
    const field = fields[index];
    const actual = next.actual[index];
    const actualRule = rules.find(rule => rule.choice === actual.choice);
    const original = actual.choice ? (actualRule?.label ?? actual.choice) + ' ' + (actualRule && actual.roll !== null ? rollLabel(actualRule, actual.roll) : '未填') : '未設定';
    field.querySelector('small')!.textContent = '目前配裝 · ' + original;
    field.disabled = false;
  });
  if (!sameSelection) syncSimulation();
  if (!sameCatalog) buildRollCards(next);
  workspace.hidden = false;
  showRatings(next, sameCatalog);
}

let referenceMarkup = '';
function showRatings(next: Context, sameCatalog: boolean) {
  const markup = referenceGroup(mode === 'weapon' ? '最低收益參考（四條）' : '最低收益參考（三條）', next.lowerSelection, next.lower)
    + referenceGroup('頂變換參考', next.upperSelection, next.upper);
  if (referenceMarkup !== markup) {
    byId('score-bounds').innerHTML = markup;
    referenceMarkup = markup;
  }
  rollCards.forEach((card, index) => {
    let maximum = -Infinity;
    for (const gain of next.comparisons[index].gains) {
      if (gain !== null && Number.isFinite(gain) && gain > maximum) maximum = gain;
    }
    const best = maximum === -Infinity ? '—' : pct(maximum);
    const summary = card.querySelector('strong')!;
    if (summary.textContent !== best) summary.textContent = best;
    if (card.open && !card.hidden) syncRollTable(card, sameCatalog);
  });
  showScore();
}

function buildRollCards(next: Context) {
  const previous = new Map(rollInputs.map(input => [input.value, input.checked]));
  rollInputs = [];
  rollFilter.replaceChildren(...next.comparisons.map(({ rule }) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = rule.choice;
    input.checked = previous.get(rule.choice) ?? true;
    rollInputs.push(input);
    label.append(input, document.createTextNode(rule.label));
    return label;
  }));
  const expanded = new Set(rollCards.filter(card => card.open).map(card => card.dataset.rollChoice));
  comparisons.innerHTML = next.comparisons.map(({ rule }) => {
    return `<details class="roll-card" data-roll-choice="${escapeHtml(rule.choice)}"${expanded.has(rule.choice) ? ' open' : ''}>
      <summary><span>${escapeHtml(rule.label)}</span><small>最高提升 <strong></strong></small></summary>
      </details>`;
  }).join('');
  rollCards = [...comparisons.querySelectorAll<HTMLDetailsElement>('.roll-card')];
  filterRollComparisons();
}
editor.addEventListener('change', event => {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement) || !context) return;
  if (select.dataset.choice !== undefined) {
    const index = Number(select.dataset.choice);
    const choice = select.value;
    if (!simulation[index] || simulation[index].choice === choice) return;
    const rule = context.rules.find(item => item.choice === choice);
    const previous = simulation[index].roll;
    simulation[index] = { choice, roll: rule?.rolls.find(roll => roll === previous) ?? null };
    syncSimulation(index);
  } else if (select.dataset.roll !== undefined) {
    const line = simulation[Number(select.dataset.roll)];
    const roll = select.value === '' ? null : Number(select.value);
    if (!line || line.roll === roll) return;
    line.roll = roll;
    // A new roll never changes the available attributes or other slots.
    if (select.value && select.options[0]?.value === '') select.remove(0);
  } else return;
  showScore();
  drafts.set(draftKey(), simulation.map(line => ({ ...line })));
});

function addCalculatorLink(parent: HTMLElement) {
  const link = document.createElement('a');
  link.href = '../';
  link.className = 'site-inpage-link';
  link.textContent = '前往傷害計算機';
  parent.append(' ', link);
}
function currentDraft() {
  const raw = readCommittedDraft(localStorage);
  if (raw === undefined && !state) {
    savedRaw = undefined;
    writeText(status, '首頁正在切換配置，請稍後重新讀取。');
  }
  return raw;
}
async function refresh(force: boolean) {
  if (reload.disabled) return;
  let raw: string | null | undefined;
  try {
    raw = currentDraft();
    if (raw === undefined || (!force && savedRaw === raw)) {
      // 草稿沒變或還在切換時，仍可套用其他分頁已完成的破防調整。
      syncDefense();
      return;
    }
    if (savedRaw === raw && context) {
      // 手動重新讀取仍須清除其他部位和分頁的試算。
      const resetEditor = drafts.has(draftKey());
      drafts.clear();
      if (resetEditor) showLoadout(context);
      return;
    }
    if (raw && (!engine || !data)) {
      reload.disabled = true;
      status.textContent = '正在讀取配裝…';
      try {
        [data, engine] = await Promise.all([loadGameData(), import('./loadout.ts')]);
      } catch {
        throw new Error('遊戲資料載入失敗，請重新讀取。');
      } finally {
        reload.disabled = false;
      }
      // The active loadout may have changed in another tab while these assets loaded.
      raw = currentDraft();
      if (raw === undefined) return;
    }
    savedRaw = raw;
    const draft = raw && data && engine?.readScoreDraft(data, raw);
    if (!draft) throw new Error('尚未取得配裝。請先設定職業、武器與關卡。');
    state = draft.state;
    drafts.clear();
    defenseEditor.setEquipment(draft.rates);
    activate();
  } catch (error) {
    // Missing or malformed drafts remain unchanged on pageshow. Failed asset or
    // storage reads must be retried, and the reload button always retries errors.
    if (savedRaw !== raw) savedRaw = undefined;
    state = undefined;
    defenseEditor.setEquipment([]);
    context = undefined;
    pendingDefense = undefined;
    visibleCards.forEach(card => syncRollTable(card));
    simulation = [];
    workspace.hidden = true;
    status.textContent = error instanceof SyntaxError ? '已保存的配裝無法解析，請回首頁確認。' : message(error);
    addCalculatorLink(status);
  }
}
let displayedRate: number | null | undefined, displayedAdditive: number | null | undefined;
function syncDefense() {
  if (displayedRate !== battleDefense.rate || displayedAdditive !== battleDefense.defenseIgnoreAdditive) activate(true);
}
function activate(defenseOnly = false) {
  if (!data || !state || !engine) return;
  const previous = defenseOnly ? context ?? pendingDefense : undefined;
  pendingDefense = undefined;
  const { rate, defenseIgnoreAdditive } = battleDefense;
  displayedRate = rate;
  displayedAdditive = defenseIgnoreAdditive;
  try {
    if (previous?.withDefense) {
      const next = { ...previous, ...previous.withDefense(rate, defenseIgnoreAdditive) };
      if (context) {
        context = next;
        showRatings(next, true);
        return;
      }
      // 小數輸入完成後，恢復同一部位的模擬內容與展開狀態。
      context = previous;
      showLoadout(next);
    } else {
      byId('armor-part-field').hidden = mode !== 'armor';
      showLoadout(mode === 'weapon'
        ? engine.readRatingLoadout(data, state, rate, defenseIgnoreAdditive)
        : engine.readArmorRatingLoadout(data, state, part, rate, defenseIgnoreAdditive));
    }
    byId('target-status').textContent = '';
    editor.hidden = false;
    byId('configuration-rating').hidden = false;
    workspace.querySelector<HTMLElement>('.score-jump')!.hidden = false;
    rollDisclosure.hidden = false;
  } catch (error) {
    pendingDefense = previous;
    context = undefined;
    visibleCards.forEach(card => syncRollTable(card));
    editor.hidden = true;
    preview.hidden = true;
    byId('configuration-rating').hidden = true;
    workspace.querySelector<HTMLElement>('.score-jump')!.hidden = true;
    output.textContent = '';
    byId('score-bounds').textContent = '';
    referenceMarkup = '';
    rollDisclosure.hidden = true;
    byId('target-status').textContent = message(error);
    status.textContent = `${state.Job} · ${mode === 'armor' ? '防具' : '武器'}屬性變換`;
    workspace.hidden = false;
    addCalculatorLink(byId('target-status'));
  }
}
const modes = [...document.querySelectorAll<HTMLButtonElement>('[data-mode]')];
modes.forEach(button => button.addEventListener('click', () => {
  if (button.dataset.mode === mode) return;
  mode = button.dataset.mode as typeof mode;
  modes.forEach(item => { item.setAttribute('aria-selected', String(item === button)); item.tabIndex = item === button ? 0 : -1; });
  activate();
}));
document.querySelector('.mode-switch')!.addEventListener('keydown', event => {
  const key = (event as KeyboardEvent).key;
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
  event.preventDefault();
  const current = modes.findIndex(button => button.getAttribute('aria-selected') === 'true');
  const next = key === 'Home' ? 0 : key === 'End' ? 1 : 1 - current;
  modes[next].click(); modes[next].focus();
});
byId<HTMLSelectElement>('armor-part').addEventListener('change', event => {
  const next = (event.target as HTMLSelectElement).value;
  if (next === part) return;
  part = next;
  activate();
});
reload.addEventListener('click', () => void refresh(true));
// 草稿和破防可能在同一次離開期間一起改動。先讀最新草稿，避免替舊配裝重算一次。
let draftPending = false;
const syncWhenVisible = refreshWhenVisible(() => {
  if (!draftPending) return syncDefense();
  draftPending = false;
  void refresh(false);
});
function syncDraft() {
  draftPending = true;
  syncWhenVisible();
}
battleDefense.subscribeCalculation(syncWhenVisible);
window.addEventListener('storage', event => {
  if (shouldReadDraft(event, savedRaw)) syncDraft();
});
window.addEventListener('pageshow', event => {
  // 初次顯示時，已確認的草稿（含空草稿）由 storage 事件持續同步。
  if (event.persisted !== false || savedRaw === undefined) syncDraft();
});
migrateStoredBossDefense();
void refresh(true);
