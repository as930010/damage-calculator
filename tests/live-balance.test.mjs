import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveEquipmentItemContribution } from '../dist/calculation/equipment-catalog.js';
import { readState } from '../dist/frontend/state.js';
import { resolveLoadoutSources } from '../dist/frontend/projection.js';
import { applyWeaponMagicStonePreset } from '../dist/frontend/loadout-normalization.js';
import { sourceLabel } from '../dist/frontend/source-labels.js';
import { resolveAccessoryEffectOptions, resolveColorSetEffects, resolveRaidSetEffects, resolveResonanceEffects, resolveSpiritRecordEffects } from '../dist/calculation/equipment-effects.js';
import { rightIceCooldown } from '../dist/frontend/right-ice-cooldown.js';
import { parseCoreCatalog, parseSkillReferenceCatalog } from '../features/buff-simulator/frontend/data-loader.ts';
import { buildBuffClassData } from '../features/buff-simulator/scripts/class-data.mjs';
import { resolveSavedMembers } from '../features/buff-simulator/frontend/saved-state.ts';
import { calculateTeam } from '../features/buff-simulator/calculation/engine.ts';
import published from './fixtures/balance-v6.03.09.json' with { type: 'json' };

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const live = json('dist/data/game-data.json');
const buff = name => json('features/buff-simulator/data/' + name + '.json');

// The snapshot supplies permanent identities only. Read every balance value from the release inputs.
function preserveIds(path, previous, current, keys = []) {
  const lookup = new Map(current.map(row => [row.id, row]));
  for (const old of previous) {
    const label = path + ' ' + old.id;
    const entry = lookup.get(old.id);
    assert.ok(entry, label + ' 缺少已發布的永久 ID');
    for (const key of keys) assert.deepEqual(entry[key], old[key], label + '.' + key);
  }
}

test('裝備含冰裝及魔法石保留永久身分，解析每個現行部位及用途的最新屬性', () => {
  for (const [path, catalog] of Object.entries(live.catalogs)) {
    const { items } = json('data/' + path);
    preserveIds(path, published[path]?.items ?? [], items, ['slotId', 'seriesId']);
    for (const item of items.filter(item => item.active)) {
      const applications = item.targetApplications ? Object.keys(item.targetApplications) : [undefined];
      for (const application of applications) {
        const actual = resolveEquipmentItemContribution(catalog, item.id, item.slotId, item.id, application);
        assert.deepEqual(actual.stats, item.targetApplications?.[application]?.stats ?? item.stats ?? {}, path + ' ' + item.id);
      }
    }
  }
});

test('武器魔力石按每色的預設逐格計算，保留手動選取與空格', () => {
  const { settingKey, options, colorGroups } = json('data/weapon-grade-options.json');
  const sources = state => resolveLoadoutSources(live, state).sources.shared
    .filter(s => s.sourceId.startsWith('weapon-magic-stone:'));
  for (const grade of options) {
    assert.equal(Object.hasOwn(grade, 'stats'), false);
    const state = readState('KE');
    state.values[settingKey] = grade.id;
    const expected = colorGroups.flatMap(group => {
      const option = group.options.find(entry => entry.id === group.presetByGrade[grade.id]);
      assert.ok(option, grade.name + ' ' + group.name);
      return group.settingKeys.map((_, i) => ({sourceId: 'weapon-magic-stone:' + group.id + ':' + (i + 1), stats: option.stats}));
    });
    assert.equal(expected.length, 27);
    assert.deepEqual(sources(state), expected);
    applyWeaponMagicStonePreset(live, state, grade.id);
    assert.deepEqual(sources(state), expected);
    const group = colorGroups.find(g => g.options.length > 1);
    const other = group.options.find(entry => entry.id !== group.presetByGrade[grade.id]);
    const [first, second] = group.settingKeys;
    state.values[first] = other.id;
    state.values[second] = '';
    applyWeaponMagicStonePreset(live, state, grade.id);
    const custom = structuredClone(expected).filter(s => s.sourceId !== 'weapon-magic-stone:' + group.id + ':2');
    custom.find(s => s.sourceId === 'weapon-magic-stone:' + group.id + ':1').stats = other.stats;
    assert.deepEqual(sources(state), custom);
    state.values[second] = 'unknown-id';
    assert.throws(() => sources(state), /unknown-id/);
    applyWeaponMagicStonePreset(live, state, grade.id, true);
    assert.deepEqual(sources(state), expected);
  }
});

