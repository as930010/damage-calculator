import { beastArmorSkillEffect, beastArmorSkillSourceId, effectiveBeastArmorSkillValue, type BeastSkillSelection } from './beast-armor-skill.ts';
import { defaultWeapon } from './weapon-types.ts';
import type { StatContribution } from "./types.ts";
import { isResonanceInputField, parseResonancePoints } from "./resonance-input.ts";

export interface RightIceSetEffect {
  id: string;
  seriesId: string;
  requiredPieces: { operator: "exactly" | "atLeast"; count: number };
  active: boolean;
  cooldownReductionPct?: number;
  stats: Readonly<Record<string, number>>;
}

export interface RightIceSetEffectDocument {
  schemaVersion: 2;
  /** Permanent ID ordering for the published search tie-breaks. */
  tieOrder?: { outfit: readonly string[]; selection: readonly string[] };
  series: readonly { id: string; name: string; abbreviation?: string; manualSelectable?: boolean }[];
  selectionFields: readonly string[];
  maxSelectedSets: number;
  effects: readonly RightIceSetEffect[];
}

export interface ChipTuningValue {
  level: string;
  value: number;
}

export interface ChipOption {
  id: string;
  name: string;
  attributeKey: string;
  unit: "percent";
  tuningLevels: readonly ChipTuningValue[];
}

export interface ChipCatalogDocument {
  schemaVersion: 2;
  chips: readonly ChipOption[];
}

export interface WeaponGrowthLevel {
  id: string;
  name: string;
  stats: Readonly<Record<string, number>>;
}

export interface WeaponGrowthDocument {
  schemaVersion: 2;
  levels: readonly WeaponGrowthLevel[];
}

export interface ResonanceEffectRule {
  id: string;
  name: string;
  settingKey: string;
  multiplier: number;
  stats: Readonly<Record<string, number>>;
}

export interface ResonanceEffectDocument {
  schemaVersion: 2;
  effects: readonly ResonanceEffectRule[];
}

export interface RaidSetTier {
  requiredPieces: number;
  stats: Readonly<Record<string, number>>;
}

export interface RaidSetRule {
  id: string;
  name: string;
  memberGroups: readonly (readonly string[])[];
  implicitPieces: number;
  pieceCountCap: number;
  tiers: readonly RaidSetTier[];
}

export interface RaidSetEffectDocument {
  schemaVersion: 2;
  sets: readonly RaidSetRule[];
}

