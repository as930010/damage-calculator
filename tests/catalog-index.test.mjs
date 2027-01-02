import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { referenceGameData } from './balance-reference.mjs';
import { createRuntime, createPage, gameData, normalize, digest, historicalResultHtml, historicalEvaluationData } from './loadout-evaluation-harness.mjs';
import { complete, incomplete, legacyStartup, choiceContexts, importCases, candidateTransform, captureCall, monitorCatalogData } from './catalog-index-scenarios.mjs';

const fixture = JSON.parse(await readFile(new URL('./fixtures/catalog-index.json', import.meta.url), 'utf8'));
const runtime = await createRuntime({ transformSource: candidateTransform });
const transfer = await runtime.load('frontend/loadout-transfer.ts');
const { createCatalogIndex, createCatalogIndexScope } = await runtime.load('frontend/catalog-index.ts');
const { normalizeOptionalEffectValues } = await runtime.load('frontend/state.ts');
const { upgradeCatalogState, legacyCatalogId, legacyCatalogName } = await runtime.load('frontend/legacy-catalog.ts');
const { catalogLabel, catalogIdentity } = await runtime.load('frontend/catalog-identity.ts');
const index = createCatalogIndex(gameData, 'fixture');
const prestoSeries = 'ice-series-13';
const prestoIds = new Set([prestoSeries, ...Object.values(gameData.catalogs).flatMap(catalog =>
  catalog.items.filter(item => item.seriesId === prestoSeries).map(item => item.id))]);
function compatibleTestLabel(field, id) {
  if (!prestoIds.has(id)) {
    try { return legacyCatalogName(field, id); }
    catch (error) { if (error.name !== 'RangeError') throw error; }
  }
  const label = catalogLabel(gameData, field, id);
  assert.ok(label, field + ': missing current label for ' + id);
  return label;
}

function assertStoredStateMatches(actualJson, expectedJson) {
  const actual = upgradeCatalogState(JSON.parse(actualJson)), expected = upgradeCatalogState(JSON.parse(expectedJson));
  normalizeOptionalEffectValues(expected.values, index);
  assert.equal(actual.Job, expected.Job);
  for (const [fieldId, value] of Object.entries(expected.values)) assert.equal(actual.values[fieldId], value, fieldId);
  for (const key of ['lowerwearAlternativeEnabled', 'masterBeastSpiritStoneColor', 'petSkillAttackEnabled', 'transcendenceSkillDamageSharePct'])
    assert.equal(actual[key], expected[key], key);
}

function normalizeCapturedImport(snapshot, catalogIndex = index) {
  const expected = structuredClone(snapshot);
  if (expected.value?.state?.values) {
    expected.value.state = normalize(upgradeCatalogState(expected.value.state));
    normalizeOptionalEffectValues(expected.value.state.values, catalogIndex);
    expected.value.state.nutProtectionPotionEnabled = false;
    expected.value.state.nephronRaidEnabled = false;
  }
  return expected;
}

// Check the dynamic timestamp separately while retaining exact legacy bytes and order.
function assertTransfer(actual, snapshot) {
  const { updatedAt } = JSON.parse(actual.json);
  assert.equal(new Date(updatedAt).toISOString(), updatedAt);
  const expected = structuredClone(snapshot);
  const { transcendenceSkillDamageSharePct, ...payload } = JSON.parse(expected.json);
  expected.json = JSON.stringify({ ...payload, nutProtectionPotionEnabled: false,
    nephronRaidEnabled: false, transcendenceSkillDamageSharePct, updatedAt }) + '\n';
  assert.deepEqual(normalize(actual), expected);
}

// Pin the historical order and independently verify the entire current option list.
// New catalog entries then need no second hand-maintained list in this test.
function liveEquipmentChoices(field, values) {
  const mapping = index.equipmentMappings.get(field);
  if (mapping?.catalogFile === gameData.mapping.magicStoneSelections.catalogFile) return gameData.catalogs[mapping.catalogFile].items
    .filter(item => item.active && item.slotId === mapping.slotId && (!item.targetApplications || item.targetApplications[mapping.application]))
    .map(item => catalogLabel(gameData, field, item.id));
  if (mapping) return gameData.catalogs[mapping.catalogFile].items
    .filter(item => item.active && item.slotId === mapping.slotId && (!item.targetApplications || item.targetApplications[mapping.application]))
    .map(item => compatibleTestLabel(field, item.id));
  const accessory = gameData.accessoryEffects.groups.find(group => group.inputFields.includes(field));
  if (accessory) return (accessory.optionsByEquipmentId?.[values[accessory.selectionField]] ?? accessory.options).map(option => compatibleTestLabel(field, option.id));
  if (gameData.appraisals.slots.some(slot => slot.inputFields.includes(field))) return gameData.appraisals.options.map(option => option.name);
  const group = [...Object.values(gameData.weaponAppraisals.groups), gameData.weaponGrades,
    ...gameData.weaponGrades.colorGroups, gameData.giantStones].find(g => g.settingKey === field || g.settingKeys?.includes(field));
  return group?.options.map(option => option.name);
}

