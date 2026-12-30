import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRuntime, createPage, gameData, sample, legacyEvaluation, normalize,
  evaluationSnapshot, digest, historicalResultHtml, historicalEvaluationData } from './loadout-evaluation-harness.mjs';
import { scenarios, comparisons, engineInput } from './loadout-evaluation-scenarios.mjs';

const fixture = JSON.parse(await readFile(new URL('./fixtures/loadout-evaluation.json', import.meta.url), 'utf8'));
const historicalData = historicalEvaluationData();
const runtime = await createRuntime();
const projection = await runtime.load('frontend/projection.ts');
const { createBaselineEvaluationCache } = await runtime.load('frontend/baseline-evaluation.ts');
const stateFor = id => structuredClone(scenarios.find(s => s.id === id).state);
const aggregations = () => runtime.counts.aggregateCharacterAttributes ?? 0;
const evaluations = () => runtime.counts.evaluateLoadout ?? 0;

test('Beneficiary reads share one projection per data URL and draft without sharing mutable outputs', async () => {
  const bridge = await createRuntime({ globals: { fetch: async () => ({ ok: true, json: async () => gameData }) } });
  const { readBeneficiaryDefense, readBeneficiaryDamage } = await bridge.load('frontend/beneficiary-defense.ts');
  const draft = { ...sample, lowerwearAlternativeEnabled: false };
  const raw = JSON.stringify(draft);
  const defense = await readBeneficiaryDefense('one', raw);
  const damage = await readBeneficiaryDamage('one', raw);
  const expected = { rates: [...defense.rates], base: { ...damage } };
  defense.rates[0] = -1;
  damage.critDamagePct = -1;
  assert.deepEqual([...(await readBeneficiaryDefense('one', raw)).rates], expected.rates);
  assert.deepEqual({ ...await readBeneficiaryDamage('one', raw) }, expected.base);
  assert.equal(bridge.counts.evaluateLoadout, 1);
  await Promise.all([readBeneficiaryDamage('two', raw), readBeneficiaryDefense('two', raw)]);
  assert.equal(bridge.counts.evaluateLoadout, 2);
  const partial = structuredClone(draft);
  delete partial.values['Weapon.ENHC'];
  const incomplete = JSON.stringify(partial);
  await readBeneficiaryDefense('two', incomplete);
  assert.equal(bridge.counts.evaluateLoadout, 3);
  await assert.rejects(readBeneficiaryDamage('two', incomplete));
  assert.equal(bridge.counts.evaluateLoadout, 3, 'partial drafts reuse the same failure');
  const invalid = JSON.stringify({ ...draft, values: { ...draft.values, 'Weapon.Transform.1.Value': 9999 } });
  await readBeneficiaryDefense('two', invalid);
  await assert.rejects(readBeneficiaryDamage('two', invalid), /無效或已變更的選項/);
  assert.equal(bridge.counts.createCatalogIndex, 2, 'one validation index per data load');
  await assert.rejects(readBeneficiaryDamage('two', '{'), /格式無效/);
});