export interface AtmaEffectRule {
  id: string;
  when: { element: string | readonly string[]; color: "any" };
  stats?: Readonly<Record<string, number>>;
  statsByColor?: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export interface AtmaEffectDocument {
  schemaVersion: 2;
  activeWhenPieceCountEquals: number;
  rules: readonly AtmaEffectRule[];
}

export interface MasterBeastOption {
  id: string;
  category: "overall" | "head" | "ring";
  name: string;
  stats: Readonly<Record<string, number>>;
}

export interface MasterBeastEffectDocument {
  schemaVersion: 2;
  armorSpiritStoneSetEffect: {
    id: string;
    multiplicativeDamagePct: number;
  };
  spiritStoneColorSelector: {
    defaultColor: "黃" | "綠";
    options: readonly ("黃" | "綠")[];
    yellowRateValuePct: number;
  };
  options: readonly MasterBeastOption[];
  statKeyByAttributeName: Readonly<Record<string, string>>;
  customAttributeOptions: {
    head: readonly string[];
    necklace: readonly string[];
    ring: readonly string[];
    mirror: readonly string[];
  };
  mirrorValueRules: {
    default: MasterBeastMirrorValueRule;
    byAttribute: Readonly<Record<string, MasterBeastMirrorValueRule>>;
  };
}

export const headCooldownStoneAttribute = '所有技能冷卻';
export const headCooldownStoneRolls = Object.freeze(Array.from({ length: 10 }, (_, index) => (index + 1) / 2));
const invalidCooldownStone = "聖獸頭飾精靈石冷卻數值須為 0.5%～5%，每檔 0.5%。";

export interface MasterBeastMirrorValueRule {
  minPct: number;
  maxPct: number;
  stepPct: number;
}

export interface MasterBeastManualValue {
  attribute: string | null | undefined;
  value: number | null | undefined;
  fractionToPercentagePoints?: boolean;
}

export interface MasterBeastSelection {
  armorSkill?: BeastSkillSelection;
  ringSkills?: readonly BeastSkillSelection[];
  overallOption?: string | null;
  headOptions?: readonly (string | null | undefined)[];
  ringOptions?: readonly (string | null | undefined)[];
  headManual?: MasterBeastManualValue;
  necklaceManual?: MasterBeastManualValue;
  ringManual?: readonly MasterBeastManualValue[];
  mirrorManual?: readonly MasterBeastManualValue[];
}

export interface SpiritRecordCountValue {
  count?: number;
  minimumCount?: number;
  value: number;
}

export interface SpiritRecordBranchBonus {
  name: string;
  eligibleClasses: readonly string[];
  statKey: string;
  thresholds: readonly { minimumCount: number; value: number }[];
  otherwiseValue: "count" | number;
}

export interface SpiritRecordTrait {
  name: string;
  statKey: string;
  attackType?: "physical" | "magical";
  countValues: readonly SpiritRecordCountValue[];
  otherwiseValue: number;
}

export interface SpiritRecordEffectDocument {
  schemaVersion: 2;
  classSelectors: {
    settingKeys: readonly string[];
    classes: readonly { classCode: string; branch: string; traits: readonly [string, string] }[];
  };
  defaultMaxedStats: Readonly<Record<string, number>>;
  branchBonuses: readonly SpiritRecordBranchBonus[];
  traits: readonly SpiritRecordTrait[];
}

type SpiritClasses = SpiritRecordEffectDocument["classSelectors"]["classes"];
const spiritClassIndexes = new WeakMap<SpiritClasses, Map<string, SpiritClasses[number]>>();

// 職業清單隨遊戲資料載入。只索引職業代碼，不保存玩家的選擇或計算結果。
function spiritClassIndex(classes: SpiritClasses) {
  let index = spiritClassIndexes.get(classes);
  if (!index) {
    index = new Map();
    for (const entry of classes) {
      const code = entry.classCode.toLocaleLowerCase();
      // 通常存檔已使用正式代碼。大小寫不同的別名仍指向清單中第一個相符職業。
      const first = index.get(code) ?? entry;
      index.set(code, first);
      index.set(entry.classCode, first);
    }
    spiritClassIndexes.set(classes, index);
  }
  return index;
}

/** Resolve branch and trait bonuses for the six selected spirit-record classes. */
export function resolveSpiritRecordSelections(
  document: SpiritRecordEffectDocument,
  selectedClassCodes: readonly (string | null | undefined)[],
): string[] {
  if (selectedClassCodes.length > document.classSelectors.settingKeys.length) {
    throw new RangeError(`賦靈錄最多接受 ${document.classSelectors.settingKeys.length} 個職業選擇。`);
  }
  const selected: SpiritClasses[number][] = [];
  const records: string[] = [];
  let index: ReturnType<typeof spiritClassIndex> | undefined;
  for (let i = 0; i < selectedClassCodes.length; i++) {
    const classCode = selectedClassCodes[i];
    if (classCode == null || classCode.trim() === "") continue;
    index ??= spiritClassIndex(document.classSelectors.classes);
    const entry = index.get(classCode) ?? index.get(classCode.toLocaleLowerCase());
    if (!entry) throw new RangeError(`賦靈錄找不到職業「${classCode}」的支線與特性資料。`);
    if (selected.includes(entry)) throw new RangeError(`賦靈錄不可重複選擇職業「${entry.classCode}」。`);
    selected.push(entry);
    records.push(entry.branch);
    for (let j = 0; j < entry.traits.length; j++) records.push(entry.traits[j]);
  }
  return records;
}

export interface CircuitBoardRule {
  slot: string;
  attributeField: string;
  valueField: string;
  wearSet: "shared" | "lowerwearA" | "lowerwearB";
  attributeOptions: readonly string[];
  statKeyByAttributeName?: Readonly<Record<string, string | readonly string[]>>;
}

export interface CircuitBoardRulesDocument {
  schemaVersion: 2;
  statKeyByAttributeName: Readonly<Record<string, string | readonly string[]>>;
  inputs: readonly CircuitBoardRule[];
}

export interface CircuitBoardInputValue {
  attribute: string | null | undefined;
  percentageValue: number | null | undefined;
}
export type CircuitBoardInputSelection = CircuitBoardInputValue | readonly CircuitBoardInputValue[];

export interface CircuitBoardContribution {
  slot: string;
  wearSet: CircuitBoardRule["wearSet"];
  contribution: StatContribution | null;
}

export interface ArmorAppraisalOption {
  id: string;
  name: string;
  stats: Readonly<Record<string, number>>;
}

export interface ArmorAppraisalSlot {
  id: string;
  wearSet: "shared" | "lowerwearA" | "lowerwearB";
  enabledBy?: string;
}

export interface ArmorAppraisalDocument {
  schemaVersion: 2;
  options: readonly ArmorAppraisalOption[];
  slots: readonly ArmorAppraisalSlot[];
}

export interface ArmorAppraisalInput {
  optionsBySlot: Readonly<Record<string, readonly (string | null | undefined)[]>>;
  enabledInputs?: Readonly<Record<string, boolean>>;
}

export interface ArmorAppraisalContribution {
  slot: string;
  wearSet: ArmorAppraisalSlot["wearSet"];
  contributions: readonly StatContribution[];
}

export interface NamedStatOption {
  id: string;
  name: string;
  stats: Readonly<Record<string, number>>;
  status?: "mapped" | "needs-user-confirmation";
}

export interface AccessoryEffectOption {
  id: string;
  name: string;
  stats: Readonly<Record<string, number>>;
}

export interface AccessoryEffectGroup {
  id: string;
  label: string;
  selectionField: string;
  slotId: string;
  inputFields: readonly string[];
  options: readonly AccessoryEffectOption[];
  optionsByEquipmentId?: Readonly<Record<string, readonly AccessoryEffectOption[]>>;
}

export interface AccessoryEffectDocument {
  schemaVersion: 2;
  groups: readonly AccessoryEffectGroup[];
}

export interface ColorSetEffectDocument {
  schemaVersion: 2;
  settingKey: string;
  options: readonly {
    name: string;
    stats?: Readonly<Record<string, number>>;
    calculatedStat?: {
      outputKey: string;
      inputValueLabel: string;
      requiredAttribute: string;
      baseMultiplier: number;
      inputMultiplier: number;
      inputValueToPoints: number;
    };
  }[];
}

function requireNonEmpty(value: string, label: string): void {
  if (!value.trim()) throw new TypeError(`${label} must not be empty.`);
}

function checkedContribution(option: Pick<NamedStatOption, 'id' | 'stats'>, sourceId: string): StatContribution {
  const { stats } = option;
  if (!stats) throw new TypeError(`${option.id} has no stats.`);
  for (const key in stats) {
    if (!Object.hasOwn(stats, key)) continue;
    requireNonEmpty(key, "statKey");
    if (!Number.isFinite(stats[key])) throw new TypeError(`${option.id}.${key} must be finite.`);
  }
  return { sourceId, stats };
}

/**
 * Resolve right-ice set bonuses from selected piece set names.
 * Higher satisfied tiers replace lower tiers of the same set, matching the
 * mutually-exclusive conditional damage tiers.
 */
export function resolveRightIceSetEffects(
  document: RightIceSetEffectDocument,
  equippedSeriesIds: readonly (string | null | undefined)[],
  selectedSeriesIds: readonly (string | null | undefined)[] = [],
): StatContribution[] {
  const selected = selectedSeriesIds.filter((name): name is string => Boolean(name?.trim()));
  const counts = new Array<number>(selected.length).fill(0);
  for (const seriesId of equippedSeriesIds) {
    if (seriesId == null || seriesId.trim() === "") continue;
    const index = selected.indexOf(seriesId);
    if (index >= 0) counts[index]++;
  }
  return resolveRightIceSetCounts(document, selected, counts);
}

function hasDuplicateIds(ids: readonly string[]) {
  return ids.some((id, index) => ids.indexOf(id) !== index);
}

/** 件數與選取系列一一對應。冰裝搜尋已統計件數，不必還原為逐件清單再計算。 */
export function resolveRightIceSetCounts(
  document: RightIceSetEffectDocument,
  selected: readonly string[],
  counts: readonly number[],
): StatContribution[] {
  if (!Number.isSafeInteger(document.maxSelectedSets) || document.maxSelectedSets < 0) {
    throw new RangeError("右冰套效的可選套數設定無效。");
  }
  if (document.selectionFields.length !== document.maxSelectedSets
    || hasDuplicateIds(document.selectionFields)) {
    throw new RangeError("右冰套效選擇欄位與可選套數設定不一致。");
  }
  if (selected.length > document.maxSelectedSets) throw new RangeError(`右冰套效最多選擇${document.maxSelectedSets}套。`);
  if (hasDuplicateIds(selected)) throw new RangeError("右冰套效不可重複選擇。");
  if (counts.length !== selected.length || counts.some(count => !Number.isSafeInteger(count) || count < 0)) {
    throw new RangeError("右冰套效件數無效。");
  }

  // 按目錄中首次符合的順序輸出。較高階只替換原位置，不改變傷害來源順序。
  // 尚未遇到的系列沒有位置，已知但未啟用的系列記為 -1。
  const positions = new Array<number | undefined>(selected.length);
  const selectedBySet: RightIceSetEffect[] = [];
  for (const effect of document.effects) {
    const index = selected.indexOf(effect.seriesId);
    if (index >= 0) positions[index] ??= -1;
    if (!effect.active) continue;
    requireNonEmpty(effect.id, "rightIceEffect.id");
    requireNonEmpty(effect.seriesId, "rightIceEffect.seriesId");
    if (index < 0) continue;
    if (!Number.isInteger(effect.requiredPieces.count) || effect.requiredPieces.count < 1) {
      throw new RangeError(`${effect.id}.requiredPieces.count must be a positive integer.`);
    }
    if (!effect.stats) throw new TypeError(`${effect.id} has no stats.`);
    for (const key in effect.stats) {
      if (Object.hasOwn(effect.stats, key) && !Number.isFinite(effect.stats[key])) {
        throw new TypeError(`${effect.id} has a non-finite stat.`);
      }
    }

    const count = counts[index];
    const eligible = effect.requiredPieces.operator === "exactly"
      ? count === effect.requiredPieces.count
      : count >= effect.requiredPieces.count;
    if (!eligible) continue;

    const position = positions[index]!;
    if (position < 0) {
      positions[index] = selectedBySet.length;
      selectedBySet.push(effect);
    } else if (effect.requiredPieces.count > selectedBySet[position].requiredPieces.count) {
      selectedBySet[position] = effect;
    }
  }
  for (let i = 0; i < selected.length; i++) {
    if (positions[i] === undefined) throw new RangeError(`未知的右冰套效：${selected[i]}`);
  }

  return selectedBySet.map((effect) => ({
    sourceId: effect.id,
    stats: effect.stats,
  }));
}

/** Resolve one selected chip and tuning level into a standard stat source. */
export function resolveChipContribution(
  document: ChipCatalogDocument,
  chipId: string,
  tuningLevel: string,
  sourceId = `chip:${chipId}:${tuningLevel}`,
): StatContribution {
  requireNonEmpty(chipId, "chipId");
  requireNonEmpty(tuningLevel, "tuningLevel");
  requireNonEmpty(sourceId, "sourceId");
  const chip = document.chips.find((candidate) => candidate.id === chipId);
  if (!chip) throw new RangeError(`Unknown chip id: ${chipId}`);
  return tunedChipContribution(chip, tuningLevel, sourceId);
}

export function tunedChipContribution(chip: ChipOption, tuningLevel: string, sourceId: string): StatContribution {
  const level = chip.tuningLevels.find((candidate) => candidate.level === tuningLevel);
  if (!level) throw new RangeError(`Unsupported tuning level ${tuningLevel} for ${chip.name}.`);
  if (!Number.isFinite(level.value)) throw new TypeError(`${chip.id}/${tuningLevel} must be finite.`);
  return { sourceId, stats: { [chip.attributeKey]: level.value } };
}

/** Resolve the selected weapon growth level and its independent attribute bonuses. */
export function resolveWeaponGrowth(
  document: WeaponGrowthDocument,
  levelName: string | null | undefined,
  sourceId = "weapon-growth",
): StatContribution | null {
  if (levelName == null || levelName.trim() === "") return null;
  requireNonEmpty(sourceId, "sourceId");
  const level = document.levels.find((candidate) => candidate.name === levelName);
  if (!level) throw new RangeError(`Unknown weapon growth level: ${levelName}`);
  return checkedContribution(level, sourceId);
}

export interface CooldownContribution {
  sourceId: string;
  valuePct: number;
}

/** Keep nominal cooldown out of the damage stat registry, including mixed passive sources. */
export function damageContributions(entries: StatContribution[], cooldown?: CooldownContribution[]): StatContribution[] {
  const result: StatContribution[] = [];
  appendDamageContributions(result, entries, cooldown);
  return result;
}

export function appendDamageContributions(result: StatContribution[], entries: readonly StatContribution[], cooldown?: CooldownContribution[]): void {
  for (const entry of entries) {
    if (entry.stats.cooldownReductionPct === undefined) {
      result.push(entry);
      continue;
    }
    const { cooldownReductionPct, ...stats } = entry.stats;
    if (cooldownReductionPct) cooldown?.push({ sourceId: entry.sourceId, valuePct: cooldownReductionPct });
    if (Object.keys(stats).length) result.push({ ...entry, stats });
  }
}

/** Resolve resonance selections and their exact multipliers. */
export function resolveResonanceEffects(
  document: ResonanceEffectDocument,
  inputValues: Readonly<Record<string, unknown>>,
): StatContribution[] {
  const result: StatContribution[] = [];
  for (const effect of document.effects) {
    if (!isResonanceInputField(effect.settingKey)) {
      throw new RangeError(`${effect.id} 使用了未設定上限的共鳴欄位：${effect.settingKey}`);
    }
    const rawValue = inputValues[effect.settingKey];
    if (rawValue === undefined || rawValue === null || rawValue === "") continue;
    if ((typeof rawValue === "number" && !Number.isFinite(rawValue)) || !Number.isFinite(effect.multiplier)) {
      throw new TypeError(`${effect.settingKey} resonance input and multiplier must be finite.`);
    }
    const points = parseResonancePoints(effect.settingKey, rawValue);
    if (points === null) throw new RangeError(`${effect.settingKey} 共鳴點數必須是範圍內的非負整數。`);
    if (points === 0) continue;
    const factor = points * effect.multiplier;
    const stats = { ...effect.stats };
    for (const key in stats) {
      if (!Object.hasOwn(stats, key)) continue;
      requireNonEmpty(key, "statKey");
      if (!Number.isFinite(stats[key])) throw new TypeError(`${effect.id}.${key} must be finite.`);
      stats[key] = factor * stats[key];
    }
    result.push({ sourceId: effect.id, stats });
  }
  return result;
}

/** Apply all raid set tiers whose minimum piece-count conditions are met. */
export function resolveRaidSetEffects(
  document: RaidSetEffectDocument,
  equippedItemIds: readonly (string | null | undefined)[],
  weaponId: string = defaultWeapon,
): StatContribution[] {
  const result: StatContribution[] = [];
  for (const set of document.sets) {
    requireNonEmpty(set.id, "raidSet.id");
    if (!Number.isInteger(set.implicitPieces) || set.implicitPieces < 0) {
      throw new RangeError(`${set.id}.implicitPieces must be a non-negative integer.`);
    }
    let matchedItems = 0;
    for (const group of set.memberGroups) {
      for (const id of group) {
        if (id !== weaponId && !equippedItemIds.includes(id)) continue;
        matchedItems++;
        break;
      }
    }
    const pieceCount = Math.min(set.pieceCountCap, set.implicitPieces + matchedItems);
    for (const tier of set.tiers) {
      if (!Number.isInteger(tier.requiredPieces) || tier.requiredPieces < 1) {
        throw new RangeError(`${set.id}.requiredPieces must be a positive integer.`);
      }
      if (pieceCount >= tier.requiredPieces) {
        result.push({ sourceId: `${set.id}:${tier.requiredPieces}set`, stats: tier.stats });
      }
    }
  }
  return result;
}

/** Resolve the four-piece Atma conditions without assuming partial-set effects. */
export function resolveAtmaSetEffects(
  document: AtmaEffectDocument,
  equippedAtmaPieceCount: number,
  element: string | null | undefined,
  color: string | null | undefined,
): StatContribution[] {
  if (!Number.isInteger(equippedAtmaPieceCount) || equippedAtmaPieceCount < 0) {
    throw new RangeError("equippedAtmaPieceCount must be a non-negative integer.");
  }
  if (equippedAtmaPieceCount !== document.activeWhenPieceCountEquals) return [];
  if (!element) return [];
  const result: StatContribution[] = [];
  for (const rule of document.rules) {
    const allowed = rule.when.element;
    if (typeof allowed === "string" ? allowed !== element : !allowed.includes(element)) continue;
    const stats = rule.statsByColor
      ? color == null ? undefined : rule.statsByColor[color]
      : rule.stats;
    if (!stats) {
      throw new RangeError(`No ${rule.id} values are configured for color ${color ?? "(empty)"}.`);
    }
    result.push({ sourceId: rule.id, stats });
  }
  return result;
}

/** Validate one mirror independently of the other beast equipment. */
export function mirrorStatKey(document: MasterBeastEffectDocument, attribute: string, value: number) {
  if (!attribute.trim() || attribute === "無關傷害") return;
  const rule = document.mirrorValueRules.byAttribute[attribute] ?? document.mirrorValueRules.default;
  if (!rule || !Number.isFinite(rule.minPct) || !Number.isFinite(rule.maxPct) || !Number.isFinite(rule.stepPct)
    || rule.minPct < 0 || rule.maxPct < rule.minPct || rule.stepPct <= 0) {
    throw new TypeError(`迷鏡變換「${attribute}」的數值規則無效。`);
  }
  const percentagePoints = value * 100;
  const stepIndex = (percentagePoints - rule.minPct) / rule.stepPct;
  if (percentagePoints !== 0 && (!Number.isFinite(percentagePoints)
    || percentagePoints < rule.minPct - 1e-9
    || percentagePoints > rule.maxPct + 1e-9
    || Math.abs(stepIndex - Math.round(stepIndex)) > 1e-8)) {
    throw new RangeError(`迷鏡變換「${attribute}」數值須為 0% 或 ${rule.minPct}%～${rule.maxPct}%，每檔 ${rule.stepPct}%。`);
  }
  if (!Number.isFinite(value)) throw new TypeError(`迷鏡變換「${attribute}」數值必須是有限數字。`);
  const key = document.statKeyByAttributeName[attribute];
  if (key === "cooldownReductionPct") throw new RangeError(invalidCooldownStone);
  return key;
}

export function appendBeastMirror(result: StatContribution[], document: MasterBeastEffectDocument,
  position: number, attribute: MasterBeastManualValue["attribute"], value: MasterBeastManualValue["value"]): void {
  if (!attribute || value == null) return;
  const key = mirrorStatKey(document, attribute, value);
  if (key) result.push({ sourceId: "master-beast:mirror:" + position, stats: { [key]: value * 100 } });
}

function beastOption(document: MasterBeastEffectDocument, category: MasterBeastOption["category"], name: string) {
  for (const option of document.options) {
    if (option.category === category && option.name === name) return option;
  }
  throw new RangeError("Unknown 大師聖獸 " + category + " option: " + name);
}

/** Resolve lookup options and typed values used by 大師聖獸 overall potential. */
export function resolveMasterBeastEffects(
  document: MasterBeastEffectDocument,
  selection: MasterBeastSelection,
): StatContribution[] {
  const result: StatContribution[] = [];
  const setEffect = document.armorSpiritStoneSetEffect;
  if (!Number.isFinite(setEffect.multiplicativeDamagePct)) {
    throw new TypeError("聖獸精靈石套裝增幅必須是有限數值。");
  }
  result.push({ sourceId: setEffect.id, stats: { multiplicativeDamagePct: setEffect.multiplicativeDamagePct } });
  const skill = beastArmorSkillEffect(selection.armorSkill?.effect);
  const skillValue = effectiveBeastArmorSkillValue(selection.armorSkill, selection.ringSkills);
  if (skill?.statKey && skillValue !== undefined) {
    result.push({ sourceId: beastArmorSkillSourceId, stats: { [skill.statKey]: skillValue } });
  }
  if (selection.overallOption?.trim()) {
    const { stats } = beastOption(document, "overall", selection.overallOption);
    for (const statKey in stats) {
      if (!Object.hasOwn(stats, statKey)) continue;
      result.push({ sourceId: `master-beast-potential:${statKey}`, stats: { [statKey]: stats[statKey] } });
    }
  }
  const addOptions = (category: "head" | "ring", names: MasterBeastSelection["headOptions"]) => {
    if (!names) return;
    let option: MasterBeastOption | undefined;
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (!name?.trim()) continue;
      if (!option || option.name !== name) option = beastOption(document, category, name);
      result.push({ sourceId: `master-beast:${category}:${i + 1}`, stats: option.stats });
    }
  };
  addOptions("head", selection.headOptions);
  addOptions("ring", selection.ringOptions);

