import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRuntime, createPage, gameData, sample, legacyEvaluation, normalize,
  evaluationSnapshot, digest, historicalDamageRatio, historicalResultHtml, historicalEvaluationData } from './loadout-evaluation-harness.mjs';
import { scenarios, comparisons, engineInput } from './loadout-evaluation-scenarios.mjs';

const fixture = JSON.parse(await readFile(new URL('./fixtures/loadout-evaluation.json', import.meta.url), 'utf8'));
const historicalData = historicalEvaluationData();
const runtime = await createRuntime();
const projection = await runtime.load('frontend/projection.ts');
const { createBaselineEvaluationCache } = await runtime.load('frontend/baseline-evaluation.ts');
const stateFor = id => structuredClone(scenarios.find(s => s.id === id).state);
const aggregations = () => runtime.counts.aggregateCharacterAttributes ?? 0;
const evaluations = () => runtime.counts.evaluateLoadout ?? 0;

test('the sample and game data requests start together before either response is parsed', async () => {
  const events = [];
  const page = await createPage(sample, null, {
    url: 'https://loadout.test/?sample=public-example-2026-09-28',
    globals: { fetch: async url => {
      const path = new URL(url, 'https://loadout.test/').pathname;
      events.push(path);
      return { ok: true, json: async () => {
        events.push('parse');
        return structuredClone(path === '/data/game-data.json' ? gameData : sample);
      } };
    } },
  });
  try {
    assert.deepEqual(events, ['/data/game-data.json', '/data/examples/public-example-2026-09-28.json', 'parse', 'parse']);
    assert.ok(page.dom.window.document.querySelector('.sample-banner'));
  } finally { page.close(); }
});

test('Beneficiary reads share one projection per data URL and draft without sharing mutable outputs', async () => {
  const draft = { ...sample, lowerwearAlternativeEnabled: false };
  const raw = JSON.stringify(draft);
  let parses = 0;
  const bridge = await createRuntime({ globals: {
    fetch: async () => ({ ok: true, json: async () => gameData }),
    JSON: { stringify: JSON.stringify, parse: value => {
      if (value === raw) parses++;
      return JSON.parse(value);
    } },
  } });
  const { readBeneficiaryDefense, readBeneficiaryDamage } = await bridge.load('frontend/beneficiary-defense.ts');
  const { catalogIdentity } = await bridge.load('frontend/catalog-identity.ts');
  const defense = await readBeneficiaryDefense('one', raw);
  const equipment = catalogIdentity(gameData);
  const damage = await readBeneficiaryDamage('one', raw);
  assert.equal(catalogIdentity(gameData), equipment, 'validation keeps the equipment index used for defense');
  assert.equal(parses, 1);
  const expected = { rates: [...defense.rates], base: { ...damage } };
  defense.rates[0] = -1;
  damage.critDamagePct = -1;
  assert.deepEqual([...(await readBeneficiaryDefense('one', raw)).rates], expected.rates);
  assert.deepEqual({ ...await readBeneficiaryDamage('one', raw) }, expected.base);
  assert.equal(bridge.counts.evaluateLoadout, 1);
  await Promise.all([readBeneficiaryDamage('two', raw), readBeneficiaryDefense('two', raw)]);
  assert.equal(bridge.counts.evaluateLoadout, 2);
  assert.equal(parses, 2, 'concurrent damage and defense reads parse the new draft once');
  const partial = structuredClone(draft);
  delete partial.values['Weapon.ENHC'];
  const incomplete = JSON.stringify(partial);
  await readBeneficiaryDefense('two', incomplete);
  assert.equal(bridge.counts.evaluateLoadout, 3);
  await assert.rejects(readBeneficiaryDamage('two', incomplete));
  assert.equal(bridge.counts.evaluateLoadout, 3, 'partial drafts reuse the same failure');
  const invalid = JSON.stringify({ ...draft, values: { ...draft.values, 'Weapon.Transform.1.Value': 9999 } });
  const partialDefense = await readBeneficiaryDefense('two', invalid);
  await assert.rejects(readBeneficiaryDamage('two', invalid), /無效或已變更的選項/);
  const validations = bridge.counts.invalidLoadoutFields;
  assert.ok(validations > 0);
  await assert.rejects(readBeneficiaryDamage('two', invalid), /無效或已變更的選項/);
  assert.equal(bridge.counts.invalidLoadoutFields, validations);
  assert.deepEqual(await readBeneficiaryDefense('two', invalid), partialDefense);
  assert.deepEqual({ ...await readBeneficiaryDamage('two', raw) }, expected.base);
  assert.equal(bridge.counts.invalidLoadoutFields, validations + 1);
  const evaluations = bridge.counts.evaluateLoadout;
  const retry = () => assert.rejects(readBeneficiaryDamage('two', invalid), /無效或已變更的選項/);
  await Promise.all([retry(), retry()]);
  assert.equal(bridge.counts.evaluateLoadout, evaluations, '直接引用失效選項時不提前計算破防');
  assert.deepEqual(await readBeneficiaryDefense('two', invalid), partialDefense);
  await retry();
  assert.equal(bridge.counts.invalidLoadoutFields, validations + 2, '同一草稿重試及補讀破防只驗證一次');
  assert.deepEqual({ ...await readBeneficiaryDamage('two', raw) }, expected.base);
  assert.equal(bridge.counts.createCatalogIndex, 2, 'one validation index per data load');
  await assert.rejects(readBeneficiaryDamage('two', '{'), /格式無效/);
});

