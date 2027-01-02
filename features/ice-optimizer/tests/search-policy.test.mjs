import { referenceGameData } from '../../../tests/balance-reference.mjs';
import { upgradeCatalogState } from '../../../dist/frontend/legacy-catalog.js';
import { seriesOf } from './scenarios.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createIceSearchDomains as itemDomains, iceSelectedSeries, iceSeriesOrder, snapshotIceSearchConstraints } from '../../../dist/features/ice-optimizer/frontend/search-policy.js';
import { generateIceSearchStructures, isThreeSetIceCandidate, searchIce } from '../../../dist/features/ice-optimizer/frontend/search.js';
import { createIceCandidateCheck, findFeasibleIceOutfit } from '../../../dist/features/ice-optimizer/frontend/search-shared.js';
import { resolveRightIceSetEffects } from '../../../dist/calculation/equipment-effects.js';
import { projectDamage } from '../../../dist/frontend/projection.js';
import { attributeDifferences } from '../../../dist/features/ice-optimizer/frontend/attribute-differences.js';
import { rightIceCooldown } from '../../../dist/frontend/right-ice-cooldown.js';
import { createCatalogIndexScope } from '../../../dist/frontend/catalog-index.js';
import { cooldownUpperBound, minimumCooldown } from '../../../dist/features/ice-optimizer/frontend/search-policy.js';
import { describeIceSearchStatus } from '../../../dist/features/ice-optimizer/frontend/search.js';

const liveData = JSON.parse(readFileSync('dist/data/game-data.json', 'utf8'));
const data = referenceGameData(liveData);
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

test('條件變更沿用合法穿搭，失效時只整理一次部位限制並找出替代穿搭', () => {
  const constraints = { allowedSeries: defaultSeries };
  const first = findFeasibleIceOutfit(data, sample.values, constraints);
  assert.ok(first);
  assert.equal(findFeasibleIceOutfit(data, sample.values, constraints, first), first);
  const allowedSeries = defaultSeries.filter(id => id !== first.seriesIds[0]);
  let reads = 0;
  const next = findFeasibleIceOutfit(data, sample.values, {
    allowedSeries, get requiredSetEffectIds() { reads++; return []; },
  }, first);
  assert.equal(reads, 1);
  assert.ok(next);
  assert.ok(!next.seriesIds.includes(first.seriesIds[0]));
  assert.ok(isThreeSetIceCandidate(data, next.choices, next.seriesIds, { allowedSeries }));
  const [field] = Object.keys(next.choices);
  const fixed = { allowedSeries, fixedFields: [field] };
  assert.equal(findFeasibleIceOutfit(data, next.choices, fixed, next), next);
  assert.throws(() => findFeasibleIceOutfit(data, {}, fixed, next), /無法固定/);
  assert.throws(() => findFeasibleIceOutfit(data, {}, { allowedSeries: [] }, next), /沒有可用裝備/);
});

test('同一份資料切換目錄版本後，右冰冷卻與固定裝備候選同步更新', () => {
  const game = structuredClone(data), scope = createCatalogIndexScope();
  const catalog = game.catalogs['equipment/right-ice.json'].items;
  const i = catalog.findIndex(item => item.active && item.cooldownReductionPct > 0);
  const original = catalog[i];
  const field = right.find(entry => entry.slotId === original.slotId).selectionField;
  const values = { [field]: original.id };
  const domain = () => itemDomains(game, values, { requiredItemIds: values }).find(row => row.field === field);
  scope.get(game, 1);
  const upper = cooldownUpperBound(game);
  assert.equal(rightIceCooldown(game, values), original.cooldownReductionPct);
  assert.deepEqual(domain().itemIds, [original.id]);
  catalog[i] = { ...original, cooldownReductionPct: original.cooldownReductionPct + 1 };
  scope.get(game, 2);
  assert.equal(cooldownUpperBound(game), upper + 1);
  assert.equal(rightIceCooldown(game, values), catalog[i].cooldownReductionPct);
  catalog[i] = { ...original, active: false };
  scope.get(game, 3);
  assert.ok(cooldownUpperBound(game) <= upper);
  assert.equal(rightIceCooldown(game, values), 0);
  assert.throws(domain, /指定裝備不屬於/);
});