  const addManual = (entry: MasterBeastManualValue | undefined, sourceId: string) => {
    if (!entry || entry.attribute == null || entry.attribute.trim() === "" || entry.value == null) return;
    if (!Number.isFinite(entry.value)) throw new TypeError(sourceId + " must be finite.");
    const key = document.statKeyByAttributeName[entry.attribute];
    if (!key) return;
    if (key === "cooldownReductionPct") {
      if (sourceId !== "master-beast:head-manual" || entry.fractionToPercentagePoints
        || !document.customAttributeOptions.head.includes(entry.attribute)
        || !headCooldownStoneRolls.includes(entry.value)) {
        throw new RangeError(invalidCooldownStone);
      }
    }
    const value = entry.fractionToPercentagePoints ? entry.value * 100 : entry.value;
    result.push({ sourceId, stats: { [key]: value } });
  };
  addManual(selection.headManual, "master-beast:head-manual");
  addManual(selection.necklaceManual, "master-beast:necklace-manual");
  selection.ringManual?.forEach((entry, index) => addManual(entry, "master-beast:ring-manual:" + (index + 1)));
  selection.mirrorManual?.forEach(({ attribute, value }, index) => {
    appendBeastMirror(result, document, index + 1, attribute, value);
  });
  return result;
}

// 只為規則表中的名稱建立對照。外部傳入不同大小寫的名稱時仍依原規則比對。
function prepareSpiritRules(document: SpiritRecordEffectDocument) {
  const names = new Map<string, number>();
  let size = 0;
  const keyFor = (name: string) => {
    const normalized = name.toLocaleLowerCase();
    const key = names.get(normalized) ?? size++;
    names.set(normalized, key);
    names.set(name, key);
    return key;
  };
  const branches = document.branchBonuses.map(bonus => ({
    bonus, key: keyFor(bonus.name), members: new Set(bonus.eligibleClasses.map(code => code.toLocaleLowerCase())),
  }));
  const traits = document.traits.map(trait => ({ trait, key: keyFor(trait.name) }));
  return { names, size, branches, traits, branchRules: document.branchBonuses, traitRules: document.traits };
}
const spiritRules = new WeakMap<SpiritRecordEffectDocument, ReturnType<typeof prepareSpiritRules>>();