test('ordered field choices match the complete catalog and each dependent input', () => {
  for (const context of choiceContexts()) {
    const values = upgradeCatalogState({schemaVersion: 3, values: context.values}).values;
    for (const field of Object.keys(fixture.choices[context.id])) {
      const additions = gameData.nephronArmor.fields.some(entry => entry.magazineField === field) ? ['支援彈匣I', '支援彈匣II', '超級彈匣I', '超級彈匣II'] : [];
      if (gameData.transformations.slots.some(slot => slot.choiceField === field)) additions.push('無關傷害');
      if (field === 'Accessory.Bottom') additions.push('夢繞氣息');
      const expected = fixture.choices[context.id][field];
      if (field === 'Stage.BossDEF') {
        assert.deepEqual(Array.from(index.resolveFieldChoices(field, values)), [0, 71.92, 83.91, 95.86]);
        continue;
      }
      if (gameData.spiritRecord.classSelectors.settingKeys.includes(field)) {
        const codes = Array.from(index.resolveFieldChoices(field, values));
        assert.deepEqual(codes, gameData.classes.classes.map(role => role.id), field + ': current roster');
        assert.deepEqual(codes.filter(code => expected.includes(code)), expected, field + ': historical class order');
        continue;
      }
      const magicStoneMapping = index.equipmentMappings.get(field);
      const stoneAdditions = magicStoneMapping?.catalogFile === gameData.mapping.magicStoneSelections.catalogFile
        ? magicStoneMapping.application === 'armor'
          ? { '亞特瑪2.5%超越': ['亞特瑪2.5%強烈', '亞特瑪2.5%超越', '亞特瑪2%強烈/超越'] }
          : { '亞特瑪5%超越': ['亞特瑪5%強烈', '亞特瑪5%超越', '亞特瑪4%強烈/超越'] }
        : {};
      const currentExpected = Array.isArray(expected) ? expected.flatMap(choice => stoneAdditions[choice] ?? [choice]) : expected;
      const choices = index.resolveFieldChoices(field, values);
      const actual = choices ? Array.from(choices, id => magicStoneMapping?.catalogFile === gameData.mapping.magicStoneSelections.catalogFile
        ? catalogLabel(gameData, field, id) : field === 'Effect.Emblem' && id === 'mark-challenge-mode' ? id : compatibleTestLabel(field, id)) : null;
      if (field === 'MasterBeast.Head.CustomAttribute') {
        assert.deepEqual(actual, [...expected.slice(0, -1), '所有技能冷卻', expected.at(-1)], field);
        continue;
      }
      if (field === 'Effect.Emblem') {
        assert.deepEqual(actual, ['有', 'mark-challenge-mode', '沒有'], field);
        assert.deepEqual(actual.filter(value => value !== 'mark-challenge-mode'), expected, field + ': historical choices');
        continue;
      }
      if (gameData.rightIceSets.selectionFields.includes(field)) {
        const label = catalogLabel(gameData, field, prestoSeries);
        const published = actual.filter(value => expected.includes(value) || value === label);
        assert.equal(published[1], label, field + ': published order after the original knight entry');
        assert.deepEqual(published.filter(value => value !== label), expected, field + ': historical set choices');
        continue;
      }
      const live = liveEquipmentChoices(field, values);
      if (expected === null && live) {
        assert.deepEqual(actual, live, field + ': scoped catalog');
        continue;
      }
      if (live && Array.isArray(currentExpected)) {
        assert.deepEqual(actual, live, field + ': current catalog');
        const historical = actual.filter(choice => currentExpected.includes(choice));
        if (magicStoneMapping?.catalogFile === gameData.mapping.magicStoneSelections.catalogFile) {
          const hunting = currentExpected.find(choice => choice.startsWith('狩獵'));
          if (hunting) {
            const others = currentExpected.filter(choice => choice !== hunting);
            const unrelated = others.indexOf('無關傷害');
            others.splice(unrelated < 0 ? others.length : unrelated, 0, hunting);
            assert.deepEqual(historical, others, field + ': historical stones in adjusted order');
            continue;
          }
        }
        // Equipment pickers follow the item catalog; the retired validator sometimes enumerated the same IDs in a different order.
        if (magicStoneMapping && !magicStoneMapping.application) assert.deepEqual([...historical].sort(), [...currentExpected].sort(), field);
        else assert.deepEqual(historical, currentExpected, field + ': historical choices');
      } else {
        assert.deepEqual(actual, additions.length ? [...currentExpected, ...additions] : currentExpected, context.id + ': ' + field);
      }
    }
  }
});

test('complete/incomplete exports retain exact compact v3 JSON, order and omissions', () => {
  for (const [state, expected] of [[complete, fixture.transfers.export], [incomplete, fixture.transfers.incompleteExport]]) {
    const before = digest(state);
    assertTransfer(transfer.serializeLoadout(state, gameData, index), expected);
    assertTransfer(transfer.serializeLoadout(state, gameData), expected);
    assert.equal(digest(state), before);
  }
});

test('聖獸迷鏡匯出及匯入保留原檔位，浮點尾差仍按 15 位有效數字處理', async () => {
  const { codeForFieldId } = await runtime.load('frontend/field-lookup.ts');
  const field = 'MasterBeast.Head.Mirror.1.Value';
  const code = codeForFieldId(field);
  for (const raw of [0.007, 0.007000000000000001, 0.0065, 0.007000000001]) {
    const state = { ...complete, values: { ...complete.values, [field]: raw } };
    const expected = Number(raw.toPrecision(15));
    const payload = JSON.parse(transfer.serializeLoadout(state, gameData, index).json);
    assert.equal(payload.values[code], expected);
    payload.values[code] = raw;
    assert.equal(transfer.deserializeLoadout(payload, state, gameData, index).state.values[field], expected);
  }
});

for (const scenario of importCases(fixture.transfers.export.json)) {
  test(`import policy: ${scenario.id}`, () => {
    const before = digest(complete);
    const actual = captureCall(() => transfer.deserializeLoadout(scenario.raw, complete, gameData, index));
    if (scenario.id === 'legacy-venue') {
      const values = actual.value.state.values;
      assert.equal(values['Effect.Environment'], undefined);
      assert.ok(actual.value.clearedFields.includes('Effect.Environment'));
      assert.notEqual(values['Left.Armor.Gloves.Circuit.Attribute'], '單技傷%');
      assert.notEqual(values['MasterBeast.Head.CustomAttribute'], '其他');
      assert.equal(values['Effect.Title'], legacyCatalogId('Effect.Title', complete.values['Effect.Title']));
      assert.equal(actual.value.state.Job, complete.Job);
    } else assert.deepEqual(actual, normalizeCapturedImport(fixture.transfers[scenario.id]));
    assert.equal(digest(complete), before);
  });
}

