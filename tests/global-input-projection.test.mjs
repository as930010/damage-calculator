import { readReferenceJson as readJson } from './balance-reference.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import publishedPassives from './fixtures/class-damage-passives-v6.03.09.json' with { type: 'json' };
import { projectAttributes, projectCombatRates, projectDamage, resolveLoadoutSources } from '../dist/frontend/projection.js';
import { criticalTierRate, extremizationTierRate } from '../dist/calculation/probability.js';
import { parseState } from '../dist/frontend/state.js';
import { calculateProductStat } from '../dist/calculation/multiplicative.js';
import { sourceLabel } from '../dist/frontend/source-labels.js';
import { normalizePortraitAwakeningSplit } from '../dist/frontend/state.js';
import { resolveInnerwearSources } from '../dist/calculation/innerwear.js';
import { resolveMasterBeastEffects, resolveRightIceSetEffects, resolveSpiritRecordEffects, resolveSpiritRecordSelections } from '../dist/calculation/equipment-effects.js';


async function loadData() {
  const [layout, classes, attributes, parameters, mapping, attack, innerwear, nephronArmor, appraisals, chips,
    chipSlots, circuits, transformations, growth, weaponAppraisals, weaponGrades, giantStones, accessoryEffects, classCombatEffects,
    classDamagePassives, combatRateSources, simulatorInputs, rightIceSets, resonance, raidSets, atma,
    masterBeast, spiritRecord, otherEffects, pets, colorSetEffects] = await Promise.all([
    readJson('equipment-layout.json'), readJson('classes.json'), readJson('attributes.json'), readJson('parameters.json'),
    readJson('simulator-equipment-mapping.json'), readJson('attack-parameters.json'),
    readJson('innerwear-rules.json'), readJson('nephron-armor-rules.json'), readJson('armor-appraisals.json'), readJson('equipment/chips.json'),
    readJson('chip-slots.json'), readJson('circuit-board-rules.json'), readJson('weapon-transformations.json'),
    readJson('weapon-growth.json'), readJson('weapon-appraisals.json'), readJson('weapon-grade-options.json'), readJson('giant-magic-stones.json'),
    readJson('accessory-special-effects.json'),
    readJson('class-combat-effects.json'), readJson('class-damage-passives.json'), readJson('combat-rate-source-rules.json'),
    readJson('simulator-input-options.json'), readJson('equipment/right-ice-set-effects.json'), readJson('resonance-effects.json'),
    readJson('raid-set-effects.json'), readJson('atma-effects.json'), readJson('master-beast-effects.json'),
    readJson('spirit-record-effects.json'), readJson('other-effect-options.json'), readJson('pet-effects.json'), readJson('color-set-effects.json'),
  ]);
  const catalogFiles = [...new Set([...mapping.selections.map(entry => entry.catalogFile), mapping.magicStoneSelections.catalogFile])];
  const catalogs = Object.fromEntries(await Promise.all(catalogFiles.map(async file => [file, await readJson(file)])));
  return { layout, classes, attributes, parameters, mapping, attack, innerwear, nephronArmor, appraisals, chips, chipSlots,
    circuits, transformations, growth, weaponAppraisals, weaponGrades, giantStones, accessoryEffects, classCombatEffects, classDamagePassives,
    combatRateSources, simulatorInputs, rightIceSets, resonance, raidSets, atma, masterBeast, spiritRecord,
    otherEffects, pets, colorSetEffects, catalogs };
}

function enableSelectedAccessoryAppraisals(data, values) {
  const catalog = data.catalogs['equipment/accessories.json'];
  for (const group of data.accessoryEffects.groups) {
    const name = values[group.selectionField];
    const item = catalog.items.find(entry => entry.slotId === group.slotId && entry.name === name);
    if (item) item.appraisal = { canAppraise: true, effectCount: group.inputFields.length };
  }
}

test('巨型魔力石新增選項會分別增加雙攻%與攻擊力等級', async () => {
  const data = await loadData();
  const baseState = { schemaVersion: 3, Job: 'KE', values: {}, lowerwearAlternativeEnabled: false };
  const base = projectAttributes(data, baseState);
  const cases = [
    ['攻擊力+5%', 'doubleAttackPct', 5],
    ['攻擊力等級+6', 'attackLevel', 6],
  ];

  for (const [option, stat, expectedIncrease] of cases) {
    const values = { ...baseState.values, 'Weapon.GiantStone.1': option };
    const actual = projectAttributes(data, { ...baseState, values });
    assert.equal(actual.stats[stat].finalTotal - base.stats[stat].finalTotal, expectedIncrease);
  }
});

test('內裝左四件強化 Lv.8 至 Lv.13 的四種效果正確套用', async () => {
  const data = await loadData();
  for (const [level, expectedDamagePct, expectedCritPct, expectedSkillDamagePct, expectedExtremizationPct] of [
    [8, 10, 10, 40, 10],
    [9, 11, 11, 45, 11],
    [10, 12, 12, 50, 12],
    [11, 13, 13, 55, 13],
    [12, 14, 14, 60, 14],
    [13, 15, 15, 65, 15],
  ]) {
    const values = {
      'Weapon.ENHC': 'Lv.8',
      'Left.Armor.Upper.ENHC': 'Lv.' + level,
      'Left.Armor.Bottom.ENHC': 'Lv.' + level,
      'Left.Armor.Gloves.ENHC': 'Lv.' + level,
      'Left.Armor.Shoes.ENHC': 'Lv.' + level,
      'Left.Armor.Upper.FORGE': 0,
      'Left.Armor.Bottom.FORGE': 0,
      'Left.Armor.Gloves.FORGE': 0,
      'Left.Armor.Shoes.FORGE': 0,
    };
    const result = projectDamage(data, {
      schemaVersion: 2, Job: 'KE', values, lowerwearAlternativeEnabled: false,
    }).result;
    const upper = result.generalMultiplicativeDamage.factors.find(effect => effect.sourceId === 'innerwear:upper');
    const lowerwearCrit = result.combatRates.critRate.multipliers.find(effect => effect.sourceId === 'lowerwear-crit-rate-enhancement');
    const gloveSkillDamage = result.attributes.stats.allSkillDamagePct.sharedSources.find(source => source.sourceId === 'innerwear:gloves');
    const shoeExtremization = result.combatRates.extremization.multipliers.find(effect => effect.sourceId === 'shoes-extremization-enhancement');

    assert.ok(upper, 'missing upper damage multiplier at Lv.' + level);
    assert.equal(upper.valuePct, expectedDamagePct, 'upper damage bonus at Lv.' + level);
    assert.equal(upper.factor, 1 + expectedDamagePct / 100, 'upper damage factor at Lv.' + level);
    assert.ok(lowerwearCrit, 'missing lowerwear crit multiplier at Lv.' + level);
    assert.equal(lowerwearCrit.valuePct, expectedCritPct, 'lowerwear crit bonus at Lv.' + level);
    assert.equal(lowerwearCrit.factor, 1 + expectedCritPct / 100, 'lowerwear crit factor at Lv.' + level);
    assert.ok(gloveSkillDamage, 'missing glove skill-damage source at Lv.' + level);
    assert.equal(gloveSkillDamage.valuePct, expectedSkillDamagePct, 'glove skill damage at Lv.' + level);
    assert.ok(shoeExtremization, 'missing shoe extremization multiplier at Lv.' + level);
    assert.equal(shoeExtremization.valuePct, expectedExtremizationPct, 'shoe extremization bonus at Lv.' + level);
    assert.equal(shoeExtremization.factor, 1 + expectedExtremizationPct / 100, 'shoe extremization factor at Lv.' + level);
  }
});

test('JSON 選擇的全域來源進入角色彙總與最終傷害流程', async () => {
  const data = await loadData();
  const baseValues = { "Weapon.ENHC": 'Lv.8', "Left.Armor.Upper.ENHC": 'Lv.8', "Left.Armor.Bottom.ENHC": 'Lv.8', "Left.Armor.Gloves.ENHC": 'Lv.8', "Left.Armor.Shoes.ENHC": 'Lv.8', "Left.Armor.Upper.FORGE": 0, "Left.Armor.Bottom.FORGE": 0, "Left.Armor.Gloves.FORGE": 0, "Left.Armor.Shoes.FORGE": 0 };
  const base = projectDamage(data, { schemaVersion: 2, Job: 'KE', values: baseValues, lowerwearAlternativeEnabled: false }).result;
  const values = {
    ...baseValues,
    "Effect.Title": 'Dogma', "Effect.Emblem": '有', "Effect.Consumable": '適應靈藥', "Effect.Environment": '集合地', "Peak.Option": '精神挑戰者', "Effect.PortraitAwakening.TranscendenceSkillDamagePct": 5, "Pet.Passive": '致命一擊+4%', "MasterBeast.OverallPotential": 'Boss傷害+1%',
    "Ice.Weapon.Set": '騎士團', "Right.Ice.WeaponAccessory": '騎士團', "Right.Ice.FaceTop": '騎士團',
    "Accessory.FaceMiddle": '亞特瑪臉中', "Accessory.FaceBottom": '亞特瑪臉下', "Accessory.Arm": '亞特瑪手臂', "Accessory.Necklace": '亞特瑪項鍊', "Atma.Element": '草木', "Atma.Color": '米色',
    "GuildFountain.Stage2": '致命一擊+3%', "GuildFountain.Stage3": '雙攻+0.6%', "GuildFountain.Stage4": '強者+3%', "Resonance.AllATK.Points": 1, "Resonance.TranscendenceSkillDMG.Points": 10, "Resonance.Polarization.Points": 10, "Resonance.BossDMG.Points": 10, "Resonance.Adapt.Points": 10,
    "MasterBeast.Head.Option1": '致命一擊8%', "MasterBeast.Head.Option2": '極大化8%', "MasterBeast.Head.CustomAttribute": '致命一擊', "MasterBeast.Head.CustomValue": 5, "MasterBeast.Necklace.CustomAttribute": '超越技傷%', "MasterBeast.Necklace.CustomValue": 5,
    "MasterBeast.Ring1.CustomAttribute": '雙攻%', "MasterBeast.Ring1.CustomValue": 1.5, "MasterBeast.Ring2.CustomAttribute": '無視防禦%', "MasterBeast.Ring2.CustomValue": 2, "MasterBeast.Head.Mirror.1.Attribute": '所有技能傷害%', "MasterBeast.Head.Mirror.1.Value": 0.01,
    "SpiritRecord.Class.1": 'KE', "SpiritRecord.Class.2": 'AS', "SpiritRecord.Class.3": 'AN',
  };
  const withEffects = projectDamage(data, { schemaVersion: 2, Job: 'KE', values, lowerwearAlternativeEnabled: false }).result;
  const withoutBinaryEffects = projectDamage(data, { schemaVersion: 2, Job: 'KE', values: { ...values, "Effect.Emblem": '沒有', "Effect.PortraitAwakening.TranscendenceSkillDamagePct": '' }, lowerwearAlternativeEnabled: false }).result;
  const withoutSpiritRecords = projectDamage(data, { schemaVersion: 2, Job: 'KE', values: { ...values, "SpiritRecord.Class.1": '', "SpiritRecord.Class.2": '', "SpiritRecord.Class.3": '' }, lowerwearAlternativeEnabled: false }).result;

  assert.ok(Math.abs(base.generalMultiplicativeDamage.value - 1.144) < 1e-12);
  assert.ok(Math.abs(withEffects.generalMultiplicativeDamage.value - 1.43) < 1e-12);
  assert.equal(withEffects.attributes.stats.superAdaptabilityPct.finalTotal - withoutBinaryEffects.attributes.stats.superAdaptabilityPct.finalTotal, 3);
  assert.equal(withEffects.attributes.stats.transcendenceSkillDamagePct.finalTotal - withoutBinaryEffects.attributes.stats.transcendenceSkillDamagePct.finalTotal, 5);
  assert.equal(withEffects.multiplicativeCritDamage.value, withoutBinaryEffects.multiplicativeCritDamage.value);
  assert.ok(withEffects.attributes.stats.adaptabilityPct.finalTotal > base.attributes.stats.adaptabilityPct.finalTotal);
  assert.ok(withEffects.attributes.stats.critRatePct.finalTotal > base.attributes.stats.critRatePct.finalTotal);
  assert.ok(withEffects.attributes.stats.doubleAttackPct.finalTotal > base.attributes.stats.doubleAttackPct.finalTotal);
  assert.ok(withEffects.attributes.stats.bossDamagePct.finalTotal > base.attributes.stats.bossDamagePct.finalTotal);
  assert.ok(withEffects.attributes.stats.transcendenceSkillDamagePct.finalTotal > base.attributes.stats.transcendenceSkillDamagePct.finalTotal);
  assert.ok(withEffects.attributes.stats.allSkillDamagePct.finalTotal > base.attributes.stats.allSkillDamagePct.finalTotal);
  assert.equal(withEffects.attributes.stats.allSkillDamagePct.finalTotal - withoutSpiritRecords.attributes.stats.allSkillDamagePct.finalTotal, 3);
  assert.ok(withEffects.attributes.conditionalDamage.strongerPct > base.attributes.conditionalDamage.strongerPct);
  assert.ok(withEffects.multiplicativeCritDamage.value > base.multiplicativeCritDamage.value);
  assert.ok(withEffects.finalDamage.finalDamage > base.finalDamage.finalDamage);
});