/** Resolve fixed maxed values, class branch bonuses, and counted spirit traits. */
export function resolveSpiritRecordEffects(
  document: SpiritRecordEffectDocument,
  classCode: string,
  attackType: "physical" | "magical",
  selectedRecords: readonly (string | null | undefined)[],
): StatContribution[] {
  requireNonEmpty(classCode, "classCode");
  const contributions: StatContribution[] = [
    { sourceId: "spirit-record:default-maxed", stats: document.defaultMaxedStats },
  ];
  // 支線與特性共用同一份次數表，輸出仍按規則順序排列。
  if (!selectedRecords.length) return contributions;
  let rules = spiritRules.get(document);
  if (!rules || rules.branchRules !== document.branchBonuses || rules.traitRules !== document.traits) {
    rules = prepareSpiritRules(document);
    spiritRules.set(document, rules);
  }
  const counts = new Array<number>(rules.size).fill(0);
  for (let i = 0; i < selectedRecords.length; i++) {
    const name = selectedRecords[i];
    if (!name?.trim()) continue;
    const key = rules.names.get(name) ?? rules.names.get(name.toLocaleLowerCase());
    if (key !== undefined) counts[key]++;
  }
  const normalizedCode = classCode.toLocaleLowerCase();

  for (const { bonus, key, members } of rules.branches) {
    if (!members.has(normalizedCode)) continue;
    const count = counts[key];
    if (!count) continue;
    const threshold = bonus.thresholds.find((candidate) => count >= candidate.minimumCount);
    const value = threshold?.value ?? (bonus.otherwiseValue === "count" ? count : bonus.otherwiseValue);
    contributions.push({ sourceId: "spirit-record:branch:" + bonus.name, stats: { [bonus.statKey]: value } });
  }

  for (const { trait, key } of rules.traits) {
    if (trait.attackType && trait.attackType !== attackType) continue;
    const count = counts[key];
    if (!count) continue;
    const match = trait.countValues.find((candidate) =>
      candidate.count !== undefined ? count === candidate.count : count >= (candidate.minimumCount ?? Infinity),
    );
    const value = match?.value ?? trait.otherwiseValue;
    if (value !== 0) {
      contributions.push({ sourceId: "spirit-record:trait:" + trait.name, stats: { [trait.statKey]: value } });
    }
  }
  return contributions;
}