// The historical picker list includes the fields now created on first expansion.
const editorPreferences = {
  'damage-calculator.disclosures.v1': JSON.stringify({
    'global-sources': true, 'weapon-magic-stone': true,
    'inspector:weapon:武器鑑定': true, 'inspector:weapon:武器變換': true, 'inspector:weapon:刻印石': true,
  }),
};

async function captureLegacyChoices(state) {
  const choices = [];
  const page = await createPage(state, complete, {
    data: historicalEvaluationData(), storage: editorPreferences,
    globals: { __captureChoices: (label, options) => choices.push(normalize({ label, options })) },
    transformSource(file, source) {
      // The historical digest includes presentation text. Replay that formatter to keep
      // the fixture intact, then compare live option identities independently.
      if (file === 'frontend/equipment-stat-summary.ts') return `
        import { formatNumber } from './data.ts';
        export function createEquipmentStatSummary(attributes) {
          return stats => Object.entries(stats).filter(([, value]) => value !== 0)
            .map(([key, value]) => (attributes.find(entry => entry.key === key)?.name ?? key) + ' ' + formatNumber(value))
            .join(' · ');
        }`;
      return candidateTransform(file, source);
    },
  });
  try {
    return { choices, resultHash: digest(historicalResultHtml(page.dom.window.document)) };
  } finally { page.close(); }
}

function choiceIdentities(choices) {
  return choices.map(({ label, options }) => ({
    label,
    options: options.map(({ detail, ...identity }) => identity),
  }));
}

for (const [id, state] of [['complete', complete], ['legacy-startup', legacyStartup], ['incomplete', incomplete]]) {
  test(`actual main candidates, results and saved states: ${id}`, async () => {
    const choices = [], before = digest(gameData);
    if (id !== 'complete') {
      const page = await createPage(state, complete, { expectStartupError: true });
      try {
        assert.match(page.dom.window.document.querySelector('.error-card').textContent, /Effect.Environment.*小屋/);
        assert.equal(page.dom.window.localStorage.getItem('dab-loadout-v1'), JSON.stringify(state));
        assert.equal(page.dom.window.localStorage.getItem('dab-baseline-v1'), JSON.stringify(complete));
        assert.equal(digest(gameData), before);
      } finally { page.close(); }
      return;
    }
    const page = await createPage(state, complete, { data: referenceGameData(gameData), transformSource: candidateTransform, storage: editorPreferences,
      globals: { __captureChoices: (label, options) => choices.push(normalize({ label, options })) } });
    try {
      const { choices: historicalChoices, resultHash } = await captureLegacyChoices(state);
      // Keep the published digest for its original candidate set. Check current
      // additions separately before comparing the remaining candidates.
      const engravingLabels = new Set(['效果', '數值']);
      const transformLabels = new Set(gameData.transformations.slots.map((_, i) => `變換 ${i + 1}`));
      const historicalCandidates = historicalChoices.filter(({ label }) => !engravingLabels.has(label)).map(choice => {
        if (!transformLabels.has(choice.label)) return choice;
        assert.deepEqual(choice.options.at(-1), { value: '無關傷害', label: '無關傷害' });
        return { ...choice, options: choice.options.slice(0, -1) };
      });
      const historicNames = historicalCandidates.map(({ label, options }) => {
        let historicalOptions = options.filter(option => !prestoIds.has(option.value));
        if (label === 'Boss防禦') {
          assert.deepEqual(options.map(o => o.value), ['0', '71.92', '83.91', '95.86']);
          historicalOptions = fixture.choices.complete['Stage.BossDEF'].map(n => ({ value: String(n), label: String(n) }));
        } else if (label === '標誌') {
          historicalOptions = options.filter(option => option.value !== 'mark-challenge-mode').map(option => {
            const name = legacyCatalogName('Effect.Emblem', option.value);
            return { ...option, value: name, label: name };
          });
        } else if (options.some(option => option.value === 'magic-stone-limit-crit-extremization')) {
          historicalOptions = [
            options.find(option => option.value === 'magic-stone-hunting-boss-damage'),
            ...options.filter(option => !['magic-stone-limit-crit-extremization', 'magic-stone-hunting-boss-damage'].includes(option.value)),
          ];
        }
        return { label, options: historicalOptions.map(option => {
          const historical = option.label.replace('秘宴假面', '真理假面');
          return option.value !== option.label && typeof option.value === 'string' && /^([a-z]+-)+/.test(option.value)
            ? { ...option, value: historical, label: historical } : option;
        }) };
      });
      // 套效已移到聖獸潛力旁。先確認新位置，只在比對歷史快照時還原舊順序。
      const setIndex = historicNames.findIndex(choice => choice.label === '百億/內布隆套效');
      assert.ok(setIndex > 0);
      assert.equal(historicNames[setIndex - 1].label, '聖獸潛力');
      const [armorSet] = historicNames.splice(setIndex, 1);
      const atmaIndex = historicNames.findIndex(choice => choice.label === '亞特瑪屬性');
      assert.ok(atmaIndex >= 0);
      historicNames.splice(atmaIndex, 0, armorSet);
      assert.equal(digest(historicNames), fixture.pages[id].choicesHash);
      assert.deepEqual(choiceIdentities(choices), choiceIdentities(historicalChoices));
      assert.equal(choices.filter(({ label }) => label === '效果').length, 3);
      assert.equal(choices.filter(({ label }) => label === '數值').length, 3);
      assert.equal(choices.length, fixture.pages[id].pickerCount + 6);
      assert.equal(resultHash, fixture.pages[id].resultHash);
      assert.ok(page.dom.window.document.querySelector('#results [data-disclosure-key="stat:cooldownResetPct"]'));
      assert.doesNotMatch(page.dom.window.document.querySelector('#damage-result').textContent, /尚未計算/);
      assertStoredStateMatches(page.dom.window.localStorage.getItem('dab-loadout-v1'), fixture.pages[id].savedState);
      assertStoredStateMatches(page.dom.window.localStorage.getItem('dab-baseline-v1'), fixture.pages[id].savedBaseline);
      assert.equal(page.runtime.counts.createCatalogIndex, 1);
      assert.equal(digest(gameData), before);
    } finally { page.close(); }
  });
}