test('對照當期右冰裝備及套效，單件與生效階段的冷卻各計一次', () => {
  const path = 'equipment/right-ice-set-effects.json';
  const sets = json('data/' + path);
  preserveIds(path, published[path].series, sets.series, ['manualSelectable']);
  preserveIds(path, published[path].effects, sets.effects, ['seriesId']);
  const items = json('data/equipment/right-ice.json').items.filter(item => item.active);
  const fields = new Map(live.mapping.selections.filter(m => m.catalogFile === 'equipment/right-ice.json')
    .map(m => [m.slotId, m.selectionField]));
  for (const item of items) {
    assert.ok(fields.has(item.slotId), item.id);
    assert.equal(rightIceCooldown(live, { [fields.get(item.slotId)]: item.id }, []), item.cooldownReductionPct ?? 0, item.id);
  }
  for (const series of sets.series) {
    const values = {};
    let base = 0, count = 0;
    for (const item of items.filter(item => item.seriesId === series.id)) {
      values[fields.get(item.slotId)] = item.id;
      base += item.cooldownReductionPct ?? 0;
      count++;
      const active = sets.effects.filter(e => e.active && e.seriesId === series.id &&
        (e.requiredPieces.operator === 'exactly' ? count === e.requiredPieces.count : count >= e.requiredPieces.count))
        .sort((a, b) => b.requiredPieces.count - a.requiredPieces.count)[0];
      assert.equal(rightIceCooldown(live, values, []), base);
      assert.equal(rightIceCooldown(live, values, [series.id]), base + (active?.cooldownReductionPct ?? 0), series.id + ' ' + count);
    }
  }
});

test('襲擊戰套效、共鳴及賦靈錄採用當期來源與倍率', () => {
  const raids = json('data/raid-set-effects.json');
  preserveIds('raid-set-effects', published['raid-set-effects.json'].sets, raids.sets);
  for (const set of raids.sets) {
    for (let n = 0; n <= set.memberGroups.length; n++) {
      const ids = set.memberGroups.slice(0, n).map(group => group[0]);
      const actual = resolveRaidSetEffects(live.raidSets, ids, '').filter(s => s.sourceId.startsWith(set.id + ':'));
      const count = Math.min(set.pieceCountCap, set.implicitPieces + set.memberGroups.filter(group => group.some(id => ids.includes(id))).length);
      assert.deepEqual(actual, set.tiers.filter(t => t.requiredPieces <= count)
        .map(t => ({ sourceId: set.id + ':' + t.requiredPieces + 'set', stats: t.stats })));
    }
  }
  for (const effect of json('data/resonance-effects.json').effects) {
    const sources = resolveResonanceEffects(live.resonance, { [effect.settingKey]: 1 });
    const stats = Object.fromEntries(Object.entries(effect.stats).map(([key, value]) => [key, effect.multiplier * value]));
    assert.deepEqual(sources.find(s => s.sourceId === effect.id)?.stats, stats, effect.id);
  }
  const spirit = resolveSpiritRecordEffects(live.spiritRecord, 'KE', 'physical', []);
  assert.deepEqual(spirit.find(s => s.sourceId === 'spirit-record:default-maxed').stats,
    json('data/spirit-record-effects.json').defaultMaxedStats);
});