test('Startup and baseline normalize only illegal weapon rolls before creating history snapshots', async () => {
  const state = structuredClone(sample), baseline = structuredClone(sample);
  state.values['Weapon.Transform.1.Stat'] = '流血%';
  state.values['Weapon.Transform.1.Value'] = .055;
  baseline.values['Weapon.Transform.1.Stat'] = '流血%';
  baseline.values['Weapon.Transform.1.Value'] = .08;
  baseline.values['Weapon.Transform.2.Stat'] = '攻擊力等級';
  baseline.values['Weapon.Transform.2.Value'] = 6.5;
  const journals = [];
  const page = await createPage(state, baseline, { beforeStart({ Storage }) {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'damage-calculator.profile-switch.v1') journals.push(JSON.parse(value));
      return set.call(this, key, value);
    };
  } });
  try {
    const read = key => JSON.parse(page.dom.window.localStorage.getItem(key));
    const current = read('dab-loadout-v1'), base = read('dab-baseline-v1');
    assert.equal(journals.length, 1, 'no intermediate repairs are published to other tabs');
    assert.deepEqual(journals[0].after.slice(0, 2).map(raw => JSON.parse(raw)), [current, base]);
    assert.equal(current.values['Weapon.Transform.1.Stat'],'流血%');
    assert.equal(current.values['Weapon.Transform.1.Value'],undefined);
    assert.equal(base.values['Weapon.Transform.1.Value'],.08);
    assert.equal(base.values['Weapon.Transform.2.Stat'],'攻擊力等級');
    assert.equal(base.values['Weapon.Transform.2.Value'],undefined);
    assert.equal(current.values['Weapon.Transform.3.Value'],sample.values['Weapon.Transform.3.Value']);
    assert.match(page.dom.window.document.querySelector('#transfer-status').textContent,/第 1 條.*5.5%.*比較基準.*第 2 條.*6.5 級/);
    assert.ok(page.dom.window.document.querySelector('#undo').disabled);
  } finally { page.close(); }
});

test('public calculation API retains its complete output and original invalid-input errors', async () => {
  const { calculateLoadout } = await runtime.load('calculation/loadout-engine.ts');
  const input = engineInput(historicalData, projection.projectAttributes(historicalData, stateFor('minimal-complete')).calculationSources);
  for (const [id, changes] of [['valid', {}], ['undefined-weapon', { weaponEnhancementLevel: undefined }],
    ['nan-weapon', { weaponEnhancementLevel: NaN }], ['negative-weapon', { weaponEnhancementLevel: -1 }],
    ['late-failure', { transcendenceSkillDamageSharePct: 101 }]]) {
    let actual;
    try { actual = { value: calculateLoadout({ ...input, ...changes }) }; } catch (error) { actual = { error }; }
    assert.deepEqual(normalize(actual), fixture.engine[id], id);
  }
});

const expectedWork = {
  'public-complete': [1, 1], 'minimal-complete': [1, 1], 'no-class': [0, 0], 'invalid-class': [0, 0],
  'no-weapon-rates-fallback': [1, 1], 'no-bottom-attributes-fallback': [0, 0],
  'no-shoes-attributes-fallback': [0, 0], 'invalid-weapon': [0, 0],
  'invalid-boss-rates-fallback': [1, 1], 'invalid-rate-attributes-fallback': [1, 0],
  'late-damage-failure-rates-fallback': [1, 1], 'special-weapon-average': [1, 1],
  'passives-effects-decimals': [1, 1], 'empty-stage-boundaries': [1, 1],
};
for (const { id, state } of scenarios) {
  test(`evaluation: ${id} keeps exact pre-refactor values, ordered sources and errors`, () => {
    runtime.resetCounts();
    const value = projection.evaluateLoadout(historicalData, state);
    const { attributeProjectionHash, combatProjectionHash, ...expected } = fixture.evaluations[id];
    assert.deepEqual(evaluationSnapshot(value), expected);
    assert.equal(runtime.counts.resolveLoadoutSources, 1);
    assert.deepEqual([aggregations(), runtime.counts.calculateLoadoutCombatRates ?? 0], expectedWork[id]);
    assert.ok(aggregations() <= (fixture.workload[id].aggregateCharacterAttributes ?? 0));
    assert.ok(runtime.counts.resolveLoadoutSources <= fixture.workload[id].projectAttributes);
    // Public throwing/attribute/rate APIs remain equivalent too.
    assert.deepEqual(evaluationSnapshot(legacyEvaluation(projection, historicalData, state)), expected);
    const capture = fn => { try { return { value: fn(historicalData, state) }; } catch (error) { return { error }; } };
    assert.equal(digest(normalize(capture(projection.projectAttributes))), attributeProjectionHash);
    assert.equal(digest(normalize(capture(projection.projectCombatRates))), combatProjectionHash);
  });
}

