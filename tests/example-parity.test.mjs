import { referenceDocument } from './balance-reference.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { projectAttributes, projectDamage } from '../dist/frontend/projection.js';

const readJson = async path => referenceDocument(path, JSON.parse(await readFile(new URL(`../data/${path}`, import.meta.url), 'utf8')));
async function loadData() {
  const files = {
    layout: 'equipment-layout.json', classes: 'classes.json', attributes: 'attributes.json', parameters: 'parameters.json',
    mapping: 'simulator-equipment-mapping.json', attack: 'attack-parameters.json',
    innerwear: 'innerwear-rules.json', nephronArmor: 'nephron-armor-rules.json', appraisals: 'armor-appraisals.json', chips: 'equipment/chips.json',
    chipSlots: 'chip-slots.json', circuits: 'circuit-board-rules.json', transformations: 'weapon-transformations.json',
    growth: 'weapon-growth.json', weaponAppraisals: 'weapon-appraisals.json', weaponGrades: 'weapon-grade-options.json',
    giantStones: 'giant-magic-stones.json', accessoryEffects: 'accessory-special-effects.json',
    classCombatEffects: 'class-combat-effects.json', classDamagePassives: 'class-damage-passives.json',
    combatRateSources: 'combat-rate-source-rules.json', simulatorInputs: 'simulator-input-options.json',
    rightIceSets: 'equipment/right-ice-set-effects.json', resonance: 'resonance-effects.json',
    raidSets: 'raid-set-effects.json', atma: 'atma-effects.json', masterBeast: 'master-beast-effects.json',
    spiritRecord: 'spirit-record-effects.json', otherEffects: 'other-effect-options.json', pets: 'pet-effects.json',
    colorSetEffects: 'color-set-effects.json',
  };
  const data = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([key, path]) => [key, await readJson(path)])));
  const catalogFiles = [...new Set([
    ...data.mapping.selections.map(entry => entry.catalogFile),
    data.mapping.magicStoneSelections.catalogFile,
  ])];
  data.catalogs = Object.fromEntries(await Promise.all(catalogFiles.map(async path => [path, await readJson(path)])));
  return data;
}

test('公開配裝範例保留技能占比與武器魔力石設定', async () => {
  const [data, sample] = await Promise.all([
    loadData(),
    readJson('examples/public-example-2026-09-28.json'),
  ]);
  const result = projectDamage(data, sample).result;
  assert.deepEqual(['Right.Ice.SetEffect.1', 'Right.Ice.SetEffect.2', 'Right.Ice.SetEffect.3'].map(fieldId => sample.values[fieldId]), ['幽潮吞源', '日冕．灼耀花仙', '猛虎奇談']);
  assert.equal(result.attributes.stats.bleedDamagePct.finalTotal, 54.5);
  assert.equal(result.attributes.stats.strongSkillDamagePct.finalTotal, 94);
  assert.equal(result.finalDamage.skillDamageWeighting.transcendenceSharePct, 100);
  assert.equal(result.finalDamage.skillDamageWeighting.strongSharePct, 0);
  const weaponStoneSources = projectAttributes(data, sample).calculationSources.shared.filter(source => source.sourceId.startsWith('weapon-magic-stone:'));
  const level = weaponStoneSources.reduce((sum, source) => sum + (source.stats.attackLevel ?? 0), 0);
  const doubleAttack = weaponStoneSources.reduce((sum, source) => sum + (source.stats.doubleAttackPct ?? 0), 0);
  assert.equal(level, 18);
  assert.equal(doubleAttack, 31.5);

  const manuallyChanged = structuredClone(sample);
  for (const group of data.weaponGrades.colorGroups) {
    const preset = group.options.find(option => option.id === group.presetByGrade['weapon-grade-abyss']);
    for (const fieldId of group.settingKeys) manuallyChanged.values[fieldId] = preset.name;
  }
  manuallyChanged.values['Weapon.MagicStone.Red.1'] = '攻擊力等級+1.5';
  manuallyChanged.values['Weapon.MagicStone.Yellow.1'] = '致命一擊傷害+1.7%';
  const custom = projectDamage(data, manuallyChanged).result.attributes.stats;
  assert.equal(custom.attackLevel.finalTotal, result.attributes.stats.attackLevel.finalTotal - 0.5);
  assert.equal(custom.doubleAttackPct.finalTotal, result.attributes.stats.doubleAttackPct.finalTotal - 1.5);
  assert.equal(custom.critDamagePct.finalTotal, result.attributes.stats.critDamagePct.finalTotal + 1.7);
});