export function circuitBoardStatKeys(document: CircuitBoardRulesDocument, rule: CircuitBoardRule, attribute: string) {
  return rule.statKeyByAttributeName?.[attribute] ?? document.statKeyByAttributeName[attribute];
}

/** Preserve scalar source IDs on legacy boards, numbered IDs on multi-row boards. */
export function circuitRowContribution(document: CircuitBoardRulesDocument, rule: CircuitBoardRule,
  selection: CircuitBoardInputValue, rowNumber?: number): StatContribution | null {
  const { attribute, percentageValue } = selection;
  if (!attribute?.trim() || percentageValue == null) return null;
  if (!Number.isFinite(percentageValue)) throw new TypeError(rule.slot + " circuit-board percentage must be finite.");
  const keys = circuitBoardStatKeys(document, rule, attribute);
  if (!keys) return null;
  const value = percentageValue * 100;
  const stats: Record<string, number> = {};
  if (typeof keys === 'string') stats[keys] = value;
  else for (const key of keys) stats[key] = value;
  return { sourceId: 'circuit-board:' + rule.slot + (rowNumber === undefined ? '' : ':' + rowNumber), stats };
}

/** Map free-text circuit-board attributes and decimal percentages to Calc row 43:47. */
export function resolveCircuitBoardEffects(
  document: CircuitBoardRulesDocument,
  inputValues: Readonly<Record<string, CircuitBoardInputSelection>>,
): CircuitBoardContribution[] {
  return document.inputs.flatMap((rule) => {
    const input = inputValues[rule.slot];
    const multiple = Array.isArray(input);
    const selections: readonly CircuitBoardInputValue[] = multiple ? input : input ? [input] : [];
    if (selections.length === 0) return [{ slot: rule.slot, wearSet: rule.wearSet, contribution: null }];
    return selections.map((selection, index) => ({
      slot: rule.slot, wearSet: rule.wearSet,
      contribution: circuitRowContribution(document, rule, selection, multiple ? index + 1 : undefined),
    }));
  });
}

