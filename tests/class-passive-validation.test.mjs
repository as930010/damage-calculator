import { referenceDocument } from './balance-reference.mjs';
import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { calculateCombatRates } from '../dist/calculation/engine.js';
import { resolveClassDamagePassiveContributions } from '../dist/calculation/class-damage-passives.js';
import { projectDamage } from '../dist/frontend/projection.js';
import { createCatalogIndex } from '../dist/frontend/catalog-index.js';
import { buildClassData, buildConvertedStats } from '../scripts/class-data.mjs';
import published from './fixtures/class-damage-passives-v6.03.09.json' with { type: 'json' };

const readJson = async path => JSON.parse(await readFile(new URL(`../data/${path}`, import.meta.url), 'utf8'));
const classes = ['ES', 'BQ', 'DE'];

function referenceCritTier(pct) {
  const raw = pct / 100;
  return Math.min(Math.max(0, raw), 0.4)
    + 0.8 * Math.min(Math.max(0, raw - 0.4), 0.35)
    + 0.6 * Math.min(Math.max(0, raw - 0.75), 0.3)
    + 0.4 * Math.min(Math.max(0, raw - 1.05), 0.35);
}

function referenceExtremizationTier(pct) {
  const raw = pct / 100;
  return Math.min(Math.max(0, raw), 0.4)
    + 0.75 * Math.min(Math.max(0, raw - 0.4), 0.4)
    + 0.5 * Math.min(Math.max(0, raw - 0.8), 0.4)
    + 0.25 * Math.min(Math.max(0, raw - 1.2), 0.4);
}

test('目前全部職業的實戰機率依最新 JSON 逐項套用遞減、乘算及非遞減', async () => {
  const { classes, methods, schemaVersion } = await readJson('classes.json');
  const document = { schemaVersion, methods, classes: Object.fromEntries(classes.map(({ id, critRate, extremization }) => [id, { critRate, extremization }])) };
  const data = JSON.parse(await readFile('dist/data/game-data.json', 'utf8'));
  assert.deepEqual(data.classCombatEffects, document);
  for (const { id: classId } of data.classes.classes) {
    for (const base of [0, 42.5, 85, 160]) {
      const actual = calculateCombatRates({ classId, classEffects: data.classCombatEffects,
        baseCritRatePct: base, baseExtremizationPct: base });
      for (const [key, tier] of [['critRate', referenceCritTier], ['extremization', referenceExtremizationTier]]) {
        let raw = base, multiplier = 1, extra = 0;
        for (const { method, valuePct } of document.classes[classId][key]) {
          if (method === 'diminishing') raw += valuePct;
          else if (method === 'multiplicative') multiplier *= 1 + valuePct / 100;
          else { assert.equal(method, 'nonDiminishing'); extra += valuePct; }
        }
        const expected = Math.min(1, tier(raw) * multiplier + extra / 100);
        assert.ok(Math.abs(actual[key].finalRate - expected) < 1e-12, classId + '.' + key + ' @ ' + base);
      }
    }
  }
});

test('v6.03.09 ES、BQ、DE 被動方式與各自重複來源都保留', async () => {
  const document = referenceDocument('class-combat-effects.json');
  const expectedProfiles = {
    ES: { critRate: [['diminishing', 10], ['multiplicative', 15]], extremization: [['diminishing', 10], ['multiplicative', 15]] },
    BQ: { critRate: [['nonDiminishing', 18], ['multiplicative', 5]], extremization: [['nonDiminishing', 20], ['multiplicative', 5]] },
    DE: { critRate: [['diminishing', 23], ['nonDiminishing', 15]], extremization: [['nonDiminishing', 15]] },
  };
  const baseCritRatePct = 42.5;
  const baseExtremizationPct = 55;

  for (const classId of classes) {
    const profile = document.classes[classId];
    for (const attribute of ['critRate', 'extremization']) {
      assert.deepEqual(profile[attribute].map(effect => [effect.method, effect.valuePct]), expectedProfiles[classId][attribute], `${classId}.${attribute}`);
    }

    const actual = calculateCombatRates({ classId, classEffects: document, baseCritRatePct, baseExtremizationPct });
    if (classId === 'ES') {
      assert.ok(Math.abs(actual.critRate.finalRate - 0.575) < 1e-12);
      assert.ok(Math.abs(actual.extremization.finalRate - 0.675625) < 1e-12);
    } else if (classId === 'BQ') {
      assert.ok(Math.abs(actual.critRate.finalRate - 0.621) < 1e-12);
      assert.ok(Math.abs(actual.extremization.finalRate - 0.738125) < 1e-12);
    }
    for (const [attribute, rawBase, tierFn] of [
      ['critRate', baseCritRatePct, referenceCritTier],
      ['extremization', baseExtremizationPct, referenceExtremizationTier],
    ]) {
      const effects = expectedProfiles[classId][attribute];
      const diminishing = effects.filter(([method]) => method === 'diminishing').reduce((sum, [, value]) => sum + value, 0);
      const multiplier = effects.filter(([method]) => method === 'multiplicative').reduce((product, [, value]) => product * (1 + value / 100), 1);
      const nonDiminishing = effects.filter(([method]) => method === 'nonDiminishing').reduce((sum, [, value]) => sum + value, 0);
      const expected = Math.min(1, tierFn(rawBase + diminishing) * multiplier + nonDiminishing / 100);
      assert.ok(Math.abs(actual[attribute].finalRate - expected) < 1e-12, `${classId}.${attribute}: ${actual[attribute].finalRate} != ${expected}`);
    }
  }
});