for (const [id, current, baseline] of comparisons) {
  test(`actual main UI: ${id} keeps all result HTML and comparison formatting`, async () => {
    const page = await createPage(stateFor(current), stateFor(baseline), { data: historicalData });
    try {
      assert.equal(digest(historicalResultHtml(page.dom.window.document)), fixture.pages[id]);
      if (id === 'different') {
        const stored = JSON.parse(page.dom.window.localStorage.getItem('dab-loadout-v1'));
        assert.equal(stored.values['Weapon.Transform.4.Stat'], '雙攻% × 強化');
        assert.equal(stored.values['Weapon.Transform.4.Value'], undefined);
        assert.match(page.dom.window.document.querySelector('#transfer-status').textContent, /第 4 條.*1.33333333%.*已清空/);
      }
      const expected = (id === 'different' ? 0 : expectedWork[current][0]) + expectedWork[baseline][0];
      assert.equal(page.runtime.counts.aggregateCharacterAttributes ?? 0, expected);
      assert.ok(expected < fixture.workload['page:' + id].aggregateCharacterAttributes);
    } finally { page.close(); }
  });
}

test('baseline reuses a clone with the same complete input and different object key order', () => {
  const cache = createBaselineEvaluationCache(), state = structuredClone(sample), revision = Symbol();
  const first = cache.get(gameData, state, revision);
  runtime.resetCounts();
  state.values = Object.fromEntries(Object.entries(state.values).reverse());
  assert.equal(cache.get(gameData, structuredClone(state), revision), first);
  assert.equal(evaluations(), 0);
  assert.equal(aggregations(), 0);
});

test('sealed baselines share history and evaluation snapshots without freezing the editable draft', async () => {
  const { sealBaseline, LoadoutHistory } = await runtime.load('frontend/history.ts');
  const state = structuredClone(sample), cache = createBaselineEvaluationCache(), revision = Symbol();
  state.Job = 'DN';
  state.classSkillVersions = { 'DN.FieldPowerConverted': true };
  const baseline = sealBaseline(structuredClone(state));
  const history = new LoadoutHistory(state);
  assert.equal(history.matches(baseline), true);
  assert.throws(() => { baseline.values['Stage.BossDEF'] = 0; }, TypeError);
  assert.throws(() => { baseline.classSkillVersions['DN.FieldPowerConverted'] = false; }, TypeError);
  const first = cache.get(gameData, baseline, revision);
  state.classSkillVersions['DN.FieldPowerConverted'] = false;
  history.record(state);
  assert.equal(history.matches(baseline), false);
  assert.equal(cache.get(gameData, baseline, revision), first);
  assert.notEqual(cache.get(gameData, baseline, revision, .1), first);
  // The history module decodes the restored state in its VM context.
  assert.deepEqual(structuredClone(history.undo()), baseline);
  assert.equal(history.matches(baseline), true);
});

test('baseline invalidates for every state field and in-place values changes', () => {
  const cache = createBaselineEvaluationCache(), revision = Symbol();
  const modifications = [
    state => { state.Job = 'KE'; }, state => { state.values['Stage.BossDEF'] = 60; },
    state => { state.lowerwearAlternativeEnabled = !state.lowerwearAlternativeEnabled; },
    state => { state.masterBeastSpiritStoneColor = '綠'; },
    state => { state.petSkillAttackEnabled = !state.petSkillAttackEnabled; },
    state => { state.transcendenceSkillDamageSharePct = 25; }, state => { state.schemaVersion = 2; },
    state => { state.classSkillVersions = { 'DN.FieldPowerConverted': true }; },
    state => { state.values['new-field'] = undefined; },
  ];
  for (const modify of modifications) {
    const state = structuredClone(sample);
    cache.get(gameData, state, revision);
    modify(state);
    runtime.resetCounts();
    const actual = cache.get(gameData, state, revision);
    assert.equal(evaluations(), 1);
    assert.deepEqual(normalize(actual), normalize(projection.evaluateLoadout(gameData, state, false)));
  }
});