test('隊伍破防不載入配裝驗證，手動引用失敗可重試且不重算破防', async () => {
  let attempts = 0;
  const bridge = await createRuntime({
    globals: { fetch: async () => ({ ok: true, json: async () => gameData }) },
    transformSource(file, source) {
      if (file === 'frontend/loadout-transfer.ts' && ++attempts === 1) throw Error('offline');
      return source;
    },
  });
  const { readBeneficiaryDefense, readBeneficiaryDamage } = await bridge.load('frontend/beneficiary-bridge.ts');
  const raw = JSON.stringify({ ...sample, lowerwearAlternativeEnabled: false });
  const defense = await readBeneficiaryDefense('draft', raw);
  assert.equal(attempts, 0);
  assert.ok(!bridge.loadedFiles().includes('frontend/loadout-field-transfer.ts'));
  await assert.rejects(readBeneficiaryDamage('draft', raw), /配裝功能載入失敗/);
  assert.deepEqual(await readBeneficiaryDefense('draft', raw), defense);
  const [first, second] = await Promise.all([readBeneficiaryDamage('draft', raw), readBeneficiaryDamage('draft', raw)]);
  assert.ok(first.critDamagePct > 0);
  assert.deepEqual(first, second);
  assert.equal(attempts, 2);
  assert.equal(bridge.counts.invalidLoadoutFields, 1);
  assert.equal(bridge.counts.evaluateLoadout, 1);
});

test('現有配裝只檢查一次選項，仍會驗證缺少父選項的調校等級', async () => {
  const { parseState } = await runtime.load('frontend/state.ts');
  const { createCatalogIndex } = await runtime.load('frontend/catalog-index.ts');
  const { invalidLoadoutFields } = await runtime.load('frontend/loadout-transfer.ts');
  const state = parseState(JSON.stringify(sample));
  const original = JSON.stringify(state);
  const catalog = createCatalogIndex(gameData);
  const { attributeField, tuningField } = gameData.chipSlots.slots.find(slot => state.values[slot.tuningField]);
  let checks = 0;
  const index = { ...catalog, resolveFieldChoices(field, values) {
    if (field === tuningField && values[attributeField]) checks++;
    return catalog.resolveFieldChoices(field, values);
  } };
  assert.deepEqual([...invalidLoadoutFields(state, gameData, index)], []);
  assert.equal(checks, 1);
  assert.equal(JSON.stringify(state), original);
  const blank = { ...state, values: { ...state.values, 'Effect.Title': '' } };
  checks = 0;
  assert.deepEqual([...invalidLoadoutFields(blank, gameData, index)], []);
  assert.equal(checks, 1, '未選稱號不必重查其他欄位');
  assert.equal(blank.values['Effect.Title'], '');
  const roll = catalog.transformationDocument.slots[0].valueField;
  const invalidRoll = { ...state, values: Object.freeze({ ...state.values, [roll]: -1 }) };
  checks = 0;
  assert.deepEqual([...invalidLoadoutFields(invalidRoll, gameData, index)], [roll]);
  assert.equal(checks, 1, '已移除的無效變換數值不必重查晶片調校');
  const broken = { ...blank, values: { ...blank.values, 'Left.Armor.Gloves.Circuit.Rows': '{' } };
  assert.throws(() => invalidLoadoutFields(broken, gameData, index), /電路板列資料無法讀取/);
  const invalid = { ...state, values: { ...state.values, [attributeField]: 'removed-chip' } };
  const bad = invalidLoadoutFields(invalid, gameData, index);
  assert.ok(bad.includes(attributeField) && bad.includes(tuningField));
});

