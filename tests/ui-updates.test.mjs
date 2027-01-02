import { referenceBuff } from './balance-reference.mjs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyCatalogId, upgradeCatalogState } from '../dist/frontend/legacy-catalog.js';

import { openInspectorSection, openStatCards, publishedData as gameData, publishedPage as uiPage, stateA, stateB, stageFields, enter, assertStageSync, measureDom, workloadActions } from './ui-update-harness.mjs';
import { createRuntime } from './loadout-evaluation-harness.mjs';
import { JSDOM } from 'jsdom';
import publishedPassives from './fixtures/class-damage-passives-v6.03.09.json' with { type: 'json' };

function openEditor(page, selector = '#global-source-settings') {
  const panel = page.dom.window.document.querySelector(selector);
  panel.open = true;
  panel.dispatchEvent(new page.dom.window.Event('toggle'));
  return panel;
}

function openFormula(page) {
  openEditor(page, '#damage-detail-heading');
  return openEditor(page, '.formula-detail');
}


test('Battle defense editor has its own disclosure key and does not change loadout/history', async () => {
  const page = await uiPage();
  try {
    const {document, Event} = page.dom.window;
    const panel = document.querySelector('#battle-defense-context');
    const battle = panel.previousElementSibling;
    assert.equal(battle.className,'battle-panel');
    assert.equal(battle.previousElementSibling.id, 'profile-manager');
    assert.equal(document.querySelector('.toolbar'), null);
    const conditions = [...battle.querySelectorAll('.battle-header-controls .toggle')];
    assert.deepEqual(conditions.map(label => label.textContent), [
      '擁有『制壓』稱號', '內布隆襲擊戰', '啟用強/排褲切換', '僅針對 Boss 體力',
    ]);
    assert.equal(conditions[2].querySelector('input'), document.getElementById('alternate'));
    assert.ok(battle.querySelector('.character-settings #class-picker'));
    assert.ok(battle.querySelector('.character-settings #transcendence-skill-share-number'));
    for (const id of ['class-picker','alternate','transcendence-skill-share-number','battle-settings','transfer-status','save-status']) {
      assert.equal(document.querySelectorAll('#' + id).length, 1);
      assert.ok(battle.contains(document.getElementById(id)), id);
    }
    assert.equal(document.querySelectorAll('input[type=file]').length, 1);
    assert.ok(document.querySelector('#profile-manager input[type=file]'));
    assert.equal(panel.nextElementSibling.className,'damage-toolbar');
    const details = panel.nextElementSibling.nextElementSibling;
    assert.equal(details.id, 'score-details');
    assert.equal(details.nextElementSibling.className, 'equipment-workspace');
    assert.equal(panel.open,false);
    assert.equal(panel.querySelector('.defense-body'), null);
    const summary = panel.querySelector('summary');
    summary.focus();
    openEditor(page, '#battle-defense-context');
    assert.equal(document.activeElement, summary);
    assert.deepEqual([...panel.querySelectorAll('[data-defense-mode]')].map(button=>button.textContent),['直接輸入','逐項設定']);
    assert.equal(panel.querySelector('.defense-summary-values').children[1].querySelector('span').textContent,'裝備以外的破防來源');
    assert.equal(panel.querySelector('.defense-totals').children[1].querySelector('dt').textContent,'裝備以外的破防來源');
    assert.equal(panel.dataset.disclosureKey,'battle-defense-context');
    assert.equal(document.querySelector('#global-source-settings').dataset.disclosureKey,'global-sources');
    const before=page.dom.window.localStorage.getItem('dab-loadout-v1');
    const baseline=page.dom.window.localStorage.getItem('dab-baseline-v1');
    const undo=document.querySelector('#undo').disabled;
    const input=panel.querySelector('[data-defense-manual]');input.focus();input.value='89.6';input.dispatchEvent(new Event('input',{bubbles:true}));
    assert.equal(document.activeElement,input);assert.equal(panel.querySelector('[data-defense-manual]'),input);
    assert.match(panel.querySelector('.defense-summary-values').textContent,/90.4008%/);
    assert.equal(document.querySelector('#undo').disabled,undo);
    assert.equal(page.dom.window.localStorage.getItem('dab-loadout-v1'),before);
    assert.equal(page.dom.window.localStorage.getItem('dab-baseline-v1'),baseline);
    const ratio=document.querySelector('.equipment-damage-gain strong').textContent;assert.match(ratio,/0\.00%/);
    assert.equal(input.getAttribute('aria-label'),'裝備以外來源總破防率（%）');
    assert.equal(panel.querySelector('.defense-team-link'),null);
    assert.match(panel.textContent,/此區塊獨立保存，不包含在匯入匯出設定中且不受復原、重做按鈕影響/);
    const damage=document.querySelector('#damage-result').textContent;
    for(const raw of ['1e2','中文','abc','-10','48%','101','4..8']) {
      input.value=raw;input.dispatchEvent(new Event('input',{bubbles:true}));
      assert.equal(input.value,'89.6');assert.equal(document.activeElement,input);
      assert.equal(document.querySelector('#damage-result').textContent,damage);
      assert.match(panel.querySelector('.defense-error').textContent,/不需輸入 %/);
      assert.equal(input.getAttribute('aria-describedby'), panel.querySelector('.defense-error').id);
      assert.notEqual(input.getAttribute('aria-invalid'), 'true', 'the rejected value was never committed');
    }
    input.setSelectionRange(0,input.value.length);
    const invalidKey=new page.dom.window.InputEvent('beforeinput',{inputType:'insertText',data:'負數-1',bubbles:true,cancelable:true});
    assert.equal(input.dispatchEvent(invalidKey),false);assert.equal(input.value,'89.6');
    const paste=new Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(paste,'clipboardData',{value:{getData:()=>'-48%'}});
    assert.equal(input.dispatchEvent(paste),false);assert.equal(input.value,'89.6');
    input.value='50.5';input.dispatchEvent(new Event('input',{bubbles:true}));assert.equal(input.value,'50.5');assert.equal(panel.querySelector('.defense-error').textContent,'');
    // Invalid saved/programmatic state is still rejected independently of the input guard.
    const key='damage-calculator.battle-defense.v1';const saved=JSON.parse(page.dom.window.localStorage.getItem(key));saved.manualPercentage='1e2';
    page.dom.window.localStorage.setItem(key,JSON.stringify(saved));page.dom.window.dispatchEvent(new page.dom.window.StorageEvent('storage',{key}));
    assert.match(document.querySelector('#damage-result').textContent,/戰鬥破防/);assert.match(panel.querySelector('.defense-error').textContent,/十進位/);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(input.getAttribute('aria-describedby'), panel.querySelector('.defense-error').id);
    page.dom.window.localStorage.setItem(key, '{');
    page.dom.window.dispatchEvent(new page.dom.window.StorageEvent('storage', { key }));
    assert.ok(panel.querySelector('.defense-error').textContent);
    assert.equal(input.hasAttribute('aria-invalid'), false, 'storage read failure is a panel error');
    assert.equal(input.hasAttribute('aria-describedby'), false);
  } finally { page.close(); }
});

