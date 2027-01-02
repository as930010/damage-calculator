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
  // 鍛造等欄位的選項是文字，存檔則可能是數字。只轉換輸入一次，保留「01」和「1」的差異。
  if (typeof value === 'number') {
    if (choices.includes(text)) return true;
  } else {
    const numeric = Number(text);
    if (String(numeric) === text && choices.includes(numeric)) return true;
  }
  return stageFields.some(id => id === field) && Number.isFinite(Number(value)) && resolveUnsignedInteger(text) !== null;
}

// 配裝欄位數量多且組合不固定。用無原型的字典保存可修改的副本，包含原始 JSON 的自有欄位。
function copyFieldValues(source: LoadoutState['values'], fields = Object.keys(source), omitEmpty = false) {
  const copy: LoadoutState['values'] = Object.create(null);
  for (let i = 0; i < fields.length; i++) {
    const key = fields[i];
    const value = source[key];
    if (!omitEmpty || value !== '') copy[key] = value;
  }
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
  function checkedValue(fieldId: string, value: string | number, exportCode: number | undefined): string | number | null {
    if (!isValidPrimitive(value) || (strong === null && fieldId === portrait.strongSettingKey)
      || (transcendence === null && fieldId === portrait.transcendenceSettingKey)) return null;
    if (typeof value === 'string' && !value.trim()) return '';
    if (isResonanceInputField(fieldId)) return parseResonancePoints(fieldId, value);

    const mapping = index.equipmentMapping(fieldId);
    if (mapping) {
      if (typeof value !== 'string') return null;
      const item = index.equipmentById(mapping, value);
      if (!item) return null;
      if (exportCode === undefined) return item.id;
      const code = index.equipmentCode(item.id);
      return index.resolveEquipmentCode(mapping, code) === item ? code : null;
    }

    const transferValue = normalizeMirrorValue(fieldId, value);
    const choices = index.resolveFieldChoices(fieldId, fieldValues);
    if (!choices) return transferValue;
    if (transferValue === 0 && isUnrelatedEffectValue(fieldId, fieldValues, index)) return 0;
    if (!matchesFieldChoice(fieldId, transferValue, choices, index)) return null;
    if (exportCode === undefined) return transferValue;
    try { return legacyCatalogName(exportCode, transferValue); }
    catch { return null; }
  }

  // 第一輪都用同一份原始選項，結果不受欄位順序影響。本機只在有差異時複製。
  const fields = Object.keys(fieldValues);
  // 舊版遷移後還要套用匯入規則，不能直接沿用唯讀的驗證結果。
  let revised = currentIds && state.schemaVersion === 3 ? copyFieldValues(fieldValues, fields, true) : undefined;
  for (let i = 0; i < fields.length; i++) {
    const fieldId = fields[i];
    const value = fieldValues[fieldId];
    const code = currentIds ? undefined : codeForFieldId(fieldId);
    const known = currentIds ? isFieldId(fieldId) : code !== undefined;
    const checked = known ? checkedValue(fieldId, value, code) : null;
    if (checked === null) omittedFields.push(fieldId);
    if (currentIds) {
      if (checked !== null && checked === value) continue;
      revised ??= copyFieldValues(fieldValues, fields, true);
      if (checked === null || checked === '') delete revised[fieldId];
      else revised[fieldId] = checked;
    } else if (checked !== null && checked !== '') values[code!] = checked;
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
  return { payload, omittedFields, fieldValues, revised, fields };
}

export function serializeLoadout(state: LoadoutState, data: TransferData, index?: CatalogIndex) {
  const {payload, omittedFields} = legacyPayload(state, data, index);
  return { json: JSON.stringify({ ...payload, updatedAt: new Date().toISOString() }) + '\n', omittedFields };
}

export function validDraftOptions(data: TransferData, state: LoadoutState, source?: { url: string; catalog?: CatalogIndex }) {
  // 同一份下載資料不會被修改，沿用讀取防禦時已建立的裝備索引。
  const catalog = source ? source.catalog ??= createCatalogIndex(data, source.url, 'reuse') : createCatalogIndex(data);
  return !!catalog.classById(state.Job)?.active && !invalidLoadoutFields(state, data, catalog).length;
}

export function invalidLoadoutFields(state: LoadoutState, data: TransferData, index: CatalogIndex): string[] {
  const local = legacyPayload(state, data, index, true);
  const { payload, omittedFields } = local;
  const checked = readFieldPayload(payload, state, data, index, local);
  if (!omittedFields.length && !checked.clearedFields.length) return [];
  return [...new Set([...omittedFields.filter(key => state.values[key] !== '' && state.values[key] !== undefined), ...checked.clearedFields])];
}

export function deserializeLoadout(raw: unknown, current: LoadoutState, data: TransferData, suppliedIndex?: CatalogIndex): LoadoutImportResult {
  const imported = readFieldPayload(raw, current, data, suppliedIndex);
  if (isRecord(raw)) migrateImportedBossDefense(raw.updatedAt, imported.state);
  return imported;
}

function readFieldPayload(raw: unknown, current: LoadoutState, data: TransferData, suppliedIndex: CatalogIndex | undefined,
  local?: ReturnType<typeof legacyPayload>): LoadoutImportResult {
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

  const { values, messages } = local
    ? { values: local.revised ?? local.fieldValues, messages: [] }
    : decodeTransferFields(candidate, data, index, clearedFields);
  if (local?.revised) {
    recheckDependentFields(local.fields, local.fieldValues, local.revised, index, clearedFields);
    finishFieldValues(candidate, values, data, index, clearedFields);
  }

  const fallbackColor = data.masterBeast.spiritStoneColorSelector.defaultColor;
  const color = candidate.masterBeastSpiritStoneColor;
  const lowerwearAlternativeEnabled = typeof candidate.lowerwearAlternativeEnabled === 'boolean'
    ? candidate.lowerwearAlternativeEnabled : false;
  const transcendenceSkillDamageSharePct = normalizeTranscendenceSkillDamageShare(candidate.transcendenceSkillDamageSharePct);
  if (candidate.transcendenceSkillDamageSharePct !== undefined && transcendenceSkillDamageSharePct !== candidate.transcendenceSkillDamageSharePct) {
    clearedFields.push('技傷占比');
  }
  clearedFields.push(...normalizeNephronMagazineSelections(values, index, local ? 'check' : 'apply').clearedFields);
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
  if (local) {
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
  if (!local || local.revised) {
    const cleanedTransforms = normalizeTransformationValues(index.transformationDocument, values, index.transformationRules);
    uniqueCleared.push(...cleanedTransforms.fields.filter(field => !uniqueCleared.includes(field)));
  }
  if (local) return { state: current, clearedFields: uniqueCleared };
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

function recheckDependentFields(fields: string[], original: LoadoutState['values'], revised: LoadoutState['values'],
  index: CatalogIndex, cleared: string[]) {
  const invalid: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    const value = revised[field];
    if (value === undefined) continue;
    const parent = index.choiceParents.get(field);
    const changed = parent !== undefined && original[parent] !== revised[parent];
    // 「無關傷害」允許的零值也可能隨屬性移除而失效。
    if (!changed && (value !== 0 || !isUnrelatedEffectValue(field, original, index))) continue;
    if (value === 0 && isUnrelatedEffectValue(field, revised, index)) continue;
    const choices = index.resolveFieldChoices(field, revised);
    if (choices && !matchesFieldChoice(field, value, choices, index)) invalid.push(field);
  }
  // 與舊版按數字代碼讀回的錯誤順序相同。全部判斷完再刪除，避免互相干擾。
  invalid.sort((a, b) => codeForFieldId(a)! - codeForFieldId(b)!);
  for (const field of invalid) {
    delete revised[field];
    cleared.push(field);
  }
}

function decodeTransferFields(candidate: JsonRecord, data: TransferData, index: CatalogIndex, clearedFields: string[]) {
  const values: Record<string, string | number> = {};
  const mappings = index.equipmentMappings;
  const rawValues = candidate.values;
  if (!isRecord(rawValues)) throw new TypeError('配裝檔的欄位資料格式無效。');
  const messages = importTransformationWarnings(rawValues, index);
  // 代碼只轉換一次。先讀齊父選項，再依原檔順序檢查相依欄位並回報錯誤。
  const codes = Object.keys(rawValues);
  const fields = codes.map(fieldIdForCode);
  const optionValues: Record<string, string | number> = {};
  for (let i = 0; i < fields.length; i++) {
    const fieldId = fields[i];
    const value = rawValues[codes[i]];
    if (!fieldId || mappings.has(fieldId) || !isValidPrimitive(value)) continue;
    if (isResonanceInputField(fieldId)) {
      const points = parseResonancePoints(fieldId, value);
      if (points !== null) optionValues[fieldId] = points;
    } else {
      const imported = normalizeMirrorValue(fieldId, value);
      try { optionValues[fieldId] = legacyCatalogId(Number(codes[i]), imported); }
      catch { /* Report missing values in file order below. */ }
    }
  }
  // 裝備 ID 已存入 optionValues，只需記錄最後寫回的部位順序。
  const equipmentFields: string[] = [];
  const invalidEquipment: string[] = [];
  mappings.forEach((mapping, fieldId) => {
    const selection = rawValues[String(codeForFieldId(fieldId)!)];
    if (selection === undefined || selection === null || selection === '') return;
    const item = index.resolveEquipmentCode(mapping, selection);
    if (item) {
      equipmentFields.push(fieldId);
      optionValues[fieldId] = item.id;
    }
    else invalidEquipment.push(fieldId);
  });
  for (let i = 0; i < fields.length; i++) {
    const fieldId = fields[i];
    const rawValue = rawValues[codes[i]];
    if (!fieldId || !isValidPrimitive(rawValue)) {
      clearedFields.push(fieldId ?? codes[i]);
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

  finishFieldValues(candidate, values, data, index, clearedFields, optionValues);
  for (const field of equipmentFields) values[field] = optionValues[field];
  clearedFields.push(...invalidEquipment);
  return { values, messages };
}

function finishFieldValues(candidate: JsonRecord, values: LoadoutState['values'], data: TransferData,
  index: CatalogIndex, clearedFields: string[], optionValues = values) {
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
}
