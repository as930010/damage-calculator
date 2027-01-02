import { legacyCatalogId, legacyCatalogName, upgradeLegacyValues } from './legacy-catalog.ts';
import { createCatalogIndex, type CatalogData, type CatalogIndex } from './catalog-index.ts';
import { circuitBoardRowsField, normalizedCircuitBoard } from './circuit-board-rows.ts';
export { equipmentTransferCode } from './catalog-index.ts';
import { isResonanceInputField, parseResonancePoints } from '../calculation/resonance-input.ts';
import { codeForFieldId, fieldIdForCode, isFieldId } from './field-lookup.ts';
import { resolveBossDefenseInput, normalizePortraitAwakeningSplit, normalizeTranscendenceSkillDamageShare, type LoadoutState,
  normalizeOptionalEffectValues, isUnrelatedEffectValue, normalizeNephronMagazineSelections, normalizeBossHealthCondition } from './state.ts';
import { resolveUnsignedInteger } from './direct-input.ts';
import { canonicalizeNumber } from './numeric-input.ts';
import { normalizeTransformationValues } from '../calculation/transformation-selections.ts';
import { beastSkills, invalidBeastSkillFields } from '../calculation/beast-armor-skill.ts';
import { clearInvalidWeaponEngravingFields, invalidWeaponEngravingFields } from '../calculation/weapon-engravings.ts';
import { normalizeClassSkillVersions } from '../calculation/class-skill-versions.ts';
import { migrateImportedBossDefense } from '../features/buff-simulator/frontend/boss-defense-migration.ts';

type TransferData = CatalogData;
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

function normalizeMirrorValue(fieldId: string, value: string | number) {
  if (typeof value !== 'number' || !/^MasterBeast\..+\.Mirror\.\d+\.Value$/.test(fieldId)) return value;
  // 常用的 0.1% 整倍數最多只有三位有效數字，轉成 15 位精度再讀回仍是原值。
  // 只在完全相等時省略轉換。有浮點尾差或更精細的檔位仍沿用原本的精度規則。
  if (value > 0 && value <= 1 && Math.round(value * 1000) / 1000 === value) return value;
  return canonicalizeNumber(value);
}

const stageFields = ['Stage.Adapt', 'Stage.CritRatePenalty', 'Stage.BossDEF'] as const;

function matchesFieldChoice(field: string, value: string | number, choices: readonly (string | number)[], index: CatalogIndex): boolean {
  const circuit = index.circuitAttributes.get(field);
  if (circuit) return circuit.has(String(value));
  if (field === 'Stage.BossDEF') return resolveBossDefenseInput(String(value)) !== null;
  if (choices.includes(value)) return true;
  const text = String(value);
  for (const option of choices) if (typeof option !== typeof value && String(option) === text) return true;
  return stageFields.some(id => id === field) && Number.isFinite(Number(value)) && resolveUnsignedInteger(text) !== null;
}

// 配裝欄位數量多且組合不固定。用無原型的字典保存可修改的副本，包含原始 JSON 的自有欄位。
function copyFieldValues(source: LoadoutState['values']) {
  const copy: LoadoutState['values'] = Object.create(null);
  for (const key of Object.keys(source)) copy[key] = source[key];
  return copy;
}

