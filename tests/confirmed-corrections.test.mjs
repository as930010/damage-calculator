import { referenceDocument } from './balance-reference.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveInnerwearSources } from '../dist/calculation/innerwear.js';
import { resolveWeaponTransformationsFromFields } from '../dist/calculation/weapon-transformations.js';
import { aggregateCharacterAttributes, aggregatePreliminaryAttackLevel, prepareCharacterAttributeInput } from '../dist/calculation/attribute-aggregation.js';
import { prepareLoadoutAttributes } from '../dist/calculation/loadout-engine.js';
import { capOverflowPercentage } from '../dist/frontend/cap-warnings.js';

const json = async path => referenceDocument(path, JSON.parse(await readFile(new URL(`../data/${path}`, import.meta.url), 'utf8')));
const [rules, attack, transforms, layout, mapping] = await Promise.all(['innerwear-rules.json', 'attack-parameters.json', 'weapon-transformations.json', 'equipment-layout.json', 'simulator-equipment-mapping.json'].map(json));
const resolve = (values, enabled = true) => resolveInnerwearSources(rules, attack, 'DaB', values, enabled);

test('強/排褲魔攻只取本身強化，一般下衣強化不影響它', () => {
  const first = resolve({ "Left.Armor.Bottom.ENHC": 'Lv.8', "Left.Armor.Bottom.FORGE": 21, "Left.Armor.SwitchBottom.ENHC": 'Lv.13', "Left.Armor.SwitchBottom.FORGE": 21 });
  const second = resolve({ "Left.Armor.Bottom.ENHC": 'Lv.10', "Left.Armor.Bottom.FORGE": 21, "Left.Armor.SwitchBottom.ENHC": 'Lv.13', "Left.Armor.SwitchBottom.FORGE": 21 });
  assert.deepEqual(first.lowerwearB, second.lowerwearB);
  const coefficient = attack.classes.DaB.magical;
  const expected = Math.floor(0.05 * (0.85 * coefficient - 0.7775 * 400) + 0.05 * (0.15 * coefficient - 0.0225 * 400) * 119 + 0.5) * 3.35 + 2000;
  assert.equal(first.lowerwearB[0].stats.magicalAttack, expected);
  assert.equal(resolve({ "Left.Armor.SwitchBottom.ENHC": 'Lv.13', "Left.Armor.SwitchBottom.FORGE": 21 }, false).lowerwearB.length, 0);
});

test('五個內裝配置的 Lv.13 均有 Boss 5、適應 3；鍛造 21 再加適應 2', () => {
  const values = Object.fromEntries(rules.slots.flatMap(slot => [[slot.enhancementField, 'Lv.13'], [slot.forgingField, 0]]));
  const source = resolve(values);
  for (const entry of [...source.shared, ...source.lowerwearA, ...source.lowerwearB]) {
    assert.equal(entry.stats.bossDamagePct, 5); assert.equal(entry.stats.adaptabilityPct, 3);
  }
  assert.equal(resolve({ "Left.Armor.Upper.ENHC": 'Lv.13', "Left.Armor.Upper.FORGE": 21 }).shared[0].stats.adaptabilityPct, 5);
});

test('鍛造門檻取已達成的最高階，未達首個門檻為零，不累加階層', () => {
  const cases = [[0,0,0,0],[2,0,0,0],[3,3,0,0],[5,3,0,0],[6,3,3,0],[8,3,3,0],[9,6,3,0],[11,6,3,0],[12,6,6,0],[14,6,6,0],[15,6,6,2],[17,6,6,2],[18,6,10,2],[21,6,10,2]];
  for (const [level, crit, skill, doubleAttack] of cases) {
    const stats = resolve({ "Left.Armor.Upper.ENHC": 'Lv.13', "Left.Armor.Upper.FORGE": level }).shared[0].stats;
    assert.deepEqual([stats.critDamagePct, stats.transcendenceSkillDamagePct, stats.doubleAttackPct], [crit,skill,doubleAttack], `鍛造 ${level}`);
  }
});

test('四個武器變換共用武器強化等級，不受成長與鑑定文字內數字影響', () => {
  const values = { "Weapon.ENHC": 'Lv.13', "Weapon.Growth": '成長6', "Weapon.Appraisal.Primary": '3.5%', "Weapon.Appraisal.Additional1": '2.25%' };
  for (const slot of transforms.slots) { values[slot.choiceField] = '雙攻% × 強化'; values[slot.valueField] = .01; }
  const result = resolveWeaponTransformationsFromFields(transforms, values);
  assert.equal(result.length, 4);
  for (const entry of result) assert.equal(entry.stats.doubleAttackPct, 13);
  assert.deepEqual(resolveWeaponTransformationsFromFields(transforms, { ...values, "Weapon.Growth": '成長1', "Weapon.Appraisal.Primary": '9%', "Weapon.Appraisal.Additional1": '8%' }), result);
});