test('data identity and explicit data/parameter revision invalidate baseline', () => {
  const cache = createBaselineEvaluationCache(), data = structuredClone(gameData);
  const old = cache.get(data, sample, 1);
  data.parameters.characterBase.attackLevel = (data.parameters.characterBase.attackLevel ?? 0) + 1;
  runtime.resetCounts();
  const revised = cache.get(data, sample, 2);
  assert.equal(evaluations(), 1);
  assert.notEqual(revised.damage.result.finalDamage.finalDamage, old.damage.result.finalDamage.finalDamage);
  assert.deepEqual(normalize(revised), normalize(projection.evaluateLoadout(data, sample, false)));
  runtime.resetCounts();
  cache.get(structuredClone(data), sample, 2);
  assert.equal(evaluations(), 1);
});

test('clear, restore/import/history changes and last-entry eviction force evaluation', () => {
  const cache = createBaselineEvaluationCache(), revision = Symbol(), a = structuredClone(sample);
  const b = stateFor('special-weapon-average');
  cache.get(gameData, a, revision);
  for (const state of [b, a]) {
    runtime.resetCounts(); cache.get(gameData, state, revision); assert.equal(evaluations(), 1);
  }
  assert.equal(cache.get(gameData, null, revision), null);
  runtime.resetCounts(); cache.get(gameData, a, revision); assert.equal(evaluations(), 1);
  cache.clear(); runtime.resetCounts(); cache.get(gameData, a, revision); assert.equal(evaluations(), 1);
});

test('invalid baselines are cached and corrected contents recover without stale results', () => {
  const cache = createBaselineEvaluationCache(), state = stateFor('invalid-class'), revision = Symbol();
  assert.equal(cache.get(gameData, state, revision).attributes, null);
  runtime.resetCounts(); assert.equal(cache.get(gameData, state, revision).attributes, null);
  assert.equal(evaluations(), 0);
  state.Job = 'KE';
  assert.ok(cache.get(gameData, state, revision).damage);
  assert.equal(aggregations(), 1);
});

test('cached sources are detached and frozen; current evaluations remain independent', () => {
  const cache = createBaselineEvaluationCache(), data = structuredClone(gameData), revision = Symbol();
  const cached = cache.get(data, sample, revision), saved = digest(normalize(cached));
  assert.throws(() => { cached.attributes.stats.magicalAttack.finalTotal = -1; }, TypeError);
  assert.throws(() => cached.attributes.stats.magicalAttack.sharedSources.reverse(), TypeError);
  const current = projection.evaluateLoadout(data, sample);
  current.attributes.stats.magicalAttack.finalTotal = -1;
  data.parameters.characterBase.magicalAttack += 10;
  assert.equal(digest(normalize(cache.get(data, sample, revision))), saved);
  assert.notEqual(digest(normalize(cache.get(data, sample, Symbol()))), saved);
});

test('cache key distinguishes non-finite numbers, null, undefined and negative zero', () => {
  const cache = createBaselineEvaluationCache(), state = structuredClone(sample), revision = Symbol();
  for (const value of [NaN, null, undefined, 0, -0, Infinity, -Infinity]) {
    state.values['Stage.BossDEF'] = value;
    runtime.resetCounts(); cache.get(gameData, state, revision); assert.equal(evaluations(), 1);
  }
});