test('validation index keeps first-match and missing-catalog semantics', async () => {
  const { findValidationCatalog, createValidationCatalogIndex } = await runtime.load('frontend/input-validation.ts');
  const inputs = [{ fieldIds: ['a'], catalogId: 'missing' }, { fieldIds: ['a', 'b'], catalogId: 'same' }];
  const catalogs = [{ id: 'same', options: [{ value: 1 }] }, { id: 'same', options: [{ value: 2 }] }];
  const lookup = createValidationCatalogIndex(inputs, catalogs);
  for (const field of ['a', 'b', 'unknown']) assert.equal(lookup(field), findValidationCatalog(inputs, catalogs, field));
});

test('UI class-code resolver preserves case handling, order and invalid-input policy', async () => {
  const { resolveClassCode, createClassCodeResolver } = await runtime.load('frontend/class-code.ts');
  const codes = index.activeClasses.map(entry => entry.id), resolve = createClassCodeResolver(codes);
  for (const value of [...codes, ...codes.map(code => code.toUpperCase()), ...codes.map(code => code.toLowerCase()), '', '中文', 'KE1', ' KE', gameData.classes.classes[0].name]) {
    assert.equal(resolve(value), resolveClassCode(value, codes), value);
  }
  const duplicate = createClassCodeResolver(['Ke', 'KE']);
  assert.equal(duplicate('ke'), 'Ke');
  assert.equal(index.isActiveClass('ke'), false); // Import requires exact active IDs.

  const data = structuredClone(gameData);
  const role = data.classes.classes.find(entry => entry.active && index.spiritClassCodes.includes(entry.id));
  role.active = false;
  const changed = createCatalogIndex(data);
  assert.equal(changed.resolveActiveClassCode(role.id), null);
  assert.equal(changed.resolveSpiritClassCode(role.id), role.id);
});

test('one revision builds one index; reload and in-place data edits with a new version replace it', () => {
  const scope = createCatalogIndexScope(), data = structuredClone(gameData);
  runtime.resetCounts(); const first = scope.get(data, 1);
  first.resolveFieldChoices('Effect.Title', {});
  assert.equal(scope.get(data, 1), first);
  assert.equal(runtime.counts.createCatalogIndex, 1);
  data.otherEffects.titles[0].name = 'renamed-title';
  const second = scope.get(data, 2);
  assert.notEqual(first, second);
  assert.equal(second.resolveFieldChoices('Effect.Title', {})[0], data.otherEffects.titles[0].id);
  assert.equal(catalogLabel(data, 'Effect.Title', data.otherEffects.titles[0].id), 'renamed-title');
  assert.equal(runtime.counts.createCatalogIndex, 2);
  assert.notEqual(scope.get(structuredClone(data), 2), second);
  assert.equal(runtime.counts.createCatalogIndex, 3);
  assert.notEqual(scope.get(data, 1), first); // No historical Map of revisions.
  assert.throws(() => transfer.serializeLoadout(complete, data, index), /different data load/);
});

test('each dropdown has a single source for choices, including dependent fields', () => {
  const data = structuredClone(gameData);
  const { inputs, catalogs } = data.simulatorInputs;
  const marker = 'test-only fallback';
  // A dependent field may legitimately have no choices until its parent is selected.
  for (const catalog of catalogs) catalog.options = [{ value: marker }];
  const probe = createCatalogIndex(data);
  for (const input of inputs) for (const field of input.fieldIds) {
    const usesFallback = probe.resolveFieldChoices(field, {})?.includes(marker);
    const stored = index.validationCatalog(field).options;
    if (gameData.spiritRecord.classSelectors.settingKeys.includes(field)) {
      assert.equal(usesFallback, false, field);
      assert.deepEqual(stored.map(option => option.value), Array.from(index.spiritClassCodes));
    } else {
      assert.equal(usesFallback, stored.length > 0, field);
    }
  }
});

test('空裝備欄位不建立物品清單，點選部位才載入，已選 ID 仍須驗證', async () => {
  const data = structuredClone(gameData);
  const reads = new Map();
  for (const [file, catalog] of Object.entries(data.catalogs)) {
    const items = catalog.items;
    Object.defineProperty(catalog, 'items', { get() {
      reads.set(file, (reads.get(file) ?? 0) + 1);
      return items;
    } });
  }
  const field = 'Right.Ice.FaceTop';
  const values = { [field]: '', 'Accessory.Top': '', 'Left.Ice.Set': '', 'Costume.OnePiece': '' };
  const state = { ...upgradeCatalogState(structuredClone(complete)), values, lowerwearAlternativeEnabled: false };
  const page = await createPage(state, null, { globals: { fetch: async () => ({ok: true, json: async () => data}) } });
  try {
    const { assertCatalogSelections } = await page.runtime.load('frontend/catalog-identity.ts');
    const { projectEquipmentDefenseRates } = await page.runtime.load('frontend/projection.ts');
    const { rightIceCooldown } = await page.runtime.load('frontend/right-ice-cooldown.ts');
    assertCatalogSelections(data, values);
    projectEquipmentDefenseRates(data, state);
    assert.throws(() => rightIceCooldown(data, values, ['missing']), /未知的右冰套效/);
    assert.deepEqual([...reads.keys()], [data.mapping.magicStoneSelections.catalogFile]);
    const slot = page.dom.window.document.querySelector('[data-slot-id="Right.Ice.FaceTop"]');
    assert.equal(slot.dataset.configuration, 'empty');
    slot.click();
    assert.equal(reads.get('equipment/right-ice.json'), 1);
    assert.throws(() => assertCatalogSelections(data, { [field]: 'missing' }), /無效的識別碼/);
    assert.equal(reads.get('equipment/right-ice.json'), 1);
    assert.equal(reads.size, 2);
  } finally { page.close(); }
});