test('冷卻需求以資料上界驗證，舊條件等同零限制', () => {
  assert.equal(cooldownUpperBound(data), 25);
  assert.deepEqual(snapshotIceSearchConstraints({}), snapshotIceSearchConstraints({ minimumCooldownReductionPct: 0 }));
  for (const invalid of [NaN, Infinity, -5, 3, 30, '5', null]) {
    assert.throws(() => minimumCooldown(data, { minimumCooldownReductionPct: invalid }), /冷卻減少需求無效/);
  }
  assert.match(describeIceSearchStatus({ results: [], termination: 'budget-exhausted',
    baselineMeetsCooldown: false }), /本輪搜尋未找到符合需求的配置/);
});

test('騎士團 3 與 4 件的合法種子均能達成右冰 25%，排除騎士團時不可達', () => {
  const minimumCooldownReductionPct = 25;
  const { seeds } = generateIceSearchStructures(data, choices, { minimumCooldownReductionPct });
  const counts = new Set();
  for (const seed of seeds) {
    assert.ok(isThreeSetIceCandidate(data, seed.choices, seed.seriesIds, { minimumCooldownReductionPct }, sample.values));
    assert.equal(rightIceCooldown(data, seed.choices, seed.seriesIds), 25);
    counts.add(Object.values(seed.choices).filter(id => seriesOf(data, id) === knightId).length);
  }
  assert.ok(counts.has(3) && counts.has(4));
  assert.equal(generateIceSearchStructures(data, choices, { minimumCooldownReductionPct, allowedSeries: defaultSeries }).seeds.length, 0);
});

test('恰好三件與至少五件之間的空檔仍計入套效不符，冷卻篩選不改變件數統計', () => {
  const game = structuredClone(data);
  const effects = game.rightIceSets.effects;
  const requiredSetEffectIds = [knightId, veilId, 'ice-series-04'].map(id =>
    effects.find(entry => entry.seriesId === id && entry.active).id);
  effects.find(entry => entry.seriesId === knightId && entry.requiredPieces.count === 4).requiredPieces.count = 5;
  const run = minimumCooldownReductionPct => generateIceSearchStructures(game, choices, {
    requiredSetEffectIds, minimumCooldownReductionPct,
  });
  const unrestricted = run(0);
  const counts = unrestricted.seeds.map(seed => seed.counts[seed.seriesIds.indexOf(knightId)]);
  assert.deepEqual([...new Set(counts)].sort(), [3, 5, 6]);
  for (const { stats } of [unrestricted, run(25)]) {
    assert.equal(stats.raw, 20);
    assert.equal(stats.tierRejected, 6);
    assert.equal(stats.feasible + stats.infeasible, 14);
  }
});

