import { assertCatalogSelections } from './catalog-identity.ts';
import { legacyCatalogId, legacyCatalogName } from './legacy-catalog.ts';
import { createCatalogIndex, type CatalogData, type CatalogIndex } from './catalog-index.ts';
export { equipmentTransferCode } from './catalog-index.ts';
import { isResonanceInputField, parseResonancePoints } from '../calculation/resonance-input.ts';
import { codeForFieldId, fieldIdForCode, isFieldId } from './field-ids.ts';
import { resolveBossDefenseInput, normalizePortraitAwakeningSplit, normalizeTranscendenceSkillDamageShare, type LoadoutState } from './state.ts';
import { resolveUnsignedInteger } from './direct-input.ts';
import { canonicalizeNumber } from './numeric-input.ts';
import { normalizeTransformationValues } from '../calculation/transformation-selections.ts';
import { beastSkills, invalidBeastSkillFields } from '../calculation/beast-armor-skill.ts';
import { clearInvalidWeaponEngravingFields } from '../calculation/weapon-engravings.ts';
import { normalizeOptionalEffectValues, isUnrelatedEffectValue, normalizeNephronMagazineSelections, normalizeBossHealthCondition } from './state.ts';
import { normalizeClassSkillVersions } from '../calculation/class-skill-versions.ts';

import { decodeSingle, encodeSingle, parseArchiveJson } from './loadout-archive.ts';
import { readProfileArchive, snapshot } from './loadout-profiles.ts';
import { migrateImportedBossDefense } from '../features/buff-simulator/frontend/boss-defense-migration.ts';

type TransferData = CatalogData;
export function exportWorkingLoadout(state: LoadoutState): string {
  return encodeSingle(snapshot(state));
}
export interface ImportedLoadout extends LoadoutImportResult {
  name?: string;
  baseline?: LoadoutState | null;
  exact?: boolean;
}
type JsonRecord = Record<string, unknown>;

export interface LoadoutImportResult {
  transformationWarnings?: string[];
  state: LoadoutState;
  clearedFields: string[];
}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function indexFor(data: TransferData, supplied?: CatalogIndex): CatalogIndex {
  if (supplied && supplied.data !== data) throw new TypeError('CatalogIndex belongs to a different data load.');
  // External callers may mutate their data; without an explicit revision scope use a fresh index.
  return supplied ?? createCatalogIndex(data);
}


function isValidPrimitive(value: unknown): value is string | number {
  return typeof value === 'string' || typeof value === 'number' && Number.isFinite(value);
}

function isMasterBeastMirrorValue(fieldId: string): boolean {
  return /^MasterBeast\..+\.Mirror\.\d+\.Value$/.test(fieldId);
}

const stageFields = ['Stage.Adapt', 'Stage.CritRatePenalty', 'Stage.BossDEF'] as const;

function matchesFieldChoice(field: string, value: string | number, choices: readonly (string | number)[], index: CatalogIndex): boolean {
  const circuit = index.circuitAttributes.get(field);
  if (circuit) return circuit.has(String(value));
  if (field === 'Stage.BossDEF') return resolveBossDefenseInput(String(value)) !== null;
  return choices.some(option => String(option) === String(value))
    || (stageFields.some(id => id === field) && Number.isFinite(Number(value)) && resolveUnsignedInteger(String(value)) !== null);
}

