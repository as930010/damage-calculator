import { referenceDocument, referenceGameData } from './balance-reference.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveRightIceSetCounts, resolveRightIceSetEffects } from '../dist/calculation/equipment-effects.js';
import { rightIceCooldown } from '../dist/frontend/right-ice-cooldown.js';
import { upgradeCatalogState } from '../dist/frontend/legacy-catalog.js';
import { projectDamage } from '../dist/frontend/projection.js';
import { readRatingLoadout } from '../dist/features/transformation-score/loadout.js';
import { scoreConfiguration } from '../dist/features/transformation-score/scoring.js';

test('右冰冷卻只計有效部位及已選的互斥累計階段，獨立於傷害和變換評分', async () => {
  const data = referenceGameData(JSON.parse(await readFile('dist/data/game-data.json', 'utf8')));
  const items = data.catalogs['equipment/right-ice.json'].items;
  const slots = new Map(data.mapping.selections.filter(mapping => mapping.catalogFile === 'equipment/right-ice.json')
    .map(mapping => [mapping.slotId, mapping.selectionField]));
  assert.equal(data.rightIceSets.series.find(series => series.id === 'ice-series-02').manualSelectable, false);
  assert.equal(data.rightIceSets.effects.filter(effect => effect.cooldownReductionPct).length, 8);
  for (const [series, minimum] of [['ice-series-01', 3], ['ice-series-02', 2], ['ice-series-04', 2], ['ice-series-03', 3], ['ice-series-12', 3]]) {
    const values = {};
    const pieces = items.filter(item => item.active && item.seriesId === series);
    for (const [index, piece] of pieces.entries()) {
      values[slots.get(piece.slotId)] = piece.id;
      const sources = [];
      const active = index + 1 >= minimum;
      assert.equal(rightIceCooldown(data, values, []), 0);
      assert.equal(rightIceCooldown(data, values, [series], sources), active ? 5 : 0);
      assert.equal(sources.length, Number(active));
      if (active) assert.equal(sources[0].effect.requiredPieces.count, Math.min(series === 'ice-series-01' ? 4 : 3, index + 1));
    }
  }
  const support = 'right-ice-88d6408d870b', arm = 'right-ice-67c0ec54a812';
  assert.equal(items.filter(item => item.cooldownReductionPct).length, 2);
  assert.equal(rightIceCooldown(data, { 'Right.Ice.Arm': support, 'Accessory.Arm': arm, 'Left.Ice.Set': arm }), 0);
  const state = upgradeCatalogState(await readJson('examples/public-example-2026-09-28.json'));
  const values = state.values;
  for (const field of slots.values()) delete values[field];
  for (const field of data.rightIceSets.selectionFields) delete values[field];
  values['Right.Ice.Support'] = support;
  assert.equal(rightIceCooldown(data, values), 5);
  values['Right.Ice.Arm'] = arm;
  assert.equal(rightIceCooldown(data, values), 10);
  for (const slot of ['bottom', 'necklace']) {
    values[slots.get(slot)] = items.find(item => item.seriesId === 'ice-series-04' && item.slotId === slot).id;
  }
  values[data.rightIceSets.selectionFields[0]] = 'ice-series-04';
  assert.equal(rightIceCooldown(data, values), 15);
  const original = structuredClone(data);
  for (const entry of [...original.catalogs['equipment/right-ice.json'].items, ...original.rightIceSets.effects]) {
    delete entry.cooldownReductionPct;
  }
  assert.equal(rightIceCooldown(original, values), 0);
  assert.deepEqual(projectDamage(data, state).result, projectDamage(original, state).result);
  const score = game => {
    const context = readRatingLoadout(game, state);
    return scoreConfiguration(context, context.actual);
  };
  assert.deepEqual(score(data), score(original));
});


const readJson = async path => referenceDocument(path, JSON.parse(await readFile(new URL(`../data/${path}`, import.meta.url), 'utf8')));

function expectedForSet(document, setName, count) {
  const tiers = document.effects.filter(effect => effect.active && effect.seriesId === setName);
  const eligible = tiers.filter(effect => effect.requiredPieces.operator === 'exactly'
    ? count === effect.requiredPieces.count
    : count >= effect.requiredPieces.count);
  return eligible.sort((a, b) => b.requiredPieces.count - a.requiredPieces.count)[0] ?? null;
}

test('每套右冰的 0～4 件門檻各自對應資料定義的 exactly／atLeast 規則', async () => {
  const document = JSON.parse(await readFile('data/equipment/right-ice-set-effects.json', 'utf8'));
  const setNames = [...new Set(document.effects.map(effect => effect.seriesId))];
  for (const setName of setNames) {
    for (const count of [0, 1, 2, 3, 4]) {
      const actual = resolveRightIceSetEffects(document, Array.from({ length: count }, () => setName), [setName]);
      const expected = expectedForSet(document, setName, count);
      assert.deepEqual(
        actual.map(effect => [effect.sourceId, effect.stats]),
        expected ? [[expected.id, expected.stats]] : [],
        `${setName} ${count} 件`,
      );
    }
  }
});