test('Defense-only changes reuse equipment preparation and match a full calculation', async () => {
  const key = 'damage-calculator.battle-defense.v1';
  const page = await uiPage(stateA, null);
  try {
    const { document, Event, localStorage } = page.dom.window;
    const input = openEditor(page, '#battle-defense-context').querySelector('[data-defense-manual]');
    const results = document.querySelector('#results');
    const card = results.querySelector('details');
    const formula = openFormula(page);
    const number = document.querySelector('.final-damage .damage-integer');
    const output = doc => ['#damage-result', '#equipment-damage-summary', '#calculation-details', '#results']
      .map(selector => doc.querySelector(selector).innerHTML);
    const initial = output(document);
    page.runtime.resetCounts();
    for (const value of ['20', '45.5']) {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    assert.equal(page.runtime.counts.resolveLoadoutSources ?? 0, 0);
    assert.equal(page.runtime.counts.prepareLoadoutAttributes ?? 0, 0);
    assert.equal(page.runtime.counts.evaluatePreparedLoadout ?? 0, 0);
    assert.equal(page.runtime.counts.calculateLoadoutCombatRates ?? 0, 0);
    assert.equal(results.querySelector('details'), card);
    assert.equal(document.querySelector('.formula-detail'), formula);
    assert.equal(document.querySelector('.final-damage .damage-integer'), number);
    assert.notEqual(output(document)[0], initial[0]);
    const fresh = await uiPage(stateA, null, { storage: { [key]: localStorage.getItem(key) } });
    try {
      openFormula(fresh);
      assert.deepEqual(output(document), output(fresh.dom.window.document));
    }
    finally { fresh.close(); }
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    assert.deepEqual(output(document), initial);
  } finally { page.close(); }
});

test('背景破防設定即時同步，切回只重算最終值，改回原值不重算', async () => {
  const page = await uiPage(stateA, null);
  try {
    const { document, localStorage, Event, StorageEvent } = page.dom.window;
    const input = openEditor(page, '#battle-defense-context').querySelector('[data-defense-manual]');
    const damage = () => document.querySelector('#damage-result').textContent;
    const initial = damage();
    const key = 'damage-calculator.battle-defense.v1';
    let visibility = 'hidden';
    Object.defineProperty(document, 'visibilityState', { get: () => visibility });
    const show = () => {
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const edit = manualPercentage => {
      const newValue = JSON.stringify({schemaVersion:2, mode:'manual', manualPercentage, sources:[]});
      localStorage.setItem(key, newValue);
      page.dom.window.dispatchEvent(new StorageEvent('storage', {key, newValue}));
      assert.equal(input.value, manualPercentage);
    };
    page.runtime.resetCounts();
    edit('4'); edit('45.'); edit('45.5');
    assert.equal(damage(), initial);
    assert.equal(page.runtime.counts.renderResults ?? 0, 0);
    show();
    assert.equal(page.runtime.counts.renderResults, 1);
    assert.notEqual(damage(), initial);
    assert.equal(page.runtime.counts.resolveLoadoutSources ?? 0, 0);
    visibility = 'hidden';
    edit('50'); edit('45.50');
    show();
    assert.equal(page.runtime.counts.renderResults, 1);
    edit('0');
    assert.equal(damage(), initial);
    assert.equal(page.runtime.counts.renderResults, 2);
  } finally { page.close(); }
});

test('破防逐項設定首次切換時才建立，鍵盤切換及跨分頁還原沿用相同欄位', async () => {
  const page = await uiPage();
  try {
    const { document, KeyboardEvent, StorageEvent, localStorage } = page.dom.window;
    const panel = openEditor(page, '#battle-defense-context');
    const manual = panel.querySelector('[data-defense-manual]');
    const sources = panel.querySelector('[data-defense-mode="sources"]');
    const sourcePanel = document.getElementById(sources.getAttribute('aria-controls'));
    assert.ok(manual);
    assert.equal(sourcePanel.childElementCount, 0);
    const arrow = (tab, key) => tab.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    arrow(panel.querySelector('[data-defense-mode="manual"]'), 'ArrowRight');
    assert.equal(document.activeElement, sources);
    const button = sourcePanel.querySelector('[data-defense-import]');
    assert.ok(button);
    arrow(sourcePanel.querySelector('[data-reference-mode="single"]'), 'End');
    assert.equal(document.activeElement, sourcePanel.querySelector('[data-reference-mode="challenge"]'));
    arrow(sources, 'ArrowLeft');
    assert.equal(panel.querySelector('[data-defense-manual]'), manual);
    const key = 'damage-calculator.battle-defense.v1';
    const value = { schemaVersion: 2, mode: 'sources', manualPercentage: '0',
      sources: [{ kind: 'manual', id: 'other-tab', name: '破防', percentage: '35' }] };
    localStorage.setItem(key, JSON.stringify(value));
    page.dom.window.dispatchEvent(new StorageEvent('storage', { key }));
    assert.equal(sourcePanel.querySelector('[data-source-percentage]').value, '35');
    assert.equal(sourcePanel.querySelector('[data-defense-import]'), button);
    assert.equal(sourcePanel.querySelectorAll('.defense-reference').length, 1);
  } finally { page.close(); }
});

test('破防草稿只更新異動欄位，跨分頁修正後依序提示下一個未完成的來源', async () => {
  const key = 'damage-calculator.battle-defense.v1';
  const initial = { schemaVersion: 2, mode: 'sources', manualPercentage: '30',
    sources: ['12', '20', '25'].map((percentage, i) => ({ kind: 'manual', id: String(i), name: '', percentage })) };
  const page = await uiPage(stateA, null, { storage: { [key]: JSON.stringify(initial) } });
  try {
    const { Event, StorageEvent, MutationObserver, localStorage } = page.dom.window;
    const panel = openEditor(page, '#battle-defense-context');
    const [first, second, last] = panel.querySelectorAll('[data-source-percentage]');
    const message = panel.querySelector('.defense-error');
    const input = (field, text) => {
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const sync = raw => {
      localStorage.setItem(key, raw);
      page.dom.window.dispatchEvent(new StorageEvent('storage', { key }));
    };
    const edits = new MutationObserver(() => {});
    for (const node of [last.parentElement, panel.querySelector('[data-defense-mode]').parentElement]) {
      edits.observe(node, { attributes: true, childList: true, characterData: true, subtree: true });
    }
    input(second, '.');
    input(first, '12.');
    assert.equal(first.getAttribute('aria-describedby'), message.id);
    assert.equal(second.hasAttribute('aria-describedby'), false);
    assert.equal(second.getAttribute('aria-invalid'), 'true');
    const remote = JSON.parse(localStorage.getItem(key));
    remote.sources[0].percentage = '12.5';
    sync(JSON.stringify(remote));
    assert.equal(first.value, '12.5');
    assert.equal(first.hasAttribute('aria-invalid'), false);
    assert.equal(second.getAttribute('aria-describedby'), message.id);
    assert.match(message.textContent, /第 2 條/);
    input(second, '20');
    assert.equal(message.textContent, '');
    assert.equal(second.hasAttribute('aria-describedby'), false);
    assert.equal(edits.takeRecords().length, 0);
    edits.disconnect();
    sync('{');
    assert.ok(message.textContent);
    input(first, '10');
    assert.equal(message.textContent, '');
    assert.equal(panel.querySelectorAll('.defense-summary-values strong')[1].textContent, '46%');
  } finally { page.close(); }
});

test('Independent source rows retain editing nodes, validate drafts and combine remaining defense', async () => {
  const page=await uiPage();
  try {
    const {document,Event}=page.dom.window,panel=openEditor(page, '#battle-defense-context');
    panel.querySelector('[data-defense-mode="sources"]').click();
    for(const [i,rate]of [48,50,50,20].entries()){
      panel.querySelector('[data-defense-add]').click();
      const row=panel.querySelectorAll('.defense-source-row')[i],name=row.querySelector('[data-source-name]'),number=row.querySelector('[data-source-percentage]');
      assert.equal(document.activeElement,name);assert.equal(name.value,'');
      assert.equal(panel.querySelector('.defense-error').textContent,'');
      assert.doesNotMatch(document.querySelector('#damage-result').textContent,/戰鬥破防設定尚未完成/);
      number.value=String(rate);number.dispatchEvent(new Event('input',{bubbles:true}));
    }
    assert.match(panel.querySelector('.defense-summary-values').textContent,/89\.6%.*90\.4008%/);
    const rows=[...panel.querySelectorAll('.defense-source-row')];
    const rates = rows.map(row => row.querySelector('[data-source-percentage]'));
    rates[1].value = '.';
    rates[1].dispatchEvent(new Event('input', { bubbles: true }));
    assert.deepEqual(rates.map(rate => rate.getAttribute('aria-invalid')), [null, 'true', null, null]);
    assert.equal(rates[1].getAttribute('aria-describedby'), panel.querySelector('.defense-error').id);
    assert.match(panel.querySelector('.defense-error').textContent, /第 2 條尚未完成/);
    rates[1].value = '50';
    rates[1].dispatchEvent(new Event('input', { bubbles: true }));
    assert.deepEqual(rates.map(rate => rate.hasAttribute('aria-invalid')), [false, false, false, false]);
    assert.equal(rates[1].hasAttribute('aria-describedby'), false);
    assert.equal(panel.querySelector('.defense-error').textContent, '');

    const edits = new page.dom.window.MutationObserver(() => {});
    edits.observe(panel, { attributes: true, childList: true, characterData: true, subtree: true });
    const firstName = rows[0].querySelector('[data-source-name]');
    page.runtime.resetCounts();
    firstName.value = '只修改名稱';
    firstName.dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(edits.takeRecords().length, 0);
    assert.equal(page.runtime.counts.evaluateLoadout ?? 0, 0);
    assert.equal(JSON.parse(page.dom.window.localStorage.getItem('damage-calculator.battle-defense.v1')).sources[0].name, firstName.value);
    rates[0].value = '48.0';
    rates[0].dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(edits.takeRecords().length, 0);
    assert.equal(page.runtime.counts.evaluateLoadout ?? 0, 0);
    rates[0].value = '48';
    rates[0].dispatchEvent(new Event('input', { bubbles: true }));
    edits.disconnect();

    const percentage=rows[0].querySelector('[data-source-percentage]');percentage.focus();percentage.value='50%';percentage.dispatchEvent(new Event('input',{bubbles:true}));
    assert.equal(percentage.value,'48');assert.equal(document.activeElement,percentage);assert.match(panel.querySelector('.defense-summary-values').textContent,/89\.6%.*90\.4008%/);
    percentage.value='';percentage.dispatchEvent(new Event('input',{bubbles:true}));
    assert.equal(document.activeElement,percentage);assert.match(panel.querySelector('.defense-summary-values').textContent,/80%/);
    assert.equal(JSON.parse(page.dom.window.localStorage.getItem('damage-calculator.battle-defense.v1')).sources[0].percentage,'');
    percentage.value='48';percentage.dispatchEvent(new Event('input',{bubbles:true}));
    rows[1].querySelector('button').click();
    assert.equal(panel.querySelectorAll('.defense-source-row')[0],rows[0]);assert.equal(panel.querySelectorAll('.defense-source-row')[1],rows[2]);
    assert.equal(rates[2].getAttribute('aria-label'), '破防來源 2 破防率（%）');
    assert.equal(rows[2].querySelector('button').getAttribute('aria-label'), '刪除破防來源 2');
    while(panel.querySelector('.defense-source-row'))panel.querySelector('.defense-source-row button').click();
    assert.match(panel.querySelector('.defense-summary-values').textContent,/裝備以外的破防來源0%/);
  }finally{page.close();}
});

function pickerRows(page, label) {
  const { document, Event } = page.dom.window;
  const input = document.querySelector(`input[aria-label="${label}"]`);
  assert.ok(input, label);
  input.dispatchEvent(new Event('focus'));
  return [...document.getElementById(input.getAttribute('aria-controls')).querySelectorAll('[role="option"]')];
}

function selectPicker(page, label, value) {
  const row = pickerRows(page, label).find(node => node.querySelector('span')?.textContent === value);
  assert.ok(row, value); row.click();
}

function nephronMagazineState(selections = [], alternate = true) {
  const state = structuredClone(stateA);
  state.lowerwearAlternativeEnabled = alternate;
  for (const field of gameData.nephronArmor.fields) {
    const armor = gameData.innerwear.slots.find(entry => entry.id === field.slotId);
    state.values[armor.typeField] = '內布隆';
    state.values[armor.enhancementField] = 'Lv.10';
    for (const transform of field.transformFields) {
      state.values[transform.attributeField] = '無關傷害';
      state.values[transform.valueField] = 0;
    }
    delete state.values[field.magazineField]; delete state.values[field.magazineLevelField];
  }
  for (const [slotId, name, level] of selections) {
    const field = gameData.nephronArmor.fields.find(entry => entry.slotId === slotId);
    state.values[field.magazineField] = name;
    if (level) state.values[field.magazineLevelField] = level;
  }
  return state;
}

const openMagazineSlot = (page, slotId) => {
  const slot = gameData.layout.slots.find(entry => entry.innerwearId === slotId);
  page.dom.window.document.querySelector(`.gear-slot[data-slot-id="${slot.id}"]`).click();
};
const magazineNames = page => pickerRows(page, '彈匣種類').map(row => row.querySelector('span').textContent);

async function bossHealthFixture(runtime) {
  const { circuitBoardRowsField, serializeCircuitBoardRows } = await runtime.load('frontend/circuit-board-rows.ts');
  const state = nephronMagazineState([
    ['upper', '超級彈匣[極度緩慢]', 'Lv.1'], ['lowerwear', '支援彈匣I', 'Lv.1'],
    ['lowerwearAlternative', '戰鬥彈匣Type - I', 'Lv.2'], ['gloves', '經典彈匣Type - I', 'Lv.1'],
  ]);
  state.values['Accessory.Earring'] = '格雷特的勳章';
  for (const chip of gameData.chipSlots.slots) { delete state.values[chip.attributeField]; delete state.values[chip.tuningField]; }
  for (const circuit of gameData.circuits.inputs) {
    state.values[circuit.attributeField] = '無關傷害'; state.values[circuit.valueField] = 0;
    delete state.values[circuitBoardRowsField(circuit.attributeField)];
  }
  const chip = (slotId, name) => {
    const slot = gameData.chipSlots.slots.find(entry => entry.id === slotId);
    const option = gameData.chips.chips.find(entry => entry.name === name);
    state.values[slot.attributeField] = name; state.values[slot.tuningField] = option.tuningLevels[0].level;
    return option.tuningLevels[0].value;
  };
  chip('upper', '強者%'); chip('gloves', '排熱%');
  chip('lowerwear', '流血%'); chip('lowerwearAlternative', '兩極化%');
  for (const [id, attribute, value, level, forging] of [
    ['lowerwear', '強者%', 0.1, 'Lv.10', 0], ['lowerwearAlternative', '排熱%', 0.14, 'Lv.12', 12],
  ]) {
    const slot = gameData.innerwear.slots.find(entry => entry.id === id);
    state.values[slot.enhancementField] = level; state.values[slot.forgingField] = forging;
    const circuit = gameData.circuits.inputs.find(entry => entry.slot === id);
    state.values[circuitBoardRowsField(circuit.attributeField)] = serializeCircuitBoardRows([{ attribute, percentageValue: value }]);
  }
  return { state, circuitBoardRowsField };
}

test('capped cards identify which pants exceed the cap and keep the effective average and manual selection', async () => {
  const state = upgradeCatalogState({ ...structuredClone(stateA), lowerwearAlternativeEnabled: true });
  const chip = gameData.chipSlots.slots.find(entry => entry.id === 'lowerwear');
  state.values[chip.attributeField] = 'chip-polarizationPct';
  state.values[chip.tuningField] = '+7';
  const page = await uiPage(state, state);
  try {
    const { document, Event } = page.dom.window;
    const card = () => document.querySelector('[data-disclosure-key="stat:polarizationPct"]');
    const toggle = (id, value) => {
      const field = document.getElementById(id);
      if (field.type === 'checkbox') field.checked = value;
      else field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    };
    assert.equal(card().querySelector('summary strong').textContent, '59.6%');
    assert.equal(card().querySelector('.cap-overflow').textContent, '下衣超出上限 4.2%');
    assert.equal(card().querySelector('.stat-details').childElementCount, 0);
    openStatCards(page, 'stat:polarizationPct');
    const breakdown = card().querySelector('.stat-cap-breakdown');
    assert.match(breakdown.textContent, /下衣64\.2% → 60%（超出4\.2%）/);
    assert.match(breakdown.textContent, /強／排褲59\.2% → 59\.2%/);
    assert.match(breakdown.textContent, /有效平均 59\.6%/);
    assert.match(card().textContent, /與基準配置相同/);
    const summary = card().querySelector('summary');
    const untouched = document.querySelector('[data-disclosure-key="stat:cooldownReductionPct"] summary strong');
    summary.focus();
    toggle('alternate', false);
    assert.equal(card().querySelector('summary'), summary);
    assert.equal(document.activeElement, summary);
    assert.ok(untouched.isConnected);
    assert.equal(card().querySelector('.stat-cap-breakdown'), null);
    assert.match(card().querySelector('summary').textContent, /60%超出上限 4\.2%/);
    toggle('boss-health-enabled', true);
    toggle('boss-health-lowerwear', 'lowerwearB');
    toggle('boss-health-comparison', 'below');
    assert.equal(card().querySelector('summary strong').textContent, '59.2%');
    assert.equal(card().querySelector('.cap-overflow'), null);
    assert.match(card().textContent, /基準 59\.6% → 目前 59\.2%/);
    toggle('boss-health-enabled', false);
    toggle('alternate', true);
    assert.equal(card().querySelector('summary strong').textContent, '59.6%');
    assert.equal(document.getElementById('boss-health-lowerwear').value, 'lowerwearB');
    card().open = false;
    card().dispatchEvent(new Event('toggle'));
    assert.equal(card().querySelector('.stat-details').childElementCount, 0);
    openStatCards(page, 'stat:polarizationPct');
    assert.equal(card().querySelector('.stat-cap-breakdown').textContent, breakdown.textContent);
  } finally { page.close(); }

  const mixed = structuredClone(state);
  const gloves = gameData.chipSlots.slots.find(entry => entry.id === 'gloves');
  delete mixed.values[gloves.attributeField];
  delete mixed.values[gloves.tuningField];
  mixed.values[chip.tuningField] = '+10';
  const underAverage = await uiPage(mixed, state);
  try {
    openStatCards(underAverage, 'stat:polarizationPct');
    const card = underAverage.dom.window.document.querySelector('[data-disclosure-key="stat:polarizationPct"]');
    assert.equal(card.querySelector('summary strong').textContent, '57.1%');
    assert.equal(card.querySelector('.cap-overflow').textContent, '下衣超出上限 4.2%');
    assert.match(card.querySelector('.stat-cap-breakdown').textContent, /超出4\.2%/);
  } finally { underAverage.close(); }

  const alternateChip = gameData.chipSlots.slots.find(entry => entry.id === 'lowerwearAlternative');
  for (const [tuningA, tuningB, message] of [
    ['', '+7', '強/排褲超出上限 4.2%'], ['+7', '+7', '兩件皆超出上限 4.2%'],
    ['+7', '+8', '兩件皆超出上限 4.2%／5.2%'], ['', '', null],
  ]) {
    const variant = structuredClone(state);
    for (const [slot, tuning] of [[chip, tuningA], [alternateChip, tuningB]]) {
      if (tuning) {
        variant.values[slot.attributeField] = 'chip-polarizationPct';
        variant.values[slot.tuningField] = tuning;
      } else {
        delete variant.values[slot.attributeField];
        delete variant.values[slot.tuningField];
      }
    }
    const page = await uiPage(variant, state);
    try {
      openStatCards(page, 'stat:polarizationPct');
      const card = page.dom.window.document.querySelector('[data-disclosure-key="stat:polarizationPct"]');
      assert.equal(card.querySelector('.cap-overflow')?.textContent ?? null, message);
      assert.equal((card.querySelector('.stat-cap-breakdown').textContent.match(/超出[45]\.2%/g) ?? []).length,
        Number(Boolean(tuningA)) + Number(Boolean(tuningB)));
    } finally { page.close(); }
  }
});

test('polarization hides floating-point overflow at 60% but shows a real 0.1% excess', async () => {
  const state = upgradeCatalogState({ ...structuredClone(stateA), lowerwearAlternativeEnabled: true });
  for (const [extra, excess] of [[0.8, false], [0.9, true]]) {
    const data = structuredClone(gameData);
    // The sample totals 59.20000000000001% before this addition.
    data.parameters.characterBase.polarizationPct = extra;
    const page = await uiPage(state, null, { data });
    try {
      const { document } = page.dom.window;
      const card = () => document.querySelector('[data-disclosure-key="stat:polarizationPct"]');
      const warning = () => card().querySelector('.cap-overflow')?.textContent ?? null;
      assert.equal(card().querySelector('summary strong').textContent, '60%');
      assert.equal(warning(), excess ? '兩件皆超出上限 0.1%' : null);
      openStatCards(page, 'stat:polarizationPct');
      const details = card().querySelector('.stat-cap-breakdown').textContent;
      assert.deepEqual(details.match(/超出[\d.]+%/g) ?? [], excess ? ['超出0.1%', '超出0.1%'] : []);
      document.querySelector('#alternate').click();
      assert.equal(warning(), excess ? '超出上限 0.1%' : null);
    } finally { page.close(); }
  }
});

test('adaptability, cooldown and both combat rates only warn about a visible excess', async () => {
  const runtime = await createRuntime();
  const { evaluateLoadout } = await runtime.load('frontend/projection.ts');
  const { rightIceCooldown } = await runtime.load('frontend/right-ice-cooldown.ts');
  const { createResultCardsView } = await runtime.load('frontend/result-cards-view.ts');
  const render = createResultCardsView(gameData, new Intl.NumberFormat('zh-TW'),
    id => gameData.classes.classes.find(entry => entry.id === id), String);
  const state = upgradeCatalogState({ ...structuredClone(stateA), lowerwearAlternativeEnabled: true });
  const evaluation = evaluateLoadout(gameData, state);
  const ice = rightIceCooldown(gameData, state.values);
  for (const excess of [-1e-13, 0, 1e-13, 0.000001, 0.1]) {
    const raw = 60 + excess;
    Object.assign(evaluation.attributes.stats.adaptabilityPct, {
      sharedTotal: raw, lowerwearA: 0, lowerwearB: 0, totalBeforeCap: raw, finalTotal: Math.min(60, raw),
    });
    evaluation.cooldownSources = [{ sourceId: 'resonance-cooldown-reduction', valuePct: 35 - ice + excess }];
    for (const key of ['critRate', 'extremization']) {
      Object.assign(evaluation.combatRates[key], { valueBeforeUpperCap: (100 + excess) / 100, finalRate: 1 });
    }
    const cards = JSDOM.fragment(render(state, null, evaluation, null));
    for (const key of ['stat:adaptabilityPct', 'stat:cooldownReductionPct', 'combat:critRate', 'combat:extremization']) {
      const card = cards.querySelector('[data-disclosure-key="' + key + '"]');
      const prefix = key === 'stat:adaptabilityPct' ? '兩件皆' : '';
      assert.equal(card.querySelector('.cap-overflow')?.textContent ?? null,
        excess === 0.1 ? prefix + '超出上限 0.1%' : null, key + ' ' + excess);
      if (excess !== 0.1) assert.doesNotMatch(card.textContent, /超出|適用上限後/);
    }
  }
});

test('capped card summaries place the overflow amount before the separate baseline difference', async () => {
  const data = structuredClone(gameData);
  const baseline = upgradeCatalogState({ ...structuredClone(stateA), lowerwearAlternativeEnabled: true });
  const leftIce = data.catalogs['equipment/left-ice.json'].items.find(item => item.id === baseline.values['Left.Ice.Set']);
  leftIce.stats.polarizationPct -= 1.1;
  data.parameters.characterBase.adaptabilityPct = 1;
  const state = structuredClone(baseline);
  const chip = data.chipSlots.slots.find(entry => entry.id === 'lowerwear');
  state.values[chip.attributeField] = 'chip-polarizationPct';
  state.values[chip.tuningField] = '+7';
  const page = await uiPage(state, baseline, { data });
  try {
    const { document } = page.dom.window;
    const summary = key => document.querySelector(`[data-disclosure-key="stat:${key}"] summary`);
    assert.equal(summary('adaptabilityPct').querySelector('.cap-overflow').textContent, '兩件皆超出上限 1%');
    const figures = [...summary('polarizationPct').querySelectorAll('small')];
    assert.deepEqual(figures.map(node => node.textContent), ['下衣超出上限 3.1%', '+0.95%']);
    assert.ok(figures[1].classList.contains('positive'));
  } finally { page.close(); }
});

test('Boss health mode applies only the selected pants and HP phase while disabled mode stays identical', async () => {
  const runtime = await createRuntime();
  const { state, circuitBoardRowsField } = await bossHealthFixture(runtime);
  const { evaluateLoadout, resolveLoadoutSources } = await runtime.load('frontend/projection.ts');
  const { createAttributeEquivalenceCalculator, comparableAttributes } = await runtime.load('calculation/attribute-equivalence.ts');
  const normalized = value => JSON.parse(JSON.stringify(value));
  const ordinary = evaluateLoadout(gameData, state, false, true);
  assert.ok(ordinary.damage, String(ordinary.damageError));
  const commonSources = resolveLoadoutSources(gameData, state).sources.shared;
  const sharedStrong = commonSources.reduce((sum, source) => sum + (source.stats.strongerPct ?? 0), 0);
  const sharedHeat = commonSources.reduce((sum, source) => sum + (source.stats.heatPct ?? 0), 0);
  assert.deepEqual(normalized(evaluateLoadout(gameData, { ...state,
    bossHealthCondition: { enabled: false, comparison: 'below', lowerwear: 'lowerwearB' } }, false, true)), normalized(ordinary));
  const original = JSON.stringify(state);
  for (const lowerwear of ['lowerwearA', 'lowerwearB']) for (const comparison of ['above', 'below']) {
    const selected = lowerwear === 'lowerwearA' ? 'lowerwear' : 'lowerwearAlternative';
    const excluded = lowerwear === 'lowerwearA' ? 'lowerwearAlternative' : 'lowerwear';
    const condition = { enabled: true, comparison, lowerwear };
    const current = { ...state, bossHealthCondition: condition };
    const evaluation = evaluateLoadout(gameData, current, false, true);
    assert.ok(evaluation.damage, String(evaluation.damageError));
    const result = evaluation.damage.result, attributes = result.attributes;
    assert.equal(result.lowerwearConfigurations, undefined, 'a single pants calculation never averages medal bonuses');
    const expectedStrong = comparison === 'above' ? sharedStrong + (selected === 'lowerwear' ? 10 : 0) : 0;
    const expectedHeat = comparison === 'below' ? sharedHeat + (selected === 'lowerwearAlternative' ? 14 : 0) : 0;
    assert.equal(attributes.conditionalDamage.strongerPct, expectedStrong, JSON.stringify(attributes.conditionalDamage.strongerSources));
    assert.equal(attributes.conditionalDamage.heatPct, expectedHeat, JSON.stringify(attributes.conditionalDamage.heatSources));
    assert.equal(result.finalDamage.conditionalFactor, 1 + (comparison === 'above' ? expectedStrong : expectedHeat) / 100);
    const sources = resolveLoadoutSources(gameData, current).sources;
    assert.equal(sources.lowerwearAlternativeEnabled, false); assert.equal(sources.lowerwearB.length, 0);
    assert.ok(sources.lowerwearA.some(source => source.sourceId === `innerwear:${selected}`));
    assert.ok(sources.lowerwearA.some(source => source.sourceId === `chip:${selected}`));
    assert.ok(![...sources.shared, ...sources.lowerwearA].some(source => source.sourceId.endsWith(`:${excluded}`)
      || source.sourceId.includes(`:${excluded}:`)));
    for (const detail of Object.values(attributes.stats)) {
      assert.equal(detail.lowerwearBSources.length, 0); assert.equal(detail.lowerwearAverage, detail.lowerwearA);
    }
    assert.equal(result.generalMultiplicativeDamage.factors.find(effect => effect.sourceId === 'grett-medal:support-magazines')?.factor,
      selected === 'lowerwear' ? 1.01 : undefined);
    assert.equal(result.multiplicativeCritDamage.factors.find(effect => effect.sourceId === 'grett-medal:classic-combat-magazines').factor,
      selected === 'lowerwear' ? 1.005 : 1.01);
    const noSwitch = evaluateLoadout(gameData, { ...current, lowerwearAlternativeEnabled: false }, false, true);
    assert.deepEqual(normalized(noSwitch), normalized(evaluation), 'the selected single pants do not depend on the switching checkbox');
    const corrupt = structuredClone(upgradeCatalogState(current));
    const slot = gameData.innerwear.slots.find(entry => entry.id === excluded);
    corrupt.values[slot.enhancementField] = 'Lv.999'; corrupt.values[slot.forgingField] = -99;
    const chip = gameData.chipSlots.slots.find(entry => entry.id === excluded);
    corrupt.values[chip.attributeField] = '無效芯片'; corrupt.values[chip.tuningField] = '無效調校';
    const circuit = gameData.circuits.inputs.find(entry => entry.slot === excluded);
    corrupt.values[circuitBoardRowsField(circuit.attributeField)] = '[{"attribute":"無效電路","percentageValue":9}]';
    const magazine = gameData.nephronArmor.fields.find(entry => entry.slotId === excluded);
    corrupt.values[magazine.magazineField] = '無效彈匣'; corrupt.values[magazine.magazineLevelField] = 'Lv.99';
    for (const entry of gameData.mapping.magicStoneSelections.inputGroups.filter(entry => entry.configuration === (excluded === 'lowerwear' ? 'lowerwearA' : 'lowerwearB'))) corrupt.values[entry.selectionField] = '無效魔法石';
    for (const fieldId of gameData.appraisals.slots.find(entry => entry.id === excluded).inputFields) corrupt.values[fieldId] = '無效鑑定';
    assert.deepEqual(normalized(evaluateLoadout(gameData, corrupt, false, true)), normalized(evaluation), 'unused pants are excluded before validation and combat-rate resolution');
    const calculator = createAttributeEquivalenceCalculator(evaluation.comparisonInput, result, comparableAttributes(gameData.attributes.attributes));
    assert.equal(calculator.compare(comparison === 'above' ? 'heatPct' : 'strongerPct', 10).targetGainPct, null);
    assert.ok(calculator.compare(comparison === 'above' ? 'strongerPct' : 'heatPct', 10).targetGainPct > 0);
  }
  assert.equal(JSON.stringify(state), original, 'selection does not rewrite saved equipment');
});

test('Boss health single-pants mode retains the selected ordinary armor appraisals and magic stones', async () => {
  const runtime = await createRuntime();
  const { state } = await bossHealthFixture(runtime);
  const { evaluateLoadout, resolveLoadoutSources } = await runtime.load('frontend/projection.ts');
  for (const [index, id] of ['lowerwear', 'lowerwearAlternative'].entries()) {
    const armor = gameData.innerwear.slots.find(entry => entry.id === id);
    state.values[armor.typeField] = '百億';
    const appraisals = gameData.appraisals.slots.find(entry => entry.id === id);
    for (const fieldId of appraisals.inputFields) delete state.values[fieldId];
    state.values[appraisals.inputFields[0]] = index ? '極大化+2%' : '致命一擊+1%';
    const magicStones = gameData.mapping.magicStoneSelections.inputGroups.filter(entry => entry.configuration === (index ? 'lowerwearB' : 'lowerwearA'));
    for (const entry of magicStones) delete state.values[entry.selectionField];
    const stone = gameData.catalogs[gameData.mapping.magicStoneSelections.catalogFile].items
      .find(entry => entry.id === (index ? 'magic-stone-sage-extremization' : 'magic-stone-hunting-boss-damage'));
    state.values[magicStones[0].selectionField] = stone.targetApplications.armor.sourceName;
  }
  for (const lowerwear of ['lowerwearA', 'lowerwearB']) {
    const selected = lowerwear === 'lowerwearA' ? 'lowerwear' : 'lowerwearAlternative';
    const current = { ...state, lowerwearAlternativeEnabled: false,
      bossHealthCondition: { enabled: true, comparison: 'above', lowerwear } };
    const evaluation = evaluateLoadout(gameData, current);
    assert.ok(evaluation.damage, String(evaluation.damageError));
    const sources = resolveLoadoutSources(gameData, current).sources;
    assert.equal(sources.lowerwearB.length, 0);
    const appraisal = sources.lowerwearA.find(source => source.sourceId.startsWith('armor-appraisal:'));
    assert.ok(appraisal.sourceId.includes(`:${selected}:`));
    assert.deepEqual(JSON.parse(JSON.stringify(appraisal.stats)), lowerwear === 'lowerwearA' ? { critRatePct: 1 } : { extremizationPct: 2 });
    const magicField = gameData.mapping.magicStoneSelections.inputGroups.find(entry => entry.configuration === lowerwear).selectionField;
    const stone = sources.lowerwearA.find(source => source.sourceId.includes(magicField));
    assert.deepEqual(JSON.parse(JSON.stringify(stone.stats)), lowerwear === 'lowerwearA' ? { bossDamagePct: 2.5 } : { extremizationPct: 6 });
    assert.equal(evaluation.damage.result.generalMultiplicativeDamage.factors.some(effect => effect.sourceId === 'grett-medal:support-magazines'), false);
  }
});

test('重點同一裝備格或切換 Boss 體力時保留無關編輯欄，強／排褲仍依條件啟用', async t => {
  const page = await uiPage({ ...stateA, lowerwearAlternativeEnabled: false });
  t.after(() => page.close());
  const { document, Event } = page.dom.window;
  const panel = document.getElementById('inspector');
  const weapon = document.querySelector('#slots [aria-pressed="true"]');
  const beast = document.querySelector('[data-beast-slot-id="ring-two"]');
  const change = (id, value) => {
    const input = document.getElementById(id);
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  for (const button of [weapon, beast, weapon]) {
    button.click();
    const field = panel.querySelector('.picker input');
    assert.ok(field);
    page.runtime.resetCounts();
    button.click();
    change('alternate', true);
    change('alternate', false);
    assert.equal(panel.querySelector('.picker input'), field);
    assert.equal(page.runtime.counts.renderInspector ?? 0, 0);
    assert.deepEqual([...document.querySelectorAll('.gear-slot[aria-pressed="true"]')], [button]);
  }
  openMagazineSlot(page, 'lowerwearAlternative');
  assert.match(panel.textContent, /請先啟用/);
  change('boss-health-enabled', true);
  change('boss-health-lowerwear', 'lowerwearB');
  const enabled = panel.querySelector('.picker input');
  assert.ok(enabled);
  page.runtime.resetCounts();
  change('boss-health-comparison', 'below');
  assert.equal(panel.querySelector('.picker input'), enabled);
  assert.equal(page.runtime.counts.renderSlots ?? 0, 0);
  assert.equal(page.readState().bossHealthCondition.comparison, 'below');
  change('boss-health-lowerwear', 'lowerwearA');
  assert.match(panel.textContent, /請先啟用/);
  assert.equal(enabled.isConnected, false);
});

test('Boss health controls preserve HP phase, selected pants and damage through history, baseline, JSON and reload', async () => {
  const runtime = await createRuntime();
  const { state } = await bossHealthFixture(runtime);
  const page = await uiPage(state);
  let reloaded;
  const control = (target, id) => target.dom.window.document.getElementById(id);
  const change = (id, value) => {
    const input = control(page, id);
    if (input.type === 'checkbox') input.checked = value; else input.value = value;
    input.dispatchEvent(new page.dom.window.Event('change', { bubbles: true }));
  };
  try {
    const { projectDamage } = await page.runtime.load('frontend/projection.ts');
    const damage = target => projectDamage(gameData, target.readState()).result.finalDamage.finalDamage;
    const before = damage(page);
    assert.equal(control(page, 'boss-health-enabled').checked, false);
    assert.equal(control(page, 'boss-health-lowerwear').parentElement.hidden, true);
    await workloadActions.baseline(page);
    change('boss-health-enabled', true);
    assert.equal(control(page, 'boss-health-lowerwear').parentElement.hidden, false);
    openMagazineSlot(page, 'lowerwearAlternative');
    assert.ok(!magazineNames(page).includes('支援彈匣I'), 'magazine uniqueness still covers the unused pants');
    change('boss-health-comparison', 'below'); change('boss-health-lowerwear', 'lowerwearB');
    const expected = { enabled: true, comparison: 'below', lowerwear: 'lowerwearB' };
    assert.deepEqual(page.readState().bossHealthCondition, expected);
    openStatCards(page);
    assert.doesNotMatch(page.dom.window.document.querySelector('#results').textContent, /下衣\+強\/排褲平均/);
    const activeDamage = damage(page);
    await workloadActions.undo(page); assert.equal(control(page, 'boss-health-lowerwear').value, 'lowerwearA');
    await workloadActions.redo(page); assert.equal(control(page, 'boss-health-lowerwear').value, 'lowerwearB'); assert.equal(damage(page), activeDamage);
    const exported = await page.exportJson(); assert.deepEqual(exported.bossHealthCondition, expected);
    await page.importJson(JSON.stringify(exported)); assert.deepEqual(page.readState().bossHealthCondition, expected);
    assert.doesNotMatch(page.dom.window.document.querySelector('#profile-message').textContent, /已留空/);
    reloaded = await uiPage(page.readState());
    assert.equal(control(reloaded, 'boss-health-enabled').checked, true);
    assert.equal(control(reloaded, 'boss-health-comparison').value, 'below');
    assert.equal(control(reloaded, 'boss-health-lowerwear').value, 'lowerwearB'); assert.equal(damage(reloaded), activeDamage);
    await workloadActions.restore(page); assert.equal(control(page, 'boss-health-enabled').checked, false); assert.equal(damage(page), before);
    await workloadActions.undo(page); assert.deepEqual(page.readState().bossHealthCondition, expected);
    delete exported.bossHealthCondition;
    await page.importJson(JSON.stringify(exported));
    assert.equal(control(page, 'boss-health-enabled').checked, false);
    assert.equal(page.readState().bossHealthCondition, undefined); assert.equal(damage(page), before);
  } finally { page.close(); reloaded?.close(); }
});

test('support magazines default to locked level one and only affect damage through the medal across saves and restoration', async () => {
  const initial = nephronMagazineState([], false);
  initial.values['Accessory.Earring'] = '';
  const page = await uiPage(initial);
  let reloaded;
  const upper = gameData.nephronArmor.fields.find(field => field.slotId === 'upper');
  const gloves = gameData.nephronArmor.fields.find(field => field.slotId === 'gloves');
  const levelInput = target => target.dom.window.document.querySelector('input[aria-label="彈匣等級"]');
  const assertFixed = target => {
    assert.equal(levelInput(target).value, 'Lv.1'); assert.equal(levelInput(target).disabled, true);
    assert.equal(levelInput(target).closest('.picker').querySelector('.picker-clear').disabled, true);
  };
  try {
    const { projectDamage } = await page.runtime.load('frontend/projection.ts');
    const result = () => projectDamage(gameData, page.readState()).result;
    const supportFactor = () => result().generalMultiplicativeDamage.factors.find(effect => effect.sourceId === 'grett-medal:support-magazines')?.factor;
    const baseDamage = result().finalDamage.finalDamage;
    openMagazineSlot(page, 'upper'); selectPicker(page, '彈匣種類', '支援彈匣I'); assertFixed(page);
    assert.equal(page.readState().values[upper.magazineLevelField], 'Lv.1');
    assert.equal(result().finalDamage.finalDamage, baseDamage);
    openMagazineSlot(page, 'gloves');
    assert.ok(!magazineNames(page).includes('支援彈匣I')); assert.ok(magazineNames(page).includes('支援彈匣II'));
    selectPicker(page, '彈匣種類', '支援彈匣II'); assertFixed(page);
    assert.equal(result().finalDamage.finalDamage, baseDamage, 'neither support option has an intrinsic damage effect');
    const { createCatalogIndex } = await page.runtime.load('frontend/catalog-index.ts');
    const levels = createCatalogIndex(gameData).resolveFieldChoices(gloves.magazineLevelField, page.readState().values);
    assert.deepEqual(Array.from(levels), ['Lv.1']); assert.ok(Object.isFrozen(levels));
    page.dom.window.document.querySelector('button[data-slot-id="Accessory.Earring"]').click();
    selectPicker(page, '選擇裝備', '格雷特的勳章'); assert.equal(supportFactor(), 1.015);
    openMagazineSlot(page, 'upper');
    page.dom.window.document.querySelector('input[aria-label="彈匣種類"]').closest('.picker').querySelector('.picker-clear').click();
    assert.equal(supportFactor(), 1.01);
    await workloadActions.undo(page); assertFixed(page); assert.equal(supportFactor(), 1.015);
    await workloadActions.redo(page); assert.equal(supportFactor(), 1.01);
    await workloadActions.undo(page); assertFixed(page);
    const exported = await page.exportJson(); await page.importJson(JSON.stringify(exported));
    assertFixed(page); assert.equal(supportFactor(), 1.015);
    assert.doesNotMatch(page.dom.window.document.querySelector('#profile-message').textContent, /已留空/);
    const saved = page.readState();
    saved.values[upper.magazineLevelField] = 'Lv.6'; delete saved.values[gloves.magazineLevelField];
    reloaded = await uiPage(saved);
    assert.equal(reloaded.readState().values[upper.magazineLevelField], 'Lv.1');
    assert.equal(reloaded.readState().values[gloves.magazineLevelField], 'Lv.1', 'normalization is persisted without requiring another edit');
    openMagazineSlot(reloaded, 'upper'); assertFixed(reloaded);
    selectPicker(reloaded, '彈匣種類', '戰鬥彈匣Type - I');
    assert.equal(levelInput(reloaded).disabled, false); assert.equal(levelInput(reloaded).value, '');
    selectPicker(reloaded, '彈匣等級', 'Lv.4');
    selectPicker(reloaded, '彈匣種類', '支援彈匣I'); assertFixed(reloaded);
  } finally { page.close(); reloaded?.close(); }
});

test('new super magazines are fixed-level choices with no intrinsic damage and count toward the medal', async () => {
  const initial = nephronMagazineState([], false); initial.values['Accessory.Earring'] = '';
  const page = await uiPage(initial);
  try {
    const { projectDamage } = await page.runtime.load('frontend/projection.ts');
    const result = () => projectDamage(gameData, page.readState()).result;
    const before = result().finalDamage.finalDamage;
    for (const [slot, name] of [['upper', '超級彈匣I'], ['gloves', '超級彈匣II']]) {
      openMagazineSlot(page, slot); selectPicker(page, '彈匣種類', name);
      const level = page.dom.window.document.querySelector('input[aria-label="彈匣等級"]');
      assert.equal(level.value, 'Lv.1'); assert.equal(level.disabled, true);
      assert.equal(result().finalDamage.finalDamage, before);
    }
    page.dom.window.document.querySelector('button[data-slot-id="Accessory.Earring"]').click();
    selectPicker(page, '選擇裝備', '格雷特的勳章');
    assert.equal(result().generalMultiplicativeDamage.factors.find(item => item.sourceId === 'grett-medal:super-magazines')?.factor, 1.01);
    const exported = await page.exportJson(); await page.importJson(JSON.stringify(exported));
    assert.equal(result().generalMultiplicativeDamage.factors.find(item => item.sourceId === 'grett-medal:super-magazines')?.factor, 1.01);
  } finally { page.close(); }
});

test('Grett medal magazine bonuses enter the existing damage products independently of basic medal and raid effects', async () => {
  const runtime = await createRuntime();
  const { evaluateLoadout } = await runtime.load('frontend/projection.ts');
  const data = gameData;
  const state = nephronMagazineState([
    ['upper', '超級彈匣[極度緩慢]', 'Lv.1'], ['lowerwear', '超級彈匣[推進器]', 'Lv.1'],
    ['lowerwearAlternative', '支援彈匣I', 'Lv.1'],
    ['gloves', '經典彈匣Type - I', 'Lv.1'], ['shoes', '戰鬥彈匣Type - I', 'Lv.1'],
  ]);
  state.values['Accessory.Earring'] = '格雷特的勳章'; state.nephronRaidEnabled = true;
  const evaluation = evaluateLoadout(data, state, false, true);
  assert.ok(evaluation.damage, String(evaluation.damageError));
  const result = evaluation.damage.result;
  const general = result.generalMultiplicativeDamage.factors;
  const { calculateLoadout } = await runtime.load('calculation/loadout-engine.ts');
  const expectedBonuses = {
    lowerwearA: [
      { sourceId: 'grett-medal:super-magazines', stats: { multiplicativeDamagePct: 1 } },
      { sourceId: 'grett-medal:classic-combat-magazines', stats: { multiplicativeCritDamagePct: 1 } },
    ],
    lowerwearB: [
      { sourceId: 'grett-medal:super-magazines', stats: { multiplicativeDamagePct: 0.5 } },
      { sourceId: 'grett-medal:support-magazines', stats: { multiplicativeDamagePct: 1 } },
      { sourceId: 'grett-medal:classic-combat-magazines', stats: { multiplicativeCritDamagePct: 1 } },
    ],
  };
  assert.equal(result.lowerwearConfigurations.length, 2);
  const { updateLoadoutDefense } = await runtime.load('calculation/loadout-engine.ts');
  const changed = updateLoadoutDefense(evaluation.comparisonInput, result, .35, .025);
  assert.deepEqual(changed.result, calculateLoadout(changed.comparisonInput));
  assert.deepEqual(updateLoadoutDefense(changed.comparisonInput, changed.result, 0, 0).result, result);
  for (const { configuration, result: variant } of result.lowerwearConfigurations) {
    const expected = expectedBonuses[configuration];
    assert.deepEqual(JSON.parse(JSON.stringify(evaluation.comparisonInput.lowerwearBonusSources[configuration])), expected);
    const input = evaluation.comparisonInput;
    const oracle = calculateLoadout({ ...input, lowerwearBonusSources: undefined,
      sources: { ...input.sources, shared: [...input.sources.shared, ...expected] } });
    assert.ok(Math.abs(variant.finalDamage.finalDamage - oracle.finalDamage.finalDamage)
      <= oracle.finalDamage.finalDamage * 1e-12, configuration);
  }
  assert.equal(result.finalDamage.finalDamage,
    result.lowerwearConfigurations.reduce((sum, entry) => sum + entry.result.finalDamage.finalDamage, 0) / 2);
  const input = evaluation.comparisonInput;
  const disabledInput = { ...input, sources: { ...input.sources, lowerwearAlternativeEnabled: false } };
  const disabled = calculateLoadout(disabledInput);
  const primaryOnly = calculateLoadout({ ...disabledInput, lowerwearBonusSources: undefined,
    sources: { ...disabledInput.sources, shared: [...disabledInput.sources.shared, ...expectedBonuses.lowerwearA] } });
  assert.equal(disabled.lowerwearConfigurations, undefined);
  assert.ok(Math.abs(disabled.finalDamage.finalDamage - primaryOnly.finalDamage.finalDamage)
    <= primaryOnly.finalDamage.finalDamage * 1e-12, 'disabling switching uses the primary configuration alone');
  assert.equal(general.find(effect => effect.sourceId === 'nephron-raid:grett-medal').factor, 1.03);
  const basicMedal = general.filter(effect => effect.sourceId === 'simulator:Accessory.Earring');
  assert.equal(basicMedal.length, 1, 'basic medal effect remains a separate source');
  assert.equal(basicMedal[0].factor, 1.06);
  assert.equal(general.find(effect => effect.sourceId.includes('super-extreme-slow')).factor, 1.005, 'original magazine effect is unchanged');
  const withoutAlternative = evaluateLoadout(data, { ...state, lowerwearAlternativeEnabled: false }).damage.result;
  assert.ok(!withoutAlternative.generalMultiplicativeDamage.factors.some(effect => effect.sourceId === 'grett-medal:support-magazines'));
  for (const earring of ['', '天線耳環']) {
    const unequipped = evaluateLoadout(data, { ...state, values: { ...state.values, 'Accessory.Earring': earring } }).damage.result;
    assert.ok(![...unequipped.generalMultiplicativeDamage.factors, ...unequipped.multiplicativeCritDamage.factors]
      .some(effect => effect.sourceId.startsWith('grett-medal:')));
  }
});

test('Grett medal lowerwear bonuses average final damages and keep equivalent comparisons on the same basis', async () => {
  const runtime = await createRuntime();
  const { evaluateLoadout } = await runtime.load('frontend/projection.ts');
  const { finalDamageInputs, prepareLoadoutAttributes, evaluatePreparedLoadout } = await runtime.load('calculation/loadout-engine.ts');
  const { calculateFinalDamage } = await runtime.load('calculation/final-damage.ts');
  const { createAttributeEquivalenceCalculator, comparableAttributes } = await runtime.load('calculation/attribute-equivalence.ts');
  const state = nephronMagazineState([
    ['upper', '超級彈匣[極度緩慢]', 'Lv.1'], ['lowerwear', '超級彈匣[推進器]', 'Lv.1'],
    ['lowerwearAlternative', '戰鬥彈匣Type - I', 'Lv.1'], ['gloves', '經典彈匣Type - I', 'Lv.1'],
  ]);
  state.values['Accessory.Earring'] = '格雷特的勳章';
  const original = JSON.stringify(state);
  const evaluation = evaluateLoadout(gameData, state, false, true);
  assert.ok(evaluation.damage, String(evaluation.damageError));
  assert.equal(runtime.counts.aggregateCharacterAttributes, 1, 'configuration bonuses reuse the prepared attributes');
  const result = evaluation.damage.result, input = evaluation.comparisonInput;
  assert.equal(result.lowerwearConfigurations.length, 2);
  const { projectEquipmentDefenseRates, equipmentDefenseRates } = await runtime.load('frontend/projection.ts');
  assert.deepEqual(projectEquipmentDefenseRates(gameData, state), equipmentDefenseRates(evaluation));
  const partial = structuredClone(state);
  delete partial.values['Weapon.ENHC'];
  assert.deepEqual(projectEquipmentDefenseRates(gameData, partial), equipmentDefenseRates(evaluateLoadout(gameData, partial, false)));
  const averagedProducts = calculateFinalDamage(finalDamageInputs(input, result)).finalDamage;
  assert.ok(Math.abs(averagedProducts - result.finalDamage.finalDamage) > 1e-6, 'average final damage, not the product of separately averaged bonuses');
  const attributes = comparableAttributes(gameData.attributes.attributes);
  const calculator = createAttributeEquivalenceCalculator(input, result, attributes);
  assert.equal(calculator.baseDamage, result.finalDamage.finalDamage);
  for (const key of ['doubleAttackPct', 'bleedDamagePct', 'multiplicativeDamagePct', 'multiplicativeCritDamagePct']) {
    const changed = { ...input, sources: { ...input.sources, shared: [
      ...input.sources.shared, { sourceId: 'equivalence:test', stats: { [key]: 10 } },
    ] } };
    const full = evaluatePreparedLoadout(changed, prepareLoadoutAttributes(changed)).result;
    assert.ok(full, key);
    assert.ok(Math.abs(calculator.damageWith(key, 10) - full.finalDamage.finalDamage)
      <= full.finalDamage.finalDamage * 1e-12, key);
  }
  const comparison = calculator.compare('bleedDamagePct', 10);
  const equivalent = comparison.rows.find(row => row.key === 'multiplicativeCritDamagePct');
  assert.equal(equivalent.status, 'ok');
  const actualGain = (calculator.damageWith(equivalent.key, equivalent.delta) / calculator.baseDamage - 1) * 100;
  assert.ok(Math.abs(actualGain - comparison.targetGainPct) < 1e-6);
  assert.equal(JSON.stringify(state), original, 'temporary configuration calculations do not change saved selections');
  const matching = nephronMagazineState([
    ['upper', '超級彈匣[極度緩慢]', 'Lv.1'], ['lowerwear', '戰鬥彈匣Type - I', 'Lv.1'],
    ['lowerwearAlternative', '經典彈匣Type - I', 'Lv.1'],
  ]);
  matching.values['Accessory.Earring'] = '格雷特的勳章';
  const same = evaluateLoadout(gameData, matching).damage.result;
  assert.equal(same.lowerwearConfigurations, undefined, 'identical tiers use the existing single evaluation');
  assert.equal(same.generalMultiplicativeDamage.factors.find(effect => effect.sourceId === 'grett-medal:super-magazines').factor, 1.005);
  assert.equal(same.multiplicativeCritDamage.factors.find(effect => effect.sourceId === 'grett-medal:classic-combat-magazines').factor, 1.005);
});

test('Grett medal magazine sources and factors update immediately when magazines or the medal change', async () => {
  const state = nephronMagazineState([
    ['upper', '超級彈匣[極度緩慢]', 'Lv.1'], ['lowerwear', '超級彈匣[推進器]', 'Lv.1'],
    ['lowerwearAlternative', '經典彈匣Type - I', 'Lv.1'], ['gloves', '戰鬥彈匣Type - I', 'Lv.1'],
  ]);
  state.values['Accessory.Earring'] = '格雷特的勳章';
  const page = await uiPage(state);
  const rows = () => [...page.dom.window.document.querySelectorAll('#results .stat-source-row')];
  const bonusFactors = label => rows().filter(row => row.querySelector('span')?.textContent === `格雷特的勳章：${label}加成`)
    .map(row => row.querySelector('strong').textContent);
  const clearMagazine = slot => {
    openMagazineSlot(page, slot);
    page.dom.window.document.querySelector('input[aria-label="彈匣種類"]').closest('.picker').querySelector('.picker-clear').click();
  };
  try {
    openStatCards(page, 'multiplicative-effect', 'stat:critDamagePct');
    assert.deepEqual(bonusFactors('超級彈匣'), ['×1.01', '×1.005']);
    assert.deepEqual(bonusFactors('經典／戰鬥彈匣'), ['×1.005', '×1.01']);
    assert.match(openFormula(page).textContent, /兩套配置分別套用勳章加成後，最終傷害取平均/);
    clearMagazine('upper');
    assert.deepEqual(bonusFactors('超級彈匣'), ['×1.005']);
    clearMagazine('lowerwear'); assert.deepEqual(bonusFactors('超級彈匣'), []);
    clearMagazine('gloves');
    assert.deepEqual(bonusFactors('經典／戰鬥彈匣'), ['×1.005'], 'enabled alternate lowerwear counts');
    const toggle = page.dom.window.document.querySelector('#alternate');
    toggle.checked = false; toggle.dispatchEvent(new page.dom.window.Event('change'));
    assert.deepEqual(bonusFactors('經典／戰鬥彈匣'), [], 'disabled alternate lowerwear does not count');
    toggle.checked = true; toggle.dispatchEvent(new page.dom.window.Event('change'));
    assert.deepEqual(bonusFactors('經典／戰鬥彈匣'), ['×1.005']);
    page.dom.window.document.querySelector('button[data-slot-id="Accessory.Earring"]').click();
    selectPicker(page, '選擇裝備', '天線耳環');
    assert.deepEqual(bonusFactors('超級彈匣'), []); assert.deepEqual(bonusFactors('經典／戰鬥彈匣'), []);
  } finally { page.close(); }
});

test('Nephron magazines reserve each full name across every slot before choosing a level and release on change or clear', async () => {
  const page = await uiPage(nephronMagazineState());
  const slow = '超級彈匣[極度緩慢]', booster = '超級彈匣[推進器]';
  try {
    for (const magazine of gameData.nephronArmor.magazines) {
      openMagazineSlot(page, 'upper'); selectPicker(page, '彈匣種類', magazine.name);
      for (const field of gameData.nephronArmor.fields.filter(entry => entry.slotId !== 'upper')) {
        openMagazineSlot(page, field.slotId);
        assert.ok(!magazineNames(page).includes(magazine.name), `${field.slotId}: ${magazine.name}`);
        assert.equal(magazineNames(page).length, gameData.nephronArmor.magazines.length - 1);
      }
    }
    openMagazineSlot(page, 'upper'); selectPicker(page, '彈匣種類', slow);
    assert.deepEqual(pickerRows(page, '彈匣等級').map(row => row.querySelector('span').textContent), gameData.nephronArmor.levelLabels);
    selectPicker(page, '彈匣等級', 'Lv.1');
    openMagazineSlot(page, 'lowerwear');
    assert.ok(!magazineNames(page).includes(slow));
    assert.ok(magazineNames(page).includes(booster), 'different full names of the same kind remain available');
    openMagazineSlot(page, 'upper'); selectPicker(page, '彈匣種類', booster);
    openMagazineSlot(page, 'lowerwear');
    assert.ok(magazineNames(page).includes(slow)); assert.ok(!magazineNames(page).includes(booster));
    openMagazineSlot(page, 'upper');
    page.dom.window.document.querySelector('input[aria-label="彈匣種類"]').closest('.picker').querySelector('.picker-clear').click();
    openMagazineSlot(page, 'lowerwear');
    assert.ok(magazineNames(page).includes(slow)); assert.ok(magazineNames(page).includes(booster));
    selectPicker(page, '彈匣種類', slow); selectPicker(page, '彈匣等級', 'Lv.6');
    openMagazineSlot(page, 'upper'); assert.ok(!magazineNames(page).includes(slow));
    await workloadActions.undo(page); assert.ok(!magazineNames(page).includes(slow), 'the name still reserves a slot without its level');
    await workloadActions.undo(page); assert.ok(magazineNames(page).includes(slow));
    await workloadActions.redo(page); assert.ok(!magazineNames(page).includes(slow));
    await workloadActions.redo(page); assert.ok(!magazineNames(page).includes(slow));
  } finally { page.close(); }
});

test('Nephron magazines normalize legacy and imported duplicates in fixed slot order and keep history, baseline and reload consistent', async () => {
  const slow = '超級彈匣[極度緩慢]', booster = '超級彈匣[推進器]';
  const legacy = nephronMagazineState([
    ['upper', slow, 'Lv.1'], ['lowerwear', slow, 'Lv.6'], ['lowerwearAlternative', slow, 'Lv.2'],
    ['gloves', booster, 'Lv.2'], ['shoes', '戰鬥彈匣Type - I', 'Lv.4'],
  ], false);
  const page = await uiPage(legacy, legacy);
  let reloaded;
  const assertSelections = (state, expected) => {
    for (const field of gameData.nephronArmor.fields) {
      assert.equal(state.values[field.magazineField], expected[field.slotId] ? legacyCatalogId(field.magazineField, expected[field.slotId][0]) : undefined, field.magazineField);
      assert.equal(state.values[field.magazineLevelField], expected[field.slotId]?.[1], field.magazineLevelField);
    }
  };
  const original = { upper: [slow, 'Lv.1'], gloves: [booster, 'Lv.2'], shoes: ['戰鬥彈匣Type - I', 'Lv.4'] };
  const imported = { upper: [slow, 'Lv.1'], lowerwear: [booster, 'Lv.6'], lowerwearAlternative: ['戰鬥彈匣Type - II', 'Lv.2'] };
  try {
    assertSelections(page.readState(), original);
    const { evaluateLoadout } = await page.runtime.load('frontend/projection.ts');
    assert.ok(evaluateLoadout(gameData, page.readState()).damage, 'different magazine names remain calculable');
    await page.importState(nephronMagazineState([
      ['upper', slow, 'Lv.1'], ['lowerwear', booster, 'Lv.6'], ['lowerwearAlternative', '戰鬥彈匣Type - II', 'Lv.2'],
      ['gloves', booster, 'Lv.3'], ['shoes', '戰鬥彈匣Type - II', 'Lv.5'],
    ]));
    assertSelections(page.readState(), imported);
    assert.match(page.dom.window.document.querySelector('#profile-message').textContent, /已留空/);
    await workloadActions.undo(page); assertSelections(page.readState(), original);
    await workloadActions.redo(page); assertSelections(page.readState(), imported);
    await workloadActions.restore(page); assertSelections(page.readState(), original);
    await workloadActions.undo(page); assertSelections(page.readState(), imported);
    const json = await page.exportJson();
    await page.importJson(JSON.stringify(json)); assertSelections(page.readState(), imported);
    assert.doesNotMatch(page.dom.window.document.querySelector('#profile-message').textContent, /已留空/);
    reloaded = await uiPage(page.readState()); assertSelections(reloaded.readState(), imported);
    openMagazineSlot(reloaded, 'shoes');
    for (const name of [slow, booster, '戰鬥彈匣Type - II']) assert.ok(!magazineNames(reloaded).includes(name));
  } finally { page.close(); reloaded?.close(); }
});

test('FP missing settings use the normal skill and explicit conversion changes only the 10% diminishing crit effect', async () => {
  const runtime = await createRuntime();
  const { evaluateLoadout } = await runtime.load('frontend/projection.ts');
  const { applyClassSkillVersions } = await runtime.load('calculation/class-skill-versions.ts');
  const state = { ...structuredClone(stateA), Job: 'FP' };
  const before = evaluateLoadout(gameData, state);
  const enabled = evaluateLoadout(gameData, { ...state, classSkillVersions: { 'FP.FatalShotConverted': true } });
  const disabled = evaluateLoadout(gameData, { ...state, classSkillVersions: { 'FP.FatalShotConverted': false } });
  assert.deepEqual(JSON.parse(JSON.stringify(disabled)), JSON.parse(JSON.stringify(before)));
  assert.ok(before.damage); assert.ok(disabled.damage);
  assert.equal(enabled.combatRates.critRate.diminishingAddedPct - disabled.combatRates.critRate.diminishingAddedPct, 10);
  for (const value of [before, enabled, disabled]) {
    const passive = value.combatRates.critRate.nonDiminishingSources.find(source => source.sourceId === 'FP:critRate:crit-2');
    assert.equal(passive.valuePct, 15);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(before.combatRates.extremization)), JSON.parse(JSON.stringify(disabled.combatRates.extremization)));
  assert.equal(gameData.classCombatEffects.classes.FP.critRate.length, 2, 'static class data is unchanged');
  assert.equal(applyClassSkillVersions(gameData.classCombatEffects, 'KE', { 'FP.FatalShotConverted': false }), gameData.classCombatEffects);
});

test('FP skill checkbox preserves sources, history, baseline, JSON round-trip and reload', async () => {
  const page = await uiPage({ ...structuredClone(stateA), Job: 'FP', classSkillVersions: { 'FP.FatalShotConverted': true } });
  let reloaded;
  const checkbox = target => target.dom.window.document.querySelector('input[data-class-skill-version="FP.FatalShotConverted"]');
  const critCard = () => page.dom.window.document.querySelector('.combat-rate-pair details');
  try {
    assert.equal(checkbox(page).checked, true);
    assert.equal(checkbox(page).parentElement.textContent, '致命神槍是否轉換');
    assert.equal(checkbox(page).closest('#class-picker') !== null, true);
    openStatCards(page, 'combat:critRate');
    assert.match(critCard().textContent, /crit-1/);
    await workloadActions.baseline(page);
    checkbox(page).checked = false;
    checkbox(page).dispatchEvent(new page.dom.window.Event('change', { bubbles: true }));
    assert.equal(page.readState().classSkillVersions['FP.FatalShotConverted'], false);
    assert.doesNotMatch(critCard().textContent, /crit-1/);
    assert.match(critCard().textContent, /\+15%/);
    const disabledHtml = critCard().innerHTML;
    await workloadActions.undo(page); assert.equal(checkbox(page).checked, true);
    await workloadActions.redo(page); assert.equal(checkbox(page).checked, false);
    await workloadActions.restore(page); assert.equal(checkbox(page).checked, true);
    await workloadActions.undo(page); assert.equal(checkbox(page).checked, false);
    const exported = await page.exportJson();
    assert.equal(exported.classSkillVersions['FP.FatalShotConverted'], false);
    await page.importJson(JSON.stringify(exported));
    assert.doesNotMatch(page.dom.window.document.querySelector('#profile-message').textContent, /已留空/);
    assert.equal(checkbox(page).checked, false);
    assert.equal(critCard().innerHTML, disabledHtml);
    reloaded = await uiPage(page.readState());
    assert.equal(checkbox(reloaded).checked, false);
    openStatCards(reloaded, 'combat:critRate');
    assert.equal(reloaded.dom.window.document.querySelector('.combat-rate-pair details').innerHTML, disabledHtml);
    selectPicker(page, '職業', 'KE'); assert.equal(checkbox(page), null);
    selectPicker(page, '職業', 'FP'); assert.equal(checkbox(page).checked, false);
    const legacy = { ...exported }; delete legacy.classSkillVersions;
    await page.importJson(JSON.stringify(legacy));
    assert.equal(checkbox(page).checked, false, 'legacy import uses the new unconverted default');
    assert.doesNotMatch(critCard().textContent, /crit-1/);
  } finally { page.close(); reloaded?.close(); }
});

const mirrorAttributeField = 'MasterBeast.Head.Mirror.1.Attribute';
const mirrorValueField = 'MasterBeast.Head.Mirror.1.Value';
const mirrorInput = page => page.dom.window.document.querySelector('.beast-mirror-grid .field > input');
const openHeadMirrors = page => page.dom.window.document.querySelector('.beast-accessory-slot[data-beast-slot-id="headwear"]').click();

test('magazine kinds show their actual effects and chip tuning shows only percentages', async () => {
  const state = structuredClone(stateA);
  state.values['Innerwear.Upper.Type'] = '內布隆';
  const page = await uiPage(state);
  try {
    page.dom.window.document.querySelector('.gear-slot[data-slot-id="inner-upper"]').click();
    const rows = pickerRows(page, '彈匣種類');
    const expected = {
      '超級彈匣[極度緩慢]': '乘算%',
      '超級彈匣[推進器]': '超適應力% · 兩極化-10%',
      '戰鬥彈匣Type - I': '流血%',
      '戰鬥彈匣Type - II': '所有技能傷害%',
      '戰鬥彈匣Type - III': '強烈、超越技傷%',
      '戰鬥彈匣Type - IV': '致命傷害%',
      '戰鬥彈匣Type - V': 'Boss傷害%',
      '經典彈匣Type - I': '兩極化%',
      '支援彈匣I': '僅供格雷特的勳章效果計數，本身不提供傷害屬性',
      '支援彈匣II': '僅供格雷特的勳章效果計數，本身不提供傷害屬性',
      '超級彈匣I': '僅供格雷特的勳章效果計數，本身不提供傷害屬性',
      '超級彈匣II': '僅供格雷特的勳章效果計數，本身不提供傷害屬性',
    };
    assert.deepEqual(rows.map(row => row.querySelector('span').textContent), gameData.nephronArmor.magazines.map(item => item.name));
    for (const row of rows) assert.equal(row.querySelector('small').textContent, expected[row.querySelector('span').textContent]);
    const chip = gameData.chips.chips.find(item => item.name === state.values['Left.Armor.Upper.Chip.Attribute']);
    openInspectorSection(page.dom.window.document, '芯片與芯片調校');
    const tuning = pickerRows(page, '芯片調校等級');
    assert.deepEqual(tuning.map(row => row.querySelector('span').textContent), chip.tuningLevels.map(level => level.level));
    assert.deepEqual(tuning.map(row => row.querySelector('small').textContent), chip.tuningLevels.map(level => `${level.value}%`));
  } finally { page.close(); }
});

test('更換飾品保留選擇欄，依裝備更新鑑定及沿用收合偏好', async t => {
  const page = await uiPage(stateA, null);
  t.after(() => page.close());
  const { document } = page.dom.window;
  document.querySelector('[data-slot-id="Accessory.FaceBottom"]').click();
  const selection = document.querySelector('#inspector input[aria-label="選擇裝備"]');
  const choose = item => selectPicker(page, '選擇裝備', item);
  const rolls = () => document.querySelectorAll('#inspector input[aria-label^="鑑定效果"]');
  choose('亞特瑪臉下');
  assert.equal(rolls().length, 3);
  const section = rolls()[0].closest('details');
  section.open = false;
  choose('瑪瑙碎片');
  assert.equal(section.isConnected, false);
  assert.match(document.getElementById('inspector').textContent, /此飾品不可鑑定/);
  choose('亞特瑪臉下');
  assert.equal(rolls().length, 0);
  openInspectorSection(document, '飾品鑑定');
  assert.equal(rolls().length, 3);
  assert.ok(selection.isConnected);
  assert.equal(selection.value, '亞特瑪臉下');
});

test('聖獸、飾品與內布隆沿用收合偏好，首次展開才建立且再次展開保留草稿', async t => {
  const slots = [
    ['ring-two', ['固定效果', '精靈石', '迷鏡變換', '聖獸技能']],
    ['Accessory.FaceMiddle', ['飾品鑑定']],
    ['inner-upper', ['屬性變換', '彈匣']],
  ];
  const saved = {};
  for (const [slot, labels] of slots) for (const label of labels) {
    saved['inspector:' + slot + ':' + (label === '迷鏡變換' ? '迷鏡效果' : label)] = false;
  }
  const page = await uiPage(nephronMagazineState([['upper', '支援彈匣I', 'Lv.1']]), null, {
    storage: { 'damage-calculator.disclosures.v1': JSON.stringify(saved) },
  });
  t.after(() => page.close());
  const { document, Event } = page.dom.window;
  const inspector = document.getElementById('inspector');
  for (const [slot, labels] of slots) {
    document.querySelector(`[data-slot-id="${slot}"],[data-beast-slot-id="${slot}"]`).click();
    for (const label of labels) {
      const panel = [...inspector.querySelectorAll('details')].find(node => node.querySelector('summary').textContent === label);
      assert.ok(panel && !panel.open, label);
      assert.equal(panel.lastElementChild.childElementCount, 0, label);
      openInspectorSection(document, label);
      const content = panel.lastElementChild.firstElementChild;
      assert.ok(content, label);
      const input = panel.querySelector('input[inputmode="decimal"]');
      if (input) input.value = '1.';
      panel.open = false;
      panel.dispatchEvent(new Event('toggle'));
      openInspectorSection(document, label);
      assert.equal(panel.lastElementChild.firstElementChild, content);
      if (input) assert.equal(input.value, '1.');
    }
  }
  assert.equal(inspector.querySelector('[aria-label="彈匣種類"]').value, '支援彈匣I');
  assert.equal(inspector.querySelector('[aria-label="彈匣等級"]').value, 'Lv.1');
});

test('收合的裝備設定首次展開才建立，切換芯片只更新調校選項', async t => {
  const state = structuredClone(stateA);
  state.values['Innerwear.Upper.Type'] = '百億';
  const page = await uiPage(state, null, { storage: {
    'damage-calculator.disclosures.v1': JSON.stringify({ 'inspector:weapon:魔法石': false }),
  } });
  t.after(() => page.close());
  const { document } = page.dom.window;
  const input = label => document.querySelector(`#inspector input[aria-label="${label}"]`);
  assert.equal(input('魔法石 1'), null);
  openInspectorSection(document, '魔法石');
  assert.ok(input('魔法石 1'));
  document.querySelector('.gear-slot[data-slot-id="inner-upper"]').click();
  for (const [section, label] of [['鑑定', '鑑定 1'], ['電路板', '電路板項目 1'], ['芯片與芯片調校', '芯片屬性']]) {
    assert.equal(input(label), null);
    openInspectorSection(document, section);
    assert.ok(input(label));
  }
  const board = input('電路板項目 1');
  const tuning = input('芯片調校等級');
  const attribute = input('芯片屬性');
  const option = pickerRows(page, '芯片屬性').find(row => row.querySelector('span').textContent !== attribute.value);
  const next = gameData.chips.chips.find(chip => chip.name === option.querySelector('span').textContent);
  option.click();
  assert.equal(input('電路板項目 1'), board);
  assert.equal(input('芯片調校等級'), tuning);
  assert.deepEqual(pickerRows(page, '芯片調校等級').map(row => row.querySelector('small').textContent),
    next.tuningLevels.map(level => `${level.value}%`));
  attribute.closest('[data-field-id]').querySelector('.picker-clear').click();
  assert.equal(tuning.disabled, true);
  pickerRows(page, '芯片屬性')[0].click();
  assert.equal(tuning.disabled, false);
});

test('迷鏡與精靈石切換保留輸入框，立即更新數值範圍且離開欄位不重算', async t => {
  const page = await uiPage(stateA, null);
  t.after(() => page.close());
  openHeadMirrors(page);
  const { document, Event } = page.dom.window;
  const controls = [...document.querySelectorAll('#inspector input')];
  const input = mirrorInput(page);
  const stone = document.querySelector('[data-field-id="MasterBeast.Head.CustomValue"] input');
  const stoneOptions = () => pickerRows(page, stone.getAttribute('aria-label')).map(row => row.querySelector('span').textContent);
  page.runtime.resetCounts();
  selectPicker(page, '迷鏡變換屬性', '無關傷害');
  assert.ok(input.disabled);
  selectPicker(page, '迷鏡變換屬性', '致命一擊%');
  assert.equal(input.disabled, false);
  assert.equal(input.step, '0.3');
  input.value = '0.1';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('blur'));
  assert.equal(input.value, '0');
  selectPicker(page, '迷鏡變換屬性', '攻擊力%');
  assert.equal(input.step, '0.1');
  input.value = '0.1';
  input.dispatchEvent(new Event('input'));
  const evaluations = page.runtime.counts.evaluateLoadout;
  input.dispatchEvent(new Event('blur'));
  assert.equal(page.runtime.counts.evaluateLoadout, evaluations);
  assert.equal(page.readState().values[mirrorValueField], 0.001);
  selectPicker(page, '精靈石屬性', '所有技能冷卻');
  assert.equal(stoneOptions().at(-1), '5%');
  selectPicker(page, '精靈石屬性', '致命一擊');
  assert.equal(stoneOptions().at(-1), '8%');
  assert.ok(controls.every(control => control.isConnected));
  assert.equal(page.runtime.counts.createPicker ?? 0, 0);
});

test('聖獸欄位沿用五個部位原有的 15 個迷鏡來源編號，跳過無關傷害也不移位', async () => {
  const runtime = await createRuntime();
  const { resolveLoadoutSources } = await runtime.load('frontend/projection.ts');
  const state = structuredClone(stateA);
  const expected = [];
  for (const part of ['Head', 'Armor', 'Necklace', 'Ring1', 'Ring2']) {
    for (let row = 1; row <= 3; row++) {
      const id = expected.length + 1;
      const field = `MasterBeast.${part}.Mirror.${row}`;
      const value = (id % 10 + 1) / 1000;
      state.values[field + '.Attribute'] = id % 2 ? '雙攻%' : '兩極化%';
      state.values[field + '.Value'] = value;
      expected.push({ sourceId: 'master-beast:mirror:' + id,
        stats: { [id % 2 ? 'doubleAttackPct' : 'polarizationPct']: value * 100 } });
    }
  }
  const read = () => JSON.parse(JSON.stringify(resolveLoadoutSources(gameData, state).sources.shared
    .filter(source => source.sourceId.startsWith('master-beast:mirror:'))));
  assert.deepEqual(read(), expected);
  state.values['MasterBeast.Necklace.Mirror.2.Attribute'] = '無關傷害';
  expected.splice(7, 1);
  assert.deepEqual(read(), expected);
});

test('電路板只讀資料可重用，編輯、舊欄位和原始範圍驗證互不干擾', async () => {
  const runtime = await createRuntime();
  const { circuitBoardRowsField, circuitBoardView, normalizedCircuitBoard, readCircuitBoardRows, validateCircuitBoardRows } =
    await runtime.load('frontend/circuit-board-rows.ts');
  const slot = structuredClone(gameData.circuits.inputs.find(entry => entry.slot === 'gloves'));
  const key = circuitBoardRowsField(slot.attributeField);
  const values = { [slot.attributeField]: 'Boss傷害%', [slot.valueField]: 0.05 };
  const first = normalizedCircuitBoard(values, slot);
  values[key] = first.raw;
  assert.equal(normalizedCircuitBoard(values, slot), first);
  assert.equal(circuitBoardView(values, slot, 'validateStored'), first.rows);
  const editor = readCircuitBoardRows(values, slot.attributeField, slot.valueField);
  editor[0].percentageValue = 0.1;
  assert.equal(first.rows[0].percentageValue, 0.05);
  values[key] = JSON.stringify([{ attribute: 'Boss傷害%', percentageValue: 0.22 }]);
  assert.equal(circuitBoardView(values, slot)[0].percentageValue, 0.18);
  assert.throws(() => validateCircuitBoardRows(circuitBoardView(values, slot, 'validateStored'), slot.attributeOptions), /18/);
  values[key] = first.raw;
  slot.attributeOptions = ['無關傷害'];
  assert.equal(normalizedCircuitBoard(values, slot).rows[0].attribute, '無關傷害');
  delete values[key];
  values[slot.valueField] = 0.03;
  assert.equal(circuitBoardView(values, slot)[0].percentageValue, 0.03);
});

test('unset mirrors retain an unselected state without pretending completion', async () => {
  const state = structuredClone(stateA);
  delete state.values[mirrorAttributeField]; delete state.values[mirrorValueField];
  const page = await uiPage(state);
  try {
    openHeadMirrors(page);
    assert.equal(page.dom.window.document.querySelector('input[aria-label="迷鏡變換屬性"]').value, '');
    assert.equal(mirrorInput(page).value, '');
    assert.equal(mirrorInput(page).labels[0].textContent, '數值(%)');
    assert.equal(page.readState().values[mirrorAttributeField], undefined);
    selectPicker(page, '迷鏡變換屬性', '致命一擊%');
    const input = mirrorInput(page);
    assert.equal(input.disabled, false);
    input.value = '0'; input.dispatchEvent(new page.dom.window.Event('input', { bubbles: true }));
    assert.equal(page.readState().values[mirrorValueField], 0);
    const zeroJson = await page.exportJson();
    await page.importJson(JSON.stringify(zeroJson)); openHeadMirrors(page);
    assert.equal(page.readState().values[mirrorValueField], 0);
    assert.equal(mirrorInput(page).disabled, false); assert.equal(mirrorInput(page).value, '0');
    const restoredInput = mirrorInput(page);
    restoredInput.value = '0.3'; restoredInput.dispatchEvent(new page.dom.window.Event('input', { bubbles: true }));
    assert.equal(page.readState().values[mirrorValueField], 0.003);
    restoredInput.value = '0.1'; restoredInput.dispatchEvent(new page.dom.window.Event('input', { bubbles: true }));
    restoredInput.dispatchEvent(new page.dom.window.Event('blur'));
    assert.equal(page.readState().values[mirrorValueField], 0.003);
    assert.equal(restoredInput.value, '0.3');
  } finally { page.close(); }
});

test('unrelated mirror selection zeroes its value, survives export/reload and undo/redo', async () => {
  const page = await uiPage();
  let reloaded;
  try {
    openHeadMirrors(page);
    const beforeDamage = page.dom.window.document.querySelector('#damage-result').textContent;
    selectPicker(page, '迷鏡變換屬性', '無關傷害');
    assert.equal(page.readState().values[mirrorAttributeField], '無關傷害');
    assert.equal(page.readState().values[mirrorValueField], 0);
    assert.equal(mirrorInput(page).disabled, true); assert.equal(mirrorInput(page).value, '0');
    const afterDamage = page.dom.window.document.querySelector('#damage-result').textContent;
    assert.notEqual(afterDamage, beforeDamage);
    await workloadActions.undo(page); openHeadMirrors(page);
    assert.equal(mirrorInput(page).disabled, false); assert.equal(mirrorInput(page).value, '0.1');
    assert.equal(page.dom.window.document.querySelector('#damage-result').textContent, beforeDamage);
    await workloadActions.redo(page); openHeadMirrors(page);
    assert.equal(mirrorInput(page).disabled, true);
    assert.equal(page.dom.window.document.querySelector('#damage-result').textContent, afterDamage);
    const json = await page.exportJson();
    await page.importJson(JSON.stringify(json));
    assert.equal(page.readState().values[mirrorValueField], 0);
    reloaded = await uiPage(page.readState()); openHeadMirrors(reloaded);
    assert.equal(mirrorInput(reloaded).disabled, true); assert.equal(mirrorInput(reloaded).value, '0');
    assert.equal(reloaded.dom.window.document.querySelector('#damage-result').textContent, afterDamage);
  } finally { page.close(); reloaded?.close(); }
});

test('mirror calculation accepts zero, ignores unrelated damage and retains positive range/step validation', async () => {
  const runtime = await createRuntime();
  const { resolveMasterBeastEffects } = await runtime.load('calculation/equipment-effects.ts');
  const resolve = (attribute, value) => resolveMasterBeastEffects(gameData.masterBeast, { mirrorManual: [{ attribute, value }] });
  for (const attribute of ['雙攻%', '致命一擊%', '極大化%']) {
    const sources = resolve(attribute, 0).filter(source => source.sourceId.startsWith('master-beast:mirror:'));
    assert.equal(sources.length, 1); assert.deepEqual(Object.values(sources[0].stats), [0]);
  }
  for (const value of [0, 0.5, null, NaN]) assert.equal(resolve('無關傷害', value).filter(source => source.sourceId.startsWith('master-beast:mirror:')).length, 0);
  assert.equal(resolve('雙攻%', 0.001).at(-1).stats.doubleAttackPct, 0.1);
  assert.equal(resolve('致命一擊%', 0.003).at(-1).stats.critRatePct, 0.3);
  for (const value of [-0.001, 0.0005, 0.011, NaN, Infinity]) assert.throws(() => resolve('雙攻%', value), RangeError);
  assert.throws(() => resolve('致命一擊%', 0.001), RangeError);
});

test('import synchronizes all stage controls with actual calculation State and exported JSON', async () => {
  const page = await uiPage();
  try {
    await assertStageSync(page, stateA);
    await page.importState({ ...stateB, values: { ...stateB.values, 'Stage.BossDEF': '83.94' } },
      { updatedAt: '2026-12-19T00:00:00Z', lastModified: Date.parse('2026-12-22T00:00:00Z') });
    await assertStageSync(page, stateB);
    const json = await page.exportJson();
    const { decodeSingle } = await page.runtime.load('frontend/loadout-archive.ts');
    for (const [field] of stageFields) assert.equal(decodeSingle(json).values[field], stateB.values[field]);
  } finally { page.close(); }
});

for (const operation of ['stage', 'percentage']) test(`${operation} keeps unrelated controls and results without repeating evaluations`, async () => {
  const page = await uiPage();
  try {
    const { document } = page.dom.window;
    const ids = ['slots', 'beast-accessory-fields', 'master-beast-controls', 'inspector', 'global-source-fields', 'weapon-magic-stone-fields'];
    openEditor(page);
    openEditor(page, '.weapon-magic-stone-panel');
    const children = ids.map(id => document.getElementById(id).firstElementChild);
    assert.ok(children.every(Boolean));
    const work = await measureDom(page, () => workloadActions[operation](page));
    ids.forEach((id, i) => assert.equal(document.getElementById(id).firstElementChild, children[i], id));
    for (const name of ['renderSlots', 'renderBeastAccessories', 'renderMasterBeastColorSelector', 'renderInspector', 'renderGlobalInputs', 'createPicker', 'createCatalogIndex'])
      assert.equal(work.calls[name] ?? 0, 0, name);
    assert.equal(work.calls.evaluateLoadout, 1);
    assert.equal(work.calls.resolveLoadoutSources ?? 0, 0);
    assert.equal(work.calls.aggregateCharacterAttributes ?? 0, 0);
    assert.equal(work.calls.calculateLoadoutCombatRates ?? 0, 0);
    assert.equal(work.calls.renderResults, 1);
    assert.ok(work.added < 500); assert.ok(work.removed < 500); assert.ok(work.innerHTML <= 5);
  } finally { page.close(); }
});

test('戰鬥設定局部更新與完整重算一致，包含雙下衣、致命率及技能加權明細', async t => {
  const initial = nephronMagazineState([
    ['upper', '超級彈匣[極度緩慢]', 'Lv.1'], ['lowerwear', '超級彈匣[推進器]', 'Lv.1'],
    ['lowerwearAlternative', '戰鬥彈匣Type - I', 'Lv.1'], ['gloves', '經典彈匣Type - I', 'Lv.1'],
  ]);
  initial.values['Accessory.Earring'] = '格雷特的勳章';
  const page = await uiPage(initial, null);
  t.after(() => page.close());
  const { document, Event } = page.dom.window;
  const formula = openFormula(page);
  assert.equal(formula.querySelectorAll('.damage-integer').length, 2);
  openStatCards(page, 'combat:critRate', 'combat:extremization');
  const detail = document.querySelector('[data-disclosure-key="combat:extremization"] .stat-details').firstChild;
  const share = document.querySelector('#transcendence-skill-share-number');
  const output = doc => ['#damage-result', '#equipment-damage-summary', '#calculation-details', '#results']
    .map(selector => doc.querySelector(selector).innerHTML);
  for (const [label, value] of [['關卡適應力','52'], ['關卡扣致命','40'], ['Boss防禦','81.91'], ['超越占比','38.25'], ['關卡扣致命','0']]) {
    page.runtime.resetCounts();
    if (label === '超越占比') {
      share.focus();
      share.value = value;
      share.dispatchEvent(new Event('input', { bubbles: true }));
      share.blur();
    } else enter(page, label, value);
    assert.equal(page.runtime.counts.evaluateLoadout, 1, label);
    assert.equal(page.runtime.counts.resolveLoadoutSources ?? 0, 0, label);
    assert.equal(page.runtime.counts.calculateLoadoutCombatRates ?? 0, 0);
    assert.equal(document.querySelector('.formula-detail'), formula);
    assert.ok(detail.isConnected);
    const fresh = await uiPage(page.readState(), null);
    try {
      openFormula(fresh);
      openStatCards(fresh, 'combat:critRate', 'combat:extremization');
      assert.deepEqual(output(document), output(fresh.dom.window.document), label);
    } finally { fresh.close(); }
  }
});

test('技能占比與關卡不沿用失效的武器結果，補齊後採用最新設定', async t => {
  const page = await uiPage(stateA, null);
  t.after(() => page.close());
  const { document } = page.dom.window;
  const damage = () => document.querySelector('#damage-result').textContent;
  document.querySelector('input[aria-label="武器強化"]').closest('.picker').querySelector('.picker-clear').click();
  assert.match(damage(), /尚未計算/);
  await workloadActions.percentage(page);
  enter(page, 'Boss防禦', '70');
  assert.match(damage(), /尚未計算/);
  selectPicker(page, '武器強化', 'Lv.13');
  assert.doesNotMatch(damage(), /尚未計算/);
  enter(page, '關卡扣致命', '30');
  const fresh = await uiPage(page.readState(), null);
  t.after(() => fresh.close());
  assert.equal(damage(), fresh.dom.window.document.querySelector('#damage-result').textContent);
});

test('單欄裝備更新沿用攻擊與傷害數字，待補輸入修復後重新連結卡片', async t => {
  const page = await uiPage(stateA, null);
  t.after(() => page.close());
  const { document } = page.dom.window;
  const numbers = () => [...document.querySelectorAll('#damage-result .final-damage strong, #equipment-damage-summary .damage-integer')];
  const output = doc => ['#damage-result', '#equipment-damage-summary', '#results'].map(id => doc.querySelector(id).innerHTML);
  const original = numbers();
  assert.equal(original.length, 2);
  const before = original.map(node => node.textContent);
  selectPicker(page, '武器強化', 'Lv.13');
  assert.ok(original.every(node => node.isConnected));
  assert.notDeepEqual(original.map(node => node.textContent), before);
  const upgraded = output(document);
  document.querySelector('input[aria-label="武器強化"]').closest('.picker').querySelector('.picker-clear').click();
  assert.match(document.querySelector('#damage-result').textContent, /尚未計算/);
  assert.ok(original.every(node => !node.isConnected));
  selectPicker(page, '武器強化', 'Lv.13');
  assert.deepEqual(output(document), upgraded);
  openStatCards(page, 'stat:attackPower');
  const { projectDamage } = await page.runtime.load('frontend/projection.ts');
  const { formatNumber } = await page.runtime.load('frontend/data.ts');
  const { lowerDamage, upperDamage } = projectDamage(gameData, page.readState()).result.attack;
  assert.deepEqual([...document.querySelectorAll('[data-disclosure-key="stat:attackPower"] .attack-range strong')].map(n => n.textContent),
    [formatNumber(lowerDamage), formatNumber(upperDamage)]);
  selectPicker(page, '武器強化', 'Lv.12');
  const fresh = await uiPage(page.readState(), null);
  t.after(() => fresh.close());
  openStatCards(fresh, 'stat:attackPower');
  assert.deepEqual(output(document), output(fresh.dom.window.document));
});

test('結果清單首次寫入就包含標題，修改裝備沿用卡片', async () => {
  let lists = 0, titles = 0;
  const page = await uiPage(stateA, null, { beforeStart({ Element }) {
    const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    Object.defineProperty(Element.prototype, 'innerHTML', { ...html, set(value) {
      if (this.id === 'results') lists++;
      if (this.matches('#results details > summary')) titles++;
      html.set.call(this, value);
    } });
  } });
  try {
    const cards = () => [...page.dom.window.document.querySelectorAll('#results details.stat')];
    const initial = cards();
    assert.ok(initial.length > 0);
    assert.equal(lists, 1);
    assert.equal(titles, 0);
    for (const card of initial) {
      assert.ok(card.querySelector('summary strong').textContent);
      assert.equal(card.querySelector('.stat-details').childElementCount, 0);
    }
    await workloadActions.equipment(page);
    assert.equal(lists, 1);
    assert.ok(titles > 0 && titles < initial.length);
    assert.deepEqual(cards(), initial);
  } finally { page.close(); }
});

test('收合屬性清單時只更新評分，捷徑立即顯示最新卡片且不重算配裝', async t => {
  const page = await uiPage(stateA, stateA, { storage: {
    'damage-calculator.disclosures.v1': JSON.stringify({ 'filled-attributes': false }),
  } });
  t.after(() => page.close());
  const { document, Event } = page.dom.window;
  const panel = document.querySelector('.results-panel');
  const results = document.querySelector('#results');
  const score = document.querySelector('#equipment-damage-summary');
  const original = score.textContent;
  assert.equal(panel.open, false);
  await workloadActions.equipment(page);
  await workloadActions.stage(page);
  assert.notEqual(score.textContent, original);
  assert.equal(page.runtime.counts.renderCards ?? 0, 0);
  assert.equal(results.childElementCount, 0);
  page.runtime.resetCounts();
  document.querySelector('a[href="#damage-detail-heading"]').click();
  assert.ok(panel.open);
  assert.equal(page.runtime.counts.renderCards, 1);
  assert.ok(document.querySelector('#calculation-comparison table'));
  assert.equal(page.runtime.counts.evaluateLoadout ?? 0, 0);
  const fresh = await uiPage(page.readState(), stateA);
  t.after(() => fresh.close());
  assert.equal(results.innerHTML, fresh.dom.window.document.querySelector('#results').innerHTML);
  const card = () => results.querySelector('[data-disclosure-key="stat:bossDamagePct"]');
  // 在子卡的原生 toggle 送達前就收起整區。
  card().open = true;
  panel.open = false;
  panel.dispatchEvent(new Event('toggle'));
  assert.equal(results.childElementCount, 0);
  page.runtime.resetCounts();
  openEditor(page, '.results-panel');
  assert.ok(card().open && card().querySelector('.stat-details').childElementCount);
  card().dispatchEvent(new Event('toggle'));
  assert.equal(page.runtime.counts.cardBody, 1, '恢復偏好後的 toggle 不應重建明細');
  assert.equal(page.runtime.counts.evaluateLoadout ?? 0, 0);
});

test('屬性總值相同時，明細仍改用最新來源', async () => {
  const runtime = await createRuntime();
  const { evaluateLoadout } = await runtime.load('frontend/projection.ts');
  const { createResultCardsView } = await runtime.load('frontend/result-cards-view.ts');
  const render = createResultCardsView(gameData, new Intl.NumberFormat('zh-TW'),
    id => gameData.classes.classes.find(entry => entry.id === id), String);
  const state = upgradeCatalogState(structuredClone(stateA));
  const evaluation = evaluateLoadout(gameData, state);
  const cards = new Map();
  const list = { layout: [] };
  assert.match(render(state, null, evaluation, null, cards, list), /<summary><span>/);
  const previous = cards.get('stat:bossDamagePct');
  const next = structuredClone(evaluation);
  next.attributes.stats.bossDamagePct.sharedSources[0].sourceId = 'test-replaced-source';
  assert.equal(render(state, null, next, null, cards, list), '');
  const current = cards.get('stat:bossDamagePct');
  assert.equal(current.summary, previous.summary);
  assert.doesNotMatch(previous.body(), /test-replaced-source/);
  assert.match(current.body(), /test-replaced-source/);
  next.damage = null;
  next.damageError = '資料不完整';
  assert.match(render(state, null, next, null, cards, list), /資料不完整/);
  next.damageError = '請補充資料';
  assert.match(render(state, null, next, null, cards, list), /請補充資料/);
  assert.match(render(state, null, evaluation, null, cards, list), /data-disclosure-key="multiplicative-effect"/);
});

test('equipment selection updates damage and configured state while retaining slot and picker nodes', async () => {
  const page = await uiPage();
  try {
    const { document } = page.dom.window;
    const slot = document.querySelector('.gear-slot[data-slot-id="weapon"]');
    const picker = document.querySelector('input[aria-label="武器強化"]');
    const original = picker.value;
    const damage = document.querySelector('#damage-result').textContent;
    const work = await measureDom(page, () => workloadActions.equipment(page));
    assert.equal(page.readState().values['Weapon.ENHC'], 'Lv.13');
    assert.notEqual(document.querySelector('#damage-result').textContent, damage);
    assert.equal(document.querySelector('.gear-slot[data-slot-id="weapon"]'), slot);
    assert.equal(document.querySelector('input[aria-label="武器強化"]'), picker);
    assert.equal(work.calls.createPicker ?? 0, 0); assert.equal(work.calls.renderRightIceSetSelectors ?? 0, 0);
    assert.equal(work.calls.evaluateLoadout, 1);
    const edited = document.querySelector('#damage-result').textContent;
    for (const [action, level, result] of [['undo', original, damage], ['redo', 'Lv.13', edited]]) {
      const restored = await measureDom(page, () => workloadActions[action](page));
      assert.equal(restored.calls.createPicker ?? 0, 0);
      assert.equal(restored.calls.disposePicker ?? 0, 0);
      assert.equal(restored.calls.evaluateLoadout, 1);
      assert.ok(picker.isConnected);
      assert.equal(picker.value, level);
      assert.ok(slot.title.includes(level));
      assert.equal(document.querySelector('#damage-result').textContent, result);
    }
  } finally { page.close(); }
});

test('右冰套效沿用選單，清除或選取時同步更新其他選單的搜尋結果', async t => {
  const page = await uiPage();
  t.after(() => page.close());
  const { document, Event } = page.dom.window;
  const inputs = [...document.querySelectorAll('#right-ice-set-selectors input')];
  assert.equal(inputs.length, 3);
  const [first, second] = inputs;
  const name = first.value;
  const search = () => {
    second.focus();
    second.value = name;
    second.dispatchEvent(new Event('input'));
    return [...second.closest('.picker').querySelectorAll('[role="option"] span')].some(node => node.textContent === name);
  };
  assert.ok(name);
  assert.equal(search(), false);
  const work = await measureDom(page, () => first.closest('.picker').querySelector('.picker-clear').click());
  assert.equal(work.calls.createPicker ?? 0, 0);
  assert.equal(search(), true);
  first.focus();
  selectPicker(page, '套效選擇 1', name);
  assert.equal(document.activeElement, first);
  assert.equal(first.getAttribute('aria-expanded'), 'false');
  first.click();
  assert.equal(first.getAttribute('aria-expanded'), 'true');
  assert.equal(search(), false);
  assert.ok(inputs.every(input => input.isConnected));
});

test('內布隆變換和彈匣只連動相依欄位，重選保留數值及等級', async t => {
  const page = await uiPage(nephronMagazineState([], false));
  t.after(() => page.close());
  openMagazineSlot(page, 'upper');
  const { document } = page.dom.window;
  const controls = [...document.querySelectorAll('#inspector input')];
  const roll = document.querySelector('.nephron-transformation-grid .picker:nth-child(2) input');
  const level = document.querySelector('input[aria-label="彈匣等級"]');
  const names = label => pickerRows(page, label).map(row => row.querySelector('span').textContent);
  const attribute = names('變換 1 屬性').find(name => name !== '無關傷害');
  assert.ok(roll.disabled && level.disabled);
  selectPicker(page, '變換 1 屬性', attribute);
  assert.equal(roll.disabled, false);
  assert.ok(!names('變換 2 屬性').includes(attribute));
  const amount = names(roll.getAttribute('aria-label'))[0];
  selectPicker(page, roll.getAttribute('aria-label'), amount);
  selectPicker(page, '變換 1 屬性', attribute);
  assert.equal(roll.value, amount);
  selectPicker(page, '變換 1 屬性', '無關傷害');
  assert.ok(roll.disabled);
  assert.ok(names('變換 2 屬性').includes(attribute));
  const magazine = gameData.nephronArmor.magazines.find(entry => entry.fixedLevel === undefined).name;
  selectPicker(page, '彈匣種類', '支援彈匣I');
  assert.ok(level.disabled);
  assert.equal(level.value, 'Lv.1');
  selectPicker(page, '彈匣種類', magazine);
  assert.equal(level.disabled, false);
  assert.equal(level.value, '');
  selectPicker(page, '彈匣等級', 'Lv.2');
  selectPicker(page, '彈匣種類', magazine);
  assert.equal(level.value, 'Lv.2');
  assert.equal(level.closest('.picker').querySelector('.picker-clear').disabled, false);
  assert.ok(controls.every(input => input.isConnected));
});

test('裝備局部刷新與重新載入一致，涵蓋共用左冰、雙下衣衝突與套效順序', async t => {
  const page = await uiPage();
  t.after(() => page.close());
  const next = page.readState();
  delete next.values['Left.Ice.Set'];
  const [first, second] = gameData.rightIceSets.selectionFields;
  [next.values[first], next.values[second]] = [next.values[second], next.values[first]];
  const pants = gameData.chipSlots.slots.find(slot => slot.id === 'lowerwear');
  const alternate = gameData.chipSlots.slots.find(slot => slot.id === 'lowerwearAlternative');
  next.values[alternate.attributeField] = next.values[pants.attributeField];
  const readSlots = p => [...p.dom.window.document.querySelectorAll('#slots .gear-slot')].map(slot => [
    slot.dataset.slotId, slot.title, slot.dataset.configuration, slot.textContent, [...slot.classList].sort(),
  ]);
  const before = readSlots(page);
  const fresh = await uiPage(next);
  t.after(() => fresh.close());
  const expected = readSlots(fresh);
  assert.notDeepEqual(expected, before);
  await page.importState(next);
  assert.deepEqual(readSlots(page), expected);
  await workloadActions.undo(page);
  assert.deepEqual(readSlots(page), before);
  await workloadActions.redo(page);
  assert.deepEqual(readSlots(page), expected);
});

test('百億套效常駐聖獸設定第三欄，收合其他效果後仍可選取與復原', async t => {
  const initial = structuredClone(stateA);
  const key = gameData.colorSetEffects.settingKey;
  initial.values[key] = '紅';
  const page = await uiPage(initial);
  t.after(() => page.close());
  const { document, Event } = page.dom.window;
  const inputs = [...document.querySelectorAll('#master-beast-controls input[role="combobox"]')];
  assert.deepEqual(inputs.map(input => input.getAttribute('aria-label')), ['聖獸精靈石顏色', '聖獸潛力', '百億/內布隆套效']);
  const panel = openEditor(page);
  assert.equal(document.querySelectorAll('input[aria-label="百億/內布隆套效"]').length, 1);
  panel.open = false;
  panel.dispatchEvent(new Event('toggle'));
  selectPicker(page, '百億/內布隆套效', '藍');
  assert.equal(page.readState().values[key], '藍');
  document.querySelector('#undo').click();
  assert.equal(inputs[2].value, '紅');
  document.querySelector('#redo').click();
  assert.equal(inputs[2].value, '藍');
  assert.ok(inputs.every(input => input.isConnected));
});

test('beast color updates its committed control and results without replacing other pickers', async () => {
  const page = await uiPage();
  try {
    const { document } = page.dom.window;
    const controls = document.querySelector('#master-beast-controls').firstElementChild;
    const work = await measureDom(page, () => workloadActions.beast(page));
    assert.equal(page.readState().masterBeastSpiritStoneColor, '綠');
    assert.equal(document.querySelector('input[aria-label="聖獸精靈石顏色"]').value, '綠');
    assert.equal(document.querySelector('#master-beast-controls').firstElementChild, controls);
    assert.equal(work.calls.createPicker ?? 0, 0); assert.equal(work.calls.evaluateLoadout, 1);
  } finally { page.close(); }
});

test('收合驗算及公式時不產生明細，重新展開直接使用最新結果', async t => {
  const page = await uiPage();
  t.after(() => page.close());
  const { document, Event } = page.dom.window;
  const inspection = document.querySelector('#damage-detail-heading');
  const formula = document.querySelector('.formula-detail');
  const table = () => inspection.querySelector('#calculation-comparison table');
  const counts = () => [page.runtime.counts.comparisonRows ?? 0, page.runtime.counts.formulaHtml ?? 0];
  const toggle = (panel, open) => {
    panel.open = open;
    panel.dispatchEvent(new Event('toggle'));
  };
  const change = value => {
    const input = document.querySelector('#transcendence-skill-share-number');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  change('45');
  change('55');
  assert.deepEqual(counts(), [0, 0]);
  assert.equal(formula.childElementCount, 1);
  toggle(inspection, true);
  assert.ok(table());
  assert.deepEqual(counts(), [1, 0]);
  toggle(formula, true);
  assert.match(formula.textContent, /超越 55%/);
  assert.deepEqual(counts(), [1, 1]);
  toggle(inspection, false);
  assert.equal(table(), null);
  assert.equal(formula.querySelector('p'), null);
  assert.equal(formula.open, true);
  change('65');
  change('75');
  assert.deepEqual(counts(), [1, 1]);
  page.runtime.resetCounts();
  toggle(inspection, true);
  assert.match(formula.textContent, /超越 75%/);
  assert.deepEqual(counts(), [1, 1]);
  assert.equal(page.runtime.counts.evaluateLoadout ?? 0, 0);
  toggle(formula, false);
  assert.equal(formula.querySelector('p'), null);
  assert.ok(table());
});

test('expanded result cards remain expanded and formula sources refresh after a parameter change', async () => {
  const page = await uiPage();
  try {
    const { document } = page.dom.window;
    const card = document.querySelector('#results details'); card.open = true;
    const name = card.querySelector('summary span').textContent;
    const formula = openFormula(page);
    const oldFormula = formula.textContent;
    await workloadActions.percentage(page);
    assert.ok([...document.querySelectorAll('#results details[open]')].some(item => item.querySelector('summary span')?.textContent === name));
    assert.equal(document.querySelector('#calculation-details details').open, true);
    assert.notEqual(document.querySelector('#calculation-details details').textContent, oldFormula);
    assert.match(document.querySelector('#calculation-details').textContent, /50%/);
  } finally { page.close(); }
});

test('switching MN to CU refreshes both multiplicative and additive critical damage labels and values', async () => {
  const page = await uiPage(stateA, stateA, { data: { ...gameData, classDamagePassives: publishedPassives } });
  try {
    selectPicker(page, '職業', 'MN');
    const { document } = page.dom.window;
    openStatCards(page, 'stat:critDamagePct');
    const sources = () => [...document.querySelectorAll('#results .stat-source-row')].map(node => node.textContent);
    const mn = sources();
    assert.ok(mn.some(text => text.includes('MN 爆發模式') && text.includes('×1.1')));
    assert.ok(mn.some(text => text.includes('MN 硝基馬達') && text.includes('×1.15')));
    selectPicker(page, '職業', 'CU');
    const rows = sources();
    assert.ok(!rows.some(text => text.includes('MN 硝基馬達')));
    assert.ok(rows.some(text => text.includes('解放意志') && text.includes('×1.05')));
    assert.ok(rows.some(text => text.includes('精神集中') && text.includes('+15%')));
  } finally { page.close(); }
});

test('調整職業被動後，來源數值會跟著遊戲資料更新', async () => {
  const data = structuredClone(gameData);
  data.classDamagePassives.critDamagePctByClass.CU = 17.5;
  data.classDamagePassives.multiplicativeCritDamagePctByClass.CU = [8];
  const page = await uiPage({ ...stateA, Job: 'CU' }, null, { data });
  try {
    openStatCards(page, 'stat:critDamagePct');
    const card = page.dom.window.document.querySelector('[data-disclosure-key="stat:critDamagePct"]');
    assert.match(card.textContent, /精神集中\+17\.5%/);
    assert.match(card.textContent, /解放意志×1\.08/);
  } finally { page.close(); }
});

test('亞特瑪強烈／超越魔法石 can be selected and restored without reverting to 無關傷害', async () => {
  const page = await uiPage();
  try {
    const fieldId = 'Left.Armor.Upper.MagicStone.1';
    const slot = gameData.layout.slots.find(entry => entry.stoneFields?.includes(fieldId));
    page.dom.window.document.querySelector(`.gear-slot[data-slot-id="${slot.id}"]`).click();
    selectPicker(page, '魔法石 1', '亞特瑪2%強烈/超越');
    assert.equal(page.readState().values[fieldId], legacyCatalogId(fieldId, '亞特瑪2%強烈/超越'));
    const restored = await uiPage(page.readState());
    try { assert.equal(restored.readState().values[fieldId], legacyCatalogId(fieldId, '亞特瑪2%強烈/超越')); }
    finally { restored.close(); }
  } finally { page.close(); }
});

test('努特的庇護 toggles the 1.3333 crit multiplier and stays synchronized with save, history and JSON', async () => {
  const page = await uiPage();
  try {
    const { document, Event } = page.dom.window;
    const checkbox = () => [...document.querySelectorAll('#global-source-fields label.pet-skill-toggle')]
      .find(label => label.textContent.trim() === '特殊靈藥：努特的庇護')?.querySelector('input');
    const setCheckbox = value => { const input = checkbox(); assert.ok(input); input.checked = value; input.dispatchEvent(new Event('change')); };
    assert.equal(checkbox(), undefined);
    const panel = openEditor(page);
    const first = checkbox();
    assert.ok(first);
    panel.open = false;
    panel.dispatchEvent(new Event('toggle'));
    openEditor(page);
    assert.equal(checkbox(), first, 'reopening keeps the same control');
    const { projectDamage } = await page.runtime.load('frontend/projection.ts');
    const damage = () => projectDamage(gameData, page.readState()).result;
    const potionEffect = () => damage()?.multiplicativeCritDamage.factors.find(effect => effect.sourceId === 'special-potion:nut-protection');

    assert.equal(checkbox()?.checked, false);
    assert.equal(potionEffect(), undefined);
    setCheckbox(true);
    assert.equal(page.readState().nutProtectionPotionEnabled, true);
    assert.equal(potionEffect()?.valuePct, 33.33);
    assert.equal(potionEffect()?.factor, 1.3333);
    openStatCards(page, 'stat:critDamagePct');
    assert.ok([...document.querySelectorAll('#results .stat-source-row span')].some(node => node.textContent === '努特的庇護'));
    const exported = await page.exportJson();
    assert.equal(exported.nutProtectionPotionEnabled, true);

    setCheckbox(false);
    assert.equal(page.readState().nutProtectionPotionEnabled, false);
    assert.equal(potionEffect(), undefined);
    assert.ok(![...document.querySelectorAll('#results .stat-source-row span')].some(node => node.textContent === '努特的庇護'));
    document.querySelector('#undo').click();
    assert.equal(page.readState().nutProtectionPotionEnabled, true);
    assert.equal(checkbox()?.checked, true);
    document.querySelector('#redo').click();
    assert.equal(page.readState().nutProtectionPotionEnabled, false);
    assert.equal(checkbox()?.checked, false);

    await page.importJson(JSON.stringify(exported));
    assert.equal(page.readState().nutProtectionPotionEnabled, true);
    assert.equal(checkbox()?.checked, true);
    assert.equal(potionEffect()?.factor, 1.3333);
  } finally { page.close(); }
});

test('內布隆襲擊戰的3%乘算只在勾選且裝備格雷特的勳章時生效', async () => {
  const initial = structuredClone(stateA);
  initial.values['Accessory.Earring'] = '';
  initial.nephronRaidEnabled = false;
  const page = await uiPage(initial);
  try {
    const { document, Event } = page.dom.window;
    const checkbox = document.querySelector('#nephron-raid-enabled');
    assert.ok(checkbox);
    const selectEarring = name => {
      document.querySelector('button[data-slot-id="Accessory.Earring"]').click();
      selectPicker(page, '選擇裝備', name);
    };
    const { projectDamage } = await page.runtime.load('frontend/projection.ts');
    const damage = () => projectDamage(gameData, page.readState()).result;
    const raidEffect = () => damage()?.generalMultiplicativeDamage.factors.find(effect => effect.sourceId === 'nephron-raid:grett-medal');
    const setRaid = value => { checkbox.checked = value; checkbox.dispatchEvent(new Event('change')); };

    assert.equal(checkbox.checked, false);
    setRaid(true);
    assert.equal(page.readState().nephronRaidEnabled, true);
    assert.equal(raidEffect(), undefined);
    selectEarring('格雷特的勳章');
    assert.equal(raidEffect()?.valuePct, 3);
    assert.equal(raidEffect()?.factor, 1.03);
    openStatCards(page, 'multiplicative-effect');
    assert.ok([...document.querySelectorAll('#results .stat-source-row span')].some(node => node.textContent === '內布隆襲擊戰'));
    const exported = await page.exportJson();
    assert.equal(exported.nephronRaidEnabled, true);

    selectEarring('天線耳環');
    assert.equal(raidEffect(), undefined);
    selectEarring('格雷特的勳章');
    setRaid(false);
    assert.equal(page.readState().nephronRaidEnabled, false);
    assert.equal(raidEffect(), undefined);
    document.querySelector('#undo').click();
    assert.equal(page.readState().nephronRaidEnabled, true);
    assert.equal(checkbox.checked, true);
    assert.equal(raidEffect()?.factor, 1.03);
    document.querySelector('#redo').click();
    assert.equal(page.readState().nephronRaidEnabled, false);
    assert.equal(raidEffect(), undefined);

    await page.importJson(JSON.stringify(exported));
    assert.equal(page.readState().nephronRaidEnabled, true);
    assert.equal(checkbox.checked, true);
    assert.equal(raidEffect()?.factor, 1.03);
  } finally { page.close(); }
});

test('combat rate cards expand to show individual sources and keep their state after stage changes', async () => {
  const page = await uiPage();
  try {
    const { document } = page.dom.window;
    const projection = await page.runtime.load('frontend/projection.ts');
    const rates = projection.projectCombatRates(gameData, stateA);
    for (const [label, rate] of [
      ['實戰致命一擊機率', rates.critRate], ['實戰極大化', rates.extremization],
    ]) {
      const card = [...document.querySelectorAll('#results .combat-rate-pair details')]
        .find(node => node.querySelector('summary span')?.textContent === label);
      assert.ok(card, label);
      assert.equal(card.querySelector('summary strong').textContent, `${rate.finalRate * 100}%`);
      card.querySelector('summary').click();
      assert.equal(card.open, true);
      await new Promise(resolve => page.dom.window.setTimeout(resolve, 0));
      const detail = card.querySelector('.stat-details').textContent;
      assert.match(detail, /角色屬性來源/);
      assert.match(detail, /角色屬性合計/);
      assert.match(detail, /遞減前/);
      assert.match(detail, /遞減後/);
      assert.match(detail, /上限前/);
      assert.ok(card.querySelectorAll('.stat-source-row').length >= rate.multipliers.length + rate.nonDiminishingSources.length);
      if (rate.multipliers.length) assert.match(detail, /乘算來源/);
      if (rate.nonDiminishingSources.length) assert.match(detail, /非遞減來源/);
    }
    const before = document.querySelector('#results .combat-rate-pair details .stat-details').textContent;
    enter(page, '關卡扣致命', '10');
    const cards = [...document.querySelectorAll('#results .combat-rate-pair details')];
    assert.equal(cards.length, 2);
    assert.ok(cards.every(card => card.open));
    assert.match(cards[0].querySelector('.stat-details').textContent, /關卡扣致命-10%/);
    assert.notEqual(cards[0].querySelector('.stat-details').textContent, before);
  } finally { page.close(); }
});

for (const operation of ['stage', 'percentage', 'class']) test(`${operation} undo/redo keep mounted editors and release no unrelated pickers`, async () => {
  const page = await uiPage();
  try {
    const { document } = page.dom.window;
    openEditor(page);
    openEditor(page, '.weapon-magic-stone-panel');
    const roots = ['inspector', 'global-source-fields', 'weapon-magic-stone-fields'].map(id => [id, document.getElementById(id).firstElementChild]);
    assert.ok(roots.every(([, node]) => node));
    const summary = () => document.querySelector('#equipment-damage-summary').textContent;
    const before = summary();
    await workloadActions[operation](page);
    const after = summary();
    assert.notEqual(after, before);
    for (const name of ['undo', 'redo']) {
      const work = await measureDom(page, () => workloadActions[name](page));
      assert.equal(summary(), name === 'undo' ? before : after);
      roots.forEach(([id, node]) => assert.equal(document.getElementById(id).firstElementChild, node, id));
      assert.equal(work.calls.createPicker ?? 0, 0); assert.equal(work.calls.disposePicker ?? 0, 0);
      assert.equal(work.calls.evaluateLoadout, 1); assert.equal(work.calls.aggregateCharacterAttributes, 1);
    }
  } finally { page.close(); }
});

test('復原與重做只更新變動的共鳴欄位，輸入錯誤時回到還原的點數', async t => {
  const page = await uiPage();
  t.after(() => page.close());
  const { Event } = page.dom.window;
  const global = openEditor(page);
  const stones = openEditor(page, '.weapon-magic-stone-panel');
  const input = [...global.querySelectorAll('.global-input-group')]
    .find(group => group.querySelector('h3').textContent === '共鳴輸入').querySelector('input');
  const initial = input.value;
  const next = initial === '27' ? '26' : '27';
  const enter = value => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  enter(next);
  for (const [action, expected] of [['undo', initial], ['redo', next]]) {
    const work = await measureDom(page, () => workloadActions[action](page));
    assert.equal(work.calls.createPicker ?? 0, 0);
    assert.equal(work.calls.disposePicker ?? 0, 0);
    assert.equal(work.calls.evaluateLoadout, 1);
    assert.ok(input.isConnected);
    assert.equal(input.value, expected);
    assert.notEqual(input.getAttribute('aria-invalid'), 'true');
    enter('abc');
    assert.equal(input.value, expected);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
  }
  const controls = [...global.querySelectorAll('input'), ...stones.querySelectorAll('input')];
  await workloadActions.equipment(page);
  await workloadActions.undo(page);
  assert.ok(controls.every(control => control.isConnected));
});

test('import/undo/redo dispose detached direct-entry controls immediately and retain one catalog index', async () => {
  const page = await uiPage();
  try {
    const potentialField = 'MasterBeast.OverallPotential';
    const changedPotential = gameData.masterBeast.options.find(option => option.category === 'overall' && option.name !== stateA.values[potentialField]);
    assert.ok(changedPotential);
    const alternateState = structuredClone(stateB);
    alternateState.values[potentialField] = changedPotential.name;
    const picker = await page.runtime.load('frontend/picker.ts');
    const count = picker.__pickerRegistrations().length;
    page.runtime.resetCounts();
    for (let i = 0; i < 4; i++) {
      await page.importState(i % 2 ? stateA : alternateState);
      for (const name of ['undo', 'redo']) {
        await workloadActions[name](page);
        assert.equal(picker.__pickerRegistrations().length, count);
        assert.ok(picker.__pickerRegistrations().every(Boolean));
      }
    }
    // The only new index here is the public serializer's explicit fresh-data scope per import.
    assert.equal(page.runtime.counts.createCatalogIndex, 4);
    assert.ok(page.runtime.counts.disposePicker > 0);
  } finally { page.close(); }
});

test('rapid direct entry and snapshot restore do not commit a stale draft afterwards', async () => {
  const page = await uiPage();
  try {
    for (const value of ['20', '30', '40']) enter(page, 'Boss防禦', value);
    assert.equal(page.readState().values['Stage.BossDEF'], '40');
    const input = page.dom.window.document.querySelector('input[aria-label="Boss防禦"]');
    input.value = '1'; input.dispatchEvent(new page.dom.window.Event('input', { bubbles: true }));
    await page.importState(stateB);
    page.dom.window.document.body.dispatchEvent(new page.dom.window.Event('pointerdown', { bubbles: true }));
    await assertStageSync(page, stateB);
  } finally { page.close(); }
});

test('a slower previous import cannot overwrite the newer successful import', async () => {
  const page = await uiPage();
  try {
    const transfer = await page.runtime.load('frontend/loadout-transfer.ts');
    let complete;
    const slow = new Promise(resolve => { complete = resolve; });
    const input = page.dom.window.document.querySelector('#profile-backup-file');
    Object.defineProperty(input, 'files', { configurable: true, value: [{ text: () => slow }] });
    input.dispatchEvent(new page.dom.window.Event('change'));
    await page.importState(stateB); complete(transfer.serializeLoadout(stateA, gameData).json);
    await new Promise(resolve => setTimeout(resolve, 0)); await assertStageSync(page, stateB);
  } finally { page.close(); }
});

test('clearing and restoring the original class cannot leave stale error HTML or missing details', async () => {
  const page = await uiPage();
  try {
    const { document } = page.dom.window;
    const original = document.querySelector('#damage-result').innerHTML;
    openFormula(page);
    const formula = document.querySelector('#calculation-details').innerHTML;
    document.querySelector('#class-picker .picker-clear').click();
    assert.match(document.querySelector('#damage-result').textContent, /尚未計算/);
    assert.equal(document.querySelector('#calculation-details').childNodes.length, 0);
    enter(page, '職業', stateA.Job);
    assert.equal(document.querySelector('#damage-result').innerHTML, original);
    assert.equal(document.querySelector('#calculation-details').innerHTML, formula);
  } finally { page.close(); }
});

test('public sample import/undo/redo restores omitted optional settings without creating a new history branch', async () => {
  const page = await uiPage(undefined, undefined, { url: 'https://loadout.test/?sample=public-example-2026-09-28' });
  try {
    const { document } = page.dom.window;
    const original = structuredClone(page.evaluated.at(-1));
    await page.importState(stateB); await workloadActions.percentage(page);
    document.querySelector('#undo').click(); document.querySelector('#undo').click();
    assert.deepEqual(page.evaluated.at(-1), original);
    assert.equal(document.querySelector('#redo').disabled, false); assert.equal(document.querySelector('#undo').disabled, true);
    document.querySelector('#redo').click();
    assert.equal(document.querySelector('input[aria-label="Boss防禦"]').value, stateB.values['Stage.BossDEF']);
  } finally { page.close(); }
});

test('an unrelated edit after import keeps the imported stage values', async () => {
  const page = await uiPage();
  try {
    await page.importState(stateB);
    const input = page.dom.window.document.querySelector('#transcendence-skill-share-number');
    input.value = '50'; input.dispatchEvent(new page.dom.window.Event('input', { bubbles: true }));
    await assertStageSync(page, stateB);
    assert.equal(page.readState().transcendenceSkillDamageSharePct, 50);
  } finally { page.close(); }
});

test('undo and redo synchronize stage controls and calculation after import', async () => {
  const page = await uiPage();
  try {
    await page.importState(stateB);
    page.dom.window.document.querySelector('#undo').click(); await assertStageSync(page, stateA);
    page.dom.window.document.querySelector('#redo').click(); await assertStageSync(page, stateB);
  } finally { page.close(); }
});

test('baseline restore synchronizes stage controls without altering the saved baseline', async () => {
  const page = await uiPage();
  try {
    const original = page.dom.window.localStorage.getItem('dab-baseline-v1');
    await page.importState(stateB);
    page.dom.window.document.querySelector('#restore-baseline').click(); await assertStageSync(page, stateA);
    assert.equal(page.dom.window.localStorage.getItem('dab-baseline-v1'), original);
  } finally { page.close(); }
});

for (const restoration of ['baseline', 'import']) test(`${restoration} restores edited global effect controls, calculation and history together`, async () => {
  const initial = structuredClone(stateA);
  initial.petSkillAttackEnabled = true;
  initial.nutProtectionPotionEnabled = false;
  Object.assign(initial.values, {
    'Effect.Consumable': '適應靈藥', 'Effect.Environment': '小屋/溫泉', 'Peak.Option': '精神挑戰者',
    'Pet.Passive': gameData.pets.options[0].name, 'Effect.Emblem': '沒有',
    'Effect.PortraitAwakening.StrongSkillDamagePct': 1, 'Effect.PortraitAwakening.TranscendenceSkillDamagePct': 4,
    'Left.Armor.SetColor': '紅', 'Atma.Element': '流水', 'Atma.Color': '米色',
    'GuildFountain.Stage2': '致命一擊+1%', 'GuildFountain.Stage3': '攻擊力+40', 'GuildFountain.Stage4': '排熱+3%',
  });
  for (const effect of gameData.resonance.effects) initial.values[effect.settingKey] = effect.name === '兩極' || effect.name === 'B傷' ? 50 : 100;
  const page = await uiPage(initial, initial);
  let reloaded;
  try {
    const { document, Event } = page.dom.window;
    openEditor(page);
    const controls = target => [...target.dom.window.document.querySelectorAll('#global-source-fields input, #master-beast-controls input')]
      .map(input => [input.getAttribute('aria-label'), input.type, input.value, input.checked, input.disabled]);
    const damage = target => target.dom.window.document.querySelector('#damage-result').textContent;
    document.querySelector('#baseline').click();
    const original = { state: page.readState(), controls: controls(page), damage: damage(page), sources: document.querySelector('#results').textContent };
    const originalJson = await page.exportJson();
    const baselineJson = page.dom.window.localStorage.getItem('dab-baseline-v1');
    for (const [label, value] of [
      ['消耗品', '天上甜點'], ['場地', '集合地'], ['巔峰選項', '嗜肉骨斷'],
      ['寵物', gameData.pets.options.find(option => option.name !== initial.values['Pet.Passive']).name],
      ['標誌', '阿利爾的特別禮物標誌'], ['百億/內布隆套效', '藍'], ['亞特瑪屬性', '草木'], ['亞特瑪顏色', '藍色'],
      ['2階', '致命一擊+2%'], ['3階', '攻擊力+80'], ['4階', '所有技能傷害+0.6%'],
    ]) selectPicker(page, label, value);
    for (const checkbox of document.querySelectorAll('#global-source-fields input[type="checkbox"]')) {
      checkbox.checked = !checkbox.checked; checkbox.dispatchEvent(new Event('change'));
    }
    enter(page, '立繪、覺醒強烈技傷%', '3');
    const resonance = [...document.querySelectorAll('#global-source-fields .global-input-group')]
      .find(group => group.querySelector('h3').textContent === '共鳴輸入');
    for (const input of resonance.querySelectorAll('input')) {
      input.value = '27'; input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const edited = { state: page.readState(), controls: controls(page), damage: damage(page) };
    assert.notEqual(edited.damage, original.damage);
    assert.notDeepEqual(edited.controls, original.controls);
    const assertRestored = () => {
      assert.deepEqual(page.readState(), original.state, 'saved configuration');
      assert.deepEqual(page.evaluated.at(-1), original.state, 'calculation configuration');
      assert.deepEqual(controls(page), original.controls, 'global controls');
      assert.equal(damage(page), original.damage);
      assert.equal(document.querySelector('#results').textContent, original.sources);
      assert.equal(page.dom.window.localStorage.getItem('dab-baseline-v1'), baselineJson);
    };
    if (restoration === 'baseline') document.querySelector('#restore-baseline').click();
    else await page.importJson(JSON.stringify(originalJson));
    assertRestored();
    document.querySelector('#undo').click();
    assert.deepEqual(page.readState(), edited.state);
    assert.deepEqual(controls(page), edited.controls);
    assert.equal(damage(page), edited.damage);
    document.querySelector('#redo').click(); assertRestored();
    const exported = await page.exportJson();
    assert.equal(exported.nutProtectionPotionEnabled, false);
    reloaded = await uiPage(page.readState(), original.state);
    openEditor(reloaded);
    assert.deepEqual(controls(reloaded), original.controls);
    assert.equal(damage(reloaded), original.damage);
  } finally { page.close(); reloaded?.close(); }
});

test('reload restores the imported stage and its damage, including legacy decimal boss defense', async () => {
  const page = await uiPage();
  let restored;
  try {
    await page.importState({ ...stateB, values: { ...stateB.values, 'Stage.BossDEF': '96.01' } },
      { lastModified: Date.parse('2026-12-19T00:00:00Z') });
    restored = page.readState();
  } finally { page.close(); }
  const reload = await uiPage(restored);
  try {
    await assertStageSync(reload, { ...stateB, values: { ...stateB.values, 'Stage.BossDEF': '95.86' } });
  } finally { reload.close(); }
});

test('missing stage fields retain the existing import policy rather than copying prior controls', async () => {
  const page = await uiPage();
  try {
    const transfer = await page.runtime.load('frontend/loadout-transfer.ts');
    const { codeForFieldId } = await page.runtime.load('frontend/field-ids.ts');
    const json = JSON.parse(transfer.serializeLoadout(stateB, gameData).json);
    for (const [field] of stageFields) { delete json[field]; delete json.values[String(codeForFieldId(field))]; }
    const expected = transfer.deserializeLoadout(json, page.readState(), gameData).state;
    for (const [field] of stageFields) assert.equal(expected.values[field], undefined);
    await page.importJson(JSON.stringify(json)); await assertStageSync(page, expected);
    // Direct-entry policy remains unchanged: an invalid edit restores the committed value.
    enter(page, 'Boss防禦', 'abc'); await assertStageSync(page, expected);
  } finally { page.close(); }
});

test('beast three-state progress survives clears, history, JSON and reload for all five slots', async () => {
  const initial=structuredClone(stateA);
  for(const key of Object.keys(initial.values)) if(key.startsWith('MasterBeast.') && !key.endsWith('OverallPotential')) delete initial.values[key];
  const page=await uiPage(initial); let reloaded;
  try {
    const {beastAccessoryStatus}=await page.runtime.load('frontend/beast-accessory-status.ts');
    const {createCatalogIndex}=await page.runtime.load('frontend/catalog-index.ts');const index=createCatalogIndex(gameData);
    const definitions=[['headwear','Head',true,true],['armor','Armor',false,false],['necklace','Necklace',false,true],['ring-one','Ring1',true,true],['ring-two','Ring2',true,true]];
    for(const[id,part,fixed,stone]of definitions){
      const slot={fixedFields:fixed?[`MasterBeast.${part}.Option1`,`MasterBeast.${part}.Option2`]:[],stoneFields:stone?[`MasterBeast.${part}.CustomAttribute`,`MasterBeast.${part}.CustomValue`]:undefined,mirrorFields:[1,2,3].map(i=>[`MasterBeast.${part}.Mirror.${i}.Attribute`,`MasterBeast.${part}.Mirror.${i}.Value`])};
      const values={};assert.equal(beastAccessoryStatus(slot,values,index),'empty');
      for(const field of slot.fixedFields)values[field]='無關傷害';
      if(stone){const field=slot.stoneFields[0];values[field]=index.resolveFieldChoices(field,{})[0];values[slot.stoneFields[1]]=index.resolveFieldChoices(slot.stoneFields[1],values)[0];}
      const [attr,num]=slot.mirrorFields[0];values[attr]='致命一擊%';assert.equal(beastAccessoryStatus(slot,values,index),'partial');values[num]=0;
      for(const [attr]of slot.mirrorFields) values[attr]='無關傷害';assert.equal(beastAccessoryStatus(slot,values,index),'complete');
      values[attr]='致命一擊%';values[num]=0;assert.equal(beastAccessoryStatus(slot,values,index),'complete');
      delete values[slot.mirrorFields[2][0]];assert.equal(beastAccessoryStatus(slot,values,index),'partial');
      values[slot.mirrorFields[2][0]]='極大化%';values[slot.mirrorFields[2][1]]=0.00001;assert.equal(beastAccessoryStatus(slot,values,index),'partial');
    }
    const card=()=>page.dom.window.document.querySelector('[data-beast-slot-id="armor"]');assert.equal(card().dataset.configuration,'empty');
    card().click();
    assert.deepEqual([...page.dom.window.document.querySelectorAll('.gear-slot[aria-pressed="true"]')], [card()]);
    const selectAt=(i,name)=>{const input=page.dom.window.document.querySelectorAll('input[aria-label="迷鏡變換屬性"]')[i];input.dispatchEvent(new page.dom.window.Event('focus'));const list=page.dom.window.document.getElementById(input.getAttribute('aria-controls'));[...list.querySelectorAll('[role="option"]')].find(el=>el.querySelector('span').textContent===name).click();};
    selectAt(0,'無關傷害');assert.equal(card().dataset.configuration,'partial');assert.equal(card().querySelector('i'),null);
    selectAt(1,'無關傷害');selectAt(2,'無關傷害');assert.equal(card().dataset.configuration,'complete');assert.ok(card().querySelector('i'));page.dom.window.document.querySelector('#baseline').click();
    const input=page.dom.window.document.querySelectorAll('input[aria-label="迷鏡變換屬性"]')[2];input.closest('.picker').querySelector('.picker-clear').click();assert.equal(card().dataset.configuration,'partial');assert.equal(card().querySelector('i'),null);
    await workloadActions.undo(page);assert.equal(card().dataset.configuration,'complete');await workloadActions.redo(page);assert.equal(card().dataset.configuration,'partial');
    const exported=await page.exportJson();await page.importJson(JSON.stringify(exported));assert.equal(card().dataset.configuration,'partial');
    reloaded=await uiPage(page.readState());assert.equal(reloaded.dom.window.document.querySelector('[data-beast-slot-id="armor"]').dataset.configuration,'partial');
    page.dom.window.document.querySelector('#restore-baseline').click();assert.equal(card().dataset.configuration,'complete');
  }finally{page.close();reloaded?.close();}
});

test('every canvas slot derives progress from its applicable required fields', async () => {
  const runtime=await createRuntime(),{createCatalogIndex}=await runtime.load('frontend/catalog-index.ts');
  const {equipmentProgress}=await runtime.load('frontend/equipment-progress.ts');const index=createCatalogIndex(gameData);
  const fresh=()=>({...structuredClone(stateA),values:{}});
  for (const [id, name] of [['Accessory.WeaponAccessory', 'Type-Q女王的勳章'], ['Accessory.Support', '命運的預言書']]) {
    const slot = gameData.layout.slots.find(s => s.id === id);
    const state = fresh();
    assert.equal(equipmentProgress(slot, state, index), 'empty');
    state.values[id] = legacyCatalogId(id, name);
    assert.equal(equipmentProgress(slot, state, index), 'complete');
    delete state.values[id];
    assert.equal(equipmentProgress(slot, state, index), 'empty');
  }
  const pick=(state,field)=>{const mapping=index.equipmentMappings.get(field);const choices=mapping?index.equipmentItems(mapping).map(item=>item.id):index.resolveFieldChoices(field,state.values);assert.ok(choices?.length,field);state.values[field]=choices[0];};
  const fill=(slot,nephron=false)=>{
    const state=fresh();
    if(slot.selectionField)pick(state,slot.selectionField);
    const armor=gameData.innerwear.slots.find(s=>s.id===slot.innerwearId);
    if(armor){state.values[armor.typeField]=nephron?'內布隆':'百億';pick(state,armor.enhancementField);pick(state,armor.forgingField);
      if(nephron)for(const t of gameData.nephronArmor.fields.find(f=>f.slotId===slot.innerwearId).transformFields)state.values[t.attributeField]='無關傷害';
      else for(const f of gameData.appraisals.slots.find(f=>f.id===slot.innerwearId).inputFields)pick(state,f);
    }
    for(const f of armor&&!nephron?(slot.stoneFields??[]).slice(0,4):slot.stoneFields??[])pick(state,f);
    if(slot.weapon){pick(state,'Weapon.ENHC');pick(state,gameData.growth.settingKey);for(const g of Object.values(gameData.weaponAppraisals.groups))pick(state,g.settingKey);
      gameData.transformations.slots.forEach((f,i)=>{const rule=gameData.transformations.rules[i];state.values[f.choiceField]=rule.choice;state.values[f.valueField]=rule.minRoll/rule.valueMultiplier;});}
    return state;
  };
  for(const slot of gameData.layout.slots){assert.equal(equipmentProgress(slot,fresh(),index),'empty',slot.id);
    if(slot.group==='accessories')continue;
    for(const nephron of slot.innerwearId?[false,true]:[false]){
      const state=fill(slot,nephron);assert.equal(equipmentProgress(slot,state,index),'complete',slot.id+':'+nephron);
      if(slot.stoneFields?.length){delete state.values[slot.stoneFields[0]];assert.equal(equipmentProgress(slot,state,index),'partial');state.values[slot.stoneFields[0]]='not-an-option';assert.equal(equipmentProgress(slot,state,index),'partial');}
    }
  }
  for(const slot of gameData.layout.slots.filter(s=>s.innerwearId)){
    const state=fill(slot,true),chip=gameData.chipSlots.slots.find(s=>s.id===slot.innerwearId),armor=gameData.nephronArmor.fields.find(s=>s.slotId===slot.innerwearId);
    pick(state,chip.attributeField);assert.equal(equipmentProgress(slot,state,index),'partial','selected chip needs tuning');
    pick(state,chip.tuningField);assert.equal(equipmentProgress(slot,state,index),'complete');
    state.values[chip.tuningField]='invalid';assert.equal(equipmentProgress(slot,state,index),'partial');
    delete state.values[chip.attributeField];delete state.values[chip.tuningField];
    const magazine=gameData.nephronArmor.magazines.find(m=>m.fixedLevel===undefined);state.values[armor.magazineField]=magazine.id;
    assert.equal(equipmentProgress(slot,state,index),'partial','selected magazine needs level');pick(state,armor.magazineLevelField);assert.equal(equipmentProgress(slot,state,index),'complete');
    delete state.values[armor.magazineField];delete state.values[armor.magazineLevelField];
    const circuit=gameData.circuits.inputs.find(s=>s.slot===slot.innerwearId),rows=circuit.attributeField.replace(/Attribute$/,'Rows');
    state.values[rows]=JSON.stringify([{attribute:'invalid',percentageValue:0}]);assert.equal(equipmentProgress(slot,state,index),'partial');
    for(const percentageValue of [-0.01,0.19,'invalid']){state.values[rows]=JSON.stringify([{attribute:circuit.attributeOptions.find(a=>a!=='無關傷害'),percentageValue}]);assert.equal(equipmentProgress(slot,state,index),'partial');}
    state.values[rows]=JSON.stringify([{attribute:'無關傷害',percentageValue:0}]);assert.equal(equipmentProgress(slot,state,index),'complete');
    const transform=armor.transformFields[0];state.values[transform.attributeField]=gameData.nephronArmor.transformations.find(t=>t.name!=='無關傷害').name;
    assert.equal(equipmentProgress(slot,state,index),'partial','effective transformation needs a legal tier');pick(state,transform.valueField);assert.equal(equipmentProgress(slot,state,index),'complete');
    state.values[transform.valueField]=Infinity;assert.equal(equipmentProgress(slot,state,index),'partial');
  }
  const pants=gameData.layout.slots.find(s=>s.innerwearId==='lowerwear'),pantsState=fill(pants,true);
  pantsState.lowerwearAlternativeEnabled=true;
  const chips=gameData.chipSlots.slots.filter(s=>['lowerwear','lowerwearAlternative'].includes(s.id));
  for(const chip of chips){pantsState.values[chip.attributeField]='chip-strongerPct';pick(pantsState,chip.tuningField);}
  assert.equal(equipmentProgress(pants,pantsState,index),'partial');pantsState.lowerwearAlternativeEnabled=false;assert.equal(equipmentProgress(pants,pantsState,index),'complete');
  const weapon=gameData.layout.slots.find(s=>s.weapon),weaponState=fill(weapon);
  for(const field of ['Weapon.ENHC',gameData.growth.settingKey,...Object.values(gameData.weaponAppraisals.groups).map(g=>g.settingKey),...gameData.transformations.slots.flatMap(s=>[s.choiceField,s.valueField])]){
    const saved=weaponState.values[field];delete weaponState.values[field];assert.equal(equipmentProgress(weapon,weaponState,index),'partial',field);weaponState.values[field]=saved;
  }
  const left=gameData.layout.slots.filter(s=>s.group==='leftIce'),leftState=fill(left[0]);
  assert.equal(equipmentProgress(left[0],leftState,index),'complete');for(const other of left.slice(1))assert.equal(equipmentProgress(other,leftState,index),'partial');
  for(const slot of gameData.layout.slots.filter(s=>s.group==='accessories')){
    const mapping=index.equipmentMappings.get(slot.selectionField);
    for(const item of index.equipmentItems(mapping)){
      const state=fresh();state.values[slot.selectionField]=item.id;
      const group=gameData.accessoryEffects.groups.find(g=>g.selectionField===slot.selectionField),meta=item.appraisal;
      if(!group || meta?.canAppraise===false){assert.equal(equipmentProgress(slot,state,index),'complete');continue;}
      assert.equal(equipmentProgress(slot,state,index),'partial');
      if(meta?.canAppraise===true&&meta.effectCount>0&&group&&meta.effectCount<=group.inputFields.length){
        const options=group.optionsByEquipmentId?.[item.id]??group.options;
        for(const field of group.inputFields.slice(0,meta.effectCount))state.values[field]=options[0].id;
        assert.equal(equipmentProgress(slot,state,index),'complete');delete state.values[group.inputFields[0]];assert.equal(equipmentProgress(slot,state,index),'partial');
      }
    }
  }
});

test('canvas completion refreshes stone dependencies while retaining buttons, Inspector, focus and history',async()=>{
  const initial=structuredClone(stateA),slot=gameData.layout.slots.find(s=>s.group==='leftIce'),stone=slot.stoneFields[0];delete initial.values[stone];
  const page=await uiPage(initial);let reload;
  try{const {document,Event}=page.dom.window;const card=document.querySelector(`[data-slot-id="${slot.id}"]`);assert.equal(card.dataset.configuration,'partial');card.click();
    const field=document.querySelector('input[aria-label="魔法石 1"]');selectPicker(page,'魔法石 1',gameData.catalogs['equipment/magic-stones.json'].items.find(i=>i.active&&i.targetApplications?.armor).targetApplications.armor.sourceName);
    assert.equal(card.dataset.configuration,'complete');assert.ok(card.querySelector('i'));assert.equal(document.querySelector('input[aria-label="魔法石 1"]'),field);
    document.querySelector('#baseline').click();field.closest('.picker').querySelector('.picker-clear').click();assert.equal(card.dataset.configuration,'partial');assert.equal(card.querySelector('i'),null);
    await workloadActions.undo(page);assert.equal(card.dataset.configuration,'complete');await workloadActions.redo(page);assert.equal(card.dataset.configuration,'partial');
    document.querySelector('#restore-baseline').click();assert.equal(card.dataset.configuration,'complete');
    const json=await page.exportJson();await page.importJson(JSON.stringify(json));assert.equal(document.querySelector(`[data-slot-id="${slot.id}"]`).dataset.configuration,'complete');
    reload=await uiPage(page.readState());assert.equal(reload.dom.window.document.querySelector(`[data-slot-id="${slot.id}"]`).dataset.configuration,'complete');
    const alt=document.querySelector('[data-slot-id="inner-lowerwearAlternative"]');document.querySelector('#alternate').checked=false;document.querySelector('#alternate').dispatchEvent(new Event('change'));assert.equal(alt.classList.contains('inactive'),true);assert.equal(alt.dataset.configuration,'empty');assert.equal(alt.querySelector('i'),null);
    const savedAlt=Object.fromEntries(Object.entries(page.readState().values).filter(([f])=>f.includes('SwitchBottom')));document.querySelector('#alternate').checked=true;document.querySelector('#alternate').dispatchEvent(new Event('change'));assert.equal(alt.classList.contains('inactive'),false);assert.deepEqual(Object.fromEntries(Object.entries(page.readState().values).filter(([f])=>f.includes('SwitchBottom'))),savedAlt);
  }finally{page.close();reload?.close();}
});

test('引用破防時先下載資料，同版本切換目標共用載入，失敗後可重試', async () => {
  const teamUrl = new URL('https://loadout.test/buff-simulator/');
  const bundle = 'data/team-data.0123456789abcdef.json';
  const engine = Promise.withResolvers();
  let gate = Promise.withResolvers(), revision = 'r1', checks = 0, downloads = 0, parsed = 0;
  const runtime = await createRuntime({
    globals: {
      engineReady: engine.promise, countParse: () => parsed++,
      fetch: async url => {
        if (url.href === new URL('team-asset-manifest.json', teamUrl).href) {
          checks++;
          return { ok: true, json: async () => ({ teamRevision: revision, data: { 'data/team-data.json': bundle } }) };
        }
        assert.equal(url.href, new URL(bundle, teamUrl).href);
        downloads++;
        await gate.promise;
        return { ok: true, json: async () => ({}) };
      },
    },
    transformSource(file, source) {
      return file === 'frontend/team-defense-reference.ts' ? `
        await engineReady;
        export const parseCoreCatalog = data => { countParse(); return data; };
        export const teamDefenseReferences = (raw, data, dataRevision, mode) => ({ dataRevision, mode });
      ` : source;
    },
  });
  const { loadTeamDefenseReferences } = await runtime.load('frontend/team-defense-loader.ts');
  const draft = { raw: '{}' };
  const load = mode => loadTeamDefenseReferences(draft, teamUrl, mode);
  const first = load('single');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(downloads, 1, '計算模組尚未完成時就能開始下載');
  engine.resolve();
  gate.resolve();
  await first;
  revision = 'r2';
  gate = Promise.withResolvers();
  const both = Promise.all([load('single'), load('challenge')]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 3);
  assert.equal(downloads, 2);
  gate.resolve();
  assert.deepEqual((await both).map(result => result.mode), ['single', 'challenge']);
  assert.equal(parsed, 2);
  assert.equal(draft.pending, undefined);
  revision = 'r3';
  gate = Promise.withResolvers();
  const failed = load('single');
  await new Promise(resolve => setImmediate(resolve));
  gate.reject(new Error('offline'));
  await assert.rejects(failed, /offline/);
  assert.equal(draft.pending, undefined);
  gate = Promise.withResolvers();
  gate.resolve();
  assert.equal((await load('single')).dataRevision, 'r3');
  assert.equal(downloads, 4);
});

test('old team-data snapshots warn without changing loadout/history; only explicit re-import updates damage',async()=>{
  const buffRoot=new URL('../dist/buff-simulator/data/',import.meta.url),payloads={};
  const names={classes:'classes',classEffects:'class-effects',effectTypes:'effect-types',loadoutOptions:'loadout-options',calculationParameters:'calculation-parameters'};
  let bundle = 'data/team-data.0123456789abcdef.json';
  const revision = Object.values(names).map(name => 'data/' + name + '.current.json').join('|');
  for(const[key,name]of Object.entries(names))payloads[key]=referenceBuff(name, JSON.parse(await readFile(new URL(name+'.json',buffRoot),'utf8')));
  const raw=JSON.stringify({version:1,mode:'single',membersByTeam:{single:['VI']},optionsByTeam:{single:{}},bossReductions:{single:.7192}});
  const sourceRuntime=await createRuntime(),{teamRevision}=await sourceRuntime.load('frontend/battle-defense-state.ts');
  const snapshot={mode:'single',target:'single',rate:.354,sources:['職業：VI'],sourceRevision:teamRevision(raw),dataRevision:'old-data',importedAt:'2026-11-07'};
  const environment={schemaVersion:1,mode:'team',manualPercentage:'0',sources:[],teamSnapshot:snapshot};
  let failed=false, teamModuleLoaded=false, delayedCheck;
  const requests=[];const page=await uiPage(stateA,stateA,{
    transformSource(file, source) {
      if (file === 'frontend/team-defense-reference.ts') teamModuleLoaded = true;
      return source;
    },
    storage:{'damage-calculator.battle-defense.v1':JSON.stringify(environment),'buff-team-simulator.state.v1':raw},globals:{fetch:async url=>{
    const path=new URL(String(url),'https://loadout.test/').pathname;requests.push(path);
    if(path.includes('/data/game-data'))return{ok:true,json:async()=>gameData};
    if(failed)throw new Error('offline');
    if (path.endsWith('/team-asset-manifest.json')) {
      const check = delayedCheck;
      delayedCheck = undefined;
      return { ok: true, json: async () => ({ teamRevision: check ? await check : revision, data: { 'data/team-data.json': bundle } }) };
    }
    if (path.endsWith(bundle)) return { ok: true, json: async () => payloads };
    throw new Error('Unexpected '+path);
  }}});
  const wait=async check=>{for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}assert.fail('snapshot notice/import did not settle');};
  try {
    const { document, localStorage } = page.dom.window;
    const panel = document.querySelector('#battle-defense-context');
    assert.equal(panel.querySelector('.defense-body'), null);
    assert.equal(requests.some(path => path.includes('buff-simulator')), false, '收合時只套用快照，不下載版本資料');
    panel.querySelector('summary').click();
    await wait(() => panel.querySelector('.defense-snapshot-status')?.textContent.includes('效果資料已有更新'));
    const notice = panel.querySelector('.defense-snapshot-status');
    const stored=localStorage.getItem('damage-calculator.battle-defense.v1'),loadout=localStorage.getItem('dab-loadout-v1'),baseline=localStorage.getItem('dab-baseline-v1'),undo=document.querySelector('#undo').disabled,damage=document.querySelector('#damage-result').textContent;
    assert.equal(JSON.parse(stored).teamSnapshot.rate,.354);
    assert.deepEqual(requests.filter(p=>p.includes('buff-simulator')), ['/buff-simulator/team-asset-manifest.json'], 'freshness check reads only the small manifest');
    assert.equal(teamModuleLoaded,false,'checking the snapshot does not load the team engine');
    const teamKey = 'buff-team-simulator.state.v1';
    const notifyTeam = () => page.dom.window.dispatchEvent(new page.dom.window.StorageEvent('storage', { key: teamKey }));
    const shown = persisted => page.dom.window.dispatchEvent(new page.dom.window.PageTransitionEvent('pageshow', { persisted }));
    const initialRequests = requests.length;
    shown(false);
    panel.open = false;
    panel.dispatchEvent(new page.dom.window.Event('toggle'));
    localStorage.removeItem(teamKey);
    notifyTeam();
    page.dom.window.dispatchEvent(new page.dom.window.Event('focus'));
    shown(true);
    assert.equal(requests.length, initialRequests, '收合時不因切回分頁或還原頁面重抓版本');
    assert.match(panel.querySelector('.defense-reference-status').textContent, /準備引用/);
    openEditor(page, '#battle-defense-context');
    assert.match(panel.querySelector('.defense-reference-status').textContent, /沒有可引用/);
    assert.equal(requests.length, initialRequests + 1, '重新展開只檢查一次版本');
    assert.equal(panel.querySelector('.defense-snapshot-status'), notice);
    localStorage.setItem(teamKey, raw);
    notifyTeam();
    await new Promise(resolve => setTimeout(resolve, 0));
    const beforeNotify = requests.length;
    const changes = new page.dom.window.MutationObserver(() => {});
    changes.observe(panel, { subtree: true, attributes: true, childList: true, characterData: true });
    notifyTeam();
    assert.equal(changes.takeRecords().length, 0, 'unchanged roster keeps the entire reference editor intact');
    changes.disconnect();
    localStorage.removeItem(teamKey);
    notifyTeam();
    assert.match(panel.querySelector('.defense-reference-status').textContent, /沒有可引用/);
    localStorage.setItem(teamKey, raw);
    notifyTeam();
    assert.match(panel.querySelector('.defense-reference-status').textContent, /準備引用/);
    assert.equal(requests.length, beforeNotify, 'roster writes do not fetch the deployment manifest');
    let finishOlderCheck;
    delayedCheck = new Promise(resolve => { finishOlderCheck = resolve; });
    page.dom.window.dispatchEvent(new page.dom.window.Event('focus'));
    assert.equal(delayedCheck, undefined);
    panel.querySelector('[data-defense-import]').click();await wait(()=>panel.querySelector('.defense-import-status:not(.defense-snapshot-status)').textContent.includes('已引用'));
    assert.equal(teamModuleLoaded,true,'explicit import loads the team engine');
    finishOlderCheck('earlier-revision');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(notice.textContent, '', 'an earlier version check must not invalidate a fresh import');
    const updated=JSON.parse(localStorage.getItem('damage-calculator.battle-defense.v1'));assert.notEqual(updated.sources.find(source=>source.kind==='team').snapshot.rate,.354);assert.match(updated.sources.find(source=>source.kind==='team').snapshot.dataRevision,/class-effects.current.json/);assert.equal(notice.textContent,'');assert.notEqual(document.querySelector('#damage-result').textContent,damage);
    assert.equal(localStorage.getItem('dab-loadout-v1'),loadout);assert.equal(localStorage.getItem('dab-baseline-v1'),baseline);assert.equal(document.querySelector('#undo').disabled,undo);
    failed=true;page.dom.window.dispatchEvent(new page.dom.window.Event('focus'));await wait(()=>notice.textContent.includes('無法確認'));assert.equal(localStorage.getItem('damage-calculator.battle-defense.v1'),JSON.stringify(updated));
    failed=false;page.dom.window.dispatchEvent(new page.dom.window.Event('focus'));await wait(()=>notice.textContent==='');
    const repeat = async () => {
      const first = requests.length;
      const button = panel.querySelector('[data-defense-import]');
      button.click();
      await wait(() => !button.disabled);
      assert.match(panel.querySelector('.defense-import-status:not(.defense-snapshot-status)').textContent, /已引用/);
      return requests.slice(first);
    };
    const manifest = '/buff-simulator/team-asset-manifest.json';
    assert.deepEqual(await repeat(), [manifest], '相同隊伍仍重新確認版本，但不重讀整份資料');
    const prior = localStorage.getItem('damage-calculator.battle-defense.v1');
    failed = true;
    const button = panel.querySelector('[data-defense-import]');
    button.click();
    await wait(() => !button.disabled);
    assert.doesNotMatch(panel.querySelector('.defense-import-status:not(.defense-snapshot-status)').textContent, /已引用/);
    assert.equal(localStorage.getItem('damage-calculator.battle-defense.v1'), prior, '版本查詢失敗不得覆寫快照');
    failed = false;
    bundle = 'data/team-data.fedcba9876543210.json';
    assert.deepEqual(await repeat(), [manifest, '/buff-simulator/' + bundle], '換檔後重新載入');
    delayedCheck = Promise.resolve('updated-revision');
    assert.deepEqual(await repeat(), [manifest, '/buff-simulator/' + bundle], '版本不同時不得沿用同路徑的舊結果');
    assert.deepEqual(await repeat(), [manifest, '/buff-simulator/' + bundle]);
    localStorage.setItem(teamKey, raw.replace('"VI"', '"LA"'));
    assert.deepEqual(await repeat(), [manifest, '/buff-simulator/' + bundle], '同模式下更換隊員也要重讀');
    assert.equal(JSON.parse(localStorage.getItem('damage-calculator.battle-defense.v1')).sources.find(s => s.kind === 'team').snapshot.defenseIgnoreAdditive, .05);
  }finally{page.close();}
});

test('LA snapshot summary and damage update together; switching away removes additive without editing gear/history',async()=>{
  const env={schemaVersion:1,mode:'team',manualPercentage:'91.5',sources:[{id:'one',name:'',percentage:'91.5'}],
    teamSnapshot:{mode:'single',target:'single',rate:.915,sources:['break'],sourceRevision:'x',dataRevision:'x',importedAt:'2026-11-08',defenseIgnoreAdditive:.05,defenseIgnoreSources:['職業：LA']}};
  const page=await uiPage(stateA,stateA,{storage:{'damage-calculator.battle-defense.v1':JSON.stringify(env)}});
  try{const{document,localStorage}=page.dom.window,panel=openEditor(page, '#battle-defense-context'),before=document.querySelector('#damage-result').textContent;
    assert.match(panel.querySelector('.defense-additive-info').textContent,/隊伍無視防禦加算 5%/);assert.doesNotMatch(panel.querySelector('.defense-additive-info').textContent,/職業：LA|[（）]/);
    const gear=localStorage.getItem('dab-loadout-v1'),baseline=localStorage.getItem('dab-baseline-v1'),undo=document.querySelector('#undo').disabled;
    panel.querySelector('[data-defense-mode="manual"]').click();const manual=document.querySelector('#damage-result').textContent;assert.notEqual(manual,before);assert.equal(panel.querySelector('.defense-additive-info').textContent,'');
    panel.querySelector('[data-defense-mode="sources"]').click();assert.equal(document.querySelector('#damage-result').textContent,before);
    assert.equal(panel.querySelectorAll('.defense-source-row').length,1);
    assert.match(panel.querySelector('[data-defense-legacy]').textContent,/1 筆手動來源/);
    const team = panel.querySelector('[data-source-kind="team"]');
    const changes = new page.dom.window.MutationObserver(() => {});
    changes.observe(team, { attributes: true, childList: true, characterData: true, subtree: true });
    panel.querySelector('[data-defense-restore]').click();
    assert.equal(panel.querySelector('[data-source-kind="team"]'), team);
    assert.equal(changes.takeRecords().length, 0, '加入手動來源時不重寫隊伍快照');
    changes.disconnect();
    const restored=panel.querySelector('[data-source-kind="manual"]');
    assert.equal(restored.querySelector('[data-source-percentage]').value,'91.5');
    assert.equal(document.activeElement,restored.querySelector('[data-source-name]'));
    panel.querySelector('[data-source-kind="team"] [data-source-remove]').click();
    assert.equal(panel.querySelector('.defense-additive-info').textContent,'');
    assert.equal(panel.querySelector('[data-source-kind="manual"]'),restored);
    assert.equal(document.querySelector('#damage-result').textContent,manual);
    assert.equal(JSON.parse(localStorage.getItem('damage-calculator.battle-defense.v1')).sources.length,1);
    assert.equal(localStorage.getItem('dab-loadout-v1'),gear);assert.equal(localStorage.getItem('dab-baseline-v1'),baseline);assert.equal(document.querySelector('#undo').disabled,undo);
  }finally{page.close();}
});

async function referenceTestPage({savedMode='single',single=['LA'],first=['LA'],second=['IM'],snapshot=null,fetchGate}={}) {
  const names={classes:'classes',classEffects:'class-effects',effectTypes:'effect-types',loadoutOptions:'loadout-options',calculationParameters:'calculation-parameters'};
  const payloads=Object.fromEntries(await Promise.all(Object.values(names).map(async name=>[name,referenceBuff(name, JSON.parse(await readFile(new URL('../dist/buff-simulator/data/'+name+'.json',import.meta.url),'utf8')))])));
  const options=Object.fromEntries(payloads['loadout-options'].filter(o=>o.userInput?.kind!=='percentage' && o.id!=='incense-defense-break').map(o=>[o.id,false]));
  const saved={version:1,mode:savedMode,membersByTeam:{single,first,second},optionsByTeam:{single:options,first:options,second:{...options,'incense-defense-break':false}},bossReductions:{single:.7192,challenge:.9601}};
  const env={schemaVersion:1,mode:'team',manualPercentage:'0',sources:[],teamSnapshot:snapshot};
  const requests=[];
  const page=await uiPage(stateA,stateA,{storage:{'damage-calculator.battle-defense.v1':JSON.stringify(env),'buff-team-simulator.state.v1':JSON.stringify(saved)},globals:{fetch:async url=>{
    const path=new URL(String(url),'https://loadout.test/').pathname;
    if(path.includes('/data/game-data'))return{ok:true,json:async()=>gameData};
    if (path.endsWith('/team-asset-manifest.json')) return { ok: false, status: 404 };
    if(path.endsWith('/asset-manifest.json'))return{ok:true,json:async()=>({data:Object.fromEntries(Object.values(names).map(name=>['data/'+name+'.json','data/'+name+'.current.json']))})};
    const name=Object.values(names).find(n=>path.endsWith(n+'.current.json'));if(!name)throw new Error('Unexpected '+path);
    requests.push(name);
    if(fetchGate)await fetchGate(name);
    return{ok:true,json:async()=>payloads[name]};
  }}});
  page.referenceSaved=saved;page.referenceRequests=requests;return page;
}
const waitForReference=async (check,detail=()=> '')=>{for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}assert.fail('reference request did not settle: '+detail());};

test('Reference mode is independent of last Buff mode; only explicit import changes snapshots and LA',async()=>{
  const page=await referenceTestPage();try{
    const {document,localStorage,Event,KeyboardEvent}=page.dom.window,panel=openEditor(page, '#battle-defense-context');
    const snapshot=()=>JSON.parse(localStorage.getItem('damage-calculator.battle-defense.v1')).sources.find(source=>source.kind==='team').snapshot;
    const status=panel.querySelector('.defense-import-status:not(.defense-snapshot-status)'),importButton=panel.querySelector('[data-defense-import]'),target=panel.querySelector('.defense-target select'),manual=panel.querySelector('[data-defense-manual]');
    const importNow=async()=>{importButton.click();await waitForReference(()=>!importButton.disabled&&status.textContent.includes('已引用'));};
    assert.equal(panel.querySelector('[data-reference-mode="single"]').getAttribute('aria-selected'),'true');
    const gear=localStorage.getItem('dab-loadout-v1'),baseline=localStorage.getItem('dab-baseline-v1'),saved=localStorage.getItem('buff-team-simulator.state.v1'),undo=document.querySelector('#undo').disabled;
    panel.querySelector('[data-defense-add]').click();
    const amount=panel.querySelector('[data-source-percentage]'); amount.value='20'; amount.dispatchEvent(new Event('input',{bubbles:true}));
    await importNow();assert.equal(snapshot().mode,'single');assert.equal(snapshot().defenseIgnoreAdditive,.05);assert.equal(snapshot().contributions.filter(item=>item.category==='defense-ignore')[0].label,'LA');assert.ok(snapshot().contributions.every(item=>item.id && item.rate>0));
    const teamRow=panel.querySelector('[data-source-kind="team"]');
    const teamName=teamRow.querySelector('[data-source-name]'), teamRate=teamRow.querySelector('[data-source-percentage]');
    assert.equal(teamName.value,'隊伍引用 · 單隊配置');
    assert.equal(teamName.readOnly,false);
    assert.equal(teamRate.readOnly,true);assert.equal(teamRate.disabled,false);
    assert.equal(teamRate.value,'23.5');
    assert.equal(teamRow.parentElement.lastElementChild,teamRow);
    assert.equal(teamRow.querySelector('.defense-team-classes').textContent,'職業：LA 10%');
    assert.equal(teamRow.querySelector('.defense-team-options').textContent,'配置效果：支援飾品（香爐、預言書） 15%');
    assert.equal(teamRow.querySelector('.defense-team-additive').textContent,'裝備無視防禦加算：LA 5%');
    assert.doesNotMatch(teamRow.textContent,/快照版本與引用時間/);
    for(const key of ['dataRevision','sourceRevision','importedAt'])assert.ok(snapshot()[key]);
    assert.match(panel.textContent,/避免重複計入已包含於隊伍引用/);
    assert.equal(panel.querySelector('.defense-totals').children[1].querySelector('dd').textContent,'38.8%');
    assert.doesNotMatch(panel.querySelector('.defense-additive-info').textContent,/[（）]|職業/);
    const savedSnapshot=JSON.stringify(snapshot()), originalDamage=document.querySelector('#damage-result').textContent;
    const evaluationCount=page.evaluated.length, fetchCount=page.referenceRequests.length;
    teamName.focus();teamName.value='我的主力隊伍';teamName.setSelectionRange(2,4);
    teamName.dispatchEvent(new Event('input',{bubbles:true}));
    assert.equal(document.activeElement,teamName);assert.deepEqual([teamName.selectionStart,teamName.selectionEnd],[2,4]);
    assert.equal(teamRow.querySelector('[data-source-name]'),teamName);
    assert.equal(JSON.stringify(snapshot()),savedSnapshot);
    assert.equal(document.querySelector('#damage-result').textContent,originalDamage);
    assert.equal(page.evaluated.length,evaluationCount);assert.equal(page.referenceRequests.length,fetchCount);
    const named=JSON.parse(localStorage.getItem('damage-calculator.battle-defense.v1')).sources.find(source=>source.kind==='team');
    assert.equal(named.name,'我的主力隊伍');
    await importNow();assert.equal(teamName.value,named.name);assert.equal(teamRow.parentElement.lastElementChild,teamRow);
    const before=JSON.stringify(snapshot()),damage=document.querySelector('#damage-result').textContent;
    panel.querySelector('[data-reference-mode="single"]').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));
    assert.equal(document.activeElement,panel.querySelector('[data-reference-mode="challenge"]'));assert.equal(target.parentElement.hidden,false);
    target.value='secondTeam';target.dispatchEvent(new Event('change',{bubbles:true}));
    assert.match(panel.querySelector('.defense-reference-status').textContent,/準備引用：挑戰雙隊配置 · 第二隊/);assert.equal(teamName.value,'我的主力隊伍');
    assert.equal(JSON.stringify(snapshot()),before);assert.equal(document.querySelector('#damage-result').textContent,damage);
    await importNow();assert.equal(snapshot().mode,'challenge');assert.equal(snapshot().target,'secondTeam');assert.equal(snapshot().rate,0);assert.equal(snapshot().defenseIgnoreAdditive,0);assert.deepEqual(snapshot().contributions,[]);
    assert.equal(panel.querySelector('.defense-totals').children[1].querySelector('dd').textContent,'20%');
    assert.equal(teamName.value,'隊伍引用 · 挑戰雙隊 · 第二隊');assert.equal(teamRow.parentElement.lastElementChild,teamRow);
    for(const value of['firstTeam','sharedArena']){target.value=value;target.dispatchEvent(new Event('change',{bubbles:true}));await importNow();assert.equal(snapshot().target,value);assert.equal(snapshot().defenseIgnoreAdditive,.05);assert.equal(panel.querySelectorAll('[data-source-kind="team"]').length,1);assert.equal(panel.querySelector('[data-source-kind="team"]'),teamRow);}
    // The simulator last mode can now be challenge; the independent single control still works.
    const changed={...page.referenceSaved,mode:'challenge'};localStorage.setItem('buff-team-simulator.state.v1',JSON.stringify(changed));page.dom.window.dispatchEvent(new page.dom.window.StorageEvent('storage',{key:'buff-team-simulator.state.v1'}));
    const active=JSON.stringify(snapshot());panel.querySelector('[data-reference-mode="single"]').click();assert.equal(JSON.stringify(snapshot()),active);await importNow();assert.equal(snapshot().mode,'single');
    assert.equal(localStorage.getItem('buff-team-simulator.state.v1'),JSON.stringify(changed));assert.equal(JSON.parse(saved).mode,'single');
    assert.equal(localStorage.getItem('dab-loadout-v1'),gear);assert.equal(localStorage.getItem('dab-baseline-v1'),baseline);assert.equal(document.querySelector('#undo').disabled,undo);assert.equal(panel.querySelector('[data-defense-manual]'),manual);
    assert.equal(panel.querySelector('[data-source-percentage]'),amount);
    assert.equal(amount.value,'20');
  }finally{page.close();}
});
test('Snapshot selection restores before last mode; missing sources preserve snapshot until explicit valid import',async()=>{
  const old={mode:'challenge',target:'secondTeam',rate:.2,sources:['retained'],sourceIds:['retained-id'],sourceRevision:'old',dataRevision:'old',importedAt:'2026-11-08',defenseIgnoreAdditive:.05,defenseIgnoreSources:['職業：LA']};
  const page=await referenceTestPage({snapshot:old,single:[],second:[]});try{
    const{document,localStorage,Event}=page.dom.window,panel=openEditor(page, '#battle-defense-context');
    const target=panel.querySelector('.defense-target select'),status=panel.querySelector('.defense-import-status:not(.defense-snapshot-status)'),button=panel.querySelector('[data-defense-import]'),stored=localStorage.getItem('damage-calculator.battle-defense.v1');
    assert.equal(panel.querySelector('[data-reference-mode="challenge"]').getAttribute('aria-selected'),'true');assert.equal(target.value,'secondTeam');
    assert.match(panel.querySelector('.defense-team-sources').textContent,/retained.*重新引用/);
    assert.doesNotMatch(panel.querySelector('.defense-team-additive').textContent,/%/);
    assert.equal(panel.querySelector('[data-source-kind=team] [data-source-percentage]').value,'20');
    assert.equal(panel.querySelector('[data-source-kind=team] [data-source-name]').value,'隊伍引用 · 挑戰雙隊 · 第二隊');
    await waitForReference(()=>panel.querySelector('.defense-snapshot-status').textContent.includes('效果資料已有更新'));
    button.click();await waitForReference(()=>!button.disabled&&status.textContent.includes('第二隊配置'),()=>status.textContent);assert.equal(localStorage.getItem('damage-calculator.battle-defense.v1'),stored);
    panel.querySelector('[data-reference-mode="single"]').click();assert.match(panel.querySelector('.defense-reference-status').textContent,/目前尚無已保存的單隊配置/);
    button.click();await waitForReference(()=>!button.disabled&&status.textContent.includes('單隊配置'));assert.equal(localStorage.getItem('damage-calculator.battle-defense.v1'),stored);
    const updated={...page.referenceSaved,membersByTeam:{single:['IM'],first:[],second:[]}};localStorage.setItem('buff-team-simulator.state.v1',JSON.stringify(updated));page.dom.window.dispatchEvent(new page.dom.window.StorageEvent('storage',{key:'buff-team-simulator.state.v1'}));
    assert.match(panel.querySelector('.defense-snapshot-status').textContent,/已有更新/);assert.equal(localStorage.getItem('damage-calculator.battle-defense.v1'),stored);
    button.click();await waitForReference(()=>!button.disabled&&status.textContent.includes('已引用'));const snapshot=JSON.parse(localStorage.getItem('damage-calculator.battle-defense.v1')).sources.find(source=>source.kind==='team').snapshot;
    assert.equal(snapshot.mode,'single');assert.ok(Math.abs(snapshot.rate-.15)<1e-12,'the old omitted toggle defaults on');assert.equal(snapshot.defenseIgnoreAdditive,0);assert.deepEqual(snapshot.contributions.map(item=>item.label),['支援飾品（香爐、預言書）']);
    panel.querySelector('[data-reference-mode="challenge"]').click();assert.match(panel.querySelector('.defense-reference-status').textContent,/目前尚無已保存的挑戰雙隊配置/);
    target.value='sharedArena';target.dispatchEvent(new Event('change',{bubbles:true}));const valid=localStorage.getItem('damage-calculator.battle-defense.v1');button.click();await waitForReference(()=>!button.disabled&&status.textContent.includes('挑戰雙隊配置'));assert.equal(localStorage.getItem('damage-calculator.battle-defense.v1'),valid);
  }finally{page.close();}
});
test('Team row stays below five newer manual rows, on deletion, reload and storage sync',async()=>{
  const key='damage-calculator.battle-defense.v1';
  const snapshot={mode:'single',target:'single',rate:.8634800125,sources:['職業：LA'],sourceRevision:'old',dataRevision:'old',importedAt:'2026-11-08',defenseIgnoreAdditive:.05};
  const page=await referenceTestPage({snapshot});let reloaded;
  try {
    const { document,localStorage,Event,StorageEvent }=page.dom.window;
    const panel=openEditor(page, '#battle-defense-context');
    const sources=panel.querySelector('.defense-sources'),teamRow=sources.querySelector('[data-source-kind=team]');
    const teamName=teamRow.querySelector('[data-source-name]'), teamRate=teamRow.querySelector('[data-source-percentage]');
    assert.equal(teamRate.value,'86.34800125');
    const order=()=>[...sources.children].map(row=>row.dataset.sourceKind);
    const names=[];
    for(let i=0;i<5;i++){
      panel.querySelector('[data-defense-add]').click();
      const input=sources.children[i].querySelector('[data-source-name]');names.push(input);
      assert.equal(document.activeElement,input);
      input.value='手動 '+i;input.dispatchEvent(new Event('input',{bubbles:true}));
      assert.deepEqual(order(),[...Array(i+1).fill('manual'),'team']);
      assert.equal(sources.lastElementChild,teamRow);assert.equal(teamRow.querySelector('[data-source-name]'),teamName);
    }
    assert.deepEqual([...sources.querySelectorAll('[data-source-kind=manual] [data-source-name]')],names);
    sources.children[2].querySelector('button').click();assert.equal(document.activeElement,names[3]);
    sources.children[3].querySelector('button').click();assert.equal(document.activeElement,teamName);
    teamName.value='團本破防配置';teamName.dispatchEvent(new Event('input',{bubbles:true}));
    const raw=localStorage.getItem(key),saved=JSON.parse(raw);
    assert.equal(saved.sources[0].kind,'team','persisted calculation order remains untouched');
    assert.deepEqual(saved.sources[0].snapshot,snapshot);
    reloaded=await uiPage(stateA,stateA,{storage:{[key]:raw}});
    const reloadPanel=openEditor(reloaded, '#battle-defense-context');
    const reloadSources=reloadPanel.querySelector('.defense-sources');
    assert.deepEqual([...reloadSources.children].map(row=>row.dataset.sourceKind),['manual','manual','manual','team']);
    assert.equal(reloadSources.lastElementChild.querySelector('[data-source-name]').value,'團本破防配置');
    const renamed={...saved,sources:saved.sources.map(source=>source.kind==='team'?{...source,name:'跨分頁名稱'}:source)};
    localStorage.setItem(key,JSON.stringify(renamed));page.dom.window.dispatchEvent(new StorageEvent('storage',{key}));
    assert.deepEqual(order(),['manual','manual','manual','team']);assert.equal(sources.lastElementChild,teamRow);
    assert.equal(teamName.value,'跨分頁名稱');assert.equal(teamRate.value,'86.34800125');
    teamRow.querySelector('button').click();
    assert.deepEqual(order(),['manual','manual','manual']);assert.equal(document.activeElement,names[3]);
    assert.equal(panel.querySelector('.defense-additive-info').textContent,'');
    panel.querySelector('[data-defense-import]').click();
    await waitForReference(()=>panel.querySelector('.defense-reference .defense-import-status').textContent.includes('已引用'));
    assert.deepEqual(order(),['manual','manual','manual','team']);
    assert.equal(sources.lastElementChild.querySelector('[data-source-name]').value,'隊伍引用 · 單隊配置');
  } finally { reloaded?.close();page.close(); }
});