test('飾品鑑定、顏色套效及固定／可選／條件增益按目前的來源獨立套用', () => {
  for (const group of json('data/accessory-special-effects.json').groups) {
    const field = group.inputFields[0];
    for (const [item, options] of Object.entries({ '': group.options, ...group.optionsByEquipmentId })) {
      for (const option of options) {
        const result = resolveAccessoryEffectOptions(live.accessoryEffects,
          { [field]: option.id }, { [group.selectionField]: item });
        assert.deepEqual(result.map(entry => entry.stats), [option.stats], group.id + '.' + option.id);
      }
    }
  }
  for (const option of json('data/color-set-effects.json').options) {
    if (option.stats) assert.deepEqual(resolveColorSetEffects(live.colorSetEffects, option.name).map(s => s.stats), [option.stats]);
  }
  const params = json('data/parameters.json');
  for (const effect of [...params.fixedEffects, ...params.optionalEffects, ...params.conditionalEffects]) {
    const state = readState('KE');
    if (effect.stateKey) state[effect.stateKey] = true;
    const key = effect.requiredSelection?.settingKey ?? effect.settingKey;
    for (const choice of [effect.requiredSelection?.value ?? effect.selectorValue].flat()) {
      if (key) state.values[key] = choice;
      const contributions = resolveLoadoutSources(live, state).sources.shared.filter(s => s.sourceId === effect.sourceId);
      assert.deepEqual(contributions.map(source => source.stats), [effect.stats], effect.sourceId);
    }
  }
});

test('百億套效乘算暴傷只套用於紅、藍，綠套的手套電路板獨立乘算', () => {
  const { settingKey, options } = live.colorSetEffects;
  const formula = options.find(option => option.name === '綠').calculatedStat;
  assert.equal(sourceLabel('fixed-effect:red-upper-crit-damage', live, readState('KE')), '百億套效');
  assert.match(sourceLabel('color-set:綠:gloves-circuit', live, readState('KE')), /手套電路板單技傷/);
  const gloves = live.circuits.inputs.find(slot => slot.slot === 'gloves');
  const sources = (color, value) => {
    const state = readState('KE');
    state.values[settingKey] = color;
    if (value) {
      state.values[gloves.attributeField] = formula.requiredAttribute;
      state.values[gloves.valueField] = value;
    }
    return resolveLoadoutSources(live, state).sources.shared;
  };
  for (const color of ['', '紅', '藍', '綠']) {
    const shared = sources(color, 0.134);
    assert.equal(shared.filter(s => s.sourceId === 'fixed-effect:red-upper-crit-damage').length,
      ['紅', '藍'].includes(color) ? 1 : 0);
    const factors = shared.filter(s => s.sourceId.startsWith('color-set:綠'))
      .map(s => 1 + s.stats.multiplicativeDamagePct / 100);
    assert.deepEqual(factors, color === '綠'
      ? [formula.baseMultiplier, 1 + 0.134 * formula.inputValueToPoints * formula.inputMultiplier / 100] : []);
  }
  assert.deepEqual(sources('綠').filter(s => s.sourceId.startsWith('color-set:')).map(s => s.sourceId), ['color-set:綠']);
});

test('隊伍職業可省略技能說明，仍拒絕重複代碼與錯誤的技能參照', () => {
  const row = { code: 'TestExtra', enabled: true, effects: {} };
  const { classes, skillReference } = buildBuffClassData([row], { roles: [] });
  assert.deepEqual(parseSkillReferenceCatalog(skillReference, classes).roles, [{ code: row.code, skills: [] }]);
  assert.throws(() => buildBuffClassData([row, { ...row, code: 'testextra' }], { roles: [] }), /重複/);
  const entry = { code: row.code, skills: [] };
  for (const roles of [[entry, entry], [{ ...entry, code: 'Unknown' }], [{ ...entry, skills: 1 }]]) {
    const data = buildBuffClassData([row], { roles });
    assert.throws(() => parseSkillReferenceCatalog(data.skillReference, data.classes), TypeError);
  }
});