test('右冰高階套效保留幻影面紗與秘宴假面的低階加成', async () => {
  const document = await readJson('equipment/right-ice-set-effects.json');
  const cases = [
    ['ice-series-12', 3, { bleedDamagePct: 10, fullHealthKillDamagePct: 10 }],
    ['ice-series-11', 3, {
      polarizationPct: 3,
      bleedDamagePct: 3,
      transcendenceSkillDamagePct: 4,
      strongSkillDamagePct: 4,
      strongerPct: 10,
      heatPct: 10,
    }],
    ['ice-series-06', 2, {
      polarizationPct: 4,
      transcendenceSkillDamagePct: 4,
      strongSkillDamagePct: 4,
    }],
    ['ice-series-06', 3, {
      polarizationPct: 4,
      transcendenceSkillDamagePct: 4,
      strongSkillDamagePct: 4,
      fullHealthKillDamagePct: 6,
    }],
  ];

  for (const [setName, count, expectedStats] of cases) {
    const [actual] = resolveRightIceSetEffects(
      document,
      Array.from({ length: count }, () => setName),
      [setName],
    );
    assert.deepEqual(actual?.stats, expectedStats, setName + ' ' + count + ' 件');
  }
});

test('右冰所有原有超越技傷套效都同步提供相同百分比的強烈技傷，幻影面紗戒指也同步', async () => {
  const sets = await readJson('equipment/right-ice-set-effects.json');
  const transcendenceEffects = sets.effects.filter(effect => effect.active && effect.stats.transcendenceSkillDamagePct !== undefined);
  assert.equal(transcendenceEffects.length, 3);
  for (const effect of transcendenceEffects) {
    assert.equal(effect.stats.strongSkillDamagePct, effect.stats.transcendenceSkillDamagePct, effect.name);
  }

  const equipment = await readJson('equipment/right-ice.json');
  const veilRing = equipment.items.find(item => item.seriesId === 'ice-series-12' && item.slotId === 'ring');
  assert.ok(veilRing);
  assert.equal(veilRing.stats.strongSkillDamagePct, veilRing.stats.transcendenceSkillDamagePct);
});

test('混搭右冰只套用已選且達門檻的最高階，包含未選滿套、空選和三套同時生效', async () => {
  const document = await readJson('equipment/right-ice-set-effects.json');
  const series = n => 'ice-series-' + String(n).padStart(2, '0');
  // Single-series thresholds are checked for every live series above. Exercise interactions here.
  for (const [pieces, selection] of [
    [[1,1,1,1,3,3], []],         // no automatic activation
    [[1,1,1,1,3,3], [3]],        // unselected four-piece set
    [[1,1,1,3,3,3], [3,1]],      // two different three-piece rules
    [[1,1,1,1,4,4], [1,4,5]],    // cumulative fourth piece and absent selection
    [[2,3,4,2,3,4], [4,2,3]],    // interleaved pairs
    [[2,3,4,5,6,7], [2,6,7]],    // no series reaches its threshold
    [[5,6,7,5,6,7], [6,7,5]],    // all three pairs selected out of equipment order
    [[7,7,7,7,7,7], [5,7]],      // above highest threshold
  ]) {
    const selected = selection.map(series);
    const actual = resolveRightIceSetEffects(document, pieces.map(series), selected);
    const expected = selection.map(n => expectedForSet(document, series(n), pieces.filter(v => v === n).length)).filter(Boolean);
    const byId = ([a], [b]) => a.localeCompare(b);
    assert.deepEqual(actual.map(effect => [effect.sourceId, effect.stats]).sort(byId),
      expected.map(effect => [effect.id, effect.stats]).sort(byId), JSON.stringify({ pieces, selected }));
  }
});

test('已統計的件數依選取順序對應，升階保留原套效位置，停用系列仍可辨識', () => {
  const effect = (seriesId, count, active = true) => ({
    id: seriesId + count, seriesId, active, requiredPieces: { operator: 'atLeast', count }, stats: {},
  });
  const document = {
    selectionFields: ['first', 'second', 'third'], maxSelectedSets: 3,
    effects: [effect('a', 2), effect('b', 2), effect('a', 3), effect('c', 2, false)],
  };
  const selected = ['c', 'b', 'a'];
  const resolved = resolveRightIceSetCounts(document, selected, [2, 2, 3]);
  assert.deepEqual(resolved.map(entry => entry.sourceId), ['a3', 'b2']);
  assert.deepEqual(resolveRightIceSetEffects(document, ['b', 'a', 'a', 'a', 'c', 'c', 'b'], selected), resolved);
  assert.throws(() => resolveRightIceSetCounts(document, ['missing'], [2]), /未知/);
  for (const counts of [[1, 2], [2, -1, 3], [1.5, 2, 3]]) {
    assert.throws(() => resolveRightIceSetCounts(document, selected, counts), /件數無效/);
  }
});

test('右冰套效限制為最多三套且不接受重複選取', async () => {
  const document = await readJson('equipment/right-ice-set-effects.json');
  const [one, two, three] = [...new Set(document.effects.map(effect => effect.seriesId))];
  assert.throws(() => resolveRightIceSetEffects(document, [], [one, two, three, '騎士團']), /最多選擇3套/);
  assert.throws(() => resolveRightIceSetEffects(document, [], [one, one]), /不可重複選擇/);
});