test('被侵蝕的荊棘角保留310秒Buff週期乘算與適應力，動作速度只作選項說明', async () => {
  const [data, sourceState] = await Promise.all([
    loadData(),
    readJson('examples/public-example-2026-09-28.json'),
  ]);
  const base = projectDamage(data, sourceState).result;
  const baseProjection = projectAttributes(data, sourceState);
  const previousFaceTop = baseProjection.calculationSources.shared.find(source => source.sourceId === 'simulator:Accessory.FaceTop');
  const previousMultiplicativePct = previousFaceTop?.stats.multiplicativeDamagePct ?? 0;
  const equippedState = structuredClone(sourceState);
  equippedState.values['Accessory.FaceTop'] = '被侵蝕的荊棘角';

  const formulaPct = (0.04 * (5 / 310) + 0.08 * (5 / 310) + ((1 + 0.12) * (1 + 0.03) - 1) * (300 / 310)) * 100;
  const equippedProjection = projectAttributes(data, equippedState);
  const contribution = equippedProjection.calculationSources.shared.find(source => source.sourceId === 'simulator:Accessory.FaceTop');
  assert.ok(contribution);
  assert.equal(contribution.stats.adaptabilityPct, 3);
  assert.equal(Object.hasOwn(contribution.stats, 'actionSpeedPct'), false);
  assert.equal(contribution.stats.multiplicativeDamagePct, 15.0580645161291);

  const equipped = projectDamage(data, equippedState).result;
  assert.equal(Object.hasOwn(equipped.attributes.stats, 'actionSpeedPct'), false);
  assert.equal(equipped.attributes.stats.allSkillDamagePct.finalTotal, base.attributes.stats.allSkillDamagePct.finalTotal);
  assert.equal(equipped.attributes.stats.doubleAttackPct.finalTotal, base.attributes.stats.doubleAttackPct.finalTotal);
  const expectedProduct = base.generalMultiplicativeDamage.value / (1 + previousMultiplicativePct / 100) * (1 + formulaPct / 100);
  assert.ok(Math.abs(equipped.generalMultiplicativeDamage.value - expectedProduct) < 1e-12);

  const item = data.catalogs['equipment/accessories.json'].items.find(entry => entry.name === '被侵蝕的荊棘角');
  assert.equal(item.appraisal.canAppraise, false);
  assert.match(item.description, /使用特殊主動技能時/);
  assert.equal(item.pickerDescription, '動作速度 3%');

});