// 未填回傳 undefined，已填但超出範圍回傳 null。驗證、匯出和匯入共用同一規則。
function portraitPoints(raw: unknown, max: number) {
  if (raw === undefined || raw === '') return undefined;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : Number.NaN;
  return Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

function legacyPayload(state: LoadoutState, data: TransferData, suppliedIndex?: CatalogIndex, currentIds = false) {
  const index = indexFor(data, suppliedIndex);
  const values: Record<string, string | number> = {};
  const omittedFields: string[] = [];
  // 一般配裝只讀取欄位。舊版遷移或第一次需要修正時，才建立可修改的副本。
  const prototype = Object.getPrototypeOf(state.values);
  let fieldValues = state.schemaVersion === 3
    ? upgradeLegacyValues(state.values, 'copy', omittedFields)
    : prototype === null || prototype === Object.prototype ? state.values : copyFieldValues(state.values);
  function writableValues() {
    if (fieldValues === state.values) fieldValues = copyFieldValues(state.values);
    return fieldValues;
  }
  for (const field of invalidWeaponEngravingFields(fieldValues)) {
    delete writableValues()[field];
    omittedFields.push(field);
  }
  const invalidBeastFields = invalidBeastSkillFields(fieldValues);
  for (const { enabled } of beastSkills) if (invalidBeastFields.includes(enabled)) {
    writableValues()[enabled] = 0;
    omittedFields.push(enabled);
  }
  const cleanedTransforms = normalizeTransformationValues(index.transformationDocument, fieldValues, index.transformationRules, writableValues);
  omittedFields.push(...cleanedTransforms.fields);
  const portrait = data.otherEffects.portraitAwakening;
  const strong = portraitPoints(fieldValues[portrait.strongSettingKey], portrait.maxPct);
  const transcendence = portraitPoints(fieldValues[portrait.transcendenceSettingKey], portrait.maxPct);
  if (strong !== null && transcendence !== null && (strong !== undefined || transcendence !== undefined)) {
    const split = normalizePortraitAwakeningSplit(
      fieldValues[portrait.strongSettingKey],
      fieldValues[portrait.transcendenceSettingKey],
      portrait.maxTotalPct,
    );
    if (fieldValues[portrait.strongSettingKey] !== split.strongSkillDamagePct
      || fieldValues[portrait.transcendenceSettingKey] !== split.transcendenceSkillDamagePct) {
      const output = writableValues();
      output[portrait.strongSettingKey] = split.strongSkillDamagePct;
      output[portrait.transcendenceSettingKey] = split.transcendenceSkillDamagePct;
    }
  }

  // null 表示無效，空字串表示未選取。匯出與本機檢查使用相同的選項規則。
  function checkedValue(fieldId: string, value: string | number): string | number | null {
    if (!isValidPrimitive(value) || (strong === null && fieldId === portrait.strongSettingKey)
      || (transcendence === null && fieldId === portrait.transcendenceSettingKey)) return null;
    if (typeof value === 'string' && !value.trim()) return '';
    if (isResonanceInputField(fieldId)) return parseResonancePoints(fieldId, value);

    const mapping = index.equipmentMapping(fieldId);
    if (mapping) {
      if (typeof value !== 'string') return null;
      const item = index.equipmentById(mapping, value);
      if (!item) return null;
      if (currentIds) return item.id;
      const code = index.equipmentCode(item.id);
      return index.resolveEquipmentCode(mapping, code) === item ? code : null;
    }

    const transferValue = normalizeMirrorValue(fieldId, value);
    const choices = index.resolveFieldChoices(fieldId, fieldValues);
    if (!choices) return transferValue;
    if (transferValue === 0 && isUnrelatedEffectValue(fieldId, fieldValues, index)) return 0;
    if (!matchesFieldChoice(fieldId, transferValue, choices, index)) return null;
    if (currentIds) return transferValue;
    try { return legacyCatalogName(fieldId, transferValue); }
    catch { return null; }
  }

  let unchanged = currentIds && state.schemaVersion === 4 && !omittedFields.length;
  const fields = Object.keys(fieldValues);
  for (let i = 0; i < fields.length; i++) {
    const fieldId = fields[i];
    const value = fieldValues[fieldId];
    // 本機驗證只需確認永久 ID 存在，實際寫出欄位時才讀取數字代碼。
    const fieldCode = unchanged ? undefined : codeForFieldId(fieldId);
    const known = unchanged ? isFieldId(fieldId) : fieldCode !== undefined;
    const checked = known ? checkedValue(fieldId, value) : null;
    if (unchanged) {
      if (checked !== null && checked === value) continue;
      // 第一次出現差異才需要按代碼重讀。前面的非空欄位已驗證且未變動，不必重查選項。
      unchanged = false;
      for (let j = 0; j < i; j++) {
        const prior = fields[j];
        if (fieldValues[prior] !== '') values[codeForFieldId(prior)!] = fieldValues[prior];
      }
    }
    if (checked === null) omittedFields.push(fieldId);
    else if (checked !== '') values[fieldCode ?? codeForFieldId(fieldId)!] = checked;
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
  // 只有原本就使用永久 ID 且所有欄位都通過的內部配裝，可唯讀沿用檢查過的欄位。
  // 刪除或轉換父欄位時，仍需依轉換後的選項重新檢查相依欄位。
  const verifiedValues = unchanged ? fieldValues : undefined;
  return { payload, omittedFields, verifiedValues };
}

export function serializeLoadout(state: LoadoutState, data: TransferData, index?: CatalogIndex) {
  const {payload, omittedFields} = legacyPayload(state, data, index);
  return { json: JSON.stringify({ ...payload, updatedAt: new Date().toISOString() }) + '\n', omittedFields };
}

export function invalidLoadoutFields(state: LoadoutState, data: TransferData, index: CatalogIndex): string[] {
  const {payload, omittedFields, verifiedValues} = legacyPayload(state, data, index, true);
  const checked = readFieldPayload(payload, state, data, index, true, verifiedValues);
  if (!omittedFields.length && !checked.clearedFields.length) return [];
  return [...new Set([...omittedFields.filter(key => state.values[key] !== '' && state.values[key] !== undefined), ...checked.clearedFields])];
}

export function deserializeLoadout(raw: unknown, current: LoadoutState, data: TransferData, suppliedIndex?: CatalogIndex): LoadoutImportResult {
  const imported = readFieldPayload(raw, current, data, suppliedIndex, false);
  if (isRecord(raw)) migrateImportedBossDefense(raw.updatedAt, imported.state);
  return imported;
}

function readFieldPayload(raw: unknown, current: LoadoutState, data: TransferData, suppliedIndex: CatalogIndex | undefined,
  currentIds: boolean, verifiedValues?: LoadoutState['values']): LoadoutImportResult {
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

  const { values, messages } = verifiedValues
    ? { values: verifiedValues, messages: [] }
    : decodeTransferFields(candidate, data, index, currentIds, clearedFields);

  const fallbackColor = data.masterBeast.spiritStoneColorSelector.defaultColor;
  const color = candidate.masterBeastSpiritStoneColor;
  const lowerwearAlternativeEnabled = typeof candidate.lowerwearAlternativeEnabled === 'boolean'
    ? candidate.lowerwearAlternativeEnabled : false;
  const transcendenceSkillDamageSharePct = normalizeTranscendenceSkillDamageShare(candidate.transcendenceSkillDamageSharePct);
  if (candidate.transcendenceSkillDamageSharePct !== undefined && transcendenceSkillDamageSharePct !== candidate.transcendenceSkillDamageSharePct) {
    clearedFields.push('技傷占比');
  }
  clearedFields.push(...normalizeNephronMagazineSelections(values, index, currentIds ? 'check' : 'apply').clearedFields);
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
  if (currentIds) {
    // 檢查現有配裝只回報錯誤，不套用匯入時的預設選項。仍需讀取電路板列以攔下格式錯誤。
    for (const board of data.circuits.inputs) {
      if (values[circuitBoardRowsField(board.attributeField)] !== undefined) normalizedCircuitBoard(values, board);
    }
  } else normalizeOptionalEffectValues(values, index);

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

  const uniqueCleared = clearedFields.length > 1 ? [...new Set(clearedFields)] : clearedFields;
  // 本機配裝若直接沿用已驗證的欄位，武器變換已在檢查選項前整理過。
  if (!verifiedValues) {
    const cleanedTransforms = normalizeTransformationValues(index.transformationDocument, values, index.transformationRules);
    uniqueCleared.push(...cleanedTransforms.fields.filter(field => !uniqueCleared.includes(field)));
  }
  if (currentIds) return { state: current, clearedFields: uniqueCleared };
  return {
    ...(messages.length ? { transformationWarnings: messages } : {}),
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

function importTransformationWarnings(rawValues: JsonRecord, index: CatalogIndex) {
  // Warnings describe the original rolls, even when the choice itself is invalid.
  const rawTransformValues: Record<string, unknown> = {};
  for (const slot of index.transformationDocument.slots) {
    for (const field of [slot.choiceField, slot.valueField]) {
      const code = codeForFieldId(field);
      if (code !== undefined && Object.hasOwn(rawValues, code)) rawTransformValues[field] = rawValues[code];
    }
  }
  return normalizeTransformationValues(index.transformationDocument, rawTransformValues, index.transformationRules).messages;
}

function decodeTransferFields(candidate: JsonRecord, data: TransferData, index: CatalogIndex, currentIds: boolean, clearedFields: string[]) {
  const values: Record<string, string | number> = {};
  const mappings = index.equipmentMappings;
  const rawValues = candidate.values;
  if (!isRecord(rawValues)) throw new TypeError('配裝檔的欄位資料格式無效。');
  const messages = currentIds ? [] : importTransformationWarnings(rawValues, index);
  // Decode once. Dependent choices need the complete set of parents, regardless of file order.
  const codes = Object.keys(rawValues);
  const optionValues: Record<string, string | number> = {};
  for (const code of codes) {
    const fieldId = fieldIdForCode(code);
    const value = rawValues[code];
    if (!fieldId || mappings.has(fieldId) || !isValidPrimitive(value)) continue;
    if (isResonanceInputField(fieldId)) {
      const points = parseResonancePoints(fieldId, value);
      if (points !== null) optionValues[fieldId] = points;
    } else {
      const imported = normalizeMirrorValue(fieldId, value);
      try { optionValues[fieldId] = currentIds ? imported : legacyCatalogId(fieldId, imported); }
      catch { /* Report missing values in file order below. */ }
    }
  }
  // Resolve parent selections before validating dependent tuning and appraisal fields.
  const equipmentValues: Record<string, string> = {};
  const invalidEquipment: string[] = [];
  for (const [fieldId, mapping] of mappings) {
    const selection = rawValues[String(codeForFieldId(fieldId)!)];
    if (selection === undefined || selection === null || selection === '') continue;
    const item = currentIds ? index.equipmentById(mapping, selection) : index.resolveEquipmentCode(mapping, selection);
    if (item) {
      equipmentValues[fieldId] = item.id;
      optionValues[fieldId] = item.id;
    }
    else invalidEquipment.push(fieldId);
  }
  for (const code of codes) {
    const fieldId = fieldIdForCode(code);
    const rawValue = rawValues[code];
    if (!fieldId || !isValidPrimitive(rawValue)) {
      clearedFields.push(fieldId ?? code);
      continue;
    }
    if (mappings.has(fieldId) || typeof rawValue === 'string' && !rawValue.trim()) continue;
    const value = optionValues[fieldId];
    if (value === undefined) { clearedFields.push(fieldId); continue; }
    const choices = isResonanceInputField(fieldId) ? null : index.resolveFieldChoices(fieldId, optionValues);
    if (!choices || (value === 0 && isUnrelatedEffectValue(fieldId, optionValues, index))
      || matchesFieldChoice(fieldId, value, choices, index)) values[fieldId] = value;
    else clearedFields.push(fieldId);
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
    const parsed = portraitPoints(values[fieldId], portrait.maxPct);
    if (parsed === undefined) continue;
    if (parsed === null) {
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
  return { values, messages };
}
