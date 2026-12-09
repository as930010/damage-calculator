import { upgradeCatalogState } from '../../../dist/frontend/legacy-catalog.js';
import { seriesOf } from './scenarios.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createIceSearchDomains as itemDomains, iceSelectedSeries, iceSeriesOrder, snapshotIceSearchConstraints } from '../../../dist/features/ice-optimizer/frontend/search-policy.js';
import { generateIceSearchStructures, isThreeSetIceCandidate, searchIce } from '../../../dist/features/ice-optimizer/frontend/search.js';
import { resolveRightIceSetEffects } from '../../../dist/calculation/equipment-effects.js';
import { projectDamage } from '../../../dist/frontend/projection.js';

const data = JSON.parse(readFileSync('dist/data/game-data.json', 'utf8'));
const sample = upgradeCatalogState(JSON.parse(readFileSync('data/examples/public-example-2026-09-28.json', 'utf8')));
const right = data.mapping.selections.filter(entry => entry.catalogFile === 'equipment/right-ice.json');
const items = data.catalogs['equipment/right-ice.json'].items;
const knightId = 'ice-series-01', veilId = 'ice-series-12';
const keyOf = id => seriesOf(data,id) ?? id;
const excluded = new Set([knightId, ...items.filter(item => item.name === '神埃').map(item => item.id)]);
function createIceSearchDomains(game, values, constraints) {
  return itemDomains(game, values, constraints).map(({field,itemIds}) => ({
    field, names:itemIds.map(id => seriesOf(game,id) ?? id),
  }));
}
const defaultSeries = iceSeriesOrder(data).filter(id => id !== knightId);
const choices = Object.fromEntries(right.map(entry => [entry.selectionField, String(sample.values[entry.selectionField] ?? '')]));
const equipped = Object.fromEntries(right.map(entry => {
  const ids = items.filter(item => item.active && item.slotId === entry.slotId && !excluded.has(keyOf(item.id))).map(item => item.id);
  return [entry.selectionField, ids.includes(choices[entry.selectionField]) ? choices[entry.selectionField] : ids[0]];
}));

test('勾選系列決定一般候選，完整資料仍可用於基準驗證', () => {
  const original = JSON.stringify(data);
  const all = createIceSearchDomains(data, choices);
  const defaults = createIceSearchDomains(data, choices, { allowedSeries: defaultSeries });
  assert.equal(all.reduce((sum, domain) => sum + domain.names.length, 0)
    - defaults.reduce((sum, domain) => sum + domain.names.length, 0), 19);
  assert.equal(defaults.length, 12);
  assert.ok(defaults.every(domain => domain.names.length > 0 && !domain.names.includes('')));
  assert.ok(defaults.every(domain => domain.names.every(name => !excluded.has(name))));
  assert.ok(all.some(domain => domain.names.some(id => items.some(item => item.id === id && item.name === '神埃'))));
  assert.ok(all.every(domain => domain.names.includes(knightId)));
  assert.equal(JSON.stringify(data), original);
  for (const seed of generateIceSearchStructures(data, choices, { allowedSeries: defaultSeries }).seeds) {
    assert.ok(Object.values(seed.choices).every(id => !excluded.has(keyOf(id))));
    assert.ok(seed.seriesIds.every(name => !excluded.has(name)));
  }
});

test('指定裝備以穩定 ID 只覆寫該部位的預設排除，固定部位亦可保留排除裝備', () => {
  const field = right.find(entry => entry.slotId === 'top');
  const item = items.find(item => item.slotId === 'top' && item.name === '神埃');
  const required = { allowedSeries: defaultSeries, requiredItemIds: { [field.selectionField]: item.id } };
  const domains = createIceSearchDomains(data, choices, required);
  assert.deepEqual(domains.find(domain => domain.field === field.selectionField).names, [item.id]);
  assert.ok(domains.filter(domain => domain.field !== field.selectionField)
    .every(domain => domain.names.every(name => !excluded.has(name))));
  assert.deepEqual(createIceSearchDomains(data, { ...choices, [field.selectionField]: item.id },
    { fixedFields: [field.selectionField] }).find(domain => domain.field === field.selectionField).names, [item.id]);
  const constraints = snapshotIceSearchConstraints(required);
  required.requiredItemIds[field.selectionField] = 'changed';
  assert.equal(constraints.requiredItemIds[field.selectionField], item.id);
});