function legacyPayload(state: LoadoutState, data: TransferData, suppliedIndex?: CatalogIndex, currentIds = false) {
  const index = indexFor(data, suppliedIndex);
  const mappings = index.equipmentMappings;
  const values: Record<string, string | number> = {};
  const omittedFields: string[] = [];
  const fieldValues = { ...state.values };
  if (state.schemaVersion === 3) for (const [field, value] of Object.entries(fieldValues)) {
    try { fieldValues[field] = legacyCatalogId(field, value); }
    catch { delete fieldValues[field]; omittedFields.push(field); }
  }
  omittedFields.push(...clearInvalidWeaponEngravingFields(fieldValues));
  const invalidBeastFields = invalidBeastSkillFields(fieldValues);
  for (const { enabled } of beastSkills) if (invalidBeastFields.includes(enabled)) {
    fieldValues[enabled] = 0;
    omittedFields.push(enabled);
  }
  const cleanedTransforms = normalizeTransformationValues(index.transformationDocument, fieldValues, index.transformationRules);
  omittedFields.push(...cleanedTransforms.fields);
  const portrait = data.otherEffects.portraitAwakening;
  const portraitFields = [portrait.strongSettingKey, portrait.transcendenceSettingKey];
  const hasPortraitValues = portraitFields.some(fieldId => fieldValues[fieldId] !== undefined && fieldValues[fieldId] !== '');
  const invalidPortraitFields = new Set(portraitFields.filter(fieldId => {
    const raw = fieldValues[fieldId];
    if (raw === undefined || raw === '') return false;
    const value = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : Number.NaN;
    return !Number.isInteger(value) || value < 0 || value > portrait.maxPct;
  }));
  if (hasPortraitValues && invalidPortraitFields.size === 0) {
    const split = normalizePortraitAwakeningSplit(
      fieldValues[portrait.strongSettingKey],
      fieldValues[portrait.transcendenceSettingKey],
      portrait.maxTotalPct,
    );
    fieldValues[portrait.strongSettingKey] = split.strongSkillDamagePct;
    fieldValues[portrait.transcendenceSettingKey] = split.transcendenceSkillDamagePct;
  }

  for (const [key, value] of Object.entries(fieldValues)) {
    if (invalidPortraitFields.has(key)) {
      omittedFields.push(key);
      continue;
    }
    const fieldId = isFieldId(key) ? key : undefined;
    const fieldCode = fieldId ? codeForFieldId(fieldId) : undefined;
    if (!fieldId || !fieldCode || !isValidPrimitive(value)) {
      omittedFields.push(key);
      continue;
    }
    const transferValue = fieldId && isMasterBeastMirrorValue(fieldId) && typeof value === 'number'
      ? canonicalizeNumber(value)
      : value;
    if (typeof transferValue === 'string' && transferValue.trim() === '') continue;

      if (isResonanceInputField(fieldId)) {
        const points = parseResonancePoints(fieldId, transferValue);
        if (points === null) { omittedFields.push(fieldId); continue; }
        values[String(fieldCode)] = points;
        continue;
      }

    const mapping = mappings.get(fieldId);
    if (mapping) {
      if (typeof transferValue !== 'string') { omittedFields.push(fieldId); continue; }
      const item = index.equipmentById(mapping, transferValue);
      if (!item || (!currentIds && index.resolveEquipmentCode(mapping, index.equipmentCode(item.id)) !== item)) {
        omittedFields.push(fieldId);
        continue;
      }
      values[String(fieldCode)] = currentIds ? item.id : index.equipmentCode(item.id);
      continue;
    }

    const choices = index.resolveFieldChoices(fieldId, fieldValues);
    if (choices) {
      if (transferValue === 0 && isUnrelatedEffectValue(fieldId, fieldValues, index)) { values[String(fieldCode)] = 0; continue; }
      if (!matchesFieldChoice(fieldId, transferValue, choices, index)) { omittedFields.push(fieldId); continue; }
      try { values[String(fieldCode)] = currentIds ? transferValue : legacyCatalogName(fieldId, transferValue); }
      catch { omittedFields.push(fieldId); }
      continue;
    }
    values[String(fieldCode)] = transferValue;
  }

  const classSkillVersions = normalizeClassSkillVersions(state.classSkillVersions);
  const bossHealthCondition = normalizeBossHealthCondition(state.bossHealthCondition);
  const payload = {
    format: 'damage-calculator-loadout',
    formatVersion: 3,
    Job: state.Job,
    // Keep these commonly edited settings readable in the exported JSON.
    // Their numeric transfer codes remain in `values` for compatibility with existing files.
    'Stage.Adapt': state.values['Stage.Adapt'] ?? null,
    'Stage.CritRatePenalty': state.values['Stage.CritRatePenalty'] ?? null,
    'Stage.BossDEF': state.values['Stage.BossDEF'] ?? null,
    values,
    lowerwearAlternativeEnabled: state.lowerwearAlternativeEnabled,
    masterBeastSpiritStoneColor: state.masterBeastSpiritStoneColor ?? data.masterBeast.spiritStoneColorSelector.defaultColor,
    petSkillAttackEnabled: state.petSkillAttackEnabled ?? true,
    nutProtectionPotionEnabled: state.nutProtectionPotionEnabled === true,
    nephronRaidEnabled: state.nephronRaidEnabled === true,
    ...(typeof state.suppressionTitleEnabled === 'boolean' ? { suppressionTitleEnabled: state.suppressionTitleEnabled } : {}),
    transcendenceSkillDamageSharePct: normalizeTranscendenceSkillDamageShare(state.transcendenceSkillDamageSharePct),
    ...(classSkillVersions ? { classSkillVersions } : {}),
    ...(bossHealthCondition ? { bossHealthCondition } : {}),
  };
  return {payload, omittedFields};
}