test('normalizing optional defaults leaves equipment catalogs unloaded', () => {
  const data = structuredClone(gameData);
  for (const catalog of Object.values(data.catalogs)) {
    Object.defineProperty(catalog, 'items', { get() { assert.fail('unexpected equipment scan'); } });
  }
  const cold = createCatalogIndex(data);
  const values = {};
  normalizeOptionalEffectValues(values, cold);
  assert.equal(values['Pet.Passive'], 'pet-no-effect');
  assert.equal(values['GuildFountain.Stage3'], '無關傷害');
  assert.equal(normalizeOptionalEffectValues(values, cold), false);
});

test('單欄編輯與完整整理一致，非相關編輯不讀其他部位', async () => {
  const { normalizeEquipmentEdit, normalizeNephronMagazineSelections } = await runtime.load('frontend/state.ts');
  const { FIELD_ID_TO_CODE } = await runtime.load('frontend/field-ids.ts');
  const base = upgradeCatalogState(complete).values;
  normalizeNephronMagazineSelections(base, index);
  normalizeOptionalEffectValues(base, index);
  for (const fieldId of Object.keys(FIELD_ID_TO_CODE)) {
    const edits = fieldId.endsWith('.Rows') ? ['[{"attribute":"無關傷害","percentageValue":0.15}]'] : ['', '無關傷害'];
    for (const value of edits) {
      const actual = { ...base, [fieldId]: value }, expected = { ...actual };
      normalizeNephronMagazineSelections(expected, index);
      normalizeOptionalEffectValues(expected, index);
      normalizeEquipmentEdit(actual, index, fieldId);
      assert.deepEqual(actual, expected, fieldId);
    }
  }
  const values = new Proxy({ 'Weapon.ENHC': 'Lv.12' }, {
    get(target, key) {
      assert.equal(key, 'Weapon.ENHC');
      return target[key];
    },
  });
  normalizeEquipmentEdit(values, index, 'Weapon.ENHC');
});

test('未選屬性時不整理變換及芯片檔位，切換後只建立各自的選項一次', () => {
  const data = structuredClone(gameData);
  const transform = data.nephronArmor.fields[0].transformFields[0];
  const chip = data.chipSlots.slots[0];
  const cases = [
    [data.nephronArmor.transformations, 'name', transform.attributeField, transform.valueField,
      item => item.tierValuesPct.map(value => value / 100)],
    [data.chips.chips, 'id', chip.attributeField, chip.tuningField,
      item => item.tuningLevels.map(level => level.level)],
  ];
  for (const [items, key, parent, field, choices] of cases) {
    const [first, second] = items;
    const id = first[key];
    let reads = 0;
    Object.defineProperty(first, key, { get() { reads++; return id; } });
    const catalog = createCatalogIndex(data);
    const resolve = value => catalog.resolveFieldChoices(field, { [parent]: value });
    assert.equal(resolve(undefined).length, 0);
    assert.equal(resolve('').length, 0);
    assert.equal(reads, 0);
    const result = resolve(id);
    assert.deepEqual(Array.from(result), choices(first));
    assert.ok(Object.isFrozen(result));
    assert.deepEqual(Array.from(resolve(second[key])), choices(second));
    assert.equal(resolve(id), result);
    assert.equal(reads, 1);
  }
});

test('cold query only materializes its requested candidates; warm lookups do not scan data', () => {
  const observed = monitorCatalogData(structuredClone(gameData));
  const cold = createCatalogIndex(observed.data);
  observed.reset(); runtime.resetCounts();
  const choices = cold.resolveFieldChoices('Effect.Title', {});
  assert.equal(runtime.counts.staticChoiceArrays, 1);
  assert.equal(observed.counts['otherEffects.titles.map'], 1);
  assert.equal(observed.counts['otherEffects.consumables.map'], undefined);
  observed.reset(); runtime.resetCounts();
  for (let i = 0; i < 100; i++) assert.equal(cold.resolveFieldChoices('Effect.Title', {}), choices);
  assert.equal(runtime.counts.staticChoiceArrays ?? 0, 0);
  assert.deepEqual(observed.counts, {});
  assert.throws(() => choices.push('pollution'), { name: 'TypeError' });
});

test('right ice options and labels skip magic stones and unrelated effects', () => {
  const data = structuredClone(gameData);
  const effects = data.otherEffects;
  const stones = data.mapping.magicStoneSelections;
  let reads = 0;
  Object.defineProperty(data.mapping, 'magicStoneSelections', { get() { reads++; return stones; } });
  Object.defineProperty(data, 'otherEffects', { get() { reads++; return effects; } });
  const catalog = catalogIdentity(data);
  for (const { field, items } of catalog.rightIce().fields) {
    for (const [id, entry] of items) assert.equal(catalogLabel(data, field, id), entry.label);
  }
  assert.equal(reads, 0);
  const stoneField = stones.inputGroups[0].selectionField;
  assert.ok(catalog.fields.has(stoneField));
  assert.equal(catalog.mappings.get(stoneField).catalogFile, stones.catalogFile);
  const title = effects.titles[0];
  assert.equal(catalogLabel(data, 'Effect.Title', title.id), title.name);
});