function enter(page, label, value) {
  const { document, Event, KeyboardEvent } = page.dom.window;
  const input = document.querySelector(`input[aria-label="${label}"]`);
  input.value = value; input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

test('actual main events: current changes reuse baseline; replacement/restore/undo/redo update comparisons', async () => {
  const page = await createPage(sample, sample), { document } = page.dom.window;
  try {
    const original = document.querySelector('#equipment-damage-summary').innerHTML;
    const formula = document.querySelector('#calculation-details details');
    assert.ok(formula); formula.open = true;
    page.runtime.resetCounts(); enter(page, 'Boss防禦', '60');
    assert.equal(fixture.workload['page:unchanged-baseline-update'].aggregateCharacterAttributes, 8);
    assert.equal(page.runtime.counts.evaluateLoadout, 1);
    assert.equal(page.runtime.counts.aggregateCharacterAttributes, 1);
    assert.notEqual(document.querySelector('#equipment-damage-summary').innerHTML, original);
    assert.equal(document.querySelector('#calculation-details details').open, true);
    const modified = document.querySelector('#equipment-damage-summary').innerHTML;
    document.querySelector('#undo').click();
    assert.equal(document.querySelector('#equipment-damage-summary').innerHTML, original);
    document.querySelector('#redo').click();
    assert.equal(document.querySelector('#equipment-damage-summary').innerHTML, modified);
    page.runtime.resetCounts(); document.querySelector('#baseline').click();
    assert.equal(page.runtime.counts.evaluateLoadout, 2); // New baseline once, current once.
    assert.equal(page.runtime.counts.aggregateCharacterAttributes, 2);
    assert.equal(JSON.parse(page.dom.window.localStorage.getItem('dab-baseline-v1')).values['Stage.BossDEF'], '60');
    assert.match(document.querySelector('#equipment-damage-summary').textContent, /0.00%/);
    enter(page, 'Boss防禦', '30');
    document.querySelector('#restore-baseline').click();
    assert.equal(document.querySelector('input[aria-label="Boss防禦"]').value, '60');
    assert.match(document.querySelector('#equipment-damage-summary').textContent, /0.00%/);
    page.runtime.resetCounts(); enter(page, '職業', 'KE');
    assert.equal(page.runtime.counts.evaluateLoadout, 1);
    assert.equal(JSON.parse(page.dom.window.localStorage.getItem('dab-loadout-v1')).Job, 'KE');
    const weapon = document.querySelector('input[aria-label="武器強化"]');
    weapon.value = 'Lv.12'; weapon.dispatchEvent(new page.dom.window.Event('input', { bubbles: true }));
    const option = [...document.getElementById(weapon.getAttribute('aria-controls')).querySelectorAll('[role="option"]')]
      .find(item => item.textContent.includes('Lv.12'));
    assert.ok(option); option.click();
    assert.equal(JSON.parse(page.dom.window.localStorage.getItem('dab-loadout-v1')).values['Weapon.ENHC'], 'Lv.12');
    const share = document.querySelector('#transcendence-skill-share-number');
    share.value = '50'; share.dispatchEvent(new page.dom.window.Event('input', { bubbles: true }));
    assert.equal(JSON.parse(page.dom.window.localStorage.getItem('dab-loadout-v1')).transcendenceSkillDamageSharePct, 50);
    assert.equal(document.querySelector('#calculation-details details').open, true);
  } finally { page.close(); }
});

test('actual import keeps baseline and save/export contracts; cleared storage has no baseline on reload', async () => {
  const page = await createPage(sample, sample);
  try {
    const { serializeLoadout, parseLoadoutJson } = await page.runtime.load('frontend/loadout-transfer.ts');
    const { createCatalogIndex } = await page.runtime.load('frontend/catalog-index.ts');
    const { normalizeOptionalEffectValues } = await page.runtime.load('frontend/state.ts');
    const state = stateFor('special-weapon-average');
    state.values['Weapon.Transform.4.Value'] = 0.013;
    const json = serializeLoadout(state, gameData).json;
    const imported = parseLoadoutJson(json, state, gameData).state;
    const { upgradeCatalogState } = await runtime.load('frontend/legacy-catalog.ts');
    const expectedValues = structuredClone(upgradeCatalogState(state).values);
    normalizeOptionalEffectValues(expectedValues, createCatalogIndex(gameData));
    assert.deepEqual(normalize(imported.values), normalize(expectedValues));
    assert.equal(imported.Job, state.Job);
    assert.equal(imported.lowerwearAlternativeEnabled, state.lowerwearAlternativeEnabled);
    // Legacy samples omit optional settings; the existing importer fills their defaults.
    assert.deepEqual(normalize(parseLoadoutJson(serializeLoadout(imported, gameData).json, imported, gameData).state), normalize(imported));
    const baselineBefore = page.dom.window.localStorage.getItem('dab-baseline-v1');
    const input = page.dom.window.document.querySelector('#profile-backup-file');
    Object.defineProperty(input, 'files', { configurable: true, value: [{ text: async () => json }] });
    page.runtime.resetCounts(); input.dispatchEvent(new page.dom.window.Event('change'));
    await new Promise(resolve => setTimeout(resolve, 0));
    [...page.dom.window.document.querySelectorAll('dialog button')].find(b => b.textContent === '套用至當前配裝').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.match(page.dom.window.document.querySelector('#profile-message').textContent, /已匯入/);
    assert.equal(page.runtime.counts.evaluateLoadout, 1);
    assert.equal(page.runtime.counts.aggregateCharacterAttributes, 1);
    assert.equal(page.dom.window.localStorage.getItem('dab-baseline-v1'), baselineBefore);
  } finally { page.close(); }
  const cleared = await createPage(sample, null);
  try { assert.match(cleared.dom.window.document.querySelector('#comparison-label').textContent, /可儲存目前配置/); }
  finally { cleared.close(); }
});

for (const attackType of ['physical', 'magical', undefined]) {
  test(`comparison view: ${attackType ?? 'unspecified'} preserves filtering, precision, signs and escaping`, async () => {
    const { renderCalculationComparisonHtml } = await runtime.load('frontend/calculation-comparison-view.ts');
    const row = (key, label, expected, actual) => ({ key, label, expected, actual, delta: actual - expected, matches: actual === expected });
    const rows = [row('physicalAttack', '物攻', 1000, 1200), row('magicalAttack', '魔攻', 2000, 1900),
      row('weaponPhysicalBase', '物理基值', 100, 100), row('weaponMagicalBase', '魔法基值', 200, 200),
      row('critRate', '<測試&"\'>', 0.5, 0.625), row('extremizationRate', '極大化', 0.8, 0.75),
      { ...row('polarizationPct', '兩極化', 60, 59.9999999999999), matches: true },
      row('finalDamage', '傷害', 1234, 1234.123456)];
    const html = renderCalculationComparisonHtml(rows, attackType, new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 3 }));
    assert.equal(html.includes('物攻'), attackType === 'physical');
    assert.equal(html.includes('物理基值'), attackType === 'physical');
    assert.equal(html.includes('魔攻'), attackType !== 'physical');
    assert.equal(html.includes('魔法基值'), attackType !== 'physical');
    assert.ok(html.includes('&lt;測試&amp;&quot;&#39;&gt;'));
    assert.ok(html.includes('<td>50%</td><td>62.5%</td><td class="positive">+12.5%</td>'));
    assert.ok(html.includes('<td class="negative">-5%</td>'));
    assert.ok(html.includes('<th scope="row">兩極化</th><td>60</td><td>60</td><td class="">0</td>'));
    assert.ok(html.includes('<td>1,234</td><td>1,234.123</td><td class="positive">+0.123</td>'));
    assert.ok(html.includes('data-disclosure-key="comparison-all-values"'));
  });
}