test('枚舉固定十件的支援與手臂，核對 A/C 搜尋、進度、負增幅和並列結果', async t => {
  // Each required series already has three pieces. The remaining two slots
  // cannot remove a tier, so the independent oracle only needs two item IDs.
  const fixed = {
    'Right.Ice.WeaponAccessory': 'right-ice-354dfaba9259', 'Right.Ice.Earring': 'right-ice-8710328740f4',
    'Right.Ice.FaceBottom': 'right-ice-1a69c9c9846a', 'Right.Ice.Necklace': 'right-ice-0f20d3cb5253',
    'Right.Ice.Ring': 'right-ice-8df834a3c6f3', 'Right.Ice.FaceMiddle': 'right-ice-ad4be631a942',
    'Right.Ice.FaceTop': 'right-ice-55a84ad16ec8', 'Right.Ice.Bottom': 'right-ice-15ebcd92a8d0',
    'Right.Ice.Top': 'right-ice-0d73beb8d41d', 'Ice.Weapon.Set': 'right-ice-a288692bfe4a',
  };
  const series = ['ice-series-13', 'ice-series-04', 'ice-series-03'];
  const policy = { requiredItemIds: fixed, allowedSeries: defaultSeries,
    requiredSetEffectIds: series.map(id => data.rightIceSets.effects.find(effect => effect.seriesId === id && effect.active).id) };
  const options = slot => items.filter(item => item.active && item.slotId === slot && defaultSeries.includes(item.seriesId));
  const fixedCooldown = {
    'Resonance.CooldownReduction.Points': 100,
    'MasterBeast.Head.CustomAttribute': '所有技能冷卻', 'MasterBeast.Head.CustomValue': 5,
  };
  const oracle = [];
  for (const arm of options('arm')) for (const support of options('support')) {
    const values = { ...sample.values, ...fixedCooldown, ...fixed, 'Right.Ice.Arm': arm.id, 'Right.Ice.Support': support.id };
    data.rightIceSets.selectionFields.forEach((field, index) => { values[field] = series[index]; });
    const damage = projectDamage(data, { ...sample, values }).result.finalDamage.finalDamage;
    const cooldown = 10 + (arm.id === 'right-ice-67c0ec54a812' ? 5 : 0) + (support.id === 'right-ice-88d6408d870b' ? 5 : 0);
    oracle.push({ values, damage, cooldown });
  }
  oracle.sort((a, b) => b.damage - a.damage);
  const state = Object.freeze({ ...sample, values: Object.freeze({ ...oracle[0].values }) });
  assert.equal(oracle[0].cooldown, 10);
  assert.ok(oracle.find(entry => entry.cooldown === 20).damage < oracle[0].damage);

  let start;
  const messages = [];
  const previousSelf = globalThis.self;
  t.after(() => {
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
  });
  globalThis.self = {
    addEventListener(type, handler) { if (type === 'message') start = handler; },
    postMessage(message) { messages.push(structuredClone(message)); },
  };
  // This test owns its worker event listener, independently of the other worker fixture.
  await import('../../../dist/features/ice-optimizer/frontend/worker.js?cooldown');
  let unrestricted;
  for (const minimum of [undefined, 0, 5, 10, 15, 20]) {
    messages.length = 0;
    const constraints = { ...policy, minimumCooldownReductionPct: minimum };
    await start({ data: { type: 'start', searchId: 'cooldown', data, state, constraints } });
    const { result, message } = messages.at(-1);
    assert.ok(result, message);
    const meets = !(minimum > 10);
    const expected = oracle.filter(entry => entry.cooldown >= (minimum ?? 0) && (!meets || entry.damage >= oracle[0].damage));
    assert.equal(result.baselineGameLegal, true);
    assert.equal(result.baselineInScope, meets);
    assert.equal(result.baselineMeetsCooldown, meets);
    const progress = messages.filter(event => event.type === 'progress').map(event => event.progress);
    const final = progress.at(-1);
    assert.equal(final.evaluated + final.completedEvaluated, result.evaluated);
    assert.equal(final.budgetUsed + final.completedBudget, result.budgetUsed);
    assert.equal(progress.filter(update => update.phase === '正在整理合法套效結構').length, 1);
    if (minimum === 15) {
      const a = await searchIce(data, state, () => {}, constraints, 'A');
      const c = await searchIce(data, state, () => {}, constraints, 'C');
      assert.deepEqual(result.hybrid.a.results, a.results);
      assert.deepEqual(result.hybrid.c.results, c.results);
      assert.equal(result.hybrid.a.budgetUsed, a.budgetUsed);
      assert.equal(result.hybrid.c.budgetUsed, c.budgetUsed);
      // 這組基準未達 15% 冷卻，兩個策略都會列出全部合法穿搭，包含初評後才找到的配裝。
      assert.ok(expected.length > a.structures.seedEvaluated);
      assert.equal(result.mainEvaluated, expected.length, '初評與後續搜尋的每套合法配裝只計算一次');
      assert.equal(result.evaluated, 1 + expected.length + a.results.length + c.results.length,
        '共用基準與候選分數，兩個策略仍須各自以完整引擎驗算每一名');
    }
    if (!meets) assert.equal(progress[0].bestDamage, null);
    assert.equal(progress.at(-1).bestDamage, expected[0].damage);
    const before = projectDamage(data, state);
    for (const group of result.results) for (const item of group.alternatives) {
      const values = { ...state.values, ...item.choices };
      data.rightIceSets.selectionFields.forEach((field, index) => { values[field] = item.seriesIds[index] ?? ''; });
      const after = projectDamage(data, { ...state, values });
      assert.equal(item.attributeChanges, item.isBaseline ? undefined : attributeDifferences(data, state.Job, before, after).join('、'));
    }
    assert.ok(progress.every(update => (update.results ?? []).every(group =>
      group.alternatives.every(item => item.attributeChanges === undefined))));
    const signature = item => [item.damage, item.choices['Right.Ice.Arm'], item.choices['Right.Ice.Support']];
    for (const groups of [result.results, result.hybrid.a.results, result.hybrid.c.results]) {
      assert.deepEqual(groups.map(group => group.damage), [...new Set(expected.map(entry => entry.damage))]);
      assert.deepEqual(groups.flatMap(group => group.alternatives.map(signature)).sort(),
        expected.map(entry => signature({ damage: entry.damage, choices: entry.values })).sort());
    }
    for (const group of [...result.results, ...progress.flatMap(update => update.results ?? [])]) {
      for (const item of group.alternatives) {
        assert.ok(isThreeSetIceCandidate(data, item.choices, item.seriesIds, constraints, state.values));
        assert.ok(rightIceCooldown(data, item.choices, item.seriesIds) >= (minimum ?? 0));
      }
    }
    if (minimum === undefined) unrestricted = result.results;
    if (minimum === 0) assert.deepEqual(result.results, unrestricted);
  }
  const impossible = { ...policy, minimumCooldownReductionPct: 20,
    requiredItemIds: { ...fixed, 'Right.Ice.Arm': state.values['Right.Ice.Arm'] } };
  await assert.rejects(searchIce(data, state, () => {}, impossible), /目前搜尋條件下無法達到指定冷卻減少/);
});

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