test('查詢單一魔法石孔位不展開其他孔位，完整清單保留原始順序與用途', () => {
  const data = structuredClone(gameData);
  const { inputGroups, catalogFile, slotId } = data.mapping.magicStoneSelections;
  const reads = [];
  const expected = inputGroups.map(group => ({ ...group, catalogFile, slotId }));
  for (const group of inputGroups) {
    const { application } = group;
    Object.defineProperty(group, 'application', { get() { reads.push(group.selectionField); return application; } });
  }
  const catalog = createCatalogIndex(data);
  catalog.resolveFieldChoices('Weapon.ENHC', {});
  assert.equal(catalog.hasIdChoices(inputGroups[0].selectionField), true);
  assert.deepEqual(reads, []);
  const last = inputGroups.at(-1).selectionField;
  const mapping = catalog.equipmentMapping(last);
  assert.equal(catalog.equipmentMapping(last), mapping);
  assert.deepEqual(reads, [last]);
  const all = catalog.equipmentMappings;
  assert.equal(all.get(last), mapping);
  assert.deepEqual(normalize([...all.values()]), [...data.mapping.selections, ...expected]);
  assert.equal(reads.length, inputGroups.length);
});

test('共用鑑定選項只建立一份清單，飾品專屬鑑定仍依部位分開', () => {
  const data = structuredClone(gameData);
  const [a, b] = data.accessoryEffects.groups;
  const id = 'test-only-option';
  b.options = a.options;
  a.optionsByEquipmentId = { first: [{ id, name: '限定甲' }] };
  b.optionsByEquipmentId = { second: [{ id, name: '限定乙' }] };
  const catalog = createCatalogIndex(data);
  const [first, second] = data.appraisals.slots.map(slot => slot.inputFields[0]);
  assert.equal(catalog.resolveFieldChoices(first, {}), catalog.resolveFieldChoices(second, {}));
  assert.equal(catalogLabel(data, a.inputFields[0], id), '限定甲');
  assert.equal(catalogLabel(data, b.inputFields[0], id), '限定乙');
  assert.deepEqual(Array.from(catalog.resolveFieldChoices(a.inputFields[0], { [a.selectionField]: 'first' })), [id]);
  assert.ok(!catalog.resolveFieldChoices(b.inputFields[0], { [b.selectionField]: 'first' }).includes(id));
});

test('accessory labels load on demand and include equipment-specific choices', () => {
  const data = structuredClone(gameData);
  const group = data.accessoryEffects.groups[0];
  const [field] = group.inputFields;
  let reads = 0;
  const extra = { id: 'extra', get name() { reads++; return '限定鑑定'; } };
  group.optionsByEquipmentId = { example: [extra] };
  createCatalogIndex(data);
  assert.equal(reads, 0);
  assert.equal(catalogLabel(data, field, extra.id), '限定鑑定');
  assert.equal(catalogLabel(data, field, extra.id), '限定鑑定');
  assert.equal(reads, 1);
});

test('equipment choices, transfers, appraisals and damage share one catalog pass', async () => {
  const { evaluateLoadout } = await runtime.load('frontend/projection.ts');
  const { clearInvalidAccessoryAppraisals } = await runtime.load('frontend/loadout-normalization.ts');
  const data = structuredClone(gameData);
  let reads = 0;
  for (const catalog of Object.values(data.catalogs)) {
    catalog.items = new Proxy(catalog.items, { get(items, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(items, key, receiver);
    } });
  }
  const catalog = createCatalogIndex(data);
  assert.equal(reads, 0);
  const files = new Set();
  for (const mapping of catalog.equipmentMappings.values()) {
    files.add(mapping.catalogFile);
    const items = catalog.equipmentItems(mapping);
    assert.ok(Object.isFrozen(items));
    const ids = catalog.resolveFieldChoices(mapping.selectionField, {});
    for (const item of items) {
      assert.ok(ids.includes(item.id));
      assert.ok(catalogLabel(data, mapping.selectionField, item.id));
      assert.equal(catalog.equipmentById(mapping, item.id), item);
      assert.equal(catalog.resolveEquipmentCode(mapping, catalog.equipmentCode(item.id)), item);
    }
  }
  const state = upgradeCatalogState(structuredClone(complete));
  clearInvalidAccessoryAppraisals(data, state);
  const result = evaluateLoadout(data, state);
  assert.ok(result.damage, result.damageError?.message);
  assert.equal(result.damage.result.finalDamage.finalDamage, evaluateLoadout(gameData, state).damage.result.finalDamage.finalDamage);
  assert.equal(reads, [...files].reduce((sum, file) => sum + data.catalogs[file].items.length, 0));
});

test('draft and profile conversion preserve the source document and preview emblem labels', async () => {
  const { parseState, parseStateDocument } = await runtime.load('frontend/state.ts');
  const { snapshot } = await runtime.load('frontend/loadout-profiles.ts');
  for (const schemaVersion of [3, 4]) for (const label of ['有', '沒有']) {
    const raw = JSON.stringify({ schemaVersion, Job: 'DaB', values: { 'Effect.Emblem': label } });
    const original = parseStateDocument(raw);
    const current = upgradeCatalogState(original);
    assert.equal(current.schemaVersion, 4);
    assert.equal(current.values['Effect.Emblem'], legacyCatalogId('Effect.Emblem', label));
    assert.equal(upgradeCatalogState(current), current);
    assert.deepEqual(parseState(raw), current);
    assert.deepEqual(snapshot(original), current);
    assert.equal(original.schemaVersion, schemaVersion);
    assert.equal(original.values['Effect.Emblem'], label);
  }
});

test('讀取工作草稿時同步清理欄位與轉換舊名稱，讀取原始文件仍保留版本', async () => {
  const { parseState, parseStateDocument, parseStateValue } = await runtime.load('frontend/state.ts');
  const source = { schemaVersion: 3, Job: 'DaB', values: {
    'Effect.Emblem': '有', 'Resonance.AllATK.Points': '55', 'Resonance.BossDMG.Points': -1,
    'MasterBeast.Head.CustomAttribute': '所有技能冷卻', 'MasterBeast.Head.CustomValue': 8,
    'not-a-field': 'ignored',
  } };
  const raw = JSON.stringify(source);
  const original = parseStateDocument(raw);
  assert.deepEqual(parseStateValue(source), original);
  assert.equal(original.schemaVersion, 3);
  assert.deepEqual(normalize(original.values), {
    'Effect.Emblem': '有', 'Resonance.AllATK.Points': 55, 'MasterBeast.Head.CustomAttribute': '所有技能冷卻',
  });
  assert.deepEqual(parseState(raw), upgradeCatalogState(original));
  assert.equal(JSON.stringify(source), raw);
  source.values['Effect.Emblem'] = '未知徽章';
  assert.throws(() => parseState(JSON.stringify(source)), /無法辨識舊配裝欄位 Effect.Emblem/);
});