export function serializeLoadout(state: LoadoutState, data: TransferData, index?: CatalogIndex) {
  const {payload, omittedFields} = legacyPayload(state, data, index);
  return { json: JSON.stringify({ ...payload, updatedAt: new Date().toISOString() }) + '\n', omittedFields };
}

export function invalidLoadoutFields(state: LoadoutState, data: TransferData, index: CatalogIndex): string[] {
  const {payload, omittedFields} = legacyPayload(state, data, index, true);
  const checked = readFieldPayload(payload, state, data, index, true);
  return [...new Set([...omittedFields.filter(key => state.values[key] !== '' && state.values[key] !== undefined), ...checked.clearedFields])];
}

export function deserializeLoadout(raw: unknown, current: LoadoutState, data: TransferData, suppliedIndex?: CatalogIndex): LoadoutImportResult {
  const imported = readFieldPayload(raw, current, data, suppliedIndex, false);
  if (isRecord(raw)) migrateImportedBossDefense(raw.updatedAt, imported.state);
  return imported;
}

function readFieldPayload(raw: unknown, current: LoadoutState, data: TransferData, suppliedIndex: CatalogIndex | undefined, currentIds: boolean): LoadoutImportResult {
  if (!isRecord(raw) || raw.format !== 'damage-calculator-loadout' || raw.formatVersion !== 3) {
    throw new TypeError('檔案格式或版本不支援，請使用本網站匯出的 JSON 配裝檔。');
  }
  const candidate = raw;
  if (candidate.schemaVersion !== undefined && candidate.schemaVersion !== 3) throw new TypeError('配裝資料版本不支援。');

  const index = indexFor(data, suppliedIndex);
  const clearedFields: string[] = [];
  const classes = index.activeClasses;
  const validCurrentClass = index.isActiveClass(current.Job) ? current.Job : classes[0]?.id;
  const candidateJob = candidate.Job;
  const Job = typeof candidateJob === 'string' && index.isActiveClass(candidateJob)
    ? candidateJob
    : validCurrentClass;
  if (Job !== candidateJob) clearedFields.push('職業');

  const values: Record<string, string | number> = {};
  const mappings = index.equipmentMappings;
  const rawValues = candidate.values;
  if (!isRecord(rawValues)) throw new TypeError('配裝檔的欄位資料格式無效。');
  const rawTransformValues: Record<string, unknown> = {};
  for (const [code, value] of Object.entries(rawValues)) {
    const field = fieldIdForCode(code);
    if (field) rawTransformValues[field] = value;
  }
  const transformationCleanup = normalizeTransformationValues(index.transformationDocument, rawTransformValues, index.transformationRules);
  const optionValuesById: Record<string, string | number> = {};
  for (const [code, value] of Object.entries(rawValues)) {
    const fieldId = fieldIdForCode(code);
    if (fieldId && isValidPrimitive(value)) {
      const importedValue = isMasterBeastMirrorValue(fieldId) && typeof value === 'number'
        ? canonicalizeNumber(value)
        : value;
      const candidateValue: Record<string, string | number> = { [fieldId]: importedValue };
      if (isResonanceInputField(fieldId)) {
        const points = parseResonancePoints(fieldId, candidateValue[fieldId]);
        if (points !== null) optionValuesById[fieldId] = points;
      } else if (!mappings.has(fieldId)) {
        try { optionValuesById[fieldId] = currentIds ? importedValue : legacyCatalogId(fieldId, importedValue); }
        catch { /* Report this field in the validation pass below. */ }
      }
    }
  }
  // Resolve parent selections before validating dependent tuning and appraisal fields.
  const equipmentValues: Record<string, string> = {};
  const invalidEquipment: string[] = [];
  for (const [fieldId, mapping] of mappings) {
    const selection = rawValues[String(codeForFieldId(fieldId)!)];
    if (selection === undefined || selection === null || selection === '') continue;
    const item = currentIds ? index.equipmentById(mapping, selection) : index.resolveEquipmentCode(mapping, selection);
    if (item) equipmentValues[fieldId] = item.id;
    else invalidEquipment.push(fieldId);
  }
  const optionValues = { ...optionValuesById, ...equipmentValues };
  if (isRecord(rawValues)) {
    for (const [code, value] of Object.entries(rawValues)) {
      const fieldId = fieldIdForCode(code);
      if (!fieldId || !isValidPrimitive(value)) {
        clearedFields.push(fieldId ?? code);
        continue;
      }
      const importedValue = isMasterBeastMirrorValue(fieldId) && typeof value === 'number'
        ? canonicalizeNumber(value)
        : value;
      if (mappings.has(fieldId)) continue;
      if (typeof importedValue === 'string' && importedValue.trim() === '') continue;
      const candidateValue: Record<string, string | number> = { [fieldId]: importedValue };
      let normalizedValue;
      try { normalizedValue = currentIds ? candidateValue[fieldId] : legacyCatalogId(fieldId, candidateValue[fieldId]); }
      catch { clearedFields.push(fieldId); continue; }
      if (isResonanceInputField(fieldId)) {
        const points = parseResonancePoints(fieldId, normalizedValue);
        if (points === null) clearedFields.push(fieldId);
        else values[fieldId] = points;
        continue;
      }
      const choices = index.resolveFieldChoices(fieldId, optionValues);
      if (choices) {
        if (normalizedValue === 0 && isUnrelatedEffectValue(fieldId, optionValues, index)
          || matchesFieldChoice(fieldId, normalizedValue, choices, index)) values[fieldId] = normalizedValue;
        else clearedFields.push(fieldId);
      } else values[fieldId] = normalizedValue;
    }
  }

  // Older compact exports use numeric codes 1, 2, and 3. Accept the explicit semantic
  // fields as a fallback so readable exports still round-trip if those codes are absent.
  for (const fieldId of stageFields) {
    if (values[fieldId] !== undefined) continue;
    const explicitValue = candidate[fieldId];
    if (!isValidPrimitive(explicitValue) || typeof explicitValue === 'string' && explicitValue.trim() === '') continue;
    const choices = index.resolveFieldChoices(fieldId, optionValues);
    if (choices && !matchesFieldChoice(fieldId, explicitValue, choices, index)) {
      clearedFields.push(fieldId);
      continue;
    }
    values[fieldId] = explicitValue;
    const clearedIndex = clearedFields.lastIndexOf(fieldId);
    if (clearedIndex >= 0) clearedFields.splice(clearedIndex, 1);
  }

  const portrait = data.otherEffects.portraitAwakening;
  const portraitFields = [portrait.strongSettingKey, portrait.transcendenceSettingKey];
  for (const fieldId of portraitFields) {
    const value = values[fieldId];
    if (value === undefined || value === '') continue;
    const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : Number.NaN;
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > portrait.maxPct) {
      delete values[fieldId];
      clearedFields.push(fieldId);
    } else values[fieldId] = parsed;
  }
  const hasPortraitValues = portraitFields.some(fieldId => values[fieldId] !== undefined && values[fieldId] !== '');
  if (hasPortraitValues) {
    const strongValue = values[portrait.strongSettingKey];
    const transcendenceValue = values[portrait.transcendenceSettingKey];
    if (strongValue !== undefined && strongValue !== '' && transcendenceValue !== undefined && transcendenceValue !== ''
      && Number(strongValue) + Number(transcendenceValue) !== portrait.maxTotalPct) {
      const split = normalizePortraitAwakeningSplit(strongValue, transcendenceValue, portrait.maxTotalPct);
      if (Number(strongValue) !== split.strongSkillDamagePct) clearedFields.push(portrait.strongSettingKey);
      if (Number(transcendenceValue) !== split.transcendenceSkillDamagePct) clearedFields.push(portrait.transcendenceSettingKey);
      values[portrait.strongSettingKey] = split.strongSkillDamagePct;
      values[portrait.transcendenceSettingKey] = split.transcendenceSkillDamagePct;
    } else if (strongValue === undefined || strongValue === '' || transcendenceValue === undefined || transcendenceValue === '') {
      const split = normalizePortraitAwakeningSplit(strongValue, transcendenceValue, portrait.maxTotalPct);
      values[portrait.strongSettingKey] = split.strongSkillDamagePct;
      values[portrait.transcendenceSettingKey] = split.transcendenceSkillDamagePct;
    }
  }


  clearedFields.push(...clearInvalidWeaponEngravingFields(values));
  for (const { enabled } of beastSkills) if (clearedFields.includes(enabled)) values[enabled] = 0;
  Object.assign(values, equipmentValues);
  clearedFields.push(...invalidEquipment);

  const fallbackColor = data.masterBeast.spiritStoneColorSelector.defaultColor;
  const color = candidate.masterBeastSpiritStoneColor;
  const lowerwearAlternativeEnabled = typeof candidate.lowerwearAlternativeEnabled === 'boolean'
    ? candidate.lowerwearAlternativeEnabled : false;
  const transcendenceSkillDamageSharePct = normalizeTranscendenceSkillDamageShare(candidate.transcendenceSkillDamageSharePct);
  if (candidate.transcendenceSkillDamageSharePct !== undefined && transcendenceSkillDamageSharePct !== candidate.transcendenceSkillDamageSharePct) {
    clearedFields.push('技傷占比');
  }
  clearedFields.push(...normalizeNephronMagazineSelections(values, index).clearedFields);
  const masterBeastSpiritStoneColor = color === '黃' || color === '綠' || color === '' ? color : fallbackColor;
  const petSkillAttackEnabled = typeof candidate.petSkillAttackEnabled === 'boolean' ? candidate.petSkillAttackEnabled : true;
  const nutProtectionPotionEnabled = candidate.nutProtectionPotionEnabled === true;
  const nephronRaidEnabled = candidate.nephronRaidEnabled === true;
  const suppressionTitleEnabled = candidate.suppressionTitleEnabled === true;
  if (typeof candidate.lowerwearAlternativeEnabled !== 'boolean') clearedFields.push('強／排褲切換');
  if (!(color === '黃' || color === '綠' || color === '')) clearedFields.push('聖獸精靈石顏色');
  if (typeof candidate.petSkillAttackEnabled !== 'boolean') clearedFields.push('寵物被動');
  if (candidate.nutProtectionPotionEnabled !== undefined && typeof candidate.nutProtectionPotionEnabled !== 'boolean') clearedFields.push('特殊靈藥：努特的庇護');
  if (candidate.nephronRaidEnabled !== undefined && typeof candidate.nephronRaidEnabled !== 'boolean') clearedFields.push('內布隆襲擊戰');
  if (candidate.suppressionTitleEnabled !== undefined && typeof candidate.suppressionTitleEnabled !== 'boolean') clearedFields.push('制壓稱號');
  normalizeOptionalEffectValues(values, index);

  const classSkillVersions = normalizeClassSkillVersions(candidate.classSkillVersions);
  const bossHealthCondition = normalizeBossHealthCondition(candidate.bossHealthCondition);
  if (candidate.bossHealthCondition !== undefined) {
    const condition = candidate.bossHealthCondition;
    if (!isRecord(condition) || typeof condition.enabled !== 'boolean'
      || !['above', 'below'].includes(String(condition.comparison))
      || !['lowerwearA', 'lowerwearB'].includes(String(condition.lowerwear))) clearedFields.push('Boss 體力條件');
  }
  if (candidate.classSkillVersions !== undefined) {
    if (!isRecord(candidate.classSkillVersions)) clearedFields.push('職業技能版本');
    else for (const [key, value] of Object.entries(candidate.classSkillVersions)) {
      if (classSkillVersions?.[key] !== value) clearedFields.push('classSkillVersions.' + key);
    }
  }

  const uniqueCleared = [...new Set(clearedFields)];
  const cleanedTransforms = normalizeTransformationValues(index.transformationDocument, values, index.transformationRules);
  uniqueCleared.push(...cleanedTransforms.fields.filter(field => !uniqueCleared.includes(field)));
  return {
    ...(transformationCleanup.messages.length ? { transformationWarnings: transformationCleanup.messages } : {}),
    state: {
      schemaVersion: 4,
      Job: Job ?? current.Job,
      values,
      lowerwearAlternativeEnabled,
      masterBeastSpiritStoneColor,
      petSkillAttackEnabled,
      nutProtectionPotionEnabled,
      nephronRaidEnabled,
      ...(typeof candidate.suppressionTitleEnabled === 'boolean' ? { suppressionTitleEnabled } : {}),
      transcendenceSkillDamageSharePct,
      ...(classSkillVersions ? { classSkillVersions } : {}),
      ...(bossHealthCondition ? { bossHealthCondition } : {}),
    },
    clearedFields: uniqueCleared,
  };
}