test('格雷特的勳章不可鑑定並正確套用及卸除基本屬性', async () => {
  const data = await loadData();
  const medal = data.catalogs['equipment/accessories.json'].items.find(item => item.name === '格雷特的勳章');
  assert.ok(medal);
  assert.equal(medal.slotId, 'earring');
  assert.deepEqual(medal.stats, { adaptabilityPct: 2, critDamagePct: 3, multiplicativeDamagePct: 6 });
  assert.deepEqual(medal.appraisal, { canAppraise: false, effectCount: 0 });

  const baseValues = {
    'Weapon.ENHC': 'Lv.8', 'Left.Armor.Upper.ENHC': 'Lv.8', 'Left.Armor.Bottom.ENHC': 'Lv.8',
    'Left.Armor.Gloves.ENHC': 'Lv.8', 'Left.Armor.Shoes.ENHC': 'Lv.8',
    'Left.Armor.Upper.FORGE': 0, 'Left.Armor.Bottom.FORGE': 0,
    'Left.Armor.Gloves.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0,
  };
  const stateFor = earring => ({ schemaVersion: 3, Job: 'KE', values: { ...baseValues, 'Accessory.Earring': earring }, lowerwearAlternativeEnabled: false });
  const base = projectDamage(data, stateFor('')).result;
  const equipped = projectDamage(data, stateFor(medal.name)).result;
  const removed = projectDamage(data, stateFor('')).result;
  assert.ok(base && equipped && removed);
  assert.equal(equipped.attributes.stats.adaptabilityPct.finalTotal - base.attributes.stats.adaptabilityPct.finalTotal, 2);
  assert.equal(equipped.attributes.stats.critDamagePct.finalTotal - base.attributes.stats.critDamagePct.finalTotal, 3);
  const effect = equipped.generalMultiplicativeDamage.factors.find(entry => entry.sourceId === 'simulator:Accessory.Earring');
  assert.equal(effect?.valuePct, 6);
  assert.equal(effect?.factor, 1.06);
  assert.equal(removed.generalMultiplicativeDamage.value, base.generalMultiplicativeDamage.value);
  assert.equal(removed.attributes.stats.adaptabilityPct.finalTotal, base.attributes.stats.adaptabilityPct.finalTotal);
  assert.equal(removed.attributes.stats.critDamagePct.finalTotal, base.attributes.stats.critDamagePct.finalTotal);
  assert.equal(removed.generalMultiplicativeDamage.factors.some(entry => entry.sourceId === 'simulator:Accessory.Earring'), false);
});

test('立繪、覺醒輸入任一技傷比例後會互補至5%，並套用至正確屬性', async () => {
  const data = await loadData();
  const loadout = {
    schemaVersion: 3, Job: 'KE', lowerwearAlternativeEnabled: false, transcendenceSkillDamageSharePct: 40,
    values: {
      'Weapon.ENHC': 'Lv.8',
      'Left.Armor.Upper.ENHC': 'Lv.8', 'Left.Armor.Bottom.ENHC': 'Lv.8',
      'Left.Armor.Gloves.ENHC': 'Lv.8', 'Left.Armor.Shoes.ENHC': 'Lv.8',
      'Left.Armor.Upper.FORGE': 0, 'Left.Armor.Bottom.FORGE': 0,
      'Left.Armor.Gloves.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0,
    },
  };
  const baseline = projectDamage(data, loadout).result;
  const values = {
    ...loadout.values,
    [data.otherEffects.portraitAwakening.strongSettingKey]: 2,
    [data.otherEffects.portraitAwakening.transcendenceSettingKey]: 3,
  };
  const result = projectDamage(data, { ...loadout, values }).result;
  const expectedStrong = baseline.attributes.stats.strongSkillDamagePct.finalTotal + 2;
  const expectedTranscendence = baseline.attributes.stats.transcendenceSkillDamagePct.finalTotal + 3;
  const expectedFactor = (1 + expectedTranscendence / 100) * 0.4 + (1 + expectedStrong / 100) * 0.6;

  assert.equal(result.attributes.stats.strongSkillDamagePct.finalTotal, expectedStrong);
  assert.equal(result.attributes.stats.transcendenceSkillDamagePct.finalTotal, expectedTranscendence);
  assert.ok(Math.abs(result.finalDamage.skillDamageWeighting.combinedFactor - expectedFactor) < 1e-12);
  const singleInput = projectDamage(data, { ...loadout, values: {
    ...loadout.values,
    [data.otherEffects.portraitAwakening.strongSettingKey]: 3,
  } }).result;
  assert.equal(singleInput.attributes.stats.strongSkillDamagePct.finalTotal, baseline.attributes.stats.strongSkillDamagePct.finalTotal + 3);
  assert.equal(singleInput.attributes.stats.transcendenceSkillDamagePct.finalTotal, baseline.attributes.stats.transcendenceSkillDamagePct.finalTotal + 2);
  assert.throws(() => projectAttributes(data, { ...loadout, values: {
    ...loadout.values,
    [data.otherEffects.portraitAwakening.strongSettingKey]: 2,
    [data.otherEffects.portraitAwakening.transcendenceSettingKey]: 4,
  } }), /合計必須為 5/);
  assert.throws(() => projectAttributes(data, { ...loadout, values: {
    ...loadout.values,
    [data.otherEffects.portraitAwakening.strongSettingKey]: 1.5,
  } }), /正整數/);
});

test('立繪、覺醒比例載入時預設超越5%，並依單欄輸入互補', () => {
  assert.deepEqual(normalizePortraitAwakeningSplit(undefined, undefined), {
    strongSkillDamagePct: 0, transcendenceSkillDamagePct: 5,
  });
  assert.deepEqual(normalizePortraitAwakeningSplit(3, undefined), {
    strongSkillDamagePct: 3, transcendenceSkillDamagePct: 2,
  });
  assert.deepEqual(normalizePortraitAwakeningSplit(undefined, 4), {
    strongSkillDamagePct: 1, transcendenceSkillDamagePct: 4,
  });
  assert.deepEqual(normalizePortraitAwakeningSplit(0, 5), {
    strongSkillDamagePct: 0, transcendenceSkillDamagePct: 5,
  });
});

test('亞特瑪新增的強烈與強烈/超越魔法石選項依防具、武器套用正確屬性', async () => {
  const data = await loadData();
  const magicStones = data.catalogs['equipment/magic-stones.json'].items;
  for (const removedId of [
    'magic-stone-atma-transcendence-skill-damage-2-4',
    'magic-stone-atma-strong-skill-damage-2-4',
    'magic-stone-atma-strong-transcendence-skill-damage-15-3',
  ]) {
    assert.equal(magicStones.some(entry => entry.id === removedId), false, removedId + ' must be removed');
  }
  const atmaNames = magicStones.filter(entry => entry.id.startsWith('magic-stone-atma-')).map(entry => entry.name);
  assert.ok(atmaNames.indexOf('亞特瑪強烈技傷 2.5/5%') < atmaNames.indexOf('亞特瑪超越技傷'));
  const baseValues = {
    'Weapon.ENHC': 'Lv.8',
    'Left.Armor.Upper.ENHC': 'Lv.8', 'Left.Armor.Bottom.ENHC': 'Lv.8',
    'Left.Armor.Gloves.ENHC': 'Lv.8', 'Left.Armor.Shoes.ENHC': 'Lv.8',
    'Left.Armor.Upper.FORGE': 0, 'Left.Armor.Bottom.FORGE': 0,
    'Left.Armor.Gloves.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0,
  };
  const baseline = projectDamage(data, {
    schemaVersion: 2,
    Job: 'KE',
    values: { ...baseValues, 'Costume.MagicStone': '', 'Weapon.MagicStone.1': '' },
    lowerwearAlternativeEnabled: false,
  }).result;
  const cases = [
    { itemId: 'magic-stone-atma-transcendence-skill-damage', armor: [2.5, 0], weapon: [5, 0] },
    { itemId: 'magic-stone-atma-strong-skill-damage-25-5', armor: [0, 2.5], weapon: [0, 5] },
    { itemId: 'magic-stone-atma-strong-transcendence-skill-damage-2-4', armor: [2, 2], weapon: [4, 4] },
  ];

  for (const { itemId, armor, weapon } of cases) {
    const item = data.catalogs['equipment/magic-stones.json'].items.find(entry => entry.id === itemId);
    assert.ok(item, itemId + ' must exist in the active magic-stone catalog');
    const result = projectDamage(data, {
      schemaVersion: 2,
      Job: 'KE',
      values: {
        ...baseValues,
        'Costume.MagicStone': item.targetApplications.armor.sourceName,
        'Weapon.MagicStone.1': item.targetApplications.weapon.sourceName,
      },
      lowerwearAlternativeEnabled: false,
    }).result;
    const expectedTranscendence = baseline.attributes.stats.transcendenceSkillDamagePct.finalTotal + armor[0] + weapon[0];
    const expectedStrong = baseline.attributes.stats.strongSkillDamagePct.finalTotal + armor[1] + weapon[1];
    assert.equal(result.attributes.stats.transcendenceSkillDamagePct.finalTotal, expectedTranscendence, itemId + ' transcendence');
    assert.equal(result.attributes.stats.strongSkillDamagePct.finalTotal, expectedStrong, itemId + ' strong');
    assert.equal(result.finalDamage.skillDamageWeighting.transcendenceFactor, 1 + expectedTranscendence / 100, itemId + ' transcendence factor');
    assert.equal(result.finalDamage.skillDamageWeighting.strongFactor, 1 + expectedStrong / 100, itemId + ' strong factor');
    assert.equal(result.finalDamage.skillDamageWeighting.combinedFactor, 1 + expectedTranscendence / 100, itemId + ' default 100% transcendence share');
  }
});