test('冰武與其餘十一部位共同計數，二件與三件以上套效遵守正式解析器', async () => {
  const outfit = Object.fromEntries(right.map(entry => {
    const fallback = items.find(item => item.active && item.slotId === entry.slotId
      && item.seriesId !== veilId && !excluded.has(keyOf(item.id)));
    assert.ok(fallback, `${entry.selectionField} 缺少合法的非面紗裝備`);
    return [entry.selectionField, fallback.id];
  }));
  const phantomSlots = ['Ice.Weapon.Set', 'Right.Ice.FaceTop', 'Right.Ice.Support', 'Right.Ice.Top'];
  for (const count of [2, 3, 4]) {
    const choicesForCount = { ...outfit };
    phantomSlots.slice(0, count).forEach(field => { choicesForCount[field] = items.find(item => item.seriesId === veilId && item.slotId === right.find(entry => entry.selectionField === field).slotId).id; });
    const equippedNames = right.map(entry => keyOf(choicesForCount[entry.selectionField]));
    const effects = resolveRightIceSetEffects(data.rightIceSets, equippedNames, [veilId]);
    assert.equal(effects.length, 1);
    assert.equal(effects[0].sourceId, count === 2
      ? 'right-ice-set-effects-656dd55982fe' : 'right-ice-set-effects-68641ac41a43');
    assert.equal(equippedNames.length, 12);
  }
});

test('正式搜尋拒絕不存在於關卡選項的數值', async () => {
  const values = { ...sample.values, ...equipped, 'Stage.Adapt': 96 };
  await assert.rejects(searchIce(data, { ...sample, values }, () => {}), /Stage.Adapt/);
  values['Stage.Adapt'] = 95;
  values['Stage.BossDEF'] = 72;
  await assert.rejects(searchIce(data, { ...sample, values }, () => {}), /Stage.BossDEF/);
});

test('固定與指定衝突、錯誤 ID 或錯誤部位會明確回報約束無可行解', () => {
  assert.throws(() => createIceSearchDomains(data, choices, { fixedFields: ['missing'] }), /約束無可行解/);
  assert.throws(() => createIceSearchDomains(data, choices, { requiredItemIds: { 'Ice.Weapon.Set': 'missing' } }), /約束無可行解/);
  const item = items.find(item => item.name === '神埃');
  assert.throws(() => createIceSearchDomains(data, choices, { requiredItemIds: { 'Ice.Weapon.Set': item.id } }), /約束無可行解/);
  const weapon = items.find(item => item.slotId === 'weapon' && item.seriesId === knightId);
  assert.throws(() => createIceSearchDomains(data, { ...choices, 'Ice.Weapon.Set': '' },
    { fixedFields: ['Ice.Weapon.Set'], requiredItemIds: { 'Ice.Weapon.Set': weapon.id } }), /衝突/);
  assert.throws(() => createIceSearchDomains(data, { ...equipped, 'Ice.Weapon.Set': '' },
    { fixedFields: ['Ice.Weapon.Set'] }), /無法固定/);
});

test('還原舊結果時，3×3 候選仍須符合搜尋開始時的固定部位', () => {
  const seeds = generateIceSearchStructures(data, choices).seeds;
  const original = seeds[0];
  const field = right.find(entry => seeds.some(seed => seed.choices[entry.selectionField]
    !== original.choices[entry.selectionField])).selectionField;
  const different = seeds.find(seed => seed.choices[field] !== original.choices[field]);
  const constraints = { fixedFields: [field] };
  assert.ok(isThreeSetIceCandidate(data, original.choices, original.seriesIds,
    constraints, original.choices));
  assert.equal(isThreeSetIceCandidate(data, different.choices, different.seriesIds,
    constraints, original.choices), false);
});

