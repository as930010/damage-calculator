import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveRightIceSetEffects } from '../dist/calculation/equipment-effects.js';
import { rightIceCooldown } from '../dist/frontend/right-ice-cooldown.js';
import { upgradeCatalogState } from '../dist/frontend/legacy-catalog.js';
import { projectDamage } from '../dist/frontend/projection.js';
import { readRatingLoadout } from '../dist/features/transformation-score/loadout.js';
import { scoreConfiguration } from '../dist/features/transformation-score/scoring.js';

test('右冰冷卻只計有效部位及已選的互斥累計階段，獨立於傷害和變換評分', async () => {
  const data = JSON.parse(await readFile('dist/data/game-data.json', 'utf8'));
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


const readJson = async path => JSON.parse(await readFile(new URL(`../data/${path}`, import.meta.url), 'utf8'));

function expectedForSet(document, setName, count) {
  const tiers = document.effects.filter(effect => effect.active && effect.seriesId === setName);
  const eligible = tiers.filter(effect => effect.requiredPieces.operator === 'exactly'
    ? count === effect.requiredPieces.count
    : count >= effect.requiredPieces.count);
  return eligible.sort((a, b) => b.requiredPieces.count - a.requiredPieces.count)[0] ?? null;
}

test('每套右冰的 0～4 件門檻各自對應資料定義的 exactly／atLeast 規則', async () => {
  const document = await readJson('equipment/right-ice-set-effects.json');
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

test('七套候選右冰隨機配置在六個部位、選取 1～3 套時只套用已選套效與符合件數的最高階效果', async () => {
  const document = await readJson('equipment/right-ice-set-effects.json');
  const setNames = [...new Set(document.effects.map(effect => effect.seriesId))].slice(0, 7);
  assert.equal(setNames.length, 7);

  // Deterministic pseudo-random sequence keeps the cases reproducible.
  let seed = 930010;
  const random = max => {
    seed = (seed * 48271) % 0x7fffffff;
    return seed % max;
  };

  for (let trial = 0; trial < 100; trial++) {
    const counts = Object.fromEntries(setNames.map(name => [name, 0]));
    // The character has six right-ice slots. Randomly fill each slot with one
    // of seven candidate sets, allowing duplicate pieces of a set.
    const equipped = Array.from({ length: 6 }, () => {
      const name = setNames[random(setNames.length)];
      counts[name]++;
      return name;
    });
    const shuffled = [...setNames];
    for (let index = shuffled.length - 1; index > 0; index--) {
      const target = random(index + 1);
      [shuffled[index], shuffled[target]] = [shuffled[target], shuffled[index]];
    }
    const selected = shuffled.slice(0, 1 + random(3));
    const actual = resolveRightIceSetEffects(document, equipped, selected);
    const expected = selected.map(name => expectedForSet(document, name, counts[name])).filter(Boolean);

    assert.deepEqual(
      actual.map(effect => [effect.sourceId, effect.stats]).sort(([a], [b]) => a.localeCompare(b)),
      expected.map(effect => [effect.id, effect.stats]).sort(([a], [b]) => a.localeCompare(b)),
      `trial ${trial}: selected ${selected.join(', ')}, counts ${JSON.stringify(counts)}`,
    );
    assert.ok(actual.every(effect => selected.some(name => document.effects.find(row => row.id === effect.sourceId)?.seriesId === name)));
  }
});

test('右冰套效限制為最多三套且不接受重複選取', async () => {
  const document = await readJson('equipment/right-ice-set-effects.json');
  const [one, two, three] = [...new Set(document.effects.map(effect => effect.seriesId))];
  assert.throws(() => resolveRightIceSetEffects(document, [], [one, two, three, '騎士團']), /最多選擇3套/);
  assert.throws(() => resolveRightIceSetEffects(document, [], [one, one]), /不可重複選擇/);
});