test('戒指B的強烈技術戒指、通用技術戒指效果與互斥欄位正確', async () => {
  const data = await loadData();
  const accessories = data.catalogs['equipment/accessories.json'].items;
  const byName = name => accessories.find(item => item.name === name);
  const strongRing = byName('強烈的技術戒指');
  const transcendentRing = byName('超越的技術戒指');
  const strongWarriorRing = byName('強烈鬥士的技術戒指');
  const transcendentWarriorRing = byName('超越鬥士的技術戒指');
  const technicalRing = byName('技術的戒指');

  assert.ok(strongRing);
  assert.ok(transcendentRing);
  assert.ok(strongWarriorRing);
  assert.ok(transcendentWarriorRing);
  assert.ok(technicalRing);
  const ringBNames = accessories.filter(item => item.slotId === 'ringB').map(item => item.name);
  assert.ok(ringBNames.indexOf('強烈的技術戒指') < ringBNames.indexOf('超越的技術戒指'));
  assert.ok(ringBNames.indexOf('強烈鬥士的技術戒指') < ringBNames.indexOf('超越鬥士的技術戒指'));
  assert.deepEqual(strongRing.stats, { strongSkillDamagePct: 20 });
  assert.deepEqual(strongWarriorRing.stats, {
    doubleAttackPct: 0.5,
    critRatePct: 1,
    strongSkillDamagePct: 20,
  });
  assert.equal(strongWarriorRing.appraisal.canAppraise, transcendentWarriorRing.appraisal.canAppraise);
  assert.equal(strongWarriorRing.appraisal.effectCount, transcendentWarriorRing.appraisal.effectCount);
  assert.deepEqual(technicalRing.stats, {
    transcendenceSkillDamagePct: 20,
    strongSkillDamagePct: 20,
  });

  const ringBSelections = data.mapping.selections.filter(entry => entry.slotId === 'ringB');
  assert.deepEqual(ringBSelections.map(entry => entry.selectionField), ['Accessory.Ring2']);
  const {createCatalogIndex} = await import('../dist/frontend/catalog-index.js');
  const choices = createCatalogIndex(data).resolveFieldChoices('Accessory.Ring2', {});
  assert.ok(choices.includes(strongRing.id));
  assert.ok(choices.includes(strongWarriorRing.id));

  const baseValues = {
    'Weapon.ENHC': 'Lv.8',
    'Left.Armor.Upper.ENHC': 'Lv.8', 'Left.Armor.Bottom.ENHC': 'Lv.8',
    'Left.Armor.Gloves.ENHC': 'Lv.8', 'Left.Armor.Shoes.ENHC': 'Lv.8',
    'Left.Armor.Upper.FORGE': 0, 'Left.Armor.Bottom.FORGE': 0,
    'Left.Armor.Gloves.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0,
  };
  const baseline = projectDamage(data, {
    schemaVersion: 2,
    Job: 'KE',
    values: { ...baseValues, 'Accessory.Ring2': '' },
    lowerwearAlternativeEnabled: false,
  }).result;
  for (const [name, item] of [
    ['強烈的技術戒指', strongRing],
    ['強烈鬥士的技術戒指', strongWarriorRing],
    ['技術的戒指', technicalRing],
  ]) {
    const result = projectDamage(data, {
      schemaVersion: 2,
      Job: 'KE',
      values: { ...baseValues, 'Accessory.Ring2': name },
      lowerwearAlternativeEnabled: false,
    }).result;
    assert.equal(
      result.attributes.stats.strongSkillDamagePct.finalTotal - baseline.attributes.stats.strongSkillDamagePct.finalTotal,
      item.stats.strongSkillDamagePct ?? 0,
      name + ' strong skill damage',
    );
    assert.equal(
      result.attributes.stats.transcendenceSkillDamagePct.finalTotal - baseline.attributes.stats.transcendenceSkillDamagePct.finalTotal,
      item.stats.transcendenceSkillDamagePct ?? 0,
      name + ' transcendence skill damage',
    );
  }
});

test('結果屬性卡片按 Boss、兩極化、所有技能；強烈、超越、流血順序排列', async () => {
  const data = await loadData();
  const keys = data.attributes.attributes.map(attribute => attribute.key);
  const bossIndex = keys.indexOf('bossDamagePct');
  assert.deepEqual(keys.slice(bossIndex, bossIndex + 6), [
    'bossDamagePct',
    'polarizationPct',
    'allSkillDamagePct',
    'strongSkillDamagePct',
    'transcendenceSkillDamagePct',
    'bleedDamagePct',
  ]);
});

test('幻影面紗右冰戒指同步提供相同百分比的超越與強烈技傷', async () => {
  const data = await loadData();
  const baseValues = {
    'Weapon.ENHC': 'Lv.8',
    'Left.Armor.Upper.ENHC': 'Lv.8', 'Left.Armor.Bottom.ENHC': 'Lv.8',
    'Left.Armor.Gloves.ENHC': 'Lv.8', 'Left.Armor.Shoes.ENHC': 'Lv.8',
    'Left.Armor.Upper.FORGE': 0, 'Left.Armor.Bottom.FORGE': 0,
    'Left.Armor.Gloves.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0,
  };
  const baseline = projectDamage(data, {
    schemaVersion: 2,
    Job: 'KE',
    values: baseValues,
    lowerwearAlternativeEnabled: false,
  }).result;
  const result = projectDamage(data, {
    schemaVersion: 2,
    Job: 'KE',
    values: { ...baseValues, 'Right.Ice.Ring': '幻影面紗' },
    lowerwearAlternativeEnabled: false,
  }).result;

  assert.equal(result.attributes.stats.transcendenceSkillDamagePct.finalTotal - baseline.attributes.stats.transcendenceSkillDamagePct.finalTotal, 3);
  assert.equal(result.attributes.stats.strongSkillDamagePct.finalTotal - baseline.attributes.stats.strongSkillDamagePct.finalTotal, 3);
});

test('武器等級、飾品倍率與聖獸指環選項依各自公式映射', async () => {
  const data = await loadData();
  const baseValues = { "Weapon.ENHC": 'Lv.8', "Left.Armor.Upper.ENHC": 'Lv.8', "Left.Armor.Bottom.ENHC": 'Lv.8', "Left.Armor.Gloves.ENHC": 'Lv.8', "Left.Armor.Shoes.ENHC": 'Lv.8', "Left.Armor.Upper.FORGE": 0, "Left.Armor.Bottom.FORGE": 0, "Left.Armor.Gloves.FORGE": 0, "Left.Armor.Shoes.FORGE": 0,
    "Accessory.Top": '亞特瑪上衣 - 橘', "Accessory.FaceMiddle": '亞特瑪臉中', "Accessory.FaceBottom": '亞特瑪臉下', "Accessory.Arm": '亞特瑪手臂', "Accessory.Necklace": '亞特瑪項鍊', "Accessory.Ring1": '憤怒戒指', "Accessory.Ring2": '超越的技術戒指' };
  const baseline = projectDamage(data, { schemaVersion: 2, Job: 'KE', values: baseValues, lowerwearAlternativeEnabled: false }).result;
  const values = {
    ...baseValues, "Weapon.MagicStone.Grade": '深淵',
    "Accessory.Top": '亞特瑪上衣 - 橘', "Accessory.FaceMiddle": '亞特瑪臉中', "Accessory.FaceBottom": '亞特瑪臉下', "Accessory.Arm": '亞特瑪手臂', "Accessory.Necklace": '亞特瑪項鍊',
    "Accessory.Ring1": '憤怒戒指', "Accessory.Ring2": '超越的技術戒指',
    "Accessory.Top.Appraisal.1": '攻擊力+1%', "Accessory.FaceMiddle.Appraisal.1": '雙攻%', "Accessory.FaceMiddle.Appraisal.2": '致命一擊%', "Accessory.FaceBottom.Appraisal.1": '致命一擊%',
    "Accessory.Arm.Appraisal.2": '致命一擊%', "Accessory.Necklace.Appraisal.1": '致命一擊%', "Accessory.Ring1.Appraisal.1": '致命一擊+2%', "Accessory.Ring2.Appraisal.2": '極大化+2%',
    "MasterBeast.Ring1.Option1": '致命傷害+2%', "MasterBeast.Ring1.Option2": '適應力+1%', "MasterBeast.Ring2.Option1": '致命傷害+3%', "MasterBeast.Ring2.Option2": '適應力+1%',
  };
  enableSelectedAccessoryAppraisals(data, values);
  const result = projectDamage(data, { schemaVersion: 2, Job: 'KE', values, lowerwearAlternativeEnabled: false }).result;

  assert.equal(result.attributes.stats.doubleAttackPct.finalTotal - baseline.attributes.stats.doubleAttackPct.finalTotal, 34);
  assert.equal(result.attributes.stats.attackLevel.finalTotal - baseline.attributes.stats.attackLevel.finalTotal, 18);
  assert.equal(result.attributes.stats.critRatePct.finalTotal - baseline.attributes.stats.critRatePct.finalTotal, 8.5);
  assert.equal(result.attributes.stats.extremizationPct.finalTotal - baseline.attributes.stats.extremizationPct.finalTotal, 2);
  assert.equal(result.attributes.stats.critDamagePct.finalTotal - baseline.attributes.stats.critDamagePct.finalTotal, 5);
  assert.equal(result.attributes.stats.adaptabilityPct.finalTotal - baseline.attributes.stats.adaptabilityPct.finalTotal, 2);
});

