import { referenceDocument } from './balance-reference.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evaluateLoadout } from '../dist/frontend/projection.js';
import { exportProfileBackup, parseProfileBackup } from '../dist/frontend/loadout-profiles.js';
import { encodeLibrary, encodeSingle } from '../dist/frontend/loadout-archive.js';
import { resolveResonanceEffects, resolveRightIceSetEffects, resolveMasterBeastEffects, resolveSpiritRecordEffects, resolveSpiritRecordSelections } from '../dist/calculation/equipment-effects.js';
import { calculateFinalDamage } from '../dist/calculation/final-damage.js';
import { codeForFieldId } from '../dist/frontend/field-ids.js';
import { createCatalogIndex } from '../dist/frontend/catalog-index.js';
import { deserializeLoadout, exportWorkingLoadout, parseLoadoutJson } from '../dist/frontend/loadout-transfer.js';
import { normalizeOptionalEffectValues, parseState, parseTranscendenceSkillDamageShareInput, readState } from '../dist/frontend/state.js';

const readJson = async path => referenceDocument(path, JSON.parse(await readFile(new URL(`../${path}`, import.meta.url), 'utf8')));

const points = 'Resonance.CooldownReduction.Points';
const headAttribute = 'MasterBeast.Head.CustomAttribute';
const headValue = 'MasterBeast.Head.CustomValue';
const cooldown = '所有技能冷卻';

test('共鳴、頭飾及賦靈錄冷卻按百分點解析，僅頭飾可選冷卻精靈石', async () => {
  const data = await readJson('dist/data/game-data.json');
  const resonance = value => resolveResonanceEffects(data.resonance, { [points]: value });
  for (const input of [undefined, '', 0]) assert.deepEqual(resonance(input), []);
  for (const input of [-1, 101, 1.5, 'bad']) assert.throws(() => resonance(input));
  for (const [input, expected] of [[1, 0.2], [50, 10], ['100', 20]]) {
    assert.deepEqual(resonance(input), [{ sourceId: 'resonance-cooldown-reduction', stats: { cooldownReductionPct: expected } }]);
  }
  const index = createCatalogIndex(data);
  const rolls = index.resolveFieldChoices(headValue, { [headAttribute]: cooldown });
  assert.deepEqual(rolls, [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]);
  assert.deepEqual(index.resolveFieldChoices(headValue, { [headAttribute]: '致命一擊' }), [3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8]);
  for (const [slot, attributes] of Object.entries(data.masterBeast.customAttributeOptions)) {
    assert.equal(attributes.includes(cooldown), slot === 'head');
  }
  const head = value => resolveMasterBeastEffects(data.masterBeast, { headManual: { attribute: cooldown, value } });
  for (const value of rolls) assert.equal(head(value).find(row => row.sourceId === 'master-beast:head-manual').stats.cooldownReductionPct, value);
  for (const value of [0, 0.7, 3.75, 5.5, 8.5]) assert.throws(() => head(value));
  assert.throws(() => resolveMasterBeastEffects(data.masterBeast, { ringManual: [{ attribute: cooldown, value: 4 }] }));
  const doc = data.spiritRecord;
  const codes = doc.classSelectors.classes.filter(entry => entry.traits.includes('納斯德研究')).map(entry => entry.classCode);
  assert.ok(codes.length >= 5);
  for (const [count, expected] of [0, 0, 2, 2, 4, 4].entries()) {
    const traits = resolveSpiritRecordSelections(doc, codes.slice(0, count));
    for (const type of ['physical', 'magical']) {
      const entries = resolveSpiritRecordEffects(doc, 'DaB', type, traits);
      assert.equal(entries.find(row => row.sourceId === 'spirit-record:default-maxed').stats.cooldownReductionPct, 2);
      assert.equal(entries.find(row => row.sourceId === 'spirit-record:trait:納斯德研究')?.stats.cooldownReductionPct ?? 0, expected);
    }
  }
});