test('Switching reference mode cancels an in-flight import without touching the active environment',async()=>{
  let release,requested=false;const gate=new Promise(resolve=>release=resolve);
  const page=await referenceTestPage({fetchGate:async name=>{if(name==='class-effects'){requested=true;await gate;}}});
  try{const{document,localStorage,Event}=page.dom.window,panel=openEditor(page, '#battle-defense-context'),button=panel.querySelector('[data-defense-import]');
    const before=localStorage.getItem('damage-calculator.battle-defense.v1');button.click();await waitForReference(()=>requested);
    panel.querySelector('[data-reference-mode][aria-selected="true"]').click();
    assert.equal(button.disabled,true,'reselecting the active mode must not cancel the pending import');
    panel.querySelector('[data-reference-mode="challenge"]').click();const target=panel.querySelector('.defense-target select');target.value='secondTeam';target.dispatchEvent(new Event('change',{bubbles:true}));release();
    await new Promise(r=>setTimeout(r,30));assert.equal(localStorage.getItem('damage-calculator.battle-defense.v1'),before);assert.equal(button.disabled,false);
    button.click();await waitForReference(()=>!button.disabled&&panel.querySelector('.defense-import-status:not(.defense-snapshot-status)').textContent.includes('已引用'));
    assert.equal(JSON.parse(localStorage.getItem('damage-calculator.battle-defense.v1')).sources.find(source=>source.kind==='team').snapshot.target,'secondTeam');
  }finally{release();page.close();}
});