test('移除兩個晶片選項時，僅複查對應調校並保持錯誤順序', async () => {
  const { parseState } = await runtime.load('frontend/state.ts');
  const { createCatalogIndex } = await runtime.load('frontend/catalog-index.ts');
  const { invalidLoadoutFields } = await runtime.load('frontend/loadout-transfer.ts');
  const { codeForFieldId } = await runtime.load('frontend/field-lookup.ts');
  const state = parseState(JSON.stringify(sample));
  const catalog = createCatalogIndex(gameData);
  const [a, b, kept] = gameData.chipSlots.slots.filter(slot => state.values[slot.tuningField]);
  const removed = [a, b].sort((x, y) => codeForFieldId(y.tuningField) - codeForFieldId(x.tuningField));
  const parents = removed.map(slot => slot.attributeField);
  // 調校仍能依舊的晶片 ID 查到，但晶片已不在可選清單中。
  const reads = new Map();
  const index = { ...catalog, resolveFieldChoices(field, values) {
    reads.set(field, (reads.get(field) ?? 0) + 1);
    return parents.includes(field) ? [] : catalog.resolveFieldChoices(field, values);
  } };
  const values = Object.fromEntries(removed.flatMap(slot => [slot.tuningField, slot.attributeField])
    .map(field => [field, state.values[field]]));
  const draft = { ...state, values: Object.freeze({ ...values, ...state.values }) };
  assert.deepEqual([...invalidLoadoutFields(draft, gameData, index)],
    [...parents, removed[1].tuningField, removed[0].tuningField]);
  assert.equal(reads.get(kept.tuningField), 1);
});

test('驗證與匯出配裝不會回寫變換數值、肖像分配或內布隆彈匣', async () => {
  const { parseState } = await runtime.load('frontend/state.ts');
  const { createCatalogIndex } = await runtime.load('frontend/catalog-index.ts');
  const { invalidLoadoutFields, serializeLoadout } = await runtime.load('frontend/loadout-transfer.ts');
  const index = createCatalogIndex(gameData);
  const state = parseState(JSON.stringify(sample));
  const [first, second] = gameData.nephronArmor.fields;
  const magazine = gameData.nephronArmor.magazines.find(item => item.fixedLevel !== undefined);
  for (const slot of [first, second]) {
    state.values[index.innerwearById(slot.slotId).typeField] = '內布隆';
    state.values[slot.magazineField] = magazine.id;
    delete state.values[slot.magazineLevelField];
  }
  Object.freeze(state.values);
  assert.deepEqual([...invalidLoadoutFields(state, gameData, index)], [second.magazineField, second.magazineLevelField]);
  const [unrelated, invalid] = index.transformationDocument.slots;
  const portrait = gameData.otherEffects.portraitAwakening;
  const values = Object.freeze({ ...state.values, [unrelated.choiceField]: '無關傷害', [unrelated.valueField]: 1,
    [invalid.valueField]: -1, [portrait.strongSettingKey]: portrait.maxPct, [portrait.transcendenceSettingKey]: portrait.maxPct });
  const changed = { ...state, values };
  assert.ok(invalidLoadoutFields(changed, gameData, index).includes(invalid.valueField));
  assert.ok(serializeLoadout(changed, gameData, index).omittedFields.includes(invalid.valueField));
});

test('評分讀取裝備無視防禦時保留未完成草稿結果，單一效果免算最終傷害', async () => {
  const { readScoreDraft } = await runtime.load('features/transformation-score/loadout.ts');
  for (const { id, state } of scenarios) {
    runtime.resetCounts();
    const draft = readScoreDraft(gameData, JSON.stringify(state));
    const calls = runtime.counts.calculateFinalDamage ?? 0;
    const totals = runtime.counts.aggregateStat;
    const evaluation = projection.evaluateLoadout(gameData, draft.state, false);
    assert.deepEqual(draft.rates, projection.equipmentDefenseRates(evaluation), id);
    if (id === 'public-complete' || id === 'minimal-complete') {
      assert.equal(calls, 0, id);
      assert.equal(totals, 2, '只彙總攻擊力等級與裝備無視防禦');
    }
  }
});

