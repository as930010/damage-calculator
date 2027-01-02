import { baselineKey, stateKey } from '../features/buff-simulator/frontend/storage-keys.ts';
import { headCooldownStoneAttribute, headCooldownStoneRolls, type CircuitBoardRule } from '../calculation/equipment-effects.ts';
import { legacyCatalogId, upgradeCatalogState } from './legacy-catalog.ts';
import { beastSkills, invalidBeastSkillFields } from '../calculation/beast-armor-skill.ts';
import { beastFields } from './beast-accessory-fields.ts';
import { codeForFieldId, isFieldId } from "./field-lookup.ts";
import type { CatalogIndex } from './catalog-index.ts';
import { normalizeClassSkillVersions } from '../calculation/class-skill-versions.ts';
import { circuitBoardRowsField, normalizedCircuitBoard, normalizeCircuitPercentage } from './circuit-board-rows.ts';
import { isResonanceInputField, parseResonancePoints } from "../calculation/resonance-input.ts";

export const DEFAULT_TRANSCENDENCE_SKILL_DAMAGE_SHARE_PCT = 100;

/** Keep the first valid full magazine name in catalog slot order, including the alternate lowerwear. */
export function normalizeNephronMagazineSelections(values: Record<string, string | number>, index: CatalogIndex,
  mode: 'apply' | 'check' = 'apply'): { clearedFields: string[]; changed: boolean } {
  const seen = new Set<string>();
  const clearedFields: string[] = [];
  let changed = false;
  const rules = index.data.nephronArmor;
  for (const field of rules.fields) {
    const armor = index.innerwearById(field.slotId);
    if (!armor || values[armor.typeField] !== '內布隆') continue;
    const name = String(values[field.magazineField] ?? '');
    const magazine = rules.magazines.find(entry => entry.id === name);
    const level = magazine?.fixedLevel === undefined ? String(values[field.magazineLevelField] ?? '') : `Lv.${magazine.fixedLevel}`;
    if (!name && !level) continue;
    // A selected name reserves its slot while the user is still choosing a level.
    if (!magazine
      || (level !== '' && !rules.levelLabels.includes(level)) || seen.has(name)) {
      if (mode === 'apply') {
        delete values[field.magazineField];
        delete values[field.magazineLevelField];
      }
      clearedFields.push(field.magazineField, field.magazineLevelField);
      changed = true;
    } else {
      seen.add(name);
      if (magazine.fixedLevel !== undefined && values[field.magazineLevelField] !== level) {
        if (mode === 'apply') values[field.magazineLevelField] = level;
        changed = true;
      }
    }
  }
  return { clearedFields, changed };
}

type FieldValues = LoadoutState['values'];
type OptionalEffectField = {
  fieldId: string;
  valueField?: string;
  choices?: readonly (string | number)[]; // 飾品鑑定可能需要依照穿戴的裝備取得選項。
  circuit?: CircuitBoardRule;
  fallback?: string; // 未指定時保留未選取狀態，避免誤判為已完成。
};
type OptionalEffectFields = {
  rules: OptionalEffectField[];
  attributeFields: Map<string, string>;
  edits?: ReturnType<typeof equipmentEditIndex>;
};
const optionalEffectsByCatalog = new WeakMap<CatalogIndex, OptionalEffectFields>();
function optionalEffectFields(index: CatalogIndex): OptionalEffectFields {
  const cached = optionalEffectsByCatalog.get(index);
  if (cached) return cached;
  const { data } = index;
  const rules: OptionalEffectField[] = [];
  const attributeFields = new Map<string, string>();

  // 只登記可選「無關傷害」的欄位與成對數值。武器變換另有自己的空白規則。
  const add = (fieldId: string, valueField?: string, fallback?: string, choices = index.resolveFieldChoices(fieldId, {})) => {
    if (valueField) attributeFields.set(valueField, fieldId);
    if (choices?.includes(fallback ?? '無關傷害')) rules.push({ fieldId, valueField, choices, fallback });
  };
  // 同類型的迷鏡或內布隆變換共用一份選項。
  const pairedGroup = () => {
    let choices: readonly (string | number)[] | undefined;
    return (fieldId: string, valueField: string) => {
      choices ??= index.resolveFieldChoices(fieldId, {}) ?? [];
      add(fieldId, valueField, undefined, choices);
    };
  };
  const mirror = pairedGroup();
  for (const slot of Object.values(beastFields)) {
    for (const id of slot.fixedFields ?? []) add(id);
    if (slot.stoneFields) add(...slot.stoneFields);
    for (const pair of slot.mirrorFields) mirror(...pair);
  }
  for (const circuit of data.circuits.inputs) {
    const { attributeField: fieldId, valueField } = circuit;
    attributeFields.set(valueField, fieldId);
    rules.push({ fieldId, valueField, circuit, fallback: '無關傷害' });
  }
  for (const group of data.accessoryEffects.groups) {
    if (!group.options.some(option => option.id === 'appraisal-neutral')) continue;
    for (const fieldId of group.inputFields) rules.push({ fieldId });
  }
  for (const stage of data.otherEffects.guildFountain) add(stage.settingKey, undefined, '無關傷害');
  add('Pet.Passive', undefined, 'pet-no-effect');
  const transformation = pairedGroup();
  for (const armor of data.nephronArmor.fields) {
    for (const input of armor.transformFields) transformation(input.attributeField, input.valueField);
  }
  const fields = { rules, attributeFields };
  optionalEffectsByCatalog.set(index, fields);
  return fields;
}