// 同一件裝備可能選到多次相同的鑑定。查找只限本部位的選項，每個欄位仍各有來源。
function appraisalOption<T extends { id: string }>(options: readonly T[], id: string) {
  for (let i = 0; i < options.length; i++) {
    if (options[i].id === id) return options[i];
  }
}

/** 配裝直接讀欄位，獨立試算讀已選代碼，兩者共用相同的條數檢查與來源順序。 */
export function appendArmorAppraisals<T>(
  target: StatContribution[], document: ArmorAppraisalDocument, slotId: string,
  inputs: readonly T[], read: (input: T) => string | null | undefined,
) {
  if (inputs.length > 3) throw new RangeError(slotId + " supports at most three appraisal options.");
  let option: ArmorAppraisalOption | undefined;
  for (let i = 0; i < inputs.length; i++) {
    const id = read(inputs[i]);
    if (!id?.trim()) continue;
    if (option?.id !== id) option = appraisalOption(document.options, id);
    if (!option) throw new RangeError("Unknown armor appraisal option: " + id);
    target.push({ sourceId: "armor-appraisal:" + slotId + ":" + (i + 1), stats: option.stats });
  }
}

/** Resolve up to three independent appraisal options on each armor slot. */
export function resolveArmorAppraisals(
  document: ArmorAppraisalDocument,
  input: ArmorAppraisalInput,
): ArmorAppraisalContribution[] {
  return document.slots.map((slot) => {
    const contributions: StatContribution[] = [];
    if (!slot.enabledBy || input.enabledInputs?.[slot.enabledBy]) {
      appendArmorAppraisals(contributions, document, slot.id, input.optionsBySlot[slot.id] ?? [], id => id);
    }
    return { slot: slot.id, wearSet: slot.wearSet, contributions };
  });
}