test('奇巧幻術左五只聚合一次，五個右冰部位及混搭套效精確套用', async () => {
  const [data, sample] = await Promise.all([loadData(), readJson('examples/public-example-2026-09-28.json')]);
  const { upgradeCatalogState } = await import('../dist/frontend/legacy-catalog.js');
  const { createCatalogIndex } = await import('../dist/frontend/catalog-index.js');
  const id = 'ice-series-13';
  const left = 'left-ice-4f1d52beefd9';
  const leftStats = { physicalAttack: 250, magicalAttack: 250, critRatePct: 17.5, extremizationPct: 11.5,
    polarizationPct: 5, bleedDamagePct: 5, strongerPct: 5, heatPct: 5, fullHealthKillDamagePct: 5 };
  const parts = [
    ['weapon', 'right-ice-6da74d3f9427', 200, { fullHealthKillDamagePct: 5 }],
    ['bottom', 'right-ice-15ebcd92a8d0', 30, { adaptabilityPct: 2 }],
    ['faceBottom', 'right-ice-1a69c9c9846a', 30, { fullHealthKillDamagePct: 2 }],
    ['arm', 'right-ice-1912df7cd57f', 30, { bleedDamagePct: 2 }],
    ['necklace', 'right-ice-0f20d3cb5253', 50, { polarizationPct: 2, fullHealthKillDamagePct: 3 }],
  ];
  const right = data.mapping.selections.filter(entry => entry.catalogFile === 'equipment/right-ice.json');
  assert.equal(right.length, 12);
  const index = createCatalogIndex(data);
  assert.equal(data.layout.slots.filter(slot => slot.selectionField === 'Left.Ice.Set').length, 5);
  assert.equal(data.catalogs['equipment/left-ice.json'].items[0].id, left);
  const seed = upgradeCatalogState(sample);
  for (const field of [...right.map(entry => entry.selectionField), ...data.rightIceSets.selectionFields, 'Left.Ice.Set']) delete seed.values[field];
  const [setField, alternateSetField] = data.rightIceSets.selectionFields;
  const values = { ...seed.values, 'Left.Ice.Set': left, [setField]: id };
  const setSources = state => projectAttributes(data, state).calculationSources.shared.filter(source => source.sourceId.startsWith('right-ice-set-effects-'));
  const declared = data.catalogs['equipment/right-ice.json'].items.filter(item => item.seriesId === id);
  assert.deepEqual(declared.map(item => item.id).sort(), parts.map(([,itemId]) => itemId).sort());
  const tier2 = { polarizationPct: 5, bleedDamagePct: 5 };
  const tiers = [
    [],
    [],
    [{ sourceId: 'right-ice-set-effects-cc5ce810097f', stats: tier2 }],
    ...Array.from({ length: 3 }, () => [{ sourceId: 'right-ice-set-effects-ff89e11588a1', stats: { ...tier2, strongerPct: 10, heatPct: 10 } }]),
  ];
  assert.deepEqual(setSources({ ...seed, values }), tiers[0]);
  for (const [i, [slot, itemId, attack, stats]] of parts.entries()) {
    const field = right.find(entry => entry.slotId === slot).selectionField;
    assert.deepEqual(right.filter(entry => index.resolveFieldChoices(entry.selectionField, {}).includes(itemId)).map(entry => entry.selectionField), [field]);
    values[field] = itemId;
    const source = projectAttributes(data, { ...seed, values }).calculationSources.shared.find(row => row.sourceId === 'simulator:' + field);
    assert.deepEqual(source?.stats, { physicalAttack: attack, magicalAttack: attack, ...stats });
    assert.deepEqual(setSources({ ...seed, values }), tiers[i + 1], i + 1 + ' 件');
  }
  const loaded = { ...seed, values };
  assert.deepEqual(setSources({ ...loaded, values: { ...values, [setField]: '' } }), []);
  const rightFields = right.filter(entry => parts.some(([slot]) => slot === entry.slotId)).map(entry => 'simulator:' + entry.selectionField);
  const relevant = projectAttributes(data, loaded).calculationSources.shared.filter(source =>
    rightFields.includes(source.sourceId) || source.sourceId === 'simulator:Left.Ice.Set' || source.sourceId === tiers[5][0].sourceId);
  assert.deepEqual(relevant.filter(source => source.sourceId === 'simulator:Left.Ice.Set').map(source => source.stats), [leftStats]);
  const combined = {};
  for (const { stats } of relevant) for (const [key, value] of Object.entries(stats)) combined[key] = (combined[key] ?? 0) + value;
  assert.deepEqual(combined, { ...leftStats, physicalAttack: 590, magicalAttack: 590, adaptabilityPct: 2,
    polarizationPct: 12, bleedDamagePct: 12, fullHealthKillDamagePct: 15, strongerPct: 15, heatPct: 15 });
  for (const type of ['physical', 'magical']) {
    const Job = data.classes.classes.find(entry => entry.attackType === type).id;
    const before = projectDamage(data, { ...seed, Job }).result;
    const after = projectDamage(data, { ...loaded, Job }).result;
    assert.equal(after.attack.attackType, type);
    assert.equal(after.attack.selectedAttack - before.attack.selectedAttack, 590);
  }
  const mask = 'ice-series-11';
  const mixedValues = { ...values, [alternateSetField]: mask };
  for (const mapping of right.filter(entry => ['bottom', 'faceBottom'].includes(entry.slotId))) {
    mixedValues[mapping.selectionField] = data.catalogs['equipment/right-ice.json'].items.find(item => item.seriesId === mask && item.slotId === mapping.slotId).id;
  }
  assert.deepEqual(setSources({ ...seed, values: mixedValues }), [...tiers[3], {
    sourceId: 'right-ice-set-effects-0f6e4a7c77c3', stats: { polarizationPct: 3, bleedDamagePct: 3 },
  }]);
});