test('爆擊與極大化超過 100% 時僅以 100% 實戰機率計算', async () => {
  const document = referenceDocument('class-combat-effects.json');
  const actual = calculateCombatRates({
    classId: 'ES', classEffects: document, baseCritRatePct: 200, baseExtremizationPct: 200,
    otherCritEffects: [{ sourceId: 'over-cap-crit', method: 'nonDiminishing', valuePct: 50 }],
    otherExtremizationEffects: [{ sourceId: 'over-cap-extreme', method: 'nonDiminishing', valuePct: 50 }],
  });
  assert.ok(actual.critRate.valueBeforeUpperCap > 1);
  assert.ok(actual.extremization.valueBeforeUpperCap > 1);
  assert.equal(actual.critRate.finalRate, 1);
  assert.equal(actual.extremization.finalRate, 1);
});

test('目前各職業的三種被動與正式建置及實際傷害投影一致', async () => {
  const { classes } = await readJson('classes.json');
  const data = JSON.parse(await readFile(new URL('../dist/data/game-data.json', import.meta.url), 'utf8'));
  const current = data.classDamagePassives;
  assert.deepEqual(data.classes.classes.map(row => row.id), classes.map(row => row.id));
  for (const id of Object.keys(published.critDamagePctByClass)) assert.ok(classes.some(row => row.id === id), id);
  for (const row of classes) {
    const { id } = row;
    assert.equal(data.classes.classes.find(job => job.id === id).name, id);
    assert.deepEqual(data.attack.classes[id], row.attackCoefficients, id);
    assert.equal(current.critDamagePctByClass[id], row.critDamagePassivePct, id);
    assert.equal(current.bossDamagePctByClass[id], row.bossDamagePct, id);
    assert.deepEqual(current.multiplicativeCritDamagePctByClass[id], row.multiplicativeCritDamagePct, id);
    assert.deepEqual(data.spiritRecord.classSelectors.classes.find(c => c.classCode === id), { classCode: id, ...row.spiritRecord });
  }
  for (const bonus of data.spiritRecord.branchBonuses) {
    assert.deepEqual(bonus.eligibleClasses, classes.filter(c => c.spiritRecord.branch === bonus.name).map(c => c.id));
  }
  const ids = data.classes.classes.map(entry => entry.id).sort();
  for (const field of ['critDamagePctByClass', 'bossDamagePctByClass', 'multiplicativeCritDamagePctByClass']) {
    assert.deepEqual(Object.keys(current[field]).sort(), ids);
  }
  const sample = await readJson('examples/public-example-2026-09-28.json');
  for (const id of ids) {
    const result = projectDamage(data, { ...sample, Job: id }).result;
    const prefix = 'class-passive:' + id + ':';
    const boss = current.bossDamagePctByClass[id];
    const products = current.multiplicativeCritDamagePctByClass[id];
    assert.equal(result.classCritDamagePassivePct, current.critDamagePctByClass[id], id);
    const sources = result.attributes.stats.bossDamagePct.sharedSources.filter(s => s.sourceId === prefix + 'boss-damage');
    assert.deepEqual(sources.map(s => s.valuePct), boss === 0 ? [] : [boss], id);
    const factors = result.multiplicativeCritDamage.factors.filter(s => s.sourceId.startsWith(prefix + 'multiplicative-crit-damage:'));
    assert.deepEqual(factors.map(s => s.valuePct), products.filter(v => v !== 0), id);
    assert.ok(Number.isFinite(result.finalDamage.finalDamage) && result.finalDamage.finalDamage > 0, id);
  }
});