test('十二種武器變換依各自規則換算，「×強化」只讀取武器強化等級', () => {
  const values = { "Weapon.ENHC": 'Lv.11', "Weapon.Growth": 'Lv.2', "Weapon.Appraisal.Primary": 'Lv.3', "Weapon.Appraisal.Additional1": 'Lv.4' };
  for (const slot of transforms.slots) {
    values[slot.choiceField] = '';
    values[slot.valueField] = 0.02;
  }
  for (const rule of transforms.rules) {
    for (const slot of transforms.slots) {
      values[slot.choiceField] = rule.choice;
      const [actual] = resolveWeaponTransformationsFromFields(transforms, values).filter(entry => entry.sourceId === `weapon-transform:${slot.choiceField}`);
      const expected = 0.02 * rule.valueMultiplier * (rule.scaleByEnhancement ? 11 : 1);
      assert.equal(actual.stats[rule.statKey], expected, `${slot.choiceField}: ${rule.choice}`);
      values[slot.choiceField] = '';
    }
  }
  const withoutEnhancement = { ...values, "Weapon.ENHC": '', "Weapon.Growth": 'Lv.13' };
  values["Weapon.Transform.1.Stat"] = '雙攻% × 強化';
  withoutEnhancement["Weapon.Transform.1.Stat"] = '雙攻% × 強化';
  assert.equal(resolveWeaponTransformationsFromFields(transforms, withoutEnhancement)[0].stats.doubleAttackPct, 0);
});


test('上限提示只顯示超出的百分點，不改變上限內或等於上限的結果', () => {
  assert.equal(capOverflowPercentage(60, 60), null);
  assert.equal(capOverflowPercentage(60.00000000000001, 60), null);
  assert.ok(capOverflowPercentage(60.00000001, 60) > 0);
  assert.equal(capOverflowPercentage(59.9, 60), null);
  assert.ok(Math.abs(capOverflowPercentage(62.5, 60) - 2.5) < 1e-12);
  assert.equal(capOverflowPercentage(100, 100), null);
  assert.ok(Math.abs(capOverflowPercentage(104.25, 100) - 4.25) < 1e-12);
});

test('兩極化／適應力上限在全角色彙總後套用，極大化無 60 上限', () => {
  const rules = ['polarizationPct','adaptabilityPct','extremizationPct'].map(key => ({ key, aggregation:'sum', ...(key !== 'extremizationPct' ? { cap: { value:60, scope: 'characterTotal' } } : {}) }));
  const prepared = prepareCharacterAttributeInput(rules, { shared:[{ sourceId:'shared',stats:{polarizationPct:55,adaptabilityPct:55,extremizationPct:90}}],lowerwearA:[{sourceId:'a',stats:{polarizationPct:20,adaptabilityPct:20}}],lowerwearB:[{sourceId:'b',stats:{polarizationPct:40,adaptabilityPct:40}}],lowerwearAlternativeEnabled:true });
  const result = aggregateCharacterAttributes(prepared.attributeInput);
  assert.equal(result.stats.polarizationPct.finalTotal,60);
  assert.equal(result.stats.adaptabilityPct.finalTotal,60);
  assert.equal(result.stats.extremizationPct.finalTotal,90);
});

test('強／排褲各自套用角色上限再平均，無上限和單褲沿用原規則', async () => {
  const { attributes } = await json('attributes.json');
  const keys = ['polarizationPct', 'adaptabilityPct', 'superAdaptabilityPct'];
  const rules = attributes.filter(({ key }) => keys.includes(key));
  const stats = value => Object.fromEntries(keys.map(key => [key, value]));
  for (const [rawA, rawB, expected] of [[65, 58, 59], [58, 65, 59], [50, 58, 54], [65, 70, 60], [60, 58, 59], [70, 40, 50]]) {
    const input = {
      rules, sharedSources: [{ sourceId: 'shared', stats: stats(40) }],
      lowerwearA: [{ sourceId: 'a', stats: stats(rawA - 40) }],
      lowerwearB: [{ sourceId: 'b', stats: stats(rawB - 40) }],
    };
    const dual = aggregateCharacterAttributes(input).stats;
    const swapped = aggregateCharacterAttributes({ ...input, lowerwearA: input.lowerwearB, lowerwearB: input.lowerwearA }).stats;
    const single = aggregateCharacterAttributes({ ...input, lowerwearAlternativeEnabled: false }).stats;
    for (const key of keys.slice(0, 2)) {
      const detail = dual[key];
      assert.equal(detail.finalTotal, expected, key);
      assert.equal(swapped[key].finalTotal, expected);
      assert.equal(detail.sharedTotal, 40);
      assert.deepEqual([detail.lowerwearA, detail.lowerwearB], [rawA - 40, rawB - 40]);
      assert.deepEqual(detail.lowerwearASources, [{ sourceId: 'a', valuePct: rawA - 40 }]);
      assert.deepEqual(detail.lowerwearBSources, [{ sourceId: 'b', valuePct: rawB - 40 }]);
      assert.equal(detail.lowerwearAverage, (rawA + rawB) / 2 - 40);
      assert.equal(detail.totalBeforeCap, (rawA + rawB) / 2);
      assert.equal(single[key].finalTotal, Math.min(60, rawA));
      assert.equal(single[key].lowerwearBSources.length, 0);
    }
    assert.equal(dual.superAdaptabilityPct.finalTotal, (rawA + rawB) / 2);
    assert.equal(single.superAdaptabilityPct.finalTotal, rawA);
  }
});