test('每個職業的 Buff、挑戰模式覆寫及原版／轉換技能均使用當期 JSON', () => {
  const built = name => json('dist/buff-simulator/data/' + name + '.json');
  const input = { classes: built('classes'), classEffects: built('class-effects'), effectTypes: buff('effect-types'),
    loadoutOptions: buff('loadout-options'), calculationParameters: buff('calculation-parameters') };
  const catalog = parseCoreCatalog(input);
  const roster = buff('classes');
  const skillsByCode = new Map(buff('skill-reference').roles.map(row => [row.code, row.skills]));
  const reference = parseSkillReferenceCatalog(built('skill-reference'), catalog.classes);
  assert.deepEqual(input.classes, roster.map(({ code, enabled, uniquenessGroup }) =>
    ({ id: code.toLowerCase(), code, name: code, enabled, ...(uniquenessGroup ? { uniquenessGroup } : {}) })));
  assert.deepEqual(input.classEffects.classes, roster.map(({ enabled, uniquenessGroup, ...profile }) =>
    ({ classId: profile.code.toLowerCase(), ...profile })));
  for (const row of reference.roles) assert.deepEqual(row.skills, skillsByCode.get(row.code) ?? []);
  for (const role of input.classEffects.classes) {
    const skills = catalog.classSkillVersions.get(role.code) ?? [];
    for (const [id, variants] of Object.entries(role.skillVersions ?? {})) {
      const parsed = skills.find(s => s.id === id);
      for (const key of ['normal', 'converted']) assert.deepEqual(parsed[key], variants[key].effects, id + '.' + key);
    }
    for (const mode of ['single', 'challenge']) {
      const classEffects = catalog.classProfiles.find(p => p.record.id === role.classId)[mode];
      assert.deepEqual(classEffects, (mode === 'challenge' ? role.challengeEffects : null) ?? role.effects);
      if (!catalog.classes.find(c => c.id === role.classId).enabled) continue;
      for (const converted of skills.length ? [false, true] : [false]) {
        const versions = Object.fromEntries(skills.map(skill => [skill.id, converted]));
        const members = resolveSavedMembers(catalog, [role.code], mode, { 0: versions });
        assert.equal(members[0]?.classId, role.classId, role.code);
        const result = calculateTeam({ mode, members, options: [], damageBase: catalog.damageBase, defense: catalog.parameters });
        assert.ok(Number.isFinite(result.totalDamageMultiplier), role.code + ' ' + mode);
        const expected = [classEffects, ...skills.map(skill => converted ? skill.converted : skill.normal)]
          .reduce((product, effects) => product * (1 + (effects.debuff ?? 0)), 1);
        assert.ok(Math.abs(result.debuffMultiplier - expected) < 1e-10, role.code + ' ' + mode);
      }
    }
  }
});

test('一般平衡調整不得覆寫屬性上限、武器強化倍率和傷害公式基底', () => {
  const caps = live.attributes.attributes.filter(a => a.cap).map(a => [a.key, a.cap]);
  assert.deepEqual(Object.fromEntries(caps), {
    polarizationPct: { value: 60, scope: 'characterTotal' },
    adaptabilityPct: { value: 60, scope: 'characterTotal' },
  });
  assert.deepEqual(live.attack.weaponEnhancementFactors, { 8: 1.6, 9: 1.75, 10: 2.15, 11: 2.55, 12: 2.95, 13: 3.35 });
  assert.equal(live.parameters.critDamageProductBasePct, 50);
  assert.equal(live.parameters.critDamageProductBaselinePctToSubtract, 150);
  const rules = buff('calculation-parameters');
  assert.equal(rules.actionSpeed.multiplicativeCap, 0.4);
  assert.equal(rules.controlTime.capSeconds, 15);
  assert.equal(rules.controlTime.secondsPerResistancePoint, 0.01);
  assert.equal(rules.challenge.defenseBreakCoefficient, 0.9586);
});