test('冷卻可選欄位嚴格保存、配置庫基準及歷史缺省，傷害與實戰機率完全相同', async () => {
  const data = await readJson('dist/data/game-data.json');
  const original = parseState(JSON.stringify(await readJson('data/examples/public-example-2026-09-28.json')));
  const current = structuredClone(original);
  Object.assign(current.values, { [points]: 100, [headAttribute]: cooldown, [headValue]: '0.5' });
  assert.equal(codeForFieldId(points), 321);
  assert.ok(!Object.hasOwn(original.values, points));
  for (const state of [original, current]) {
    assert.deepEqual(parseLoadoutJson(exportWorkingLoadout(state), original, data).state, state);
  }
  for (const [key, value] of [[points, 101], [headValue, 0], [headValue, 8.5]]) {
    const invalid = { ...current, values: { ...current.values, [key]: value } };
    assert.throws(() => exportWorkingLoadout(invalid));
    assert.throws(() => parseLoadoutJson(encodeSingle(invalid), original, data));
    assert.equal(parseState(JSON.stringify(invalid)).values[key], undefined);
  }
  const previousRoll = { ...current, values: { ...current.values, [headValue]: 8 } };
  const imported = parseLoadoutJson(encodeSingle(previousRoll), original, data);
  assert.deepEqual(imported.clearedFields, [headValue]);
  assert.deepEqual(imported.state.values, Object.fromEntries(Object.entries(current.values).filter(([key]) => key !== headValue)));
  const date = '2026-12-13T00:00:00Z';
  const profile = { id: 'cooldown', name: '冷卻', loadout: current, baseline: original, createdAt: date, updatedAt: date };
  const backup = exportProfileBackup({ schemaVersion: 1, profiles: [profile], activeProfileId: null });
  assert.deepEqual(parseProfileBackup(backup).profiles[0], profile);
  const olderBackup = encodeLibrary({ schemaVersion: 1, profiles: [{ ...profile, loadout: previousRoll, baseline: previousRoll }], activeProfileId: null });
  const [restored] = parseProfileBackup(olderBackup).profiles;
  assert.deepEqual(restored.loadout, imported.state);
  assert.deepEqual(restored.baseline, imported.state);
  const previous = structuredClone(data);
  delete previous.spiritRecord.defaultMaxedStats.cooldownReductionPct;
  previous.spiritRecord.traits = previous.spiritRecord.traits.filter(row => row.statKey !== 'cooldownReductionPct');
  const before = evaluateLoadout(previous, original);
  const after = evaluateLoadout(data, current);
  assert.ok(after.damage);
  assert.deepEqual(after.damage, before.damage);
  assert.deepEqual(after.combatRates, before.combatRates);
  assert.equal(after.cooldownSources.reduce((sum, source) => sum + source.valuePct, 0), 24.5);
});

function finalDamageForShare(share) {
  return calculateFinalDamage({
    lowerDamage: 100,
    upperDamage: 100,
    critRate: 0,
    extremizationRate: 0,
    critDamagePct: 0,
    classCritDamagePassivePct: 0,
    multiplicativeCritDamageOffset: 0,
    bossDamagePct: 0,
    polarizationPct: 0,
    transcendenceSkillDamagePct: 127,
    strongSkillDamagePct: 90,
    transcendenceSkillDamageSharePct: share,
    allSkillDamagePct: 0,
    bleedDamagePct: 0,
    fullHealthKillDamagePct: 0,
    strongerPct: 0,
    heatPct: 0,
    generalMultiplicativeDamage: 1,
    adaptabilityPct: 0,
    superAdaptabilityPct: 0,
    stageAdaptabilityPenaltyPct: 0,
    enemyDefensePct: 0,
    defenseIgnorePct: 0,
  });
}

test('強烈／超越技傷占比接受 0 與 100 端點，且加權倍率端點正確', () => {
  assert.equal(parseTranscendenceSkillDamageShareInput('0'), 0);
  assert.equal(parseTranscendenceSkillDamageShareInput('100'), 100);
  assert.equal(parseTranscendenceSkillDamageShareInput('100.01'), null);
  assert.equal(parseTranscendenceSkillDamageShareInput('-1'), null);
  assert.equal(parseTranscendenceSkillDamageShareInput('1e2'), null);

  assert.equal(finalDamageForShare(100).damageFactors.skillDamage, 2.27);
  assert.equal(finalDamageForShare(100).finalDamage, 227);
  assert.equal(finalDamageForShare(0).damageFactors.skillDamage, 1.9);
  assert.equal(finalDamageForShare(0).finalDamage, 190);
  assert.equal(finalDamageForShare(40).damageFactors.skillDamage, 2.048);
  assert.equal(finalDamageForShare(40).finalDamage, 204.8);
  assert.throws(() => finalDamageForShare(-0.01), /between 0 and 100/);
  assert.throws(() => finalDamageForShare(100.01), /between 0 and 100/);
});