test('equipment and growth pickers show stat details without changing option names or selection', async () => {
  const page = await uiPage();
  try {
    const { document, KeyboardEvent } = page.dom.window;
    const choices = label => {
      const input = document.querySelector(`#inspector input[aria-label="${label}"]`);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      return [...document.getElementById(input.getAttribute('aria-controls')).querySelectorAll('[role=option]')];
    };
    document.querySelector('button[data-slot-id="Accessory.Earring"]').click();
    const earring = choices('選擇裝備').find(option => option.querySelector('span')?.textContent === '天線耳環');
    assert.equal(earring.querySelector('small').textContent, '適應力 2% · 致命傷害 3% · 乘算效果 4%');
    earring.click();
    assert.equal(page.readState().values['Accessory.Earring'], legacyCatalogId('Accessory.Earring', '天線耳環'));
    document.querySelector('button[data-slot-id="weapon"]').click();
    const growth = choices('武器成長').filter(option => option.querySelector('small'));
    assert.ok(growth.length > 0);
    assert.ok(growth.some(option => /\d%/.test(option.querySelector('small').textContent)));
  } finally { page.close(); }
});

test('桌機來回查看兩個部位只重用未操作的編輯區，離頁或編輯後重新讀值', async t => {
  const page = await uiPage();
  t.after(() => page.close());
  const { window } = page.dom;
  const { document } = window;
  const weapon = document.querySelector('[data-slot-id="weapon"]');
  const ring = document.querySelector('[data-beast-slot-id="ring-two"]');
  const enhancement = () => document.querySelector('#inspector [data-field-id="Weapon.ENHC"] input');
  const mirror = () => document.querySelector('#inspector input[inputmode="decimal"]');
  const original = enhancement();
  ring.click();
  const firstRing = mirror();
  assert.ok(firstRing);
  page.runtime.resetCounts();
  weapon.click();
  assert.equal(enhancement(), original);
  ring.click();
  assert.equal(mirror(), firstRing);
  assert.equal(page.runtime.counts.createPicker ?? 0, 0);
  window.dispatchEvent(new window.Event('pagehide'));
  weapon.click();
  assert.notEqual(enhancement(), original);
  await workloadActions.equipment(page);
  const edited = enhancement();
  assert.equal(edited.value, 'Lv.13');
  ring.click();
  assert.notEqual(mirror(), firstRing);
  weapon.click();
  assert.notEqual(enhancement(), edited);
  assert.equal(enhancement().value, 'Lv.13');
  const picker = enhancement();
  picker.focus();
  picker.value = '未送出';
  picker.dispatchEvent(new window.Event('input', { bubbles: true }));
  ring.click();
  weapon.click();
  assert.notEqual(enhancement(), picker);
  assert.equal(enhancement().value, 'Lv.13');
  assert.equal(document.querySelectorAll('#inspector [aria-expanded="true"]').length, 0);
});