test('大師聖獸固定效果、各顏色的精靈石套效與五種潛力來源分開處理', async () => {
  const data = await loadData();
  const baseValues = { "Weapon.ENHC": 'Lv.8', "Left.Armor.Upper.ENHC": 'Lv.8', "Left.Armor.Bottom.ENHC": 'Lv.8', "Left.Armor.Gloves.ENHC": 'Lv.8', "Left.Armor.Shoes.ENHC": 'Lv.8', "Left.Armor.Upper.FORGE": 0, "Left.Armor.Bottom.FORGE": 0, "Left.Armor.Gloves.FORGE": 0, "Left.Armor.Shoes.FORGE": 0 };
  const selectedPotential = { ...baseValues, "MasterBeast.OverallPotential": 'Boss傷害+15%' };
  const yellow = projectDamage(data, {
    schemaVersion: 2, Job: 'KE', values: selectedPotential, lowerwearAlternativeEnabled: false,
    masterBeastSpiritStoneColor: '黃',
  }).result;
  const green = projectDamage(data, {
    schemaVersion: 2, Job: 'KE', values: selectedPotential, lowerwearAlternativeEnabled: false,
    masterBeastSpiritStoneColor: '綠',
  }).result;
  const empty = projectDamage(data, {
    schemaVersion: 2, Job: 'KE', values: baseValues, lowerwearAlternativeEnabled: false,
    masterBeastSpiritStoneColor: '',
  }).result;

  const setStoneFactor = result => result.generalMultiplicativeDamage.factors.find(effect => effect.sourceId === data.masterBeast.armorSpiritStoneSetEffect.id)?.factor;
  assert.equal(setStoneFactor(yellow), 1.04);
  assert.equal(setStoneFactor(green), 1.04);
  assert.equal(yellow.attributes.stats.doubleAttackPct.finalTotal - green.attributes.stats.doubleAttackPct.finalTotal, 0);
  assert.equal(yellow.attributes.stats.doubleAttackPct.sharedSources.find(source => source.sourceId === 'fixed-effect:master-beast').valuePct, 3);
  assert.equal(yellow.attributes.stats.bossDamagePct.finalTotal - green.attributes.stats.bossDamagePct.finalTotal, 0);
  assert.equal(yellow.attributes.stats.bossDamagePct.sharedSources.find(source => source.sourceId === 'master-beast-potential:bossDamagePct').valuePct, 15);
  assert.equal(green.attributes.stats.doubleAttackPct.finalTotal, empty.attributes.stats.doubleAttackPct.finalTotal);
  assert.equal(green.attributes.stats.bossDamagePct.finalTotal - empty.attributes.stats.bossDamagePct.finalTotal, 15);
  assert.ok(yellow.combatRates.critRate.multipliers.some(source => source.sourceId === 'combat-rate:yellow-beast-stone' && source.factor === 1.08));
  assert.ok(yellow.combatRates.extremization.multipliers.some(source => source.sourceId === 'combat-rate:yellow-beast-stone' && source.factor === 1.08));
  assert.ok(!green.combatRates.critRate.multipliers.some(source => source.sourceId === 'combat-rate:yellow-beast-stone'));
  assert.ok(!green.combatRates.extremization.multipliers.some(source => source.sourceId === 'combat-rate:yellow-beast-stone'));
  assert.ok(resolveMasterBeastEffects(data.masterBeast, { overallOption: 'Boss傷害+15%' })
    .some(source => source.sourceId === 'master-beast-potential:bossDamagePct' && source.stats.bossDamagePct === 15));
});

test('右冰套效只計算使用者選取的套裝，效果依實際裝備件數判定', async () => {
  const data = await loadData();
  const baseValues = { "Weapon.ENHC": 'Lv.8', "Left.Armor.Upper.ENHC": 'Lv.8', "Left.Armor.Bottom.ENHC": 'Lv.8', "Left.Armor.Gloves.ENHC": 'Lv.8', "Left.Armor.Shoes.ENHC": 'Lv.8', "Left.Armor.Upper.FORGE": 0, "Left.Armor.Bottom.FORGE": 0, "Left.Armor.Gloves.FORGE": 0, "Left.Armor.Shoes.FORGE": 0 };
  const withoutSetEffects = structuredClone(data);
  for (const effect of withoutSetEffects.rightIceSets.effects) effect.active = false;
  const threePieceValues = { ...baseValues, "Ice.Weapon.Set": '騎士團', "Right.Ice.WeaponAccessory": '騎士團', "Right.Ice.FaceTop": '騎士團' };
  const fourPieceValues = { ...threePieceValues, "Right.Ice.FaceMiddle": '騎士團' };
  const unselectedThreePieces = projectDamage(data, { schemaVersion: 2, Job: 'KE', values: threePieceValues, lowerwearAlternativeEnabled: false }).result;
  const baselineThree = projectDamage(withoutSetEffects, { schemaVersion: 2, Job: 'KE', values: threePieceValues, lowerwearAlternativeEnabled: false }).result;
  const baselineFour = projectDamage(withoutSetEffects, { schemaVersion: 2, Job: 'KE', values: fourPieceValues, lowerwearAlternativeEnabled: false }).result;
  const threePieces = projectDamage(data, { schemaVersion: 2, Job: 'KE', values: { ...threePieceValues, "Right.Ice.SetEffect.1": '騎士團' }, lowerwearAlternativeEnabled: false }).result;
  const fourPieces = projectDamage(data, { schemaVersion: 2, Job: 'KE', values: { ...fourPieceValues, "Right.Ice.SetEffect.1": '騎士團' }, lowerwearAlternativeEnabled: false }).result;

  assert.equal(unselectedThreePieces.attributes.stats.allSkillDamagePct.finalTotal, baselineThree.attributes.stats.allSkillDamagePct.finalTotal);
  assert.equal(threePieces.attributes.stats.allSkillDamagePct.finalTotal - baselineThree.attributes.stats.allSkillDamagePct.finalTotal, 5);
  assert.equal(fourPieces.attributes.stats.allSkillDamagePct.finalTotal - baselineFour.attributes.stats.allSkillDamagePct.finalTotal, 5);
  assert.equal(fourPieces.attributes.stats.adaptabilityPct.finalTotal - baselineFour.attributes.stats.adaptabilityPct.finalTotal, 5);

  assert.throws(() => projectDamage(data, { schemaVersion: 2, Job: 'KE', values: { ...threePieceValues, "Right.Ice.SetEffect.1": '騎士團', "Right.Ice.SetEffect.2": '騎士團' }, lowerwearAlternativeEnabled: false }), /不可重複/);
  assert.throws(() => resolveRightIceSetEffects(data.rightIceSets, [], ['騎士團', '幽潮吞源', '日冕．灼耀花仙', '猛虎奇談']), /最多選擇3套/);
});

test('未確認鑑定資料的飾品不會套用其鑑定輸入', async () => {
  const data = await loadData();
  const item = data.catalogs['equipment/accessories.json'].items.find(entry => entry.slotId === 'top' && entry.name === '亞特瑪上衣 - 橘');
  assert.ok(item);
  item.appraisal = { canAppraise: null, effectCount: null };
  const baseValues = { "Weapon.ENHC": 'Lv.8', "Left.Armor.Upper.ENHC": 'Lv.8', "Left.Armor.Bottom.ENHC": 'Lv.8', "Left.Armor.Gloves.ENHC": 'Lv.8', "Left.Armor.Shoes.ENHC": 'Lv.8', "Left.Armor.Upper.FORGE": 0, "Left.Armor.Bottom.FORGE": 0, "Left.Armor.Gloves.FORGE": 0, "Left.Armor.Shoes.FORGE": 0 };
  const baseline = projectDamage(data, { schemaVersion: 2, Job: 'KE', values: { ...baseValues, "Accessory.Top": '亞特瑪上衣 - 橘' }, lowerwearAlternativeEnabled: false }).result;
  const result = projectDamage(data, { schemaVersion: 2, Job: 'KE', values: { ...baseValues, "Accessory.Top": '亞特瑪上衣 - 橘', "Accessory.Top.Appraisal.1": '攻擊力+1%' }, lowerwearAlternativeEnabled: false }).result;
  assert.equal(result.attributes.stats.doubleAttackPct.finalTotal, baseline.attributes.stats.doubleAttackPct.finalTotal);
});

test('百億紅藍套效與天線耳環獨立乘算，綠色依內裝手套單技傷電路計算', async () => {
  const data = await loadData();
  const baseValues = { "Weapon.ENHC": 'Lv.8', "Left.Armor.Upper.ENHC": 'Lv.8', "Left.Armor.Bottom.ENHC": 'Lv.8', "Left.Armor.Gloves.ENHC": 'Lv.8', "Left.Armor.Shoes.ENHC": 'Lv.8', "Left.Armor.Upper.FORGE": 0, "Left.Armor.Bottom.FORGE": 0, "Left.Armor.Gloves.FORGE": 0, "Left.Armor.Shoes.FORGE": 0 };
  const baseState = { schemaVersion: 2, Job: 'KE', lowerwearAlternativeEnabled: false };
  const baseResult = projectDamage(data, { ...baseState, values: baseValues }).result;
  const base = baseResult.generalMultiplicativeDamage.value;
  const red = projectDamage(data, { ...baseState, values: { ...baseValues, "Left.Armor.SetColor": '紅' } }).result.generalMultiplicativeDamage.value;
  const greenWithoutCircuit = projectDamage(data, { ...baseState, values: { ...baseValues, "Left.Armor.SetColor": '綠' } }).result.generalMultiplicativeDamage.value;
  const greenWithCircuitResult = projectDamage(data, { ...baseState, values: { ...baseValues, "Left.Armor.SetColor": '綠', "Left.Armor.Gloves.Circuit.Attribute": '單技傷%', "Left.Armor.Gloves.Circuit.Value": 0.05 } }).result;

  assert.equal(red / base, 1.2);
  const blueSource = 'color-set:藍';
  const earringSource = 'simulator:Accessory.Earring';
  for (const [set, earring, expected] of [
    ['', '', 1],
    ['藍', '', 1.12],
    ['', '天線耳環', 1.04],
    ['藍', '天線耳環', 1.1648],
  ]) {
    const result = projectDamage(data, { ...baseState, values: {
      ...baseValues, 'Left.Armor.SetColor': set, 'Accessory.Earring': earring,
    } }).result;
    assert.equal(result.attributes.stats.cooldownResetPct.finalTotal, set ? 8 : 0);
    const relevant = result.generalMultiplicativeDamage.factors.filter(({ sourceId }) => sourceId === blueSource || sourceId === earringSource);
    assert.deepEqual(Object.fromEntries(relevant.map(({ sourceId, factor }) => [sourceId, factor])), {
      ...(set ? { [blueSource]: 1.12 } : {}),
      ...(earring ? { [earringSource]: 1.04 } : {}),
    });
    assert.equal(relevant.length, Number(Boolean(set)) + Number(Boolean(earring)));
    assert.ok(Math.abs(result.generalMultiplicativeDamage.value / base - expected) < 1e-12, `${set || '無套效'}／${earring || '無耳環'}`);
  }
  assert.equal(greenWithoutCircuit / base, 1.1);
  assert.ok(Math.abs(greenWithCircuitResult.generalMultiplicativeDamage.value / base - 1.144) < 1e-12);
  assert.equal(greenWithCircuitResult.attributes.stats.strongSkillDamagePct.finalTotal - baseResult.attributes.stats.strongSkillDamagePct.finalTotal, 5);
  assert.equal(greenWithCircuitResult.attributes.stats.transcendenceSkillDamagePct.finalTotal - baseResult.attributes.stats.transcendenceSkillDamagePct.finalTotal, 5);
});