/** Resolve data-driven option effects such as weapon appraisals or giant stones. */
export function resolveNamedStatOption(
  options: readonly NamedStatOption[],
  selectedName: string | null | undefined,
  sourceId: string,
  key: "id" | "name" = "name",
): StatContribution | null {
  if (selectedName == null || selectedName.trim() === "") return null;
  requireNonEmpty(sourceId, "sourceId");
  const option = options.find((candidate) => candidate[key] === selectedName);
  if (!option) throw new RangeError(`Unknown option: ${selectedName}`);
  if (option.status === "needs-user-confirmation") {
    throw new RangeError(`${selectedName} has no confirmed calculation rule yet.`);
  }
  return checkedContribution(option, sourceId);
}

/** 只讀本件飾品可用的鑑定欄，專屬選項優先於部位通用選項。 */
export function appendAccessoryAppraisals(
  target: StatContribution[], group: AccessoryEffectGroup, equipmentId: string | null | undefined,
  read: (field: string) => string | null | undefined, count = group.inputFields.length,
) {
  const options = equipmentId ? group.optionsByEquipmentId?.[equipmentId] ?? group.options : group.options;
  let option: AccessoryEffectOption | undefined;
  for (let i = 0; i < count; i++) {
    const fieldId = group.inputFields[i];
    const selectedId = read(fieldId);
    if (!selectedId?.trim()) continue;
    if (option?.id !== selectedId) option = appraisalOption(options, selectedId);
    if (!option) throw new RangeError(`${group.label}「${selectedId}」沒有對應的計算資料。`);
    target.push({ sourceId: `accessory-effect:${group.id}:${fieldId}`, stats: option.stats });
  }
}