test('comparison empty states retain missing-baseline and invalid-current messages', async () => {
  for (const [state, message] of [[sample, '先點選「設為比較基準」保存目前配置，表格就會比較基準與目前配裝。'],
    [stateFor('no-class'), '目前配裝的輸入尚未完成或無法計算，修正後即可與比較基準對照。']]) {
    const page = await createPage(state);
    try { assert.equal(page.dom.window.document.querySelector('#calculation-comparison').innerHTML, `<p>${message}</p>`); }
    finally { page.close(); }
  }
});

test('damage summary view retains zero/missing baselines, signed changes and precision', async () => {
  const view = await runtime.load('frontend/damage-summary-view.ts');
  const number = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 3 });
  const percent = new Intl.NumberFormat('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  for (const [current, baseline, text, style] of [[100, 100, '0.00%', ''], [110, 100, '10.00%', 'gain-positive'],
    [90, 100, '-10.00%', 'gain-negative'], [100, 0, '—', ''], [undefined, 100, '—', ''], [100, undefined, '—', '']]) {
    const html = view.renderEquipmentDamageSummary(current, baseline, number, percent);
    assert.ok(html.includes(`<strong class="${style}">${text}</strong>`));
  }
  assert.equal(view.renderFinalDamageNumber(1234.123456, number), '<span class="damage-integer">1,234</span><span class="damage-decimal">.123</span>');
  assert.ok(view.renderDamageRatio(100, 0, number).includes('無法計算'));
  assert.ok(view.renderDamageRatio(110, 100, number).includes('+10%'));
  assert.ok(view.renderDamageRatio(90, 100, number).includes('-10%'));
  for (const value of [99.99999999999999, 100.00000000000001]) {
    assert.ok(view.renderEquipmentDamageSummary(value, 100, number, percent).includes('<strong class="">0.00%</strong>'));
    assert.ok(view.renderDamageRatio(value, 100, number).includes('<strong class="">0%</strong>'));
  }
});