test('單技傷電路板、芯片、武器變換、共鳴、聖獸與賦靈錄都映射強烈技傷', async () => {
  const data = await loadData();
  const baseValues = {
    'Weapon.ENHC': 'Lv.8',
    'Left.Armor.Upper.ENHC': 'Lv.8', 'Left.Armor.Bottom.ENHC': 'Lv.8',
    'Left.Armor.Gloves.ENHC': 'Lv.8', 'Left.Armor.Shoes.ENHC': 'Lv.8',
    'Left.Armor.Upper.FORGE': 0, 'Left.Armor.Bottom.FORGE': 0,
    'Left.Armor.Gloves.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0,
  };
  const baseState = { schemaVersion: 3, Job: 'KE', values: baseValues, lowerwearAlternativeEnabled: false };
  const baseline = projectDamage(data, baseState).result;
  const skillBoard = data.circuits.inputs.find(entry => entry.slot === 'gloves');
  assert.deepEqual(skillBoard.attributeOptions[0], '單技傷%');
  const boardResult = projectDamage(data, { ...baseState, values: {
    ...baseValues, [skillBoard.attributeField]: '單技傷%', [skillBoard.valueField]: 0.05,
  } }).result;
  assert.equal(boardResult.attributes.stats.strongSkillDamagePct.finalTotal - baseline.attributes.stats.strongSkillDamagePct.finalTotal, 5);
  assert.equal(boardResult.attributes.stats.transcendenceSkillDamagePct.finalTotal - baseline.attributes.stats.transcendenceSkillDamagePct.finalTotal, 5);

  const chipSlot = data.chipSlots.slots.find(entry => entry.id === 'upper');
  const chipResult = projectDamage(data, { ...baseState, values: {
    ...baseValues, [chipSlot.attributeField]: '強烈技傷%', [chipSlot.tuningField]: '+8',
  } }).result;
  assert.equal(chipResult.attributes.stats.strongSkillDamagePct.finalTotal - baseline.attributes.stats.strongSkillDamagePct.finalTotal, 9);
  const strongChip = data.chips.chips.find(entry => entry.name === '強烈技傷%');
  const transcendenceChip = data.chips.chips.find(entry => entry.name === '超越技傷%');
  assert.deepEqual(strongChip.tuningLevels, transcendenceChip.tuningLevels);

  const weaponTransform = data.transformations.slots[0];
  const weaponResult = projectDamage(data, { ...baseState, values: {
    ...baseValues, [weaponTransform.choiceField]: '強烈技傷%', [weaponTransform.valueField]: 0.05,
  } }).result;
  assert.equal(weaponResult.attributes.stats.strongSkillDamagePct.finalTotal - baseline.attributes.stats.strongSkillDamagePct.finalTotal, 5);

  const resonance = data.resonance.effects.find(entry => entry.id === 'resonance-skill-damage');
  const resonanceResult = projectDamage(data, { ...baseState, values: { ...baseValues, [resonance.settingKey]: 100 } }).result;
  assert.equal(resonanceResult.attributes.stats.strongSkillDamagePct.finalTotal - baseline.attributes.stats.strongSkillDamagePct.finalTotal, 35);
  assert.equal(resonanceResult.attributes.stats.transcendenceSkillDamagePct.finalTotal - baseline.attributes.stats.transcendenceSkillDamagePct.finalTotal, 35);

  const beastResult = projectDamage(data, { ...baseState, values: {
    ...baseValues,
    'MasterBeast.Necklace.CustomAttribute': '強烈技傷%',
    'MasterBeast.Necklace.CustomValue': 5,
    'MasterBeast.Head.Mirror.1.Attribute': '強烈技傷%',
    'MasterBeast.Head.Mirror.1.Value': 0.007,
  } }).result;
  assert.ok(Math.abs(beastResult.attributes.stats.strongSkillDamagePct.finalTotal - baseline.attributes.stats.strongSkillDamagePct.finalTotal - 5.7) < 1e-9);
  assert.ok(data.masterBeast.customAttributeOptions.necklace.includes('強烈技傷%'));
  assert.ok(data.masterBeast.customAttributeOptions.mirror.includes('強烈技傷%'));

  const defaultRecord = baseline.attributes.stats.strongSkillDamagePct.sharedSources.find(source => source.sourceId === 'spirit-record:default-maxed');
  assert.equal(defaultRecord.valuePct, data.spiritRecord.defaultMaxedStats.transcendenceSkillDamagePct);
  assert.equal(defaultRecord.valuePct, data.spiritRecord.defaultMaxedStats.strongSkillDamagePct);
});
test('RM uses the common crit base and the converted sword preserves old loadout damage', async () => {
  const data = await loadData();
  data.classDamagePassives = publishedPassives;
  const values = {
    "Weapon.ENHC": 'Lv.8',
    "Left.Armor.Upper.ENHC": 'Lv.8', "Left.Armor.Bottom.ENHC": 'Lv.8',
    "Left.Armor.Gloves.ENHC": 'Lv.8', "Left.Armor.Shoes.ENHC": 'Lv.8',
    "Left.Armor.Upper.FORGE": 0, "Left.Armor.Bottom.FORGE": 0,
    "Left.Armor.Gloves.FORGE": 0, "Left.Armor.Shoes.FORGE": 0,
  };
  const state = { schemaVersion: 2, Job: 'RM', values, lowerwearAlternativeEnabled: false };
  const sourceId = 'class-passive:RM:multiplicative-crit-damage:1';
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, actual + ' != ' + expected);
  const withoutRed = { ...data, parameters: { ...data.parameters,
    fixedEffects: data.parameters.fixedEffects.filter(effect => effect.sourceId !== 'fixed-effect:red-upper-crit-damage') } };
  const neutral = projectDamage(withoutRed, { ...state, Job: 'AS' }).result;
  close(neutral.multiplicativeCritDamage.value, 0);
  const solo = projectDamage(withoutRed, state).result;
  const result = projectDamage(data, state).result;
  assert.equal(result.attributes.stats.critDamagePct.sharedSources.find(source => source.sourceId === 'character-base')?.valuePct, 150);
  assert.equal(result.multiplicativeCritDamage.baselinePct, 150);
  assert.deepEqual(solo.multiplicativeCritDamage.factors.find(effect => effect.sourceId === sourceId),
    { sourceId, valuePct: 20, factor: 1.2 });
  assert.equal(sourceLabel(sourceId, data, state), 'RM [轉換]暴擊劍');
  close(solo.multiplicativeCritDamage.productBeforeBaseline, 1.8);
  close(solo.multiplicativeCritDamage.value, .30);
  close(result.multiplicativeCritDamage.productBeforeBaseline, 1.98);
  close(result.multiplicativeCritDamage.value, .48);
  const all = calculateProductStat([50, 20, 5, 16, 10].map((valuePct, i) => ({ sourceId: 'crit:' + i, valuePct })), 150);
  close(all.productBeforeBaseline, 2.41164);
  close(all.value, .91164);
  close(all.productBeforeBaseline - solo.multiplicativeCritDamage.productBeforeBaseline, .61164);

  const previous = { ...data, parameters: { ...data.parameters, characterBaseByClass: { RM: { critDamagePct: 180 } } },
    classDamagePassives: { ...data.classDamagePassives,
      multiplicativeCritDamagePctByClass: { ...data.classDamagePassives.multiplicativeCritDamagePctByClass, RM: [] } } };
  const old = projectDamage(previous, state).result;
  const panelCrit = ({ attributes, classCritDamagePassivePct, multiplicativeCritDamage }) =>
    attributes.stats.critDamagePct.finalTotal + classCritDamagePassivePct + multiplicativeCritDamage.value * 100;
  close(panelCrit(result), panelCrit(old));
  close(result.finalDamage.critFactor, old.finalDamage.critFactor);
  assert.ok(Math.abs(result.finalDamage.finalDamage - old.finalDamage.finalDamage)
    < 1e-12 * old.finalDamage.finalDamage);
});

test('極度緩慢彈匣各等級獨立乘算、不增加加算技傷，並遵守完整名稱唯一限制', async () => {
  const data = await loadData();
  const upper = data.innerwear.slots.find(entry => entry.id === 'upper');
  const gloves = data.innerwear.slots.find(entry => entry.id === 'gloves');
  const upperMagazine = data.nephronArmor.fields.find(entry => entry.slotId === 'upper');
  const glovesMagazine = data.nephronArmor.fields.find(entry => entry.slotId === 'gloves');
  const magazine = data.nephronArmor.magazines.find(entry => entry.id === 'super-extreme-slow');
  const baseState = {
    schemaVersion: 3, Job: 'KE', lowerwearAlternativeEnabled: false,
    values: {
      'Weapon.ENHC': 'Lv.12',
      'Left.Armor.Bottom.ENHC': 'Lv.10', 'Left.Armor.Shoes.ENHC': 'Lv.10',
      'Left.Armor.Bottom.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0,
      [upper.typeField]: '內布隆', [upper.enhancementField]: 'Lv.10', [upper.forgingField]: 0,
      [gloves.typeField]: '內布隆', [gloves.enhancementField]: 'Lv.10', [gloves.forgingField]: 0,
    },
  };
  const base = projectDamage(data, baseState);
  assert.equal(magazine.statKey, 'multiplicativeDamagePct');
  const check = (values, factor) => {
    const current = projectDamage(data, { ...baseState, values: { ...baseState.values, ...values } });
    assert.equal(current.attributes.stats.allSkillDamagePct.finalTotal, base.attributes.stats.allSkillDamagePct.finalTotal);
    assert.ok(Math.abs(current.result.generalMultiplicativeDamage.value / base.result.generalMultiplicativeDamage.value - factor) < 1e-12);
    assert.ok(base.result.finalDamage.finalDamage > 0);
    assert.ok(Math.abs(current.result.finalDamage.finalDamage / base.result.finalDamage.finalDamage - factor) < 1e-12);
    return current;
  };
  for (const [index, amount] of [0.5, 1, 1.5, 2, 2.5, 3].entries()) {
    const current = check({
      [upperMagazine.magazineField]: magazine.name,
      [upperMagazine.magazineLevelField]: 'Lv.' + (index + 1),
    }, 1 + amount / 100);
    assert.equal(current.result.generalMultiplicativeDamage.factors.find(entry =>
      entry.sourceId === `nephron-magazine:upper:super-extreme-slow:Lv.${index + 1}`).valuePct, amount);
  }
  const duplicate = {
    [upperMagazine.magazineField]: magazine.name, [upperMagazine.magazineLevelField]: 'Lv.5',
    [glovesMagazine.magazineField]: magazine.name, [glovesMagazine.magazineLevelField]: 'Lv.6',
  };
  assert.throws(() => projectDamage(data, { ...baseState, values: { ...baseState.values, ...duplicate } }), /相同名稱的彈匣不可重複/);
  check({ ...duplicate, [glovesMagazine.magazineField]: '支援彈匣I', [glovesMagazine.magazineLevelField]: 'Lv.1' }, 1.025);
  check({ ...duplicate, [upperMagazine.magazineField]: '', [upperMagazine.magazineLevelField]: '' }, 1.03);
});