test('多件指定騎士團可正常啟用既有套效，結構產生與全部搜尋階段均保留固定部位', async () => {
  const state = { ...sample, values: { ...sample.values, ...equipped } };
  for (const field of data.rightIceSets.selectionFields) state.values[field] = '';
  const knightSlots = right.slice(0, 4);
  const requiredItemIds = Object.fromEntries(knightSlots.map(entry => [entry.selectionField,
    items.find(item => item.slotId === entry.slotId && item.seriesId === knightId).id]));
  const required = { requiredItemIds };
  const seed = generateIceSearchStructures(data, state.values, required).seeds[0];
  assert.ok(seed);
  const stateWithFixed = { ...state, values: { ...state.values, ...seed.choices } };
  for (const entry of knightSlots) stateWithFixed.values[entry.selectionField] = equipped[entry.selectionField];
  const fixedOthers = right.filter(entry => !knightSlots.includes(entry)).slice(0, 7);
  const constraints = { fixedFields: fixedOthers.map(entry => entry.selectionField), requiredItemIds };
  const generated = generateIceSearchStructures(data, stateWithFixed.values, constraints);
  assert.ok(generated.seeds.length);
  assert.ok(generated.seeds.every(seed => knightSlots.every(entry => keyOf(seed.choices[entry.selectionField]) === knightId)));
  const four = generated.seeds.find(seed => seed.seriesIds.includes(knightId));
  assert.ok(four);
  assert.equal(four.counts[four.seriesIds.indexOf(knightId)], 4);
  const sources = resolveRightIceSetEffects(data.rightIceSets, Object.values(four.choices).map(keyOf), four.seriesIds);
  assert.ok(sources.some(source => source.sourceId === 'right-ice-set-effects-c979fe541d3c'));
  const result = await searchIce(data, stateWithFixed, () => {}, constraints);
  assert.equal(result.baselineGameLegal, true);
  assert.equal(result.baselineInScope, false, '尚未穿上指定裝備的目前配置只能作外部基準');
  assert.ok(result.results.length);
  for (const group of result.results) for (const candidate of group.alternatives) {
    assert.ok(knightSlots.every(entry => keyOf(candidate.choices[entry.selectionField]) === knightId));
    assert.ok(fixedOthers.every(entry =>
      candidate.choices[entry.selectionField] === seed.choices[entry.selectionField]));
    const values = { ...stateWithFixed.values, ...candidate.choices };
    data.rightIceSets.selectionFields.forEach((field, index) => { values[field] = candidate.seriesIds[index] ?? ''; });
    assert.equal(projectDamage(data, { ...stateWithFixed, values }).result.finalDamage.finalDamage, candidate.damage);
  }
});

test('排除裝備可作外部基準，但不會自行回到正式推薦或重新解禁其他部位', async () => {
  const state = { ...sample, values: { ...sample.values, ...equipped } };
  for (const field of data.rightIceSets.selectionFields) state.values[field] = '';
  state.values['Ice.Weapon.Set'] = items.find(item => item.slotId === 'weapon' && item.seriesId === knightId).id;
  const seed = generateIceSearchStructures(data, state.values, { allowedSeries: defaultSeries }).seeds[0];
  assert.ok(seed);
  for (const entry of right) if (entry.selectionField !== 'Ice.Weapon.Set') state.values[entry.selectionField] = seed.choices[entry.selectionField];
  const constraints = { allowedSeries: defaultSeries, fixedFields: right.filter(entry => entry.selectionField !== 'Ice.Weapon.Set').map(entry => entry.selectionField) };
  const updates = [];
  const result = await searchIce(data, state, update => { if (update.results) updates.push(update); }, constraints);
  assert.equal(result.baselineGameLegal, true);
  assert.equal(result.baselineInScope, false);
  assert.equal(result.baseline.damage, projectDamage(data, state).result.finalDamage.finalDamage);
  for (const groups of [result.results, ...updates.map(update => update.results)]) {
    assert.ok(groups.flatMap(group => group.alternatives).every(candidate =>
      Object.values(candidate.choices).every(id => !excluded.has(keyOf(id)))));
  }
});