test('source labels use current readonly selections and source rows escape and preserve merged order', async () => {
  const { sourceLabel, renderSourceRows } = await runtime.load('frontend/source-labels.ts');
  const state = structuredClone(sample), label = id => sourceLabel(id, gameData, state);
  assert.equal(label('character-base'), '角色基礎係數');
  assert.equal(label('class-passive:MN:multiplicative-crit-damage:2'), 'MN 硝基馬達');
  assert.equal(label('class-passive:CU:multiplicative-crit-damage:1'), '解放意志');
  assert.equal(label('<未知&來源>'), '來源名稱待確認（<未知&來源>）');
  state.bossHealthCondition = { enabled: true, lowerwear: 'lowerwearB', comparison: 'above' };
  assert.equal(label('combat-rate:lowerwear-enhancement'), '強/排褲強化爆擊效果');
  state.bossHealthCondition.enabled = false;
  assert.equal(label('combat-rate:lowerwear-enhancement'), '下衣強化爆擊效果');
  state.values['MasterBeast.Head.CustomAttribute'] = '測試<屬性>';
  assert.equal(label('master-beast:head-manual'), '聖獸頭飾精靈石：測試<屬性>');
  const chip = gameData.chipSlots.slots[0];
  state.values[chip.attributeField] = 'chip-bossDamagePct'; state.values[chip.tuningField] = 'Lv.1';
  assert.ok(label('chip:' + chip.id).includes('Boss傷害%（調校 Lv.1）'));
  const circuit = gameData.circuits.inputs[0];
  state.values[circuit.attributeField] = 'Boss傷害%'; state.values[circuit.valueField] = 0.12;
  assert.ok(label('circuit-board:' + circuit.slot).includes('電路板'));
  const { circuitBoardRowsField } = await runtime.load('frontend/circuit-board-rows.ts');
  state.values[circuitBoardRowsField(circuit.attributeField)] = JSON.stringify([{ attribute: 'Boss傷害%', percentageValue: 0.12 }]);
  assert.ok(label('circuit-board:' + circuit.slot + ':1').includes('Boss傷害% 12%'));
  const rows = renderSourceRows([{sourceId:'a',valuePct:1},{sourceId:'b',valuePct:2},{sourceId:'a',valuePct:3}], true, id => id === 'a' ? '<A&>' : 'B');
  assert.equal(rows, '<p class="stat-source-row"><span>&lt;A&amp;&gt;</span><strong>4%</strong></p><p class="stat-source-row"><span>B</span><strong>2%</strong></p>');
});