test('legacy labels cannot resolve inherited object properties as IDs', () => {
  const source = JSON.parse('{"schemaVersion":3,"values":{"__proto__":"raw","Effect.Emblem":"有"}}');
  const converted = upgradeCatalogState(source);
  assert.equal(Object.hasOwn(converted.values, '__proto__'), true);
  assert.equal(converted.values['__proto__'], 'raw');
  assert.equal(source.values['Effect.Emblem'], '有');
  for (const label of ['constructor', '__proto__', 'toString']) {
    assert.throws(() => legacyCatalogId('Effect.Emblem', label), /無法辨識/);
    const current = { schemaVersion: 4, values: { 'Effect.Emblem': label } };
    assert.equal(upgradeCatalogState(current), current);
  }
});

test('warm complete export/import reuse equipment, validation and candidate indices', () => {
  const observed = monitorCatalogData(structuredClone(gameData)), prepared = createCatalogIndex(observed.data);
  transfer.serializeLoadout(complete, observed.data, prepared);
  transfer.parseLoadoutJson(fixture.transfers.export.json, complete, observed.data, prepared);
  observed.reset(); runtime.resetCounts();
  assertTransfer(transfer.serializeLoadout(complete, observed.data, prepared), fixture.transfers.export);
  assert.equal(runtime.counts.resolveFieldChoices, fixture.workload.export.candidateQueries);
  assert.equal(observed.counts.elementReads ?? 0, 0);
  observed.reset(); runtime.resetCounts();
  const importedCall = captureCall(() => transfer.parseLoadoutJson(fixture.transfers.export.json, complete, observed.data, prepared));
  const importChoiceLookups = runtime.counts.resolveFieldChoices ?? 0;
  const importScans = { ...observed.counts };
  runtime.resetCounts();
  const expectedImport = normalizeCapturedImport(fixture.transfers.importMonitored);
  assert.deepEqual(importedCall, expectedImport);
  // Import now also validates optional-effect fields to normalize missing values.
  assert.ok(importChoiceLookups >= fixture.workload.import.candidateQueries);
  assert.ok(importScans.elementReads >= gameData.nephronArmor.fields.length
    && importScans.elementReads <= gameData.nephronArmor.fields.length + 20);
  assert.equal(importScans['classes.classes.filter'] ?? 0, 0);
  assert.equal(importScans['simulatorInputs.inputs.find'] ?? 0, 0);
  assert.equal(importScans['simulatorInputs.catalogs.find'] ?? 0, 0);
  assert.ok((importScans.visited ?? 0) < fixture.workload.export.scans.visited);
});

test('equipment label changes/removal remain local; ambiguous IDs/names remain invalid', () => {
  const data = structuredClone(gameData), mapping = data.mapping.selections[0];
  const item = data.catalogs[mapping.catalogFile].items.find(entry => entry.active && entry.slotId === mapping.slotId);
  const state = { ...complete, schemaVersion: 4, values: { [mapping.selectionField]: item.id } };
  const json = transfer.serializeLoadout(state, data).json;
  item.name = 'renamed-item';
  assert.equal(transfer.parseLoadoutJson(json, state, data).state.values[mapping.selectionField], item.id);
  data.catalogs[mapping.catalogFile].items = data.catalogs[mapping.catalogFile].items.filter(entry => entry.id !== item.id);
  const removed = transfer.parseLoadoutJson(json, state, data);
  assert.equal(removed.state.values[mapping.selectionField], undefined);
  assert.deepEqual(normalize(removed.clearedFields), [mapping.selectionField]);
  data.catalogs[mapping.catalogFile].items.push(item, { ...item });
  const duplicate = createCatalogIndex(data);
  assert.equal(duplicate.resolveEquipmentCode(mapping, transfer.equipmentTransferCode(item.id)), null);
  assert.equal(duplicate.equipmentById(mapping, item.id), null);
  assert.ok(transfer.serializeLoadout({ ...state, values: { [mapping.selectionField]: item.id } }, data, duplicate).omittedFields.includes(mapping.selectionField));
});

test('同一目錄與部位共用選項，武器和防具的魔法石分開', () => {
  const data = structuredClone(gameData);
  const first = data.mapping.selections[0];
  const second = { ...first, selectionField: 'test-only-second-field' };
  data.mapping.selections.push(second);
  const lookup = createCatalogIndex(data);
  assert.equal(lookup.equipmentItems(first), lookup.equipmentItems(second));
  const choices = application => data.mapping.magicStoneSelections.inputGroups
    .filter(group => group.application === application)
    .map(group => lookup.resolveFieldChoices(group.selectionField, {}));
  const weapon = choices('weapon'), armor = choices('armor');
  assert.ok(weapon.length && armor.length);
  assert.notEqual(weapon[0], armor[0]);
  for (const group of [weapon, armor]) for (const options of group) assert.equal(options, group[0]);
});

test('magic stone application labels and stats remain distinct; inactive items do not resolve', () => {
  for (const mapping of index.equipmentMappings.values()) {
    const expected = gameData.catalogs[mapping.catalogFile]?.items.filter(item => item.active && item.slotId === mapping.slotId) ?? [];
    assert.deepEqual(normalize(index.equipmentItems(mapping)), normalize(expected));
    for (const item of expected) assert.equal(index.resolveEquipmentCode(mapping, transfer.equipmentTransferCode(item.id)), item);
  }
  const data = structuredClone(gameData), mapping = data.mapping.magicStoneSelections.inputGroups[0];
  const lookup = createCatalogIndex(data), full = lookup.equipmentMappings.get(mapping.selectionField);
  const item = data.catalogs[full.catalogFile].items[0]; item.active = false;
  assert.equal(createCatalogIndex(data).resolveEquipmentCode(full, transfer.equipmentTransferCode(item.id)), null);
});