test('all equipment slots share selection, progress and disclosure contracts', async t => {
  const page = await uiPage();
  t.after(() => page.close());
  const { document } = page.dom.window;
  const panel = document.querySelector('#inspector[data-equipment-fields]');
  const slots = [...document.querySelectorAll('.equipment-canvas .gear-slot')];
  assert.equal(slots.length, 41);
  for (const slot of slots) {
    slot.click();
    assert.deepEqual(slots.filter(x => x.getAttribute('aria-pressed') === 'true'), [slot]);
    assert.ok(slot.matches('.selected'));
    const titleCopy = panel.querySelector('.inspector-title-copy');
    assert.deepEqual([...titleCopy.children].map(child => child.localName), ['small', 'h2']);
    assert.ok([...titleCopy.children].every(child => child.textContent.trim()));
    assert.equal(Boolean(slot.querySelector('svg')), slot.hasAttribute('data-beast-slot-id'));
    assert.equal(Boolean(slot.querySelector('i')), slot.dataset.configuration === 'complete');
    assert.doesNotMatch(slot.textContent, /[◐✓]/);
    for (const section of panel.querySelectorAll('details')) {
      assert.deepEqual([...section.children].map(n => n.tagName), ['SUMMARY', 'DIV']);
      assert.ok(section.lastElementChild.matches('.editor-section-body'));
      assert.ok(section.dataset.disclosureKey.startsWith('inspector:'));
    }
  }
  assert.equal(document.querySelector('#weapon-magic-stone-fields input'), null);
  openEditor(page, '.weapon-magic-stone-panel');
  for (const id of ['title-input', 'master-beast-controls', 'right-ice-set-selectors', 'weapon-magic-stone-fields']) {
    assert.ok(document.querySelector(`#${id}[data-equipment-fields] input[role="combobox"]`));
  }
  assert.equal(document.querySelector('#battle-settings').closest('[data-equipment-fields]'), null);
});