test('武器基礎攻擊預備計算沿用完整彙總的攻擊力等級與下衣平均規則', () => {
  const rules = [
    { key: 'attackLevel', aggregation: 'sum', cap: { value: 30, scope: 'characterTotal' } },
    { key: 'physicalAttack', aggregation: 'sum' },
  ];
  for (const lowerwearAlternativeEnabled of [false, true]) {
    const prepared = prepareCharacterAttributeInput(rules, {
      shared: [{ sourceId: 'base', stats: { attackLevel: 12, physicalAttack: 100 } },
        { sourceId: 'gear', stats: { attackLevel: 8, strongerPct: 2 } }],
      lowerwearA: [{ sourceId: 'a', stats: { attackLevel: 16 } }],
      lowerwearB: [{ sourceId: 'b', stats: { attackLevel: 4 } }],
      lowerwearAlternativeEnabled,
    });
    const level = aggregateCharacterAttributes(prepared.attributeInput).stats.attackLevel;
    assert.deepEqual(level.sharedSources, [{ sourceId: 'base', valuePct: 12 }, { sourceId: 'gear', valuePct: 8 }]);
    assert.equal(level.finalTotal, lowerwearAlternativeEnabled ? 27 : 30);
    assert.equal(aggregatePreliminaryAttackLevel(prepared.attributeInput), level.finalTotal);
    // Even the preliminary pass validates unrelated stats and disabled clothing.
    for (const calculate of [aggregatePreliminaryAttackLevel, aggregateCharacterAttributes]) {
      assert.throws(() => calculate({ ...prepared.attributeInput,
        lowerwearB: [{ sourceId: 'invalid', stats: { physicalAttack: NaN } }] }), /lowerwearB.invalid.physicalAttack must be a finite number/);
      assert.throws(() => calculate({ ...prepared.attributeInput,
        sharedSources: [{ sourceId: 'invalid', stats: { unknown: 1 } }] }), /unknown stat unknown/);
    }
  }
});

test('武器加入後，物魔攻、來源順序及各下衣上限與完整彙總一致', () => {
  for (const lowerwearAlternativeEnabled of [false, true]) {
    const input = {
      classId: 'DaB', attackParameters: attack, weaponEnhancementLevel: 12,
      attributeRules: [
        { key: 'attackLevel', aggregation: 'sum' },
        { key: 'physicalAttack', aggregation: 'sum', cap: { value: 40000, scope: 'characterTotal' } },
        { key: 'magicalAttack', aggregation: 'sum' },
      ],
      characterBaseStats: { physicalAttack: 500, magicalAttack: 700 },
      sources: {
        shared: [{ sourceId: 'gear', stats: { attackLevel: 10, heatPct: 3, magicalAttack: 100 } }],
        lowerwearA: [{ sourceId: 'a', stats: { physicalAttack: 40000, attackLevel: 4 } }],
        lowerwearB: [{ sourceId: 'b', stats: { physicalAttack: 10, magicalAttack: 25 } }],
        lowerwearAlternativeEnabled,
      },
    };
    const { attributes, prepared } = prepareLoadoutAttributes(input);
    assert.deepEqual(attributes, aggregateCharacterAttributes(prepared.attributeInput));
    for (const key of ['physicalAttack', 'magicalAttack']) {
      assert.equal(attributes.stats[key].sharedSources.at(-1).sourceId, 'weapon-base-attack');
    }
    assert.throws(() => prepareLoadoutAttributes({ ...input, characterBaseStats: {},
      attributeRules: input.attributeRules.filter(rule => rule.key !== 'physicalAttack'),
      sources: { ...input.sources, lowerwearA: [], lowerwearB: [] } }), /weapon-base-attack uses unknown stat physicalAttack/);
  }
});

test('部位圖涵蓋所有裝備選擇與魔法石，魔法石沒有重複或漏列', () => {
  const equipment = new Set(layout.slots.map(slot => slot.selectionField).filter(Boolean));
  assert.deepEqual([...equipment].sort(), mapping.selections.map(entry => entry.selectionField).sort());
  const stones = layout.slots.flatMap(slot => slot.stoneFields ?? []);
  assert.equal(stones.length, new Set(stones).size);
  assert.deepEqual(stones.sort(), mapping.magicStoneSelections.inputGroups.map(entry => entry.selectionField).sort());
});