test('指定單件神埃時，完整搜尋保留該件裝備而不解禁其他部位', async () => {
  const state = { ...sample, values: { ...sample.values, ...equipped } };
  for (const field of data.rightIceSets.selectionFields) state.values[field] = '';
  const field = right.find(entry => entry.slotId === 'top');
  const item = items.find(item => item.slotId === 'top' && item.name === '神埃');
  const required = { requiredItemIds: { [field.selectionField]: item.id } };
  const seed = generateIceSearchStructures(data, state.values, required).seeds[0];
  assert.ok(seed);
  for (const entry of right) if (entry !== field) state.values[entry.selectionField] = seed.choices[entry.selectionField];
  const fixedOthers = right.filter(entry => entry !== field).slice(0, 10);
  const constraints = { fixedFields: fixedOthers.map(entry => entry.selectionField),
    ...required };
  const result = await searchIce(data, state, () => {}, constraints);
  assert.ok(result.results.length);
  assert.ok(result.results.flatMap(group => group.alternatives).every(candidate =>
    candidate.choices[field.selectionField] === item.id && fixedOthers
      .every(entry => candidate.choices[entry.selectionField] === seed.choices[entry.selectionField])));
});

test('固定裝備無法形成三組 3set 時明確拒絕，不放寬搜尋範圍', async () => {
  const values = { ...sample.values, ...Object.fromEntries(right.map(entry => [entry.selectionField, items.find(item => item.slotId === entry.slotId && item.seriesId === knightId).id])) };
  await assert.rejects(searchIce(data, { ...sample, values }, () => {},
    { fixedFields: right.slice(0, 11).map(entry => entry.selectionField) }), /無法組成三組各至少三件/);
});

test('必選三套與固定 11 件同時生效，A、C 搜尋及候選檢查保留約束', async () => {
  const seed = generateIceSearchStructures(data, equipped, {}, 1).seeds[0];
  assert.ok(seed);
  const ids = seed.seriesIds.map(name => data.rightIceSets.effects.find(effect => effect.active && effect.seriesId === name).id);
  const requiredItemIds = Object.fromEntries(right.slice(0, 11).map(entry => [entry.selectionField,
    items.find(item => item.active && item.slotId === entry.slotId && item.id === seed.choices[entry.selectionField]).id]));
  const constraints = { requiredItemIds, requiredSetEffectIds: ids };
  const structures = generateIceSearchStructures(data, equipped, constraints);
  assert.ok(structures.seeds.length);
  assert.ok(structures.seeds.every(item => ids.every(id => item.seriesIds.includes(data.rightIceSets.effects.find(effect => effect.id === id).seriesId))));
  const state = { ...sample, values: { ...sample.values, ...seed.choices } };
  data.rightIceSets.selectionFields.forEach((field, index) => { state.values[field] = seed.seriesIds[index]; });
  for (const strategy of ['A', 'C']) {
    const result = await searchIce(data, state, () => {}, constraints, strategy);
    assert.ok(result.baselineInScope);
    for (const candidate of result.results.flatMap(group => group.alternatives)) {
      assert.ok(isThreeSetIceCandidate(data, candidate.choices, candidate.seriesIds, constraints, state.values));
      for (const entry of right.slice(0, 11)) assert.equal(candidate.choices[entry.selectionField], seed.choices[entry.selectionField]);
    }
  }
  assert.throws(() => createIceSearchDomains(data, equipped, { requiredItemIds: { ...requiredItemIds,
    [right[11].selectionField]: items.find(item => item.slotId === right[11].slotId && item.id === seed.choices[right[11].selectionField]).id } }), /11/);
});