/** Resolve accessory special-effect options using each group's configured multiplier. */
export function resolveAccessoryEffectOptions(
  document: AccessoryEffectDocument,
  selections: Readonly<Record<string, string | null | undefined>>,
  equipmentIds: Readonly<Record<string, string | null | undefined>> = {},
): StatContribution[] {
  const result: StatContribution[] = [];
  const read = (field: string) => selections[field];
  for (const group of document.groups) {
    appendAccessoryAppraisals(result, group, equipmentIds[group.selectionField], read);
  }
  return result;
}

/** Resolve fixed armor set effects and the circuit-dependent green formula. */
export function resolveColorSetEffects(
  document: ColorSetEffectDocument,
  selectedName: string | null | undefined,
  sourceAttribute: string | null | undefined,
  sourceValue: number | null | undefined,
): StatContribution[] {
  if (selectedName == null || selectedName.trim() === "") return [];
  const option = document.options.find((candidate) => candidate.name === selectedName);
  if (!option) throw new RangeError(`百億/內布隆套效「${selectedName}」沒有對應的計算資料。`);
  const sourceId = `color-set:${selectedName}`;
  if (option.stats) return [{ sourceId, stats: option.stats }];
  if (!option.calculatedStat) throw new RangeError(`百億/內布隆套效「${selectedName}」沒有計算規則。`);
  const formula = option.calculatedStat;
  const rawValue = sourceAttribute === formula.requiredAttribute ? sourceValue ?? 0 : 0;
  if (!Number.isFinite(rawValue)) throw new TypeError(`${formula.inputValueLabel} 必須是有限數值。`);
  const effects = [{ sourceId, stats: { [formula.outputKey]: (formula.baseMultiplier - 1) * 100 } }];
  const circuitPct = rawValue * formula.inputValueToPoints * formula.inputMultiplier;
  if (circuitPct !== 0) {
    effects.push({ sourceId: sourceId + ':gloves-circuit', stats: { [formula.outputKey]: circuitPct } });
  }
  return effects;
}