test('every selectable magic stone remains valid after input normalization', () => {
  const catalog = gameData.catalogs[gameData.mapping.magicStoneSelections.catalogFile].items.filter(item => item.active);
  const byApplication = new Map();
  let validatedFields = 0;
  for (const mapping of gameData.mapping.magicStoneSelections.inputGroups) {
    const names = catalog.filter(item => !item.targetApplications || item.targetApplications[mapping.application]).map(item => item.id);
    const choices = index.resolveFieldChoices(mapping.selectionField, {});
    if (byApplication.has(mapping.application)) assert.equal(choices, byApplication.get(mapping.application));
    else byApplication.set(mapping.application, choices);
    assert.deepEqual([...choices], names, mapping.selectionField);
    validatedFields++;
    for (const name of names) {
      const values = { [mapping.selectionField]: name };
      normalizeOptionalEffectValues(values, index);
      assert.equal(values[mapping.selectionField], name, mapping.selectionField);
    }
  }
  assert.ok(validatedFields > 0, 'magic stone fields must exercise the validation catalog');
});

test('index queries and current normalization leave saved baseline and cached evaluation unchanged', async () => {
  const { createBaselineEvaluationCache } = await runtime.load('frontend/baseline-evaluation.ts');
  const { normalizePortraitAwakeningValues } = await runtime.load('frontend/state.ts');
  const cache = createBaselineEvaluationCache(), baseline = structuredClone(complete), revision = Symbol();
  const cached = cache.get(gameData, baseline, revision), before = digest(baseline), current = structuredClone(legacyStartup);
  normalizePortraitAwakeningValues(current.values, gameData.otherEffects.portraitAwakening);
  for (const context of choiceContexts()) for (const field of Object.keys(fixture.choices[context.id])) index.resolveFieldChoices(field, context.values);
  runtime.resetCounts();
  assert.equal(cache.get(gameData, baseline, revision), cached);
  assert.equal(runtime.counts.evaluateLoadout ?? 0, 0);
  assert.equal(digest(baseline), before);
});

test('actual main import/restore retains baseline and reuses the same index', async () => {
  const page = await createPage(complete, complete);
  try {
    const { document, localStorage, Event, KeyboardEvent } = page.dom.window;
    const baselineBefore = localStorage.getItem('dab-baseline-v1');
    const input = document.querySelector('input[aria-label="Boss防禦"]');
    input.value = '60'; input.dispatchEvent(new Event('input', { bubbles: true }));
    page.runtime.resetCounts(); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.equal(page.runtime.counts.evaluateLoadout, 1);
    assert.equal(page.runtime.counts.createCatalogIndex ?? 0, 0);
    const file = document.querySelector('#profile-backup-file');
    Object.defineProperty(file, 'files', { value: [{ text: async () => fixture.transfers.export.json }] });
    page.runtime.resetCounts(); file.dispatchEvent(new Event('change'));
    for (let i = 0; i < 200 && document.querySelector('#profile-message').textContent.includes('正在載入'); i++) {
      [...document.querySelectorAll('dialog button')].find(b => b.textContent === '套用至當前配裝')?.click();
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.match(document.querySelector('#profile-message').textContent, /已匯入/);
    assert.equal(page.runtime.counts.createCatalogIndex ?? 0, 0);
    assert.equal(page.runtime.counts.evaluateLoadout, 1);
    assert.equal(localStorage.getItem('dab-baseline-v1'), baselineBefore);
    const changedBoss = document.querySelector('input[aria-label="Boss防禦"]');
    changedBoss.value = '30'; changedBoss.dispatchEvent(new Event('input', { bubbles: true }));
    changedBoss.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.equal(document.querySelector('#restore-baseline').disabled, false);
    document.querySelector('#restore-baseline').click();
    assert.equal(localStorage.getItem('dab-baseline-v1'), baselineBefore);
    assert.equal(document.querySelector('input[aria-label="Boss防禦"]').value, String(complete.values['Stage.BossDEF']));
    assert.match(document.querySelector('#equipment-damage-summary').textContent, /0.00%/);
  } finally { page.close(); }
});

test('picker candidate scope reuses the supplied index and immutable candidate identities', async () => {
  const { createPickerChoices } = await import('../dist/frontend/picker-choices.js');
  const { createCatalogIndex } = await import('../dist/frontend/catalog-index.js');
  const { readFile } = await import('node:fs/promises');
  const data = JSON.parse(await readFile(new URL('../dist/data/game-data.json', import.meta.url), 'utf8'));
  const index = createCatalogIndex(data), scope = createPickerChoices(index, () => 'summary');
  const names = ['A', 'B'];
  assert.equal(scope.options(names), scope.options(names));
  assert.deepEqual(scope.options(names).map(x => x.value), names);
  assert.ok(Object.isFrozen(scope.options(names)));
  const armor = [...index.equipmentMappings.values()].filter(m => m.application === 'armor');
  assert.ok(armor.length >= 2);
  assert.equal(scope.magicStoneChoices(armor[0]), scope.magicStoneChoices(armor[1]));
  const field = data.masterBeast.options.find(x => x.category === 'overall');
  assert.ok(field);
  const normal = scope.validationChoices('MasterBeast.OverallPotential');
  assert.deepEqual(normal.map(option => option.value), data.masterBeast.options.filter(x => x.category === 'overall').map(x => x.name));
  assert.equal(normal, scope.validationChoices('MasterBeast.OverallPotential'));
  assert.ok(Object.isFrozen(normal));
  assert.deepEqual(scope.validationChoices('unknown-field'), []);
});