test('Nephron selects independent armor types, fifth magic stone, conversion, and magazine in the computed source groups', async () => {
  const data = await loadData();
  const upper = data.innerwear.slots.find(entry => entry.id === 'upper');
  const lower = data.innerwear.slots.find(entry => entry.id === 'lowerwear');
  const innerwearLayout = data.layout.slots.filter(entry => entry.innerwearId);
  const stoneField = data.layout.slots.find(entry => entry.innerwearId === 'upper').stoneFields[4];
  const stone = data.catalogs['equipment/magic-stones.json'].items.find(entry => entry.active && entry.name === '狩獵 B傷');
  const transform = data.nephronArmor.transformations.find(entry => entry.id === 'enhancement-double-attack');
  const fields = data.nephronArmor.fields.find(entry => entry.slotId === 'upper');
  const values = {
    [upper.typeField]: '內布隆', [lower.typeField]: '百億', [upper.enhancementField]: 'Lv.10', [upper.forgingField]: 21,
    [fields.transformFields[0].attributeField]: transform.name,
    [fields.transformFields[0].valueField]: String(transform.tierValuesPct[9] / 100),
    [fields.magazineField]: '戰鬥彈匣Type - I', [fields.magazineLevelField]: 'Lv.3',
    [stoneField]: stone.targetApplications.armor.sourceName,
  };
  const state = { schemaVersion: 3, Job: 'KE', values, lowerwearAlternativeEnabled: false };
  const projected = projectAttributes(data, state);
  const upperSource = projected.calculationSources.shared.find(entry => entry.sourceId === 'innerwear:upper');
  assert.ok(upperSource);
  assert.equal(upperSource.stats.bossDamagePct, 5);
  assert.equal(upperSource.stats.multiplicativeDamagePct, 12);
  assert.equal(upperSource.stats.physicalAttack - resolveInnerwearSources(data.innerwear, data.attack, 'KE', { ...values, [upper.forgingField]: 0 }, false).shared.find(entry => entry.sourceId === 'innerwear:upper').stats.physicalAttack, 2500);
  assert.deepEqual(projected.calculationSources.shared.find(entry => entry.sourceId === 'nephron-transform:upper:1').stats, { doubleAttackPct: 2 });
  assert.deepEqual(projected.calculationSources.shared.find(entry => entry.sourceId === 'nephron-magazine:upper:combat-type-i:Lv.3').stats, { bleedDamagePct: 1.5 });
  assert.deepEqual(projected.calculationSources.shared.find(entry => entry.sourceId === `simulator:${stoneField}`).stats, { bossDamagePct: 2.5 });
  assert.equal(data.innerwear.slots.filter(entry => entry.typeField).length, 5);
  assert.equal(new Set(data.innerwear.slots.map(entry => entry.typeField)).size, 5);
  for (const layoutSlot of innerwearLayout) assert.equal(layoutSlot.stoneFields.length, 5, layoutSlot.innerwearId);
  assert.equal(values[upper.typeField], '內布隆');
  assert.equal(values[lower.typeField], '百億');
});

test('mixed Nephron and Billion keep shared innerwear bonuses, set effects, circuits, and chips', async () => {
  const data = await loadData();
  const values = { 'Weapon.ENHC': 'Lv.8', 'Left.Armor.SetColor': '紅' };
  const byId = Object.fromEntries(data.innerwear.slots.map(slot => [slot.id, slot]));
  for (const [id, type] of [['upper', '內布隆'], ['lowerwear', '百億'], ['gloves', '內布隆'], ['shoes', '百億']]) {
    const slot = byId[id];
    values[slot.typeField] = type;
    values[slot.enhancementField] = 'Lv.11';
    values[slot.forgingField] = id === 'upper' ? 21 : 0;
  }
  const upperCircuit = data.circuits.inputs.find(entry => entry.slot === 'upper');
  values[upperCircuit.attributeField] = '流血%';
  values[upperCircuit.valueField] = 0.01;
  const upperChip = data.chipSlots.slots.find(entry => entry.id === 'upper');
  const bleedChip = data.chips.chips.find(entry => entry.name === '流血%');
  values[upperChip.attributeField] = bleedChip.name;
  values[upperChip.tuningField] = '+5';

  const state = { schemaVersion: 3, Job: 'KE', values, lowerwearAlternativeEnabled: false };
  const projection = projectAttributes(data, state);
  const shared = projection.calculationSources.shared;
  assert.deepEqual(shared.find(entry => entry.sourceId === 'fixed-effect:raid-set').stats, { adaptabilityPct: 2 });
  assert.equal(shared.find(entry => entry.sourceId === 'innerwear:upper').stats.adaptabilityPct, 4);
  assert.equal(shared.find(entry => entry.sourceId === 'innerwear:gloves').stats.adaptabilityPct, 2);
  assert.deepEqual(shared.find(entry => entry.sourceId === 'fixed-effect:red-upper-crit-damage').stats, { multiplicativeCritDamagePct: 10 });
  assert.deepEqual(shared.find(entry => entry.sourceId === 'color-set:紅').stats, { multiplicativeDamagePct: 20 });
  assert.deepEqual(shared.find(entry => entry.sourceId === 'circuit-board:upper').stats, { bleedDamagePct: 1 });
  assert.deepEqual(shared.find(entry => entry.sourceId === 'chip:upper').stats, { bleedDamagePct: 3.5 });

  const damage = projectDamage(data, state).result;
  assert.equal(damage.generalMultiplicativeDamage.factors.find(entry => entry.sourceId === 'innerwear:upper').valuePct, 13);
  assert.equal(damage.combatRates.critRate.multipliers.find(entry => entry.sourceId === 'lowerwear-crit-rate-enhancement').valuePct, 13);
  assert.equal(damage.attributes.stats.allSkillDamagePct.sharedSources.find(entry => entry.sourceId === 'innerwear:gloves').valuePct, 55);
  assert.equal(damage.combatRates.extremization.multipliers.find(entry => entry.sourceId === 'shoes-extremization-enhancement').valuePct, 13);

  for (const [color, expected] of [['紅', 20], ['藍', 12]]) {
    const colored = projectAttributes(data, { ...state, values: { ...values, 'Left.Armor.SetColor': color } });
    assert.equal(colored.calculationSources.shared.find(entry => entry.sourceId === 'color-set:' + color).stats.multiplicativeDamagePct, expected);
  }
});

test('職業加算爆傷、乘算爆傷與 Boss 傷害按獨立公式投影', async () => {
  const data = await loadData();
  data.classDamagePassives = publishedPassives;
  const values = {
    'Weapon.ENHC': 'Lv.8',
    'Left.Armor.Upper.ENHC': 'Lv.8', 'Left.Armor.Bottom.ENHC': 'Lv.8',
    'Left.Armor.Gloves.ENHC': 'Lv.8', 'Left.Armor.Shoes.ENHC': 'Lv.8',
    'Left.Armor.Upper.FORGE': 0, 'Left.Armor.Bottom.FORGE': 0,
    'Left.Armor.Gloves.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0
  };
  const stateFor = Job => ({ schemaVersion: 3, Job, values, lowerwearAlternativeEnabled: false });
  const ke = projectDamage(data, stateFor('KE')).result;
  const im = projectDamage(data, stateFor('IM')).result;
  assert.equal(ke.classCritDamagePassivePct, 8);
  assert.equal(im.classCritDamagePassivePct, 20);
  assert.equal(im.attributes.stats.bossDamagePct.finalTotal - ke.attributes.stats.bossDamagePct.finalTotal, 20);
  assert.equal(im.finalDamage.damageFactors.bossDamage, 1 + im.attributes.stats.bossDamagePct.finalTotal / 100);

  const withoutImBossPassive = { ...data, classDamagePassives: { ...data.classDamagePassives, bossDamagePctByClass: { ...data.classDamagePassives.bossDamagePctByClass, IM: 0 } } };
  const imWithoutBoss = projectDamage(withoutImBossPassive, stateFor('IM')).result;
  assert.ok(Math.abs(im.finalDamage.damageFactors.bossDamage - imWithoutBoss.finalDamage.damageFactors.bossDamage - 0.2) < 1e-12);

  const noKeCritPassive = { ...data, classDamagePassives: { ...data.classDamagePassives, critDamagePctByClass: { ...data.classDamagePassives.critDamagePctByClass, KE: 0 } } };
  const keWithoutPassive = projectDamage(noKeCritPassive, stateFor('KE')).result;
  assert.ok(Math.abs(ke.finalDamage.critFactor - keWithoutPassive.finalDamage.critFactor - ke.combatRates.critRate.finalRate * 0.08) < 1e-12);

  for (const [classId, expectedValues] of [['LA', [5]], ['HE', [28]], ['EW', [20]], ['MN', [10, 15]], ['CU', [5]]]) {
    const result = projectDamage(data, stateFor(classId)).result;
    const prefix = 'class-passive:' + classId + ':multiplicative-crit-damage:';
    const sources = result.multiplicativeCritDamage.factors.filter(effect => effect.sourceId.startsWith(prefix));
    assert.deepEqual(sources.map(effect => effect.valuePct), expectedValues, classId);
    if (classId === 'EW') assert.equal(result.classCritDamagePassivePct, 15);
    if (classId === 'MN') assert.equal(result.classCritDamagePassivePct, 0);
    if (classId === 'CU') assert.equal(result.classCritDamagePassivePct, 15);
    const expectedProduct = result.multiplicativeCritDamage.factors.reduce((product, effect) => product * (1 + effect.valuePct / 100), 1);
    assert.equal(result.multiplicativeCritDamage.productBeforeBaseline, expectedProduct, classId);
    assert.ok(Math.abs(result.multiplicativeCritDamage.value - (expectedProduct - result.multiplicativeCritDamage.baselinePct / 100)) < 1e-12, classId);
    if (classId === 'MN') {
      const withoutMn = { ...data, classDamagePassives: { ...data.classDamagePassives,
        multiplicativeCritDamagePctByClass: { ...data.classDamagePassives.multiplicativeCritDamagePctByClass, MN: [] } } };
      const neutral = projectDamage(withoutMn, stateFor('MN')).result;
      assert.ok(Math.abs(result.multiplicativeCritDamage.productBeforeBaseline /
        neutral.multiplicativeCritDamage.productBeforeBaseline - 1.1 * 1.15) < 1e-12);
      assert.ok(result.finalDamage.critFactor > neutral.finalDamage.critFactor);
    }
  }

  for (const [classId, additive, multiplicative] of [['CT', 23, 23], ['IN', 25, 23], ['DA', 12, 23], ['DE', 0, 23]]) {
    const result = projectDamage(data, stateFor(classId)).result;
    assert.equal(result.classCritDamagePassivePct, additive, classId + ' additive crit damage');
    const prefix = 'class-passive:' + classId + ':multiplicative-crit-damage:';
    const sources = result.multiplicativeCritDamage.factors.filter(effect => effect.sourceId.startsWith(prefix));
    assert.deepEqual(sources.map(effect => effect.valuePct), [multiplicative], classId + ' multiplicative crit damage');
    const expectedProduct = result.multiplicativeCritDamage.factors.reduce((product, effect) => product * (1 + effect.valuePct / 100), 1);
    assert.equal(result.multiplicativeCritDamage.productBeforeBaseline, expectedProduct, classId + ' multiplier product');
  }

  const rm = projectDamage(data, stateFor('RM')).result;
  assert.equal(rm.classCritDamagePassivePct, 0);
  assert.equal(rm.attributes.stats.critDamagePct.sharedSources.find(source => source.sourceId === 'character-base').valuePct, 150);
  assert.equal(rm.multiplicativeCritDamage.baselinePct, 150);
});