test('DN 只共用轉換版暴傷，與原版攻擊、轉換攻擊及個人常駐被動分開', async () => {
  const data = await readJson('../dist/data/game-data.json');
  const roster = await readJson('../features/buff-simulator/data/classes.json');
  const id = 'DN.FieldPowerConverted';
  const skill = roster.find(row => row.code === 'DN').skillVersions[id];
  assert.equal(data.classes.convertedSkillStats[id].critDamagePct, skill.converted.effects.critDamageAdditive * 100);
  const base = { ...await readJson('examples/public-example-2026-09-28.json'), Job: 'DN' };
  const project = enabled => projectDamage(data, { ...base, classSkillVersions: { [id]: enabled } }).result;
  const off = project(false);
  skill.normal.effects.buff = 0.51;
  skill.converted.effects.buff = 0.23;
  for (const ratio of [0, 0.1725]) {
    skill.converted.effects.critDamageAdditive = ratio;
    data.classes.convertedSkillStats = buildConvertedStats(roster);
    assert.deepEqual(project(false), off);
    const on = project(true);
    assert.deepEqual(on.attack, off.attack);
    assert.equal(on.classCritDamagePassivePct, off.classCritDamagePassivePct);
    assert.ok(Math.abs(on.attributes.stats.critDamagePct.finalTotal - off.attributes.stats.critDamagePct.finalTotal - ratio * 100) < 1e-10);
    assert.equal(on.finalDamage.finalDamage > off.finalDamage.finalDamage, ratio > 0);
  }
  delete skill.converted.effects.critDamageAdditive;
  assert.throws(() => buildConvertedStats(roster), /DN.*critDamageAdditive/);
});

test('職業清單多一筆即可選取、計算並加入指定支線，不要求支線等長', async () => {
  const classes = await readJson('classes.json');
  const data = JSON.parse(await readFile(new URL('../dist/data/game-data.json', import.meta.url), 'utf8'));
  const id = 'TestExtraJob';
  const branch = data.spiritRecord.branchBonuses[0].name;
  classes.classes.push({
    id, active: true, attackType: 'physical',
    attackCoefficients: { physical: 590, magical: 400 },
    critDamagePassivePct: 0, bossDamagePct: 0, multiplicativeCritDamagePct: [],
    critRate: [{ id: 'crit-1', method: 'nonDiminishing', valuePct: 15 }],
    extremization: [{ id: 'ext-1', method: 'nonDiminishing', valuePct: 15 }],
    spiritRecord: { branch, traits: [] },
  });
  Object.assign(data, buildClassData({ classes, simulatorInputs: await readJson('simulator-input-options.json'), attack: await readJson('attack-parameters.json'),
    spiritRecord: await readJson('spirit-record-effects.json') }));
  const index = createCatalogIndex(data);
  assert.equal(index.resolveActiveClassCode(id.toLowerCase()), id);
  assert.equal(index.resolveSpiritClassCode(id), id);
  for (const field of data.spiritRecord.classSelectors.settingKeys) {
    assert.deepEqual(index.validationCatalog(field).options.map(option => option.value), classes.classes.map(row => row.id));
  }
  assert.deepEqual(data.spiritRecord.branchBonuses.filter(b => b.eligibleClasses.includes(id)).map(b => b.name), [branch]);
  const rates = calculateCombatRates({ classId: id, classEffects: data.classCombatEffects,
    baseCritRatePct: 0, baseExtremizationPct: 0 });
  assert.equal(rates.critRate.finalRate, 0.15);
  assert.equal(rates.extremization.finalRate, 0.15);
  const sample = await readJson('examples/public-example-2026-09-28.json');
  const result = projectDamage(data, { ...sample, Job: id }).result;
  assert.equal(result.classCritDamagePassivePct, 0);
  assert.ok(result.finalDamage.finalDamage > 0);
});

test('v6.03.09 歷史被動範例保持原值，零 Boss 加成不產生來源', () => {
  // Pin only the immutable historical input. All live values are exercised above.
  const digest = createHash('sha256').update(JSON.stringify(published)).digest('hex');
  assert.equal(digest, 'dee85f3332d753999a354b060ecec13cb0f7774dd8f9965aa5660093f7215082');
  assert.equal(published.bossDamagePctByClass.FB, 0);
  assert.ok(resolveClassDamagePassiveContributions(published, 'FB').every(source => source.stats.bossDamagePct === undefined));
});