// 只有首頁實際編輯時需要欄位反查；匯入與隊伍引用只走上方的完整規則。
function equipmentEditIndex(index: CatalogIndex, rules: OptionalEffectField[]) {
  const byField = new Map<string, OptionalEffectField>();
  const related = new Map<string, (values: FieldValues) => void>();
  for (const rule of rules) {
    byField.set(rule.fieldId, rule);
    if (rule.valueField) byField.set(rule.valueField, rule);
    if (rule.circuit) byField.set(circuitBoardRowsField(rule.fieldId), rule);
  }
  for (const skill of beastSkills) {
    related.set(skill.enabled, normalizeBeastSkills);
    related.set(skill.effect, normalizeBeastSkills);
    related.set(skill.value, normalizeBeastSkills);
  }
  for (const group of index.data.accessoryEffects.groups) {
    related.set(group.selectionField, values => {
      for (const id of group.inputFields) {
        const rule = byField.get(id);
        if (rule) normalizeEffect(values, index, rule);
      }
    });
  }
  const checkMagazines = (values: FieldValues) => normalizeNephronMagazineSelections(values, index);
  for (const armor of index.data.nephronArmor.fields) {
    const slot = index.innerwearById(armor.slotId);
    if (slot) related.set(slot.typeField, checkMagazines);
    related.set(armor.magazineField, checkMagazines);
    related.set(armor.magazineLevelField, checkMagazines);
  }
  return { byField, related };
}

// CustomAttribute stores the option itself. Strict snapshots also use this parser without a catalog.
export function clearInvalidHeadCooldown(values: Record<string, string | number>) {
  const raw = values['MasterBeast.Head.CustomValue'];
  if (values['MasterBeast.Head.CustomAttribute'] !== headCooldownStoneAttribute || raw === undefined || raw === ''
    || (headCooldownStoneRolls.includes(Number(raw)) && String(Number(raw)) === String(raw))) return false;
  delete values['MasterBeast.Head.CustomValue'];
  return true;
}

function includesEffectChoice(choices: readonly (string | number)[] | null, value: string) {
  if (!choices) return false;
  for (let i = 0; i < choices.length; i++) if (String(choices[i]) === value) return true;
  return false;
}

function normalizeBeastSkills(values: FieldValues) {
  const invalid = invalidBeastSkillFields(values);
  for (const fieldId of invalid) {
    // A malformed switch must not fall back to the legacy enabled state.
    if (beastSkills.some(skill => skill.enabled === fieldId)) values[fieldId] = 0;
    else delete values[fieldId];
  }
  return invalid.length > 0;
}