test('適應力與扣致命限關卡選項，Boss 防禦拒絕超界、超過兩位小數和無效值', async () => {
  const search = patch => searchIce(data, { ...sample, values: { ...sample.values, ...equipped, ...patch } }, () => {});
  await assert.rejects(search({ 'Stage.Adapt': 96 }), /Stage.Adapt/);
  await assert.rejects(search({ 'Stage.CritRatePenalty': 1.23 }), /Stage.CritRatePenalty/);
  for (const value of [-1, 100.01, 83.951, '96.020', '', ' ', '5e1', null, undefined, NaN, [72]]) {
    await assert.rejects(search({ 'Stage.BossDEF': value }), /Stage.BossDEF/);
  }
});

test('搜尋基準和候選保留首頁自訂 Boss 防禦及邊界值', async () => {
  const seed = generateIceSearchStructures(data, choices, { allowedSeries: defaultSeries }).seeds[0];
  const constraints = { fixedFields: right.slice(1).map(entry => entry.selectionField) };
  const sets = Object.fromEntries(data.rightIceSets.selectionFields.map((field, i) => [field, seed.seriesIds[i]]));
  const damages = new Set();
  for (const defense of [0, '.5', 72, '83.94', 83.95, '96.01', '96.02', '100.00']) {
    const values = { ...sample.values, ...seed.choices, ...sets, 'Stage.BossDEF': defense };
    const state = { ...sample, values };
    const expected = projectDamage(data, state).result.finalDamage.finalDamage;
    const result = await searchIce(data, state, () => {}, constraints);
    assert.equal(result.baseline.damage, expected);
    const best = result.results[0];
    const candidate = { ...values, ...best.choices };
    data.rightIceSets.selectionFields.forEach((field, i) => { candidate[field] = best.seriesIds[i] ?? ''; });
    assert.equal(best.damage, projectDamage(data, { ...sample, values: candidate }).result.finalDamage.finalDamage);
    assert.equal(values['Stage.BossDEF'], defense);
    damages.add(expected);
  }
  assert.equal(damages.size, 8);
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

test('批次檢查同系列同件數的候選時，仍須逐套核對部位及裝備冷卻', () => {
  const range = { allowedSeries: iceSeriesOrder(liveData).filter(id => id !== knightId) };
  const { seeds } = generateIceSearchStructures(liveData, {}, range, 60);
  const profiles = new Map();
  for (const seed of seeds) {
    const key = JSON.stringify([seed.seriesIds, seed.counts]);
    const cooldown = rightIceCooldown(liveData, seed.choices, seed.seriesIds);
    const other = profiles.get(key);
    const minimum = Math.floor(Math.max(cooldown, other?.cooldown ?? 0) / 5) * 5;
    if (other && Math.min(cooldown, other.cooldown) < minimum) {
      const check = createIceCandidateCheck(liveData, {}, { ...range, minimumCooldownReductionPct: minimum });
      const [pass, fail] = cooldown >= minimum ? [seed, other.seed] : [other.seed, seed];
      assert.equal(check(pass.choices, pass.seriesIds), true);
      assert.equal(check(fail.choices, fail.seriesIds), false);
      assert.equal(check({ ...pass.choices, 'Ice.Weapon.Set': '' }, pass.seriesIds), false);
      assert.equal(check(pass.choices, pass.seriesIds), true);
      return;
    }
    profiles.set(key, { seed, cooldown });
  }
  assert.fail('缺少同系列同件數且跨越冷卻門檻的候選');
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