test('只讀裝備無視防禦仍檢查其他屬性與武器，兩件下衣分別套用上限', async () => {
  const { loadoutDefensePercent, prepareLoadoutAttributes } = await runtime.load('calculation/loadout-engine.ts');
  const input = projection.resolveLoadoutSources(gameData, stateFor('minimal-complete'));
  input.attributeRules.find(rule => rule.key === 'defenseIgnorePct').cap = { value: 50, scope: 'characterTotal' };
  input.characterBaseStats = { defenseIgnorePct: 10 };
  input.sources = {
    shared: [], lowerwearAlternativeEnabled: true,
    lowerwearA: [{ sourceId: 'a', stats: { defenseIgnorePct: 55 } }],
    lowerwearB: [{ sourceId: 'b', stats: { defenseIgnorePct: 10 } }],
  };
  assert.equal(loadoutDefensePercent(input), 35);
  assert.equal(loadoutDefensePercent(input), prepareLoadoutAttributes(input).attributes.stats.defenseIgnorePct.finalTotal);
  assert.throws(() => loadoutDefensePercent({ ...input, characterBaseStats: { physicalAttack: NaN } }), /finite/);
  assert.throws(() => loadoutDefensePercent({ ...input, weaponEnhancementLevel: 999 }), /999/);
  assert.throws(() => loadoutDefensePercent({ ...input,
    attributeRules: input.attributeRules.filter(rule => rule.key !== 'magicalAttack') }), /unknown stat magicalAttack/);
});

test('評分只改破防時沿用部位屬性，檔位、參考組合與完整重算一致', async () => {
  const { readRatingLoadout, readArmorRatingLoadout } = await runtime.load('features/transformation-score/loadout.ts');
  const { scoreConfiguration } = await runtime.load('features/transformation-score/scoring.ts');
  const state = structuredClone(sample);
  const slot = gameData.innerwear.slots.find(item => item.id === 'upper');
  state.values[slot.typeField] = '內布隆';
  state.values[slot.enhancementField] = 'Lv.11';
  for (const read of [
    (rate, extra) => readRatingLoadout(gameData, state, rate, extra),
    (rate, extra) => readArmorRatingLoadout(gameData, state, slot.id, rate, extra),
  ]) {
    const initial = read(0, 0);
    const lines = initial.upperSelection;
    const original = scoreConfiguration(initial, lines);
    assert.throws(() => initial.withDefense(null, 0), /戰鬥破防設定/);
    for (const [rate, extra] of [[0.896, 0.05], [1, 0], [0, 0]]) {
      const full = read(rate, extra);
      runtime.resetCounts();
      const next = { ...initial, ...initial.withDefense(rate, extra) };
      assert.equal(runtime.counts.resolveLoadoutSources ?? 0, 0);
      assert.equal(aggregations(), 0);
      for (const key of ['comparisons', 'lowerSelection', 'upperSelection', 'lower', 'upper', 'gradingLower', 'baselineDamage']) {
        assert.deepEqual(next[key], full[key], key);
      }
      assert.deepEqual(scoreConfiguration(next, lines), scoreConfiguration(full, lines));
    }
    assert.deepEqual(scoreConfiguration(initial, lines), original);
  }
});