test('賦靈錄原地更新可選職業，收合時釋放控制項，復原後按最新配裝展開', async t => {
  const page = await uiPage();
  t.after(() => page.close());
  const { document, Event, KeyboardEvent } = page.dom.window;
  const picker = await page.runtime.load('frontend/picker.ts');
  const registered = picker.__pickerRegistrations().length;
  const panel = openEditor(page);
  const inputs = () => [...panel.querySelectorAll('.spirit-record-class-field input')];
  const original = inputs().map(input => input.value);
  const [first, second] = inputs();
  const unused = gameData.spiritRecord.classSelectors.classes.find(job => !original.includes(job.classCode)).classCode;
  const enterCode = input => {
    input.focus();
    input.value = unused.toLowerCase();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  };
  const change = await measureDom(page, () => enterCode(first));
  assert.equal(change.calls.createPicker ?? 0, 0);
  assert.equal(change.calls.evaluateLoadout, 1);
  assert.equal(document.activeElement, first);
  assert.equal(first.value, unused);
  second.focus();
  const choices = [...second.closest('.picker').querySelectorAll('[role="option"]')].map(row => row.textContent);
  assert.ok(!choices.includes(unused));
  assert.ok(choices.includes(original[0]));
  const duplicate = await measureDom(page, () => enterCode(second));
  assert.equal(duplicate.calls.evaluateLoadout ?? 0, 0);
  assert.equal(second.value, original[1]);
  assert.match(second.closest('.spirit-record-class-field').textContent, /已在其他欄位選擇/);
  panel.open = false;
  panel.dispatchEvent(new Event('toggle'));
  assert.equal(picker.__pickerRegistrations().length, registered);
  document.getElementById('undo').click();
  assert.equal(panel.querySelector('input'), null);
  openEditor(page);
  assert.deepEqual(inputs().map(input => input.value), original);
  const [restored, sibling] = inputs();
  document.getElementById('redo').click();
  assert.equal(inputs()[0], restored);
  assert.equal(restored.value, unused);
  sibling.focus();
  const available = [...sibling.closest('.picker').querySelectorAll('[role="option"]')].map(row => row.textContent);
  assert.ok(!available.includes(unused));
  assert.ok(available.includes(original[0]));
});