test('必選排除系列只開放指定系列，重複或無法成立的條件被拒絕', () => {
  const knight = data.rightIceSets.effects.find(effect => effect.active && effect.seriesId === knightId).id;
  const constraints = { allowedSeries: defaultSeries, requiredSetEffectIds: [knight] };
  const domains = createIceSearchDomains(data, equipped, constraints);
  assert.ok(domains.some(domain => domain.names.includes(knightId)));
  assert.ok(domains.every(domain => !domain.names.some(id => items.some(item => item.id === id && item.name === '神埃'))));
  const structures = generateIceSearchStructures(data, equipped, constraints, 1);
  assert.ok(structures.seeds.length && structures.seeds[0].seriesIds.includes(knightId));
  assert.throws(() => createIceSearchDomains(data, equipped, { requiredSetEffectIds: [knight, knight] }), /重複/);
  assert.throws(() => createIceSearchDomains(data, equipped, { requiredSetEffectIds: ['missing'] }), /不存在/);
  const requiredItemIds = Object.fromEntries(right.slice(0, 11).map(entry => [entry.selectionField,
    items.find(item => item.active && item.slotId === entry.slotId && item.seriesId === knightId).id]));
  assert.equal(generateIceSearchStructures(data, equipped, { requiredItemIds }, 1).seeds.length, 0);
});

test('A＋C Worker 合併結果仍符合固定裝備與必選套效', async () => {
  const range = { allowedSeries: iceSeriesOrder(data).slice(2) };
  const seed = generateIceSearchStructures(data, equipped, range, 1).seeds[0];
  const constraints = {
    ...range,
    requiredItemIds: Object.fromEntries(right.slice(0, 11).map(entry => [entry.selectionField,
      items.find(item => item.active && item.slotId === entry.slotId && item.id === seed.choices[entry.selectionField]).id])),
    requiredSetEffectIds: seed.seriesIds.map(name => data.rightIceSets.effects.find(effect => effect.active && effect.seriesId === name).id),
  };
  const state = { ...sample, values: { ...sample.values, ...seed.choices } };
  data.rightIceSets.selectionFields.forEach((field, index) => { state.values[field] = seed.seriesIds[index]; });
  let handler;
  let finalMessage;
  const previousSelf = globalThis.self;
  globalThis.self = { addEventListener: (_, callback) => { handler = callback; },
    postMessage: message => { if (message.type !== 'progress') finalMessage = message; } };
  try {
    await import('../../../dist/features/ice-optimizer/frontend/worker.js');
    await handler({ data: { type: 'start', searchId: 'test', data, state, constraints } });
    assert.equal(finalMessage.type, 'complete');
    assert.ok(finalMessage.result.hybrid.a && finalMessage.result.hybrid.c);
    assert.ok(finalMessage.result.results.length);
    for (const candidate of finalMessage.result.results.flatMap(group => group.alternatives)) {
      assert.ok(isThreeSetIceCandidate(data, candidate.choices, candidate.seriesIds, constraints, state.values));
    }
  } finally { globalThis.self = previousSelf; }
});