function normalizeEffect(values: FieldValues, index: CatalogIndex, rule: OptionalEffectField) {
  const { fieldId, valueField, circuit, fallback } = rule;
  const value = String(values[fieldId] ?? '');
  // 固定鑑定只在首次有值時讀取，限定鑑定依目前穿戴重新判斷。
  if (value && !circuit && !rule.choices && !index.contextualAppraisals.has(fieldId)) {
    rule.choices = index.resolveFieldChoices(fieldId, values) ?? [];
  }
  const valid = circuit ? index.circuitAttributes.get(fieldId)!.has(value)
    : value !== '' && includesEffectChoice(rule.choices ?? index.resolveFieldChoices(fieldId, values), value);
  let changed = false;
  if (!valid) {
    if (fallback === undefined) {
      if (Object.hasOwn(values, fieldId)) { delete values[fieldId]; changed = true; }
      if (valueField && Object.hasOwn(values, valueField)) { delete values[valueField]; changed = true; }
      return changed;
    }
    if (values[fieldId] !== fallback) { values[fieldId] = fallback; changed = true; }
  }
  if (valueField && values[fieldId] === '無關傷害' && values[valueField] !== 0) {
    values[valueField] = 0;
    changed = true;
  }
  return changed;
}

function normalizeBoard(values: FieldValues, circuit: CircuitBoardRule) {
  const { rows, raw } = normalizedCircuitBoard(values, circuit);
  const field = circuitBoardRowsField(circuit.attributeField);
  const first = rows[0];
  const percentage = normalizeCircuitPercentage(first.percentageValue);
  // 舊版存檔與匯出仍使用第一列的單一屬性、數值。
  if (values[field] === raw && values[circuit.attributeField] === first.attribute && values[circuit.valueField] === percentage) return false;
  values[field] = raw;
  values[circuit.attributeField] = first.attribute;
  values[circuit.valueField] = percentage;
  return true;
}

/** Shared by startup, import, history and controls; never replaces valid selections. */
export function normalizeOptionalEffectValues(values: FieldValues, index: CatalogIndex): boolean {
  let changed = normalizeBeastSkills(values);
  for (const rule of optionalEffectFields(index).rules) {
    if (normalizeEffect(values, index, rule)) changed = true;
  }
  if (clearInvalidHeadCooldown(values)) changed = true;
  for (const board of index.data.circuits.inputs) if (normalizeBoard(values, board)) changed = true;
  return changed;
}

/** 只用於已完整整理過的配裝。單欄操作只更新關聯值，彈匣仍須跨部位去重。 */
export function normalizeEquipmentEdit(values: FieldValues, index: CatalogIndex, fieldId: string) {
  const fields = optionalEffectFields(index);
  const { byField, related } = fields.edits ??= equipmentEditIndex(index, fields.rules);
  const rule = byField.get(fieldId);
  if (rule) {
    normalizeEffect(values, index, rule);
    if (rule.circuit) normalizeBoard(values, rule.circuit);
    if (rule.fieldId === 'MasterBeast.Head.CustomAttribute') clearInvalidHeadCooldown(values);
    return;
  }
  related.get(fieldId)?.(values);
}

export function isUnrelatedEffectValue(fieldId: string, values: Readonly<Record<string, string | number>>, index: CatalogIndex): boolean {
  const attribute = optionalEffectFields(index).attributeFields.get(fieldId);
  return attribute !== undefined && values[attribute] === '無關傷害';
}

export interface PortraitAwakeningSplit {
  strongSkillDamagePct: number;
  transcendenceSkillDamagePct: number;
}

export function normalizePortraitAwakeningSplit(
  strongValue: unknown,
  transcendenceValue: unknown,
  maxTotalPct = 5,
): PortraitAwakeningSplit {
  const readInteger = (value: unknown): number | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value.trim()))) return undefined;
    const parsed = typeof value === 'number' ? value : Number(value);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= maxTotalPct ? parsed : undefined;
  };
  const strong = readInteger(strongValue);
  const transcendence = readInteger(transcendenceValue);
  if (strong === undefined && transcendence === undefined) {
    return { strongSkillDamagePct: 0, transcendenceSkillDamagePct: maxTotalPct };
  }
  if (strong === undefined) {
    return { strongSkillDamagePct: maxTotalPct - transcendence!, transcendenceSkillDamagePct: transcendence! };
  }
  if (transcendence === undefined) {
    return { strongSkillDamagePct: strong, transcendenceSkillDamagePct: maxTotalPct - strong };
  }
  if (strong + transcendence === maxTotalPct) {
    return { strongSkillDamagePct: strong, transcendenceSkillDamagePct: transcendence };
  }
  if (transcendence > 0) {
    return { strongSkillDamagePct: maxTotalPct - transcendence, transcendenceSkillDamagePct: transcendence };
  }
  if (strong > 0) {
    return { strongSkillDamagePct: strong, transcendenceSkillDamagePct: maxTotalPct - strong };
  }
  return { strongSkillDamagePct: 0, transcendenceSkillDamagePct: maxTotalPct };
}