export function parseLoadoutJson(json: string, current: LoadoutState, data: TransferData, suppliedIndex?: CatalogIndex): ImportedLoadout {
  return readLoadoutArchive(parseArchiveJson(json), current, data, suppliedIndex);
}

export function readLoadoutArchive(raw: JsonRecord, current: LoadoutState, data: TransferData, suppliedIndex?: CatalogIndex): ImportedLoadout {
  if (raw.format === 'damage-calculator-profile') {
    const [profile] = readProfileArchive(raw).profiles;
    assertCatalogSelections(data, profile.loadout.values);
    if (profile.baseline) assertCatalogSelections(data, profile.baseline.values);
    return { state: profile.loadout, name: profile.name, ...(Object.hasOwn(profile,'baseline') ? {baseline: profile.baseline} : {}), clearedFields: [], exact: true };
  }
  if (raw.format === 'damage-calculator-loadout' && (raw.formatVersion === 4 || raw.formatVersion === 5)) {
    const decoded = decodeSingle(raw);
    const state = snapshot(decoded, { readPreviousHeadCooldown: true });
    const clearedFields = Object.keys(decoded.values).filter(field => !Object.hasOwn(state.values, field));
    assertCatalogSelections(data, state.values);
    migrateImportedBossDefense(raw.updatedAt, state);
    return { state, clearedFields, exact: true };
  }
  return deserializeLoadout(raw, current, data, suppliedIndex);
}