test('物理、魔法職業的加算、Boss、單項及多項乘算被動在四種裝備下交叉驗算', async () => {
  const data = await loadData();
  // Physical and magical, with and without Boss damage. DB/CU add a factor, MN stacks two.
  const classSample = ['MM', 'RE', 'SU', 'CS', 'DB', 'CU', 'MN'];
  for (const classId of classSample) assert.ok(data.classes.classes.some(entry => entry.id === classId), classId);

  const baseValues = {
    'Weapon.ENHC': 'Lv.8',
    'Left.Armor.Upper.ENHC': 'Lv.8', 'Left.Armor.Bottom.ENHC': 'Lv.8',
    'Left.Armor.Gloves.ENHC': 'Lv.8', 'Left.Armor.Shoes.ENHC': 'Lv.8',
    'Left.Armor.Upper.FORGE': 0, 'Left.Armor.Bottom.FORGE': 0,
    'Left.Armor.Gloves.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0
  };
  const atLevel13 = values => {
    for (const key of ['Upper', 'Bottom', 'Gloves', 'Shoes']) values['Left.Armor.' + key + '.ENHC'] = 'Lv.13';
    return values;
  };
  const critStone = data.weaponGrades.colorGroups.find(group => group.id === 'yellow').options.find(option => option.id === 'yellow-crit-damage-1-5').name;
  const strongerCritStone = data.weaponGrades.colorGroups.find(group => group.id === 'yellow').options.find(option => option.id === 'yellow-crit-damage-1-7').name;
  const scenarios = [
    { id: 'baseline', values: { ...baseValues }, bossGain: 0, critGain: 0 },
    {
      id: 'boss-equipment',
      values: { ...atLevel13({ ...baseValues }), 'Weapon.Transform.1.Stat': 'Boss傷害%', 'Weapon.Transform.1.Value': 0.08, 'Stage.BossDEF': 25, 'Stage.CritRatePenalty': 7 },
      bossGain: 28, critGain: 0
    },
    {
      id: 'crit-equipment-and-boss-environment',
      values: { ...baseValues, 'Weapon.Transform.1.Stat': '致命傷害%', 'Weapon.Transform.1.Value': 0.12, 'Weapon.MagicStone.Yellow.1': critStone, 'Peak.Option': '精神挑戰者', 'Stage.BossDEF': 35, 'Stage.CritRatePenalty': 12 },
      bossGain: 45, critGain: 13.5
    },
    {
      id: 'mixed-equipment',
      values: { ...atLevel13({ ...baseValues }), 'Weapon.Transform.1.Stat': 'Boss傷害%', 'Weapon.Transform.1.Value': 0.06, 'Weapon.Transform.2.Stat': '致命傷害%', 'Weapon.Transform.2.Value': 0.09, 'Weapon.MagicStone.Yellow.1': strongerCritStone, 'Peak.Option': '嗜肉骨斷', 'Stage.BossDEF': 71.92, 'Stage.CritRatePenalty': 30 },
      bossGain: 106, critGain: 10.7
    }
  ];
  const close = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1e-11 * Math.max(1, Math.abs(expected)), label + ': ' + actual + ' != ' + expected);

  for (const classId of classSample) {
    const results = new Map();
    for (const scenario of scenarios) {
      const result = projectDamage(data, { schemaVersion: 3, Job: classId, values: scenario.values, lowerwearAlternativeEnabled: false }).result;
      results.set(scenario.id, result);
      const bossPct = result.attributes.stats.bossDamagePct.finalTotal;
      close(result.finalDamage.damageFactors.bossDamage, 1 + bossPct / 100, classId + '/' + scenario.id + ' Boss factor');
      const critRate = result.combatRates.critRate.finalRate;
      const critPct = result.attributes.stats.critDamagePct.finalTotal;
      const expectedCritFactor = critRate * (critPct / 100 + result.classCritDamagePassivePct / 100 + result.multiplicativeCritDamage.value) + (1 - critRate);
      close(result.finalDamage.critFactor, expectedCritFactor, classId + '/' + scenario.id + ' critical factor');
      const product = result.multiplicativeCritDamage.factors.reduce((value, factor) => value * (1 + factor.valuePct / 100), 1);
      close(result.multiplicativeCritDamage.productBeforeBaseline, product, classId + '/' + scenario.id + ' multiplier product');
      close(result.multiplicativeCritDamage.value, product - result.multiplicativeCritDamage.baselinePct / 100, classId + '/' + scenario.id + ' multiplier baseline');
      const damageFactors = Object.values(result.finalDamage.damageFactors).reduce((value, factor) => value * factor, 1);
      const recomputedDamage = result.finalDamage.extremizedBase * result.finalDamage.critFactor * damageFactors * result.finalDamage.conditionalFactor * result.generalMultiplicativeDamage.value * result.finalDamage.adaptationFactor * result.finalDamage.defenseFactor;
      close(result.finalDamage.finalDamage, recomputedDamage, classId + '/' + scenario.id + ' final damage');
    }
    const baseline = results.get('baseline');
    for (const scenario of scenarios.slice(1)) {
      const result = results.get(scenario.id);
      close(result.attributes.stats.bossDamagePct.finalTotal - baseline.attributes.stats.bossDamagePct.finalTotal, scenario.bossGain, classId + '/' + scenario.id + ' additive Boss gear');
      close(result.attributes.stats.critDamagePct.finalTotal - baseline.attributes.stats.critDamagePct.finalTotal, scenario.critGain, classId + '/' + scenario.id + ' additive critical gear');
    }
  }
});
test('強/排褲不可將相同條件電路板效果重複計入，強者與排熱分開時公式正確', async () => {
  const data = await loadData();
  const lowerwear = data.circuits.inputs.find(entry => entry.slot === 'lowerwear');
  const alternative = data.circuits.inputs.find(entry => entry.slot === 'lowerwearAlternative');
  const values = {
    'Weapon.ENHC': 'Lv.8',
    'Left.Armor.Upper.ENHC': 'Lv.8', 'Left.Armor.Bottom.ENHC': 'Lv.8',
    'Left.Armor.Gloves.ENHC': 'Lv.8', 'Left.Armor.Shoes.ENHC': 'Lv.8',
    'Left.Armor.Upper.FORGE': 0, 'Left.Armor.Bottom.FORGE': 0,
    'Left.Armor.Gloves.FORGE': 0, 'Left.Armor.Shoes.FORGE': 0,
    [lowerwear.attributeField]: '強者%', [lowerwear.valueField]: 0.05,
    [alternative.attributeField]: '強者%', [alternative.valueField]: 0.03,
  };
  const invalidState = { schemaVersion: 3, Job: 'KE', values, lowerwearAlternativeEnabled: true };
  assert.throws(() => projectAttributes(data, invalidState), /不可同時使用「強者%」/);

  const validValues = { ...values, [alternative.attributeField]: '排熱%' };
  const validState = { ...invalidState, values: validValues };
  const projected = projectDamage(data, validState).result;
  assert.ok(projected.attributes.conditionalDamage.strongerSources.some(source => source.sourceId === 'circuit-board:lowerwear' && source.valuePct === 5));
  assert.ok(projected.attributes.conditionalDamage.heatSources.some(source => source.sourceId === 'circuit-board:lowerwearAlternative' && source.valuePct === 3));
  const expectedConditionalFactor = 1 / (
    0.5 / (1 + projected.attributes.conditionalDamage.strongerPct / 100)
    + 0.5 / (1 + projected.attributes.conditionalDamage.heatPct / 100)
  );
  assert.ok(Math.abs(projected.finalDamage.conditionalFactor - expectedConditionalFactor) < 1e-12);

  const chipSlots = Object.fromEntries(data.chipSlots.slots.map(slot => [slot.id, slot]));
  const chipValues = { ...validValues };
  for (const slot of data.chipSlots.slots) {
    const attribute = slot.id === 'lowerwearAlternative' ? '排熱%' : '強者%';
    chipValues[slot.attributeField] = attribute;
    chipValues[slot.tuningField] = '+5';
  }
  const chipState = { ...validState, values: chipValues };
  const chipProjected = projectDamage(data, chipState).result;
  for (const slotId of ['upper', 'gloves', 'shoes']) {
    assert.ok(chipProjected.attributes.conditionalDamage.strongerSources.some(source => source.sourceId === 'chip:' + slotId), slotId + ' may reuse 強者% chip');
  }
  assert.ok(chipProjected.attributes.conditionalDamage.heatSources.some(source => source.sourceId === 'chip:lowerwearAlternative'));
  const expectedChipFactor = 1 / (
    0.5 / (1 + chipProjected.attributes.conditionalDamage.strongerPct / 100)
    + 0.5 / (1 + chipProjected.attributes.conditionalDamage.heatPct / 100)
  );
  assert.ok(Math.abs(chipProjected.finalDamage.conditionalFactor - expectedChipFactor) < 1e-12);

  const invalidChipValues = { ...chipValues, [chipSlots.lowerwearAlternative.attributeField]: '強者%' };
  assert.throws(() => projectAttributes(data, { ...validState, values: invalidChipValues }), /下衣與強\/排褲不可同時使用.*芯片/);
});