export interface BossHealthCondition {
  enabled: boolean;
  comparison: 'above' | 'below';
  lowerwear: 'lowerwearA' | 'lowerwearB';
}
export const DEFAULT_BOSS_HEALTH_CONDITION: Readonly<BossHealthCondition> = Object.freeze({
  enabled: false, comparison: 'above', lowerwear: 'lowerwearA',
});
export function normalizeBossHealthCondition(value: unknown): BossHealthCondition | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  return { enabled: candidate.enabled === true,
    comparison: candidate.comparison === 'below' ? 'below' : 'above',
    lowerwear: candidate.lowerwear === 'lowerwearB' ? 'lowerwearB' : 'lowerwearA' };
}

export interface LoadoutState {
  schemaVersion: 3 | 4;
  Job: string;
  values: Record<string, string | number>;
  lowerwearAlternativeEnabled: boolean;
  masterBeastSpiritStoneColor: "黃" | "綠" | "";
  petSkillAttackEnabled: boolean;
  nutProtectionPotionEnabled: boolean;
  nephronRaidEnabled: boolean;
  suppressionTitleEnabled?: boolean;
  transcendenceSkillDamageSharePct: number;
  classSkillVersions?: Record<string, boolean>;
  bossHealthCondition?: BossHealthCondition;
}
export { stateKey };

export function normalizeTranscendenceSkillDamageShare(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100
    ? Math.round(value * 100) / 100
    : DEFAULT_TRANSCENDENCE_SKILL_DAMAGE_SHARE_PCT;
}

type PortraitFields = { legacySettingKey: string; strongSettingKey: string; transcendenceSettingKey: string; maxTotalPct: number };
/** Startup/restore policy; imports still report invalid and corrected fields separately. */
export function normalizePortraitAwakeningValues(values: Record<string, string | number>, portrait: PortraitFields): boolean {
  const split = normalizePortraitAwakeningSplit(values[portrait.strongSettingKey], values[portrait.transcendenceSettingKey], portrait.maxTotalPct);
  const changed = values[portrait.strongSettingKey] !== split.strongSkillDamagePct || values[portrait.transcendenceSettingKey] !== split.transcendenceSkillDamagePct;
  values[portrait.strongSettingKey] = split.strongSkillDamagePct;
  values[portrait.transcendenceSettingKey] = split.transcendenceSkillDamagePct;
  return changed;
}