test('跨頁破防只傳遞單欄變更，換序、多欄與錯誤復原仍完整同步', async () => {
  const { createBattleDefenseStore, BATTLE_DEFENSE_KEY } = await runtime.load('frontend/battle-defense-state.ts');
  let raw = null;
  const host = Object.assign(new EventTarget(), { localStorage: { getItem: () => raw } });
  const store = createBattleDefenseStore(host);
  const edits = [];
  let calculations = 0;
  store.subscribe(edit => edits.push(edit));
  store.subscribeCalculation(() => calculations++);
  const sources = ['a', 'b'].map(id => ({ kind: 'manual', name: id, percentage: '10', id }));
  const draft = { ...store.value, mode: 'sources', sources };
  const update = (value, type = 'storage') => {
    raw = typeof value === 'string' ? value : JSON.stringify(value);
    host.dispatchEvent(Object.assign(new Event(type), { key: BATTLE_DEFENSE_KEY }));
    return edits.pop();
  };
  try {
    assert.equal(update(draft), undefined);
    sources[1].name = '改名';
    assert.deepEqual({ ...update(draft, 'pageshow') }, { field: 'name', id: 'b', text: '改名' });
    assert.equal(calculations, 1);
    sources[0].percentage = '20';
    assert.deepEqual({ ...update(draft) }, { field: 'percentage', id: 'a', text: '20' });
    assert.equal(calculations, 2);
    sources.reverse();
    assert.equal(update(draft), undefined);
    sources[0].percentage = '30';
    sources[1].name = '新名稱';
    assert.equal(update(draft), undefined);
    update('{');
    assert.equal(store.rate, null);
    sources[1].name = '恢復';
    assert.equal(update(draft), undefined);
    assert.ok(Number.isFinite(store.rate));
  } finally { store.dispose(); }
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

test('重複魔法石依武器與防具分開驗證，各孔位保留來源，下一次計算重新讀值', async () => {
  const { resolveSimulatorEquipmentContributions } = await runtime.load('calculation/equipment-catalog.ts');
  let reads = 0, armorValue = 3;
  const item = { id: 'stone', active: true, slotId: 'gem', targetApplications: {
    armor: { stats: { get bonus() { reads++; return armorValue; } } },
    weapon: { stats: { bonus: 7 } },
  } };
  const mapping = { selections: [], magicStoneSelections: { slotId: 'gem', catalogFile: 'stones', inputGroups: [
    { selectionField: 'first', application: 'armor' },
    { selectionField: 'weapon', application: 'weapon' },
    { selectionField: 'second', application: 'armor', configuration: 'lowerwearA' },
    { selectionField: 'disabled', application: 'armor', enabledBy: 'switch' },
  ] } };
  const resolve = () => resolveSimulatorEquipmentContributions(mapping, { stones: { items: [item] } },
    { selectedItems: { first: 'stone', second: 'stone', weapon: 'stone', disabled: 'stone' } }, () => item);
  const groups = resolve();
  assert.equal(reads, 1);
  assert.deepEqual([...groups.shared, ...groups.lowerwearA].map(row => [row.sourceId, row.stats.bonus]),
    [['simulator:first', 3], ['simulator:weapon', 7], ['simulator:second', 3]]);
  armorValue = NaN;
  assert.throws(resolve, /bonus must be finite/);
});

test('防具鑑定保留空欄後的來源編號，飾品只讀可鑑定條數且保留重複選項', async () => {
  const data = structuredClone(gameData);
  const { upgradeCatalogState } = await runtime.load('frontend/legacy-catalog.ts');
  const state = upgradeCatalogState(structuredClone(sample));
  const armor = data.appraisals.slots.find(slot => slot.id === 'upper');
  const group = data.accessoryEffects.groups.find(entry => entry.selectionField === 'Accessory.Top');
  const item = data.catalogs['equipment/accessories.json'].items.find(entry => entry.id === state.values[group.selectionField]);
  item.appraisal = { canAppraise: true, effectCount: 2 };
  const option = (group.optionsByEquipmentId?.[item.id] ?? group.options)[0];
  const [first, second, third] = group.inputFields;
  const [a, b, c] = armor.inputFields;
  Object.assign(state.values, {
    [a]: '', [b]: data.appraisals.options[0].id, [c]: '',
    [first]: option.id, [second]: option.id, [third]: 'invalid',
  });
  const resolve = () => projection.resolveLoadoutSources(data, state).sources.shared;
  const prefix = 'accessory-effect:' + group.id + ':';
  const rows = resolve().filter(row => row.sourceId.startsWith('armor-appraisal:upper:') || row.sourceId.startsWith(prefix));
  assert.deepEqual(Array.from(rows, row => row.sourceId), ['armor-appraisal:upper:2', prefix + first, prefix + second]);
  assert.equal(rows[1].stats, option.stats);
  assert.equal(rows[2].stats, option.stats);
  item.appraisal.effectCount = 3;
  assert.throws(resolve, /invalid/);
  item.appraisal.effectCount = 4;
  assert.throws(resolve, /鑑定條數/);
});

test('屬性分組只讀自身欄位，保留基礎值、裝備順序與條件效果，拒絕無效來源', async () => {
  const { prepareCharacterAttributeInput, aggregateCharacterAttributes } = await runtime.load('calculation/attribute-aggregation.ts');
  const source = (sourceId, stats) => ({ sourceId, stats });
  const inherited = Object.create({ invalid: NaN });
  const rules = [{ key: 'bonus', aggregation: 'sum' }];
  const groups = { shared: [source('empty', inherited), source('gear', { bonus: 2, multiplicativeDamagePct: 5 })],
    lowerwearA: [source('pants', { bonus: 3 })], lowerwearB: [source('pants', { bonus: 7 })] };
  const base = source('character-base', { bonus: 1, strongerPct: 4 });
  const prepared = prepareCharacterAttributeInput(rules, groups, base);
  const result = aggregateCharacterAttributes(prepared.attributeInput);
  assert.deepEqual(Array.from(prepared.attributeInput.sharedSources, row => row.sourceId), ['character-base', 'gear']);
  assert.equal(result.stats.bonus.finalTotal, 8);
  assert.equal(result.conditionalDamage.strongerPct, 4);
  assert.equal(prepared.generalMultiplicativeEffects[0].valuePct, 5);
  for (const [stats, message] of [[{ bonus: Infinity }, /must be a finite number/], [{ other: 1 }, /unknown stat other/]]) {
    assert.throws(() => aggregateCharacterAttributes({ ...prepared.attributeInput, lowerwearB: [source('bad', stats)] }), message);
  }
});

test('連續孔位共用屬性只讀一次，仍逐件計入普通、條件與乘算效果', async () => {
  const { prepareCharacterAttributeInput, aggregateCharacterAttributes } = await runtime.load('calculation/attribute-aggregation.ts');
  let reads = 0, value = 2;
  const stone = { get bonus() { reads++; return value; } };
  const mixed = { bonus: 1, strongerPct: 3, multiplicativeDamagePct: 4 };
  const shared = [stone, stone, mixed, mixed, stone].map((stats, i) => ({ sourceId: String(i), stats }));
  const prepare = () => prepareCharacterAttributeInput([{ key: 'bonus', aggregation: 'sum' }],
    { shared, lowerwearA: [], lowerwearB: [] });
  const { attributeInput, generalMultiplicativeEffects } = prepare();
  const result = aggregateCharacterAttributes(attributeInput);
  assert.equal(reads, 2);
  assert.equal(result.stats.bonus.finalTotal, 8);
  assert.deepEqual(Array.from(result.stats.bonus.sharedSources, row => row.sourceId), ['0', '1', '2', '3', '4']);
  assert.equal(result.conditionalDamage.strongerPct, 6);
  assert.deepEqual(Array.from(generalMultiplicativeEffects, row => row.sourceId), ['2', '3']);
  shared[1].sourceId = ' ';
  assert.throws(() => aggregateCharacterAttributes(prepare().attributeInput), /sharedSources sourceId/);
  value = NaN;
  assert.throws(() => aggregateCharacterAttributes(prepare().attributeInput), /sharedSources\.0\.bonus must be a finite number/);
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
    if (value.damage) assert.equal(runtime.counts.calculateWeaponBaseAttack, 1, '屬性與傷害共用同一次武器雙攻計算');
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
    assert.equal(page.runtime.counts.aggregateCharacterAttributes ?? 0, 0);
    assert.equal(page.runtime.counts.resolveLoadoutSources ?? 0, 0);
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
  assert.ok(historicalDamageRatio(100, 0, number).includes('無法計算'));
  assert.ok(historicalDamageRatio(110, 100, number).includes('+10%'));
  assert.ok(historicalDamageRatio(90, 100, number).includes('-10%'));
  for (const value of [99.99999999999999, 100.00000000000001]) {
    assert.ok(view.renderEquipmentDamageSummary(value, 100, number, percent).includes('<strong class="">0.00%</strong>'));
    assert.ok(historicalDamageRatio(value, 100, number).includes('<strong class="">0%</strong>'));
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

test('部位名稱隨型錄重載更新，明細保留名稱中的所有特殊字元', async () => {
  const { sourceLabel, renderSourceRows } = await runtime.load('frontend/source-labels.ts');
  const { resetCatalogIdentity } = await runtime.load('frontend/catalog-identity.ts');
  const data = structuredClone(gameData);
  const slot = data.layout.slots.find(entry => entry.selectionField === 'Costume.OnePiece');
  const sourceId = 'simulator:' + slot.selectionField;
  const label = id => sourceLabel(id, data, { values: {} });
  assert.equal(label(sourceId), slot.label + '：');
  slot.label = `雙攻<&>"'`;
  resetCatalogIdentity(data);
  assert.ok(renderSourceRows([{ sourceId, valuePct: 1 }], false, label)
    .includes('<span>攻擊力&lt;&amp;&gt;&quot;&#39;：</span>'));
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