test('weapon stone presets update in place and closed selectors reopen from current history', async t => {
  const page = await uiPage();
  t.after(() => page.close());
  const {document, Event, KeyboardEvent} = page.dom.window;
  const open = () => openEditor(page, '.weapon-magic-stone-panel');
  const panel = open();
  const inputs = () => [...panel.querySelectorAll('[role=combobox]')];
  const values = () => inputs().map(input => input.value);
  const original = values();
  const [grade] = inputs();
  grade.focus();
  const index = gameData.weaponGrades.options.findIndex(option => option.name !== grade.value);
  assert.ok(index >= 0);
  const press = key => grade.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true}));
  for (let i = 0; i <= index; i++) press('ArrowDown');
  press('Enter');
  const selected = values();
  assert.equal(selected[0], gameData.weaponGrades.options[index].name);
  assert.equal(document.activeElement, grade);
  assert.equal(inputs()[0], grade);
  const closed = await measureDom(page, () => {
    panel.open = false;
    panel.dispatchEvent(new Event('toggle'));
  });
  assert.equal(closed.calls.disposePicker, original.length);
  assert.equal(closed.calls.evaluateLoadout ?? 0, 0);
  document.getElementById('undo').click();
  assert.equal(inputs().length, 0);
  open();
  assert.deepEqual(values(), original);
  const reopened = inputs()[0];
  document.getElementById('redo').click();
  assert.equal(inputs()[0], reopened);
  assert.deepEqual(values(), selected);
});