test('正式資料的範圍順序與排除政策套用於所有部位', () => {
  const range = { allowedSeries: iceSeriesOrder(data).slice(2, 10) };
  assert.deepEqual(iceSelectedSeries(data, range).map(id => data.rightIceSets.series.find(s => s.id === id).name), ['深淵的存在', '薇塔芳塔娜', '厄瑞玻斯的哀歌', '猛虎奇談',
    '幽潮吞源', '日冕．灼耀花仙', '星辰牧者', '紫霄花郎']);
  const allRange = { allowedSeries: iceSeriesOrder(data) };
  const allDomains = createIceSearchDomains(data, equipped, allRange);
  assert.ok(allDomains.some(domain => domain.names.includes(knightId)));
  assert.ok(allDomains.every(domain => !domain.names.some(id => items.some(item => item.id === id && item.name === '神埃'))));
  assert.ok(createIceSearchDomains(data, equipped, range).every(domain => !domain.names.includes(veilId)));
  const weapon = right.find(entry => entry.slotId === 'weapon');
  const phantomItem = items.find(item => item.active && item.slotId === 'weapon' && item.seriesId === veilId);
  const fixed = { ...range, requiredItemIds: { [weapon.selectionField]: phantomItem.id } };
  const fixedDomains = createIceSearchDomains(data, equipped, fixed);
  assert.deepEqual(fixedDomains.find(domain => domain.field === weapon.selectionField).names, [veilId]);
  assert.ok(fixedDomains.filter(domain => domain.field !== weapon.selectionField).every(domain => !domain.names.includes(veilId)));
  const phantomSet = data.rightIceSets.effects.find(effect => effect.active && effect.seriesId === veilId).id;
  const both = createIceSearchDomains(data, equipped, { ...fixed, requiredSetEffectIds: [phantomSet] });
  assert.ok(both.some(domain => domain.field !== weapon.selectionField && domain.names.includes(veilId)));
  const knight = data.rightIceSets.effects.find(effect => effect.active && effect.seriesId === knightId).id;
  const knightDomains = createIceSearchDomains(data, equipped, { ...range, requiredSetEffectIds: [knight] });
  assert.ok(knightDomains.some(domain => domain.names.includes(knightId)));
  assert.ok(knightDomains.every(domain => !domain.names.some(id => items.some(item => item.id === id && item.name === '神埃'))));
});

test('試算範圍包含端點，固定單件及必選套效各依其例外範圍納入', () => {
  const game = structuredClone(data);
  const names = ['ice-series-03', 'ice-series-06', 'ice-series-10'];
  const slots = ['weapon', 'faceMiddle', 'ring'];
  game.mapping.selections = game.mapping.selections.filter(entry => entry.catalogFile !== 'equipment/right-ice.json' || slots.includes(entry.slotId));
  game.catalogs['equipment/right-ice.json'].items = items.filter(item => names.includes(item.seriesId) && slots.includes(item.slotId));
  game.rightIceSets.effects = game.rightIceSets.effects.filter(effect => names.includes(effect.seriesId));
  const range = { allowedSeries: names.slice(0, 2) };
  assert.deepEqual(iceSelectedSeries(game, { allowedSeries: names }), names);
  const weapon = right.find(entry => entry.slotId === 'weapon');
  const face = right.find(entry => entry.slotId === 'faceMiddle');
  const purple = items.find(item => item.slotId === 'weapon' && item.seriesId === names[2]);
  const fixed = { ...range, requiredItemIds: { [weapon.selectionField]: purple.id } };
  const fixedDomains = createIceSearchDomains(game, choices, fixed);
  assert.deepEqual(fixedDomains.find(domain => domain.field === weapon.selectionField).names, [names[2]]);
  assert.ok(!fixedDomains.find(domain => domain.field === face.selectionField).names.includes(names[2]));
  const setId = game.rightIceSets.effects.find(effect => effect.active && effect.seriesId === names[2]).id;
  const withSet = { ...fixed, requiredSetEffectIds: [setId] };
  assert.ok(createIceSearchDomains(game, choices, withSet).find(domain => domain.field === face.selectionField).names.includes(names[2]));
  assert.deepEqual(snapshotIceSearchConstraints(withSet).allowedSeries, names.slice(0, 2));
  game.catalogs['equipment/right-ice.json'].items.push({ ...purple, id:'test-new-item', seriesId: 'test-unregistered-series' });
  assert.throws(() => iceSeriesOrder(game), /尚未設定試算順序/);
});