export function parseTranscendenceSkillDamageShareInput(raw: string): number | null {
  if (!/^(?:0|[1-9]\d{0,2})(?:\.\d{0,2})?$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

export function parseStateDocument(raw: string | null): LoadoutState | null {
  return raw ? parseStateRecord(JSON.parse(raw), 'document') : null;
}

export function parseStateValue(value: unknown): LoadoutState | null {
  return parseStateRecord(value, 'copy');
}

/** A draft drops invalid fields. A strict profile must reject them and keep valid numeric text. */
export function parseFieldValue(key: string, item: unknown, keepBlank = false): string | number | null {
  return isFieldId(key) ? parseRegisteredFieldValue(key, item, keepBlank) : null;
}

/** 僅供已核對永久欄位 ID 的資料使用。 */
export function parseRegisteredFieldValue(key: string, item: unknown, keepBlank = false): string | number | null {
  if (!(typeof item === 'string' || typeof item === 'number' && Number.isFinite(item))) return null;
  if (keepBlank && item === '') return item;
  return isResonanceInputField(key) ? parseResonancePoints(key, item) : item;
}

// 舊草稿只查一次欄位代碼，選項錯誤仍顯示原始欄位名稱。
function parseLegacyFieldValue(key: string, item: unknown) {
  const code = codeForFieldId(key);
  if (code === undefined) return null;
  const value = parseRegisteredFieldValue(key, item);
  return value === null ? null : legacyCatalogId(code, value, key);
}

// 外部傳入的資料一律複製。剛解析的 JSON 可以直接整理，只有工作配裝才升級舊版名稱。
function parseStateRecord(value: unknown, mode: 'copy' | 'document' | 'current'): LoadoutState | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if ((candidate.schemaVersion !== 3 && candidate.schemaVersion !== 4) || typeof candidate.Job !== "string") return null;
  const entries = candidate.values;
  const migrate = mode === 'current' && candidate.schemaVersion === 3;
  const values: LoadoutState['values'] = mode !== 'copy' && entries && typeof entries === 'object' && !Array.isArray(entries)
    ? entries as LoadoutState['values'] : {};
  if (entries && typeof entries === "object") {
    for (const key of Object.keys(entries)) {
      const item = (entries as Record<string, unknown>)[key];
      const parsed = migrate ? parseLegacyFieldValue(key, item) : parseFieldValue(key, item);
      if (parsed === null) {
        if (values === entries) delete values[key];
        continue;
      }
      if (values !== entries || parsed !== item) values[key] = parsed;
    }
  }
  clearInvalidHeadCooldown(values);
  const stoneColor = candidate.masterBeastSpiritStoneColor;
  const classSkillVersions = normalizeClassSkillVersions(candidate.classSkillVersions);
  const bossHealthCondition = normalizeBossHealthCondition(candidate.bossHealthCondition);
  const state: LoadoutState = {
    schemaVersion: migrate ? 4 : candidate.schemaVersion, Job: candidate.Job, values,
    lowerwearAlternativeEnabled: candidate.lowerwearAlternativeEnabled === true,
    masterBeastSpiritStoneColor: stoneColor === "綠" || stoneColor === "" ? stoneColor : "黃",
    // Missing toggle values preserve the previous always-on behavior.
    petSkillAttackEnabled: candidate.petSkillAttackEnabled !== false,
    nutProtectionPotionEnabled: candidate.nutProtectionPotionEnabled === true,
    nephronRaidEnabled: candidate.nephronRaidEnabled === true,
    ...(typeof candidate.suppressionTitleEnabled === 'boolean' ? { suppressionTitleEnabled: candidate.suppressionTitleEnabled } : {}),
    transcendenceSkillDamageSharePct: normalizeTranscendenceSkillDamageShare(candidate.transcendenceSkillDamageSharePct),
    ...(classSkillVersions ? { classSkillVersions } : {}),
    ...(bossHealthCondition ? { bossHealthCondition } : {}),
  };
  return mode === 'current' && !migrate ? upgradeCatalogState(state, 'in-place') : state;
}
// Keep custom percentages in percentage points, including their original precision.
export function resolveBossDefenseInput(raw: string): string | null {
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(raw) || Number(raw) > 100) return null;
  return raw;
}

export function parseState(raw: string | null): LoadoutState | null {
  return raw ? parseStateRecord(JSON.parse(raw), 'current') : null;
}
function storedValue(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function readState(defaultClass: string, raw = storedValue(stateKey)): LoadoutState {
  if (raw) { const stored = parseState(raw); if (stored) return stored; throw new TypeError('工作配裝格式無效，原資料已保留。'); }
  return { schemaVersion: 4, Job: defaultClass, values: {}, lowerwearAlternativeEnabled: false, masterBeastSpiritStoneColor: "黃", petSkillAttackEnabled: true, nutProtectionPotionEnabled: false, nephronRaidEnabled: false, suppressionTitleEnabled: false, transcendenceSkillDamageSharePct: DEFAULT_TRANSCENDENCE_SKILL_DAMAGE_SHARE_PCT };
}
export function readBaseline(raw = storedValue(baselineKey)): LoadoutState | null {
  if (raw === null) return null;
  const baseline = parseState(raw);
  if (!baseline) throw new TypeError('比較基準格式無效，原資料已保留。');
  return baseline;
}
export function saveState(state: LoadoutState, baseline = false): boolean {
  try { localStorage.setItem(baseline ? baselineKey : stateKey, JSON.stringify(state)); return true; } catch { return false; }
}