test('the mobile inspector mounts on selection, releases controls on close and restores them on desktop', async () => {
  const listeners = new Set();
  const mobile = { matches: true, addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) };
  const page = await uiPage(stateA, stateA, { matchMedia: query => query === '(max-width: 700px)'
    ? mobile : { matches: false, addEventListener() {}, removeEventListener() {} } });
  try {
    const { document } = page.dom.window;
    const panel = document.querySelector('#inspector');
    const trigger = document.querySelector('#slots button[aria-pressed="true"]');
    const before = page.readState();
    assert.equal(panel.childElementCount, 0);
    trigger.click();
    const value = panel.querySelector('.picker input').value;
    assert.equal(document.activeElement, panel.querySelector('.inspector-close'));
    panel.querySelector('.inspector-close').click();
    assert.equal(document.activeElement, trigger);
    assert.equal(panel.childElementCount, 0);
    trigger.click();
    assert.equal(panel.querySelector('.picker input').value, value);
    panel.querySelector('.inspector-close').click();
    assert.equal(document.activeElement, trigger);
    mobile.matches = false;
    for (const listener of listeners) listener(mobile);
    assert.equal(panel.querySelector('.picker input').value, value);
    assert.deepEqual(page.readState(), before);
    assert.equal(document.querySelectorAll('#undo').length, 1);
  } finally { page.close(); }
});

test('keyboard selection retains the equipment combobox and focus with its list closed', async t => {
  const page = await uiPage();
  t.after(() => page.close());
  const { document, KeyboardEvent } = page.dom.window;
  document.querySelector('[data-beast-slot-id="ring-two"]').click();
  const field = () => document.querySelector('[data-field-id="MasterBeast.Ring2.Skill.Effect"] input');
  const original = field();
  original.focus();
  for (const key of ['ArrowDown', 'Enter']) original.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  assert.equal(field(), original);
  assert.ok(original.isConnected);
  assert.equal(document.activeElement, field());
  assert.equal(field().getAttribute('aria-expanded'), 'false');
  assert.equal(field().value, '增加聖獸盔甲效果');
});

test('the four shared action controls retain the page history controls and their accessible names', async () => {
  const page = await uiPage();
  try {
    const { document } = page.dom.window;
    const buttons = [...document.querySelectorAll('.toolbar-actions :is(.history-actions,.baseline-buttons) button')];
    const transfers = document.querySelector('.mobile-transfer-actions');
    assert.equal(transfers.hidden, true);
    assert.deepEqual([...transfers.querySelectorAll('button')].map(button => button.textContent), ['匯入配置', '匯出當前配置']);
    assert.deepEqual(buttons.map(button => button.id),
      ['undo', 'redo', 'restore-baseline', 'baseline']);
    assert.equal(document.querySelector('[id^="quick-"], #import-loadout, #export-loadout'), null);
    for (const [id, glyph, label, shortcut] of [['undo', '↶', '復原', 'Control+Z'], ['redo', '↷', '重做', 'Control+Y']]) {
      const button = document.getElementById(id);
      const icon = button.querySelector('.history-action-glyph');
      assert.equal(button.type, 'button');
      assert.equal(button.disabled, true);
      assert.equal(icon.textContent, glyph);
      assert.equal(icon.getAttribute('aria-hidden'), 'true');
      assert.ok(button.title.startsWith(label));
      assert.ok(button.getAttribute('aria-label').startsWith(label));
      assert.ok(button.getAttribute('aria-keyshortcuts').split(' ').includes(shortcut));
    }
  } finally { page.close(); }
});

test('sticky shortcuts share one summary, one history and the original baseline commands', async () => {
  const page = await uiPage(stateA, null);
  try {
    const { document, localStorage } = page.dom.window;
    const bar = document.querySelector('.workbench > .damage-toolbar');
    const summary = bar.querySelector('#equipment-damage-summary');
    assert.equal(document.querySelectorAll('#equipment-damage-summary').length, 1);
    assert.equal(bar.querySelectorAll('[aria-live]').length, 1);
    const shortcuts = [...bar.querySelectorAll(':is(.history-actions,.baseline-buttons) button')];
    assert.deepEqual(shortcuts.map(b => b.id), ['undo', 'redo', 'restore-baseline', 'baseline']);
    const [undo, redo, restore, baseline] = shortcuts;
    const check = expected => {
      assert.equal(bar.querySelector('#equipment-damage-summary'), summary);
      assert.deepEqual(shortcuts.map(button => button.disabled), expected);
      for (const button of shortcuts) {
        assert.equal(document.getElementById(button.id), button);
        assert.equal(document.querySelectorAll('#' + button.id).length, 1);
        assert.ok(button.title);
      }
    };
    const activate = (button, focusAfter, evaluations = 1) => {
      page.runtime.resetCounts();
      button.focus();
      button.click();
      assert.equal(document.activeElement, focusAfter);
      assert.equal(page.runtime.counts.evaluateLoadout ?? 0, evaluations);
    };
    check([true, true, true, false]);
    const original = page.readState();
    assert.equal(summary.querySelector('strong').textContent, '—');
    activate(baseline, baseline, 2);
    const saved = localStorage.getItem('dab-baseline-v1');
    assert.deepEqual(JSON.parse(saved), original);
    const initial = summary.innerHTML;
    activate(baseline, baseline, 0);
    assert.equal(localStorage.getItem('dab-baseline-v1'), saved);
    assert.equal(summary.innerHTML, initial);
    check([true, true, true, false]);
    await enter(page, 'Boss防禦', '60');
    const changed = summary.innerHTML;
    assert.notEqual(changed, initial);
    check([false, true, false, false]);
    activate(undo, redo);
    assert.equal(summary.innerHTML, initial);
    check([true, false, true, false]);
    activate(redo, undo);
    assert.equal(summary.innerHTML, changed);
    activate(restore, baseline);
    assert.equal(summary.innerHTML, initial);
    check([false, true, true, false]);
    document.querySelector('#undo').click();
    assert.equal(summary.innerHTML, changed);
    assert.equal(localStorage.getItem('dab-baseline-v1'), saved);
    check([false, false, false, false]);
    activate(baseline, baseline, 2);
    assert.equal(JSON.parse(localStorage.getItem('dab-baseline-v1')).values['Stage.BossDEF'], '60');
    check([false, false, true, false]);
  } finally { page.close(); }
});

test('custom Boss defense including retired presets survives direct entry and new JSON restore', async () => {
  const page = await uiPage();
  try {
    for (const raw of ['83.94', '96.01', '83.95', '96.02']) {
      enter(page, 'Boss防禦', raw);
      const state = { ...stateA, values: { ...stateA.values, 'Stage.BossDEF': raw } };
      await assertStageSync(page, state);
      const json = await page.exportJson();
      enter(page, 'Boss防禦', '50');
      await page.importJson(JSON.stringify(json), Date.parse('2026-12-19T00:00:00Z'));
      await assertStageSync(page, state);
    }
    for (const invalid of ['96.021', '83..95', '100.01']) {
      const input = enter(page, 'Boss防禦', invalid);
      assert.equal(input.value, '96.02');
      assert.equal(page.readState().values['Stage.BossDEF'], '96.02');
    }
  } finally { page.close(); }
});

test('invalid stage values keep the last committed value and clear the error on recovery', async () => {
  const page = await uiPage();
  try {
    const { document, Event } = page.dom.window;
    for (const [fieldId, label] of stageFields) {
      const input = document.querySelector(`#battle-settings input[aria-label="${label}"]`);
      const error = input.closest('.picker').nextElementSibling;
      const previous = page.readState().values[fieldId];
      input.focus();
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.blur();
      assert.equal(error.getAttribute('role'), 'alert');
      assert.equal(error.hidden, false);
      assert.equal(error.textContent, fieldId === 'Stage.BossDEF'
        ? '請輸入 0 至 100 的數值，最多兩位小數。'
        : '請輸入純數字（非負整數），或從選項中選擇。');
      assert.equal(page.readState().values[fieldId], previous);
      await enter(page, label, '25');
      assert.equal(error.hidden, true);
      assert.equal(page.readState().values[fieldId], '25');
    }
  } finally { page.close(); }
});

test('DN shows separate passive and converted critical damage, with baseline and restored selections', async () => {
  const state = { ...structuredClone(stateA), Job: 'DN' };
  const data = { ...gameData, classDamagePassives: publishedPassives };
  const page = await uiPage(state, stateA, { data });
  let reloaded;
  const skill = 'DN.FieldPowerConverted';
  const checkbox = target => target.dom.window.document.querySelector('input[data-class-skill-version="' + skill + '"]');
  const critCard = () => page.dom.window.document.querySelector('[data-disclosure-key="stat:critDamagePct"]');
  const damage = () => page.dom.window.document.querySelector('#equipment-damage-summary').textContent;
  try {
    assert.equal(checkbox(page).checked, false);
    assert.equal(checkbox(page).parentElement.textContent, '原野力量是否轉換');
    openStatCards(page, 'stat:critDamagePct');
    assert.match(critCard().textContent, /DN 全新升級!\+60%/);
    assert.doesNotMatch(critCard().textContent, /\[轉換\]原野力量/);
    const off = damage();
    await workloadActions.baseline(page);
    checkbox(page).click();
    assert.notEqual(damage(), off);
    assert.match(critCard().textContent, /DN \[轉換\]原野力量11\.5%/);
    assert.match(critCard().textContent, /DN 全新升級!\+60%/);
    assert.equal(critCard().textContent.match(/DN \[轉換\]原野力量/g).length, 1);
    await workloadActions.undo(page); assert.equal(checkbox(page).checked, false);
    await workloadActions.redo(page); assert.equal(checkbox(page).checked, true);
    await workloadActions.restore(page); assert.equal(checkbox(page).checked, false);
    await workloadActions.undo(page); assert.equal(checkbox(page).checked, true);
    selectPicker(page, '職業', 'KE'); assert.equal(checkbox(page), null);
    selectPicker(page, '職業', 'DN'); assert.equal(checkbox(page).checked, true);
    const saved = await page.exportJson();
    assert.equal(saved.classSkillVersions[skill], true);
    checkbox(page).click();
    await page.importJson(JSON.stringify(saved)); assert.equal(checkbox(page).checked, true);
    reloaded = await uiPage(page.readState(), stateA, { data }); assert.equal(checkbox(reloaded).checked, true);
    delete saved.classSkillVersions;
    await page.importJson(JSON.stringify(saved)); assert.equal(checkbox(page).checked, false);
  } finally { page.close(); reloaded?.close(); }
});

test('Calculator preferences seed explicit class selection only, isolated from team and restored loadouts', async () => {
  const prefKey='damage-calculator.class-skill-version-preferences.v1';
  const teamKey='buff-team-simulator.state.v1';
  const fp='FP.FatalShotConverted',dn='DN.FieldPowerConverted';
  const seed=JSON.stringify({version:1,classSkillVersionPreferences:{[fp]:true,[dn]:true}});
  const page=await uiPage({...structuredClone(stateA),Job:'FP'},stateA,{storage:{[teamKey]:seed}});
  let reloaded, replay;
  const get=(target,id)=>target.dom.window.document.querySelector('[data-class-skill-version="'+id+'"]');
  const storage=target=>target.dom.window.localStorage;
  try{
    assert.equal(get(page,fp).checked,false);
    assert.equal(storage(page).getItem(prefKey),null);
    get(page,fp).click();
    assert.deepEqual(JSON.parse(storage(page).getItem(prefKey)),{[fp]:true});
    selectPicker(page,'職業','DN');
    assert.equal(get(page,dn).checked,false);
    selectPicker(page,'職業','ES');
    assert.equal(page.dom.window.document.querySelectorAll('[data-class-skill-version]').length,0);
    selectPicker(page,'職業','FP');
    assert.equal(get(page,fp).checked,true);
    assert.equal(storage(page).getItem(teamKey),seed);
    const freshState={...page.readState(),Job:'DN'};
    delete freshState.classSkillVersions;
    reloaded=await uiPage(freshState,stateA,{storage:{[prefKey]:storage(page).getItem(prefKey)}});
    selectPicker(reloaded,'職業','FP');
    assert.equal(get(reloaded,fp).checked,true);
    get(reloaded,fp).click();
    assert.deepEqual(JSON.parse(storage(reloaded).getItem(prefKey)),{[fp]:false});
    await workloadActions.undo(reloaded);
    assert.equal(get(reloaded,fp).checked,true);
    assert.deepEqual(JSON.parse(storage(reloaded).getItem(prefKey)),{[fp]:false});
    replay=await uiPage({...freshState,Job:'FP',classSkillVersions:{[fp]:false}},stateA,
      {storage:{[prefKey]:JSON.stringify({[fp]:true})}});
    assert.equal(get(replay,fp).checked,false);
    const legacy = await replay.exportJson();
    delete legacy.classSkillVersions;
    await replay.importJson(JSON.stringify(legacy));
    assert.equal(get(replay,fp).checked,false);
  }finally{page.close();reloaded?.close();replay?.close();}
});