test('TB、DN、TW 與全部職業的賦靈錄支線加成完整且門檻正確',async()=>{
  const data=await loadData(),doc=data.spiritRecord,rows=doc.classSelectors.classes;
  assert.equal(rows.length,data.classes.classes.length);
  assert.equal(new Set(rows.map(r=>r.classCode)).size,rows.length);
  assert.deepEqual([...new Set(rows.map(r=>r.classCode))].sort(),data.classes.classes.map(c=>c.id).sort());
  const groups=new Set(rows.map(row=>row.branch));
  assert.deepEqual([...groups].sort(),doc.branchBonuses.map(b=>b.name).sort());
  for(const group of groups){const expected=rows.filter(r=>r.branch===group).map(r=>r.classCode).sort(),bonus=doc.branchBonuses.find(b=>b.name===group);assert.deepEqual([...bonus.eligibleClasses].sort(),expected);}
  for(const job of data.classes.classes){
    const row=rows.find(r=>r.classCode===job.id);
    const same=rows.filter(r=>r.branch===row.branch).slice(0,6).map(r=>r.classCode);
    for(let n=0;n<=6;n++){
      const selections=resolveSpiritRecordSelections(doc,same.slice(0,n)),effects=resolveSpiritRecordEffects(doc,job.id,job.attackType,selections);
      const branch=effects.filter(e=>e.sourceId.startsWith('spirit-record:branch:'));
      assert.equal(branch.length,n?1:0,job.id+':'+n);
      if(n){assert.equal(branch[0].sourceId,'spirit-record:branch:'+row.branch);assert.deepEqual(branch[0].stats,{allSkillDamagePct:[0,1,2,3,3,3,5][n]});}
      assert.deepEqual(effects[0].stats,doc.defaultMaxedStats);
    }
    const other=rows.find(r=>r.branch!==row.branch);
    assert.equal(resolveSpiritRecordEffects(doc,job.id,job.attackType,resolveSpiritRecordSelections(doc,[other.classCode])).some(e=>e.sourceId.startsWith('spirit-record:branch:')),false);
    assert.deepEqual(resolveSpiritRecordSelections(doc,[job.id.toLowerCase()]),[row.branch,...row.traits]);
  }
});
test('賦靈錄只共用目錄，選擇次數與替換後的職業、支線及特性互不影響', () => {
  const doc = {
    classSelectors: { settingKeys: ['a', 'b'], classes: [
      { classCode: 'AA', branch: 'First', traits: ['Power', 'Other'] },
      { classCode: 'BB', branch: 'FIRST', traits: ['power', 'Other'] },
    ] },
    defaultMaxedStats: {},
    branchBonuses: [{ name: 'first', eligibleClasses: ['Aa'], statKey: 'allSkillDamagePct', thresholds: [], otherwiseValue: 'count' }],
    traits: [{ name: 'Power', statKey: 'bossDamagePct', countValues: [{ count: 2, value: 5 }], otherwiseValue: 0 }],
  };
  const bonuses = codes => resolveSpiritRecordEffects(doc, 'AA', 'physical', resolveSpiritRecordSelections(doc, codes))
    .slice(1).map(source => source.stats);
  const first = bonuses(['aa', 'BB']);
  assert.deepEqual(bonuses(['AA']), [{ allSkillDamagePct: 1 }]);
  assert.deepEqual(bonuses([]), []);
  doc.traits = [];
  assert.deepEqual(bonuses(['AA', 'bb']), [{ allSkillDamagePct: 2 }]);
  doc.branchBonuses = [{ ...doc.branchBonuses[0], eligibleClasses: ['BB'] }];
  assert.deepEqual(bonuses(['AA', 'BB']), []);
  doc.classSelectors.classes = doc.classSelectors.classes.slice(1);
  assert.throws(() => bonuses(['AA']), /找不到/);
  assert.deepEqual(first, [{ allSkillDamagePct: 2 }, { bossDamagePct: 5 }]);
});
test('TB + GB/CU/EW/DB/CA/MO 的完整屬性投影包含 1 支線所有技能傷害 3%',async()=>{
  const data=await loadData(),codes=['GB','CU','EW','DB','CA','MO'],values=Object.fromEntries(data.spiritRecord.classSelectors.settingKeys.map((key,i)=>[key,codes[i]])),state={schemaVersion:3,Job:'TB',values,lowerwearAlternativeEnabled:false};
  const attributes=projectAttributes(data,state),source=attributes.stats.allSkillDamagePct.sharedSources.find(e=>e.sourceId==='spirit-record:branch:1支線');
  assert.equal(source.valuePct,3);
  const before=projectAttributes(data,{...state,values:{}});
  assert.equal(attributes.stats.allSkillDamagePct.finalTotal-before.stats.allSkillDamagePct.finalTotal,3);
  const selected=resolveSpiritRecordSelections(data.spiritRecord,codes);assert.equal(selected.filter(x=>x==='1支線').length,4);assert.equal(selected.filter(x=>x==='4支線').length,2);
  const fx=resolveSpiritRecordEffects(data.spiritRecord,'TB','physical',selected);
  for(const[name,key,value]of[['敏銳','polarizationPct',3],['巨人審判者','strongerPct',2],['動武','heatPct',2],['扭曲的視線','bleedDamagePct',2]])assert.equal(fx.find(e=>e.sourceId==='spirit-record:trait:'+name).stats[key],value);
});
test('賦靈錄八種傷害特性及納斯德研究在 0–6 個門檻與物魔限制正確，選項不重複計數',async()=>{
  const {spiritRecord:doc}=await loadData();
  const oracle={
    '納斯德研究':['cooldownReductionPct',[0,0,2,2,4,4,4]],
    '敏銳':['polarizationPct',[0,0,0,3,3,3,5]],'巨人審判者':['strongerPct',[0,0,2,2,3,5,3]],'動武':['heatPct',[0,0,2,2,3,5,3]],
    '扭曲的視線':['bleedDamagePct',[0,0,2,2,2,2,2]],'物理特化':['doubleAttackPct',[0,0,1,1,3,3,3]],'魔法特化':['doubleAttackPct',[0,0,1,1,3,3,3]],'時空':['defenseIgnorePct',[0,0,2,2,2,2,2]],'魔族':['adaptabilityPct',[0,0,2,2,2,2,2]]
  };
  assert.deepEqual(doc.traits.map(t=>t.name).sort(),Object.keys(oracle).sort());
  for(const[name,[key,values]]of Object.entries(oracle))for(const type of['physical','magical'])for(let n=0;n<=6;n++){
    const source=resolveSpiritRecordEffects(doc,'TB',type,Array(n).fill(name)).find(s=>s.sourceId==='spirit-record:trait:'+name);
    const blocked=name==='物理特化'&&type==='magical'||name==='魔法特化'&&type==='physical';
    assert.equal(source?.stats[key]??0,blocked?0:values[n],name+':'+type+':'+n);
  }
  assert.throws(()=>resolveSpiritRecordSelections(doc,['TB','tb']),/重複/);assert.throws(()=>resolveSpiritRecordSelections(doc,['UNKNOWN']),/找不到/);
  assert.throws(()=>resolveSpiritRecordSelections(doc,Array(7).fill('TB')),/最多/);
});


test('emblem choices replace the previous effect and use distinct adaptability channels', async () => {
  const data = await loadData();
  const sample = await readJson('examples/public-example-2026-09-28.json');
  const current = parseState(JSON.stringify(sample));
  const field = 'Effect.Emblem';
  const source = '標誌:' + field;
  for (const [id, expected] of [
    ['mark-present', { superAdaptabilityPct: 3 }],
    ['mark-challenge-mode', { adaptabilityPct: 1 }],
    ['mark-absent', {}],
    ['', {}],
  ]) {
    current.values[field] = id;
    const result = projectAttributes(data, current);
    for (const key of ['adaptabilityPct', 'superAdaptabilityPct']) {
      const effects = result.stats[key].sharedSources.filter(entry => entry.sourceId === source);
      assert.deepEqual(effects.map(entry => entry.valuePct), key in expected ? [expected[key]] : []);
    }
    assert.ok(result.stats.adaptabilityPct.finalTotal <= 60);
  }
});

test('limit stones add both raw combat rates in scope and use the existing diminishing curves', async () => {
  const data = await loadData();
  const current = parseState(JSON.stringify(await readJson('examples/public-example-2026-09-28.json')));
  const field = ['Weapon.MagicStone.1', 'Left.Armor.Upper.MagicStone.1'];
  const id = 'magic-stone-limit-crit-extremization';
  const sageCrit = 'magic-stone-sage-crit-rate', sageExt = 'magic-stone-sage-extremization';
  current.lowerwearAlternativeEnabled = false;
  for (const { selectionField } of data.mapping.magicStoneSelections.inputGroups) delete current.values[selectionField];
  for (const index of [2, 3, 4, 5, 6]) current.values['Weapon.MagicStone.' + index] = index < 4 ? sageCrit : sageExt;
  const before = projectCombatRates(data, current);
  for (const entry of field) current.values[entry] = id;
  const stats = projectAttributes(data, current).stats;
  const after = projectCombatRates(data, current);
  for (const [key, rate, tier] of [['critRatePct', 'critRate', criticalTierRate], ['extremizationPct', 'extremization', extremizationTierRate]]) {
    assert.deepEqual(field.map(entry => stats[key].sharedSources.find(row => row.sourceId === 'simulator:' + entry)?.valuePct), [5, 2.5]);
    assert.equal(after[rate].baseRawStatPct - before[rate].baseRawStatPct, 7.5);
    assert.equal(after[rate].tierRate, tier(before[rate].rawStatPct + 7.5));
    assert.notEqual(after[rate].finalRate - before[rate].finalRate, 0.075);
  }

  // Compare against separate, existing sage channels with the same input magnitudes.
  const equivalent = structuredClone(data);
  const stones = equivalent.catalogs[equivalent.mapping.magicStoneSelections.catalogFile].items;
  const separate = { ...current, values: { ...current.values, [field[0]]: '', [field[1]]: '',
    'Left.Armor.Upper.MagicStone.2': sageCrit, 'Left.Armor.Upper.MagicStone.3': sageExt,
    'Left.Armor.Gloves.MagicStone.1': sageCrit, 'Left.Armor.Gloves.MagicStone.2': sageExt } };
  for (const stone of [sageCrit, sageExt]) {
    const item = stones.find(entry => entry.id === stone);
    item.targetApplications.armor.stats[stone === sageCrit ? 'critRatePct' : 'extremizationPct'] = 2.5;
  }
  // Three armor sages per stat supply the same 7.5 raw points.
  separate.values['Left.Armor.Upper.MagicStone.4'] = sageCrit;
  separate.values['Left.Armor.Gloves.MagicStone.3'] = sageExt;
  assert.deepEqual(projectCombatRates(equivalent, separate), after);

  for (const entry of field) delete current.values[entry];
  assert.deepEqual(projectCombatRates(data, current), before);
  const alternate = 'Left.Armor.SwitchBottom.MagicStone.1';
  current.values[alternate] = id;
  const selected = sources => sources.filter(entry => entry.sourceId === 'simulator:' + alternate);
  assert.deepEqual(selected(resolveLoadoutSources(data, current).sources.lowerwearB), []);
  current.lowerwearAlternativeEnabled = true;
  const { sources } = resolveLoadoutSources(data, current);
  assert.deepEqual(selected(sources.shared), []);
  assert.deepEqual(selected(sources.lowerwearA), []);
  assert.deepEqual(selected(sources.lowerwearB).map(entry => entry.stats), [{ critRatePct: 2.5, extremizationPct: 2.5 }]);
});