test('magic stone source labels identify combined ice equipment and guild skills', async () => {
  const { sourceLabel, renderSourceRows } = await runtime.load('frontend/source-labels.ts');
  const state = structuredClone(sample);
  const data = structuredClone(gameData);
  const stones = data.catalogs[data.mapping.magicStoneSelections.catalogFile].items.filter(item => item.active && item.targetApplications);
  stones[0].targetApplications.armor.sourceName = '測試<魔法石>';
  stones[0].targetApplications.weapon.sourceName = '相同魔法石';
  const label = id => sourceLabel(id, data, state);
  for (const part of ['上衣', '下衣', '手套', '鞋子']) {
    const slots = gameData.layout.slots.filter(slot => slot.label === part && slot.stoneFields);
    assert.equal(slots.length, 2);
    const sources = slots.map(slot => {
      const field = slot.stoneFields[0]; state.values[field] = stones[0].id;
      assert.equal(label('simulator:' + field), part + '魔法石(含冰裝)：測試<魔法石>');
      return { sourceId: 'simulator:' + field, valuePct: 3 };
    });
    assert.equal(renderSourceRows(sources, true, label), `<p class="stat-source-row"><span>${part}魔法石(含冰裝)：測試&lt;魔法石&gt;</span><strong>6%</strong></p>`);
  }
  const weapons = gameData.layout.slots.filter(slot => ['weapon', 'iceWeapon'].includes(slot.group));
  assert.equal(weapons.length, 2);
  const sources = weapons.map(slot => {
    const field = slot.stoneFields[0]; state.values[field] = stones[0].id;
    return { sourceId: 'simulator:' + field, valuePct: 6 };
  });
  assert.equal(renderSourceRows(sources, true, label), '<p class="stat-source-row"><span>武器魔法石(含冰武)：相同魔法石</span><strong>12%</strong></p>');
  state.values[weapons[1].stoneFields[0]] = stones[1].id;
  assert.equal((renderSourceRows(sources, true, label).match(/stat-source-row/g) ?? []).length, 2);
  assert.equal(label('hunter-instinct'), '獵人的本能(公會技能)');
});

test('skill share input preserves draft, input/blur/Enter submission, rejection and focus contracts', async () => {
  const page = await createPage(sample, sample);
  try {
    const { document, Event, KeyboardEvent } = page.dom.window;
    const input = document.querySelector('#transcendence-skill-share-number');
    const stored = () => JSON.parse(page.dom.window.localStorage.getItem('dab-loadout-v1')).transcendenceSkillDamageSharePct;
    input.focus(); page.runtime.resetCounts();
    input.value = '72.5'; input.dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(stored(), 72.5); assert.equal(document.activeElement, input);
    assert.equal(page.runtime.counts.renderResults, 1);
    input.value = ''; page.runtime.resetCounts(); input.dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(stored(), 72.5); assert.equal(page.runtime.counts.renderResults ?? 0, 0);
    input.blur(); assert.equal(input.value, '72.5'); assert.equal(input.getAttribute('aria-invalid'), 'false');
    input.focus(); input.value = '101'; input.dispatchEvent(new Event('input', { bubbles: true }));
    assert.equal(input.value, '72.5'); assert.equal(stored(), 72.5);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'invalid' } });
    input.dispatchEvent(paste); assert.equal(paste.defaultPrevented, true);
    input.value = '25'; input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(stored(), 25); assert.equal(document.querySelector('.skill-damage-share-complement').textContent, '75');
    for (const value of ['0', '100', '12.34']) { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); assert.equal(stored(), Number(value)); }
  } finally { page.close(); }
});

test('attribute cards and calculation comparison omit the removed action speed stat', async () => {
  const current = structuredClone(sample);
  current.values['Accessory.FaceTop'] = '被侵蝕的荊棘角';
  const page = await createPage(current, sample);
  try {
    const doc = page.dom.window.document;
    assert.ok(doc.querySelector('#results [data-disclosure-key="stat:adaptabilityPct"]'));
    assert.equal(doc.querySelector('#results [data-disclosure-key="stat:actionSpeedPct"]'), null);
    const comparison = doc.querySelector('#calculation-comparison');
    assert.equal(comparison.querySelector('table'), null);
    const inspection = doc.querySelector('.calculation-inspection-panel');
    inspection.open = true;
    inspection.dispatchEvent(new page.dom.window.Event('toggle'));
    assert.ok(comparison.querySelector('table'));
    assert.doesNotMatch(comparison.textContent, /動作速度|actionSpeedPct/);
  } finally { page.close(); }
});