test('舊版配裝匯入保留有效共鳴值，清除負數、小數及超過欄位上限的值', async () => {
  const data = await readJson('dist/data/game-data.json');
  const fieldCode = fieldId => {
    const code = codeForFieldId(fieldId);
    assert.notEqual(code, undefined, `missing transfer code for ${fieldId}`);
    return String(code);
  };
  const oldLoadout = {
    format: 'damage-calculator-loadout',
    formatVersion: 3,
    Job: 'KE',
    // Earlier exports did not carry schemaVersion, share percentage, or the newer toggles.
    values: {
      [fieldCode('Resonance.AllATK.Points')]: 0,
      [fieldCode('Resonance.TranscendenceSkillDMG.Points')]: 100,
      [fieldCode('Resonance.Polarization.Points')]: 50,
      [fieldCode('Resonance.BossDMG.Points')]: 50,
      [fieldCode('Resonance.Adapt.Points')]: 100,
    },
  };

  const current = {
    schemaVersion: 3,
    Job: 'KE',
    values: {},
    lowerwearAlternativeEnabled: false,
    masterBeastSpiritStoneColor: '黃',
    petSkillAttackEnabled: true,
    transcendenceSkillDamageSharePct: 100,
  };
  const result = deserializeLoadout(oldLoadout, current, data);

  assert.equal(result.state.transcendenceSkillDamageSharePct, 100);
  const expected = {
    'Resonance.AllATK.Points': 0,
    'Resonance.TranscendenceSkillDMG.Points': 100,
    'Resonance.Polarization.Points': 50,
    'Resonance.BossDMG.Points': 50,
    'Resonance.Adapt.Points': 100,
  };
  normalizeOptionalEffectValues(expected, createCatalogIndex(data));
  assert.deepEqual(result.state.values, expected);
  assert.equal(result.clearedFields.some(field => field.startsWith('Resonance.')), false);

  const malformed = {
    ...oldLoadout,
    values: {
      [fieldCode('Resonance.AllATK.Points')]: 1000,
      [fieldCode('Resonance.TranscendenceSkillDMG.Points')]: 1.5,
      [fieldCode('Resonance.Polarization.Points')]: -1,
      [fieldCode('Resonance.BossDMG.Points')]: '1e2',
      [fieldCode('Resonance.Adapt.Points')]: '101',
    },
  };
  const invalid = deserializeLoadout(malformed, current, data);
  const invalidExpected = {};
  normalizeOptionalEffectValues(invalidExpected, createCatalogIndex(data));
  assert.deepEqual(invalid.state.values, invalidExpected);
  for (const field of [
    'Resonance.AllATK.Points',
    'Resonance.TranscendenceSkillDMG.Points',
    'Resonance.Polarization.Points',
    'Resonance.BossDMG.Points',
    'Resonance.Adapt.Points',
  ]) assert.ok(invalid.clearedFields.includes(field), `invalid value should be reported: ${field}`);
});

test('計算入口再次驗證共鳴輸入範圍，0 與空欄視為未分配', async () => {
  const document = await readJson('data/resonance-effects.json');
  const pointField = 'Resonance.TranscendenceSkillDMG.Points';
  const input = value => ({ [pointField]: value });

  assert.deepEqual(resolveResonanceEffects(document, input(0)), []);
  assert.deepEqual(resolveResonanceEffects(document, input('')), []);
  assert.equal(resolveResonanceEffects(document, input(100))[0].stats.transcendenceSkillDamagePct, 35);
  assert.equal(resolveResonanceEffects(document, input(100))[0].stats.strongSkillDamagePct, 35);
  for (const invalid of [-1, 1.5, 101, '1e2', '100.0']) {
    assert.throws(() => resolveResonanceEffects(document, input(invalid)), /範圍內的非負整數/);
  }
});

test('載入舊本機狀態時只保留範圍內的共鳴非負整數', () => {
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const stored = JSON.stringify({
    schemaVersion: 3,
    Job: 'KE',
    values: {
      'Resonance.AllATK.Points': '0',
      'Resonance.TranscendenceSkillDMG.Points': '100',
      'Resonance.Polarization.Points': '-1',
      'Resonance.BossDMG.Points': '1.5',
      'Resonance.Adapt.Points': '1e2',
      'Weapon.ENHC': 'Lv.12',
    },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: key => key === 'dab-loadout-v1' ? stored : null },
  });
  try {
    const state = readState('KE');
    assert.deepEqual(state.values, {
      'Resonance.AllATK.Points': 0,
      'Resonance.TranscendenceSkillDMG.Points': 100,
      'Weapon.ENHC': 'Lv.12',
    });
  } finally {
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
    else delete globalThis.localStorage;
  }
});

test('右冰套效在 2 件與 3 件以上分別套用對應最高階，幻影面紗 3 件保留 2set 流血', async () => {
  const document = await readJson('data/equipment/right-ice-set-effects.json');
  const setName = 'ice-series-12';
  const effectsAt = count => resolveRightIceSetEffects(
    document,
    Array.from({ length: count }, () => setName),
    [setName],
  );

  assert.deepEqual(effectsAt(1), []);
  assert.deepEqual(effectsAt(2).map(effect => effect.stats), [{ bleedDamagePct: 10 }]);
  assert.deepEqual(effectsAt(3).map(effect => effect.stats), [{ bleedDamagePct: 10, fullHealthKillDamagePct: 10 }]);
  assert.deepEqual(effectsAt(4).map(effect => effect.stats), [{ bleedDamagePct: 10, fullHealthKillDamagePct: 10 }]);
});
