import { readCorePayloads, takeStartupCatalog, teamDataFile, type CoreCatalogPayloads } from './catalog-files.ts';
import { classSkillVersionOptions, type ClassSkillVersionOption } from '../calculation/class-skill-definitions.ts';
import { GREEN_CONTROL_BUFF_COMPONENTS } from '../calculation/support-magazines.ts';
import type {
  CalculationParameters,
  DamageBase,
  ControlTimeCategory,
  TeamClassProfile,
  ClassRecord,
  EffectKey,
  EffectValues,
  EffectTypeDefinition,
  LoadoutOptionDefinition,
  ControlTimeParameters,
  SkillReferenceCatalog,
} from "../calculation/types.ts";

interface RawCalculationParameters {
  challenge: { defenseBreakCoefficient: number };
  criticalDamage: { defaultPercent: number; characterBasePercent: number };
  bossDamage: { defaultBonusPercent: number };
  loadoutDefaults: {
    movementSpeedShoePercent: number;
    skillDamageGlovePercent: number;
  };
  single: { bossDamageReductionDefault: number };
  actionSpeed: { multiplicativeCap: number };
  controlTime: ControlTimeParameters;
  supportRank: { labels: { superArmor: Record<string, string> } };
}

interface TeamSkillVersion extends ClassSkillVersionOption {
  normal: EffectValues;
  converted: EffectValues;
  effectTypes: readonly EffectTypeDefinition[];
}

export interface CoreCatalog {
  classes: ClassRecord[];
  classesByInput: ReadonlyMap<string, TeamClassProfile>;
  uniqueClassCodes: string[];
  classProfiles: TeamClassProfile[];
  classSkillVersions: ReadonlyMap<string, readonly TeamSkillVersion[]>;
  damageBase: DamageBase;
  effectTypes: EffectTypeDefinition[];
  effectsByKey: ReadonlyMap<EffectKey, EffectTypeDefinition>;
  loadoutOptions: LoadoutOptionDefinition[];
  optionsById: ReadonlyMap<string, LoadoutOptionDefinition>;
  parameters: CalculationParameters & {
    bossDamageReduction: number;
    challengeBreakCoefficient: number;
    actionSpeedCap: number;
    controlTime: ControlTimeParameters;
    superArmorRankLabels: Record<string, string>;
  };
}

export { coreCatalogFiles, readCorePayloads, type CoreCatalogPayloads } from './catalog-files.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function requireArray<T>(value: unknown, label: string): T[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be a JSON array`);
  return value as T[];
}

function requireFinite(value: unknown, label: string, key?: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${key === undefined ? label : label + '.' + key} must be a finite number`);
  }
  return value;
}

function assertUnique(values: string[], label: string): void {
  if (new Set(values).size !== values.length) throw new TypeError(`${label} contains duplicate IDs`);
}

// 驗證時建立索引，隊伍頁和引用破防的頁面共用同一份定義。
function uniqueIndex<T, K extends string>(items: readonly T[], key: (item: T) => K, label: string) {
  const index = new Map<K, T>();
  for (const item of items) index.set(key(item), item);
  if (index.size !== items.length) throw new TypeError(`${label} contains duplicate IDs`);
  return index;
}

// Validate in the stored unit so the browser and maintenance tools agree.
export function effectValueIssue({ key, unit }: EffectTypeDefinition, value: number) {
  if ((key === 'defenseBreak' || key === 'shield' || key === 'defenseIgnoreAdditive') && (value < 0 || value > 1)) return 'ratio';
  if (value < 0 && ['critDamageAdditive', 'bossDamageAdditive', 'multiplicativeCritDamage', 'legacyCompositeBuff'].includes(key)) return 'negative';
  if (unit === 'count' && (!Number.isInteger(value) || value < 0)) return 'count';
}

const classEffectFields = ['classId', 'code', 'effects', 'challengeEffects', 'skillVersions'];

// 網站剛解析的 JSON 由這份目錄獨佔。維護工具或其他呼叫者仍預設保留獨立的效果副本。
export function parseCoreCatalog(payloads: CoreCatalogPayloads, source: 'copy' | 'fresh-json' = 'copy'): CoreCatalog {
  const classes = requireArray<ClassRecord>(payloads.classes, "classes");
  if (!isRecord(payloads.classEffects) || payloads.classEffects.schemaVersion !== 2) {
    throw new TypeError("classEffects requires schemaVersion 2");
  }
  const entries = requireArray<unknown>(payloads.classEffects.classes, "classEffects.classes");
  const effectTypes = requireArray<EffectTypeDefinition>(payloads.effectTypes, "effectTypes");
  const loadoutOptions = requireArray<LoadoutOptionDefinition>(payloads.loadoutOptions, "loadoutOptions");
  if (!isRecord(payloads.calculationParameters)) throw new TypeError("calculationParameters must be an object");
  const raw = payloads.calculationParameters as unknown as RawCalculationParameters;

  // 先按職業清單建立索引，再依效果表的順序填入資料。空效果 {} 也是有效設定，
  // 所以用這次讀取專屬的物件辨別尚未填入的職業。
  const pending: EffectValues = {};
  const profilesById = new Map<string, TeamClassProfile>();
  let codesMatchIds = true;
  let needsAliases = false;
  const uniqueClassCodes: string[] = [];
  for (const item of classes) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim()
      || typeof item.code !== "string" || !item.code.trim()) throw new TypeError("Invalid class identity");
    profilesById.set(item.id, { record: item, single: pending, challenge: pending });
    if (item.code.toLocaleLowerCase() !== item.id) codesMatchIds = false;
    if (!item.enabled || item.name !== item.code) needsAliases = true;
    if (item.uniquenessGroup === 'green-control') uniqueClassCodes.push(item.code);
  }
  if (profilesById.size !== classes.length) throw new TypeError("classes contains duplicate IDs");
  // 若代碼轉小寫就是 ID，前面的 ID 檢查也已確認代碼不重複。
  if (!codesMatchIds) assertUnique(classes.map(item => item.code), 'class codes');
  const effectsByKey = uniqueIndex(effectTypes, item => item.key, 'effectTypes');
  const optionsById = uniqueIndex(loadoutOptions, item => item.id, 'loadoutOptions');

  const effectValue = (definition: EffectTypeDefinition, rawValue: unknown, label: string) => {
    const { key } = definition;
    const value = requireFinite(rawValue, label, key);
    switch (effectValueIssue(definition, value)) {
      case 'ratio': throw new TypeError(`${label}.${key} must be a ratio between 0 and 1`);
      case 'negative': throw new TypeError(`${label}.${key} must be nonnegative`);
      case 'count': throw new TypeError(`${label}.${key} must be a nonnegative count`);
    }
    return value;
  };
  const parseEffects = (value: unknown, label: string, used?: EffectTypeDefinition[]): EffectValues => {
    if (!isRecord(value)) throw new TypeError(`請檢查 ${label} 的效果設定。沒有團隊效果時請填 {}。`);
    const copy: EffectValues | undefined = source === 'fresh-json' ? undefined : {};
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      const definition = effectsByKey.get(key as EffectKey);
      if (!definition) throw new TypeError(`${label} 找不到效果 ${key}，請核對 effect-types.json 的欄位名稱。`);
      const checked = effectValue(definition, value[key], label);
      // 依效果表位置記錄，兩個版本就算填寫順序不同，共用的效果也只會列一次。
      if (used) used[effectTypes.indexOf(definition)] = definition;
      if (copy) copy[definition.key] = checked;
    }
    return copy ?? (value as EffectValues);
  };
  const characterBaseCritPct = requireFinite(raw.criticalDamage?.characterBasePercent, "criticalDamage.characterBasePercent");
  if (characterBaseCritPct <= 0) throw new RangeError("Invalid character base critical damage");
  const damageBase = {
    critDamagePct: requireFinite(raw.criticalDamage?.defaultPercent, "criticalDamage.defaultPercent"),
    bossDamagePct: requireFinite(raw.bossDamage?.defaultBonusPercent, "bossDamage.defaultBonusPercent"),
  };
  if (!(damageBase.critDamagePct > 0) || damageBase.bossDamagePct < 0) throw new RangeError("Invalid default damage attributes");
  const parseSkillEffect = (value: unknown, label: string, used: EffectTypeDefinition[]): EffectValues => {
    if (!isRecord(value) || Object.keys(value).some(key => key !== "effects")) {
      throw new TypeError(`請檢查 ${label}，技能效果要放在 effects 裡。`);
    }
    return parseEffects(value.effects, label + '.effects', used);
  };
  const classSkillVersions = new Map<string, TeamSkillVersion[]>();
  const classProfiles: TeamClassProfile[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.classId !== "string") {
      throw new TypeError("隊伍增益缺少職業代碼。");
    }
    const classId = entry.classId;
    const profile = profilesById.get(classId);
    if (!profile) throw new TypeError(`隊伍增益找不到職業 ${classId}，請核對職業代碼。`);
    const code = profile.record.code;
    if (entry.code !== code) throw new TypeError(`隊伍增益的職業代碼不一致，${classId} 應填 ${code}。`);
    if (profile.single !== pending) throw new TypeError(`隊伍增益的職業 ${code} 重複了，請保留一筆。`);
    for (const key in entry) {
      if (!classEffectFields.includes(key) && Object.hasOwn(entry, key)) {
        throw new TypeError(`隊伍增益的 ${code} 有無法辨識的欄位。`);
      }
    }
    if (Object.hasOwn(entry, "skillVersions")) {
      const versions = entry.skillVersions;
      if (!isRecord(versions)) throw new TypeError(`請檢查 ${code} 的技能版本設定 skillVersions。`);
      const skills: TeamSkillVersion[] = [];
      for (const id in versions) {
        if (!Object.hasOwn(versions, id)) continue;
        const version = versions[id];
        const option = classSkillVersionOptions.find(item => item.classId === code && item.id === id);
        if (!option || !isRecord(version) || Object.keys(version).some(key => key !== "normal" && key !== "converted")) {
          throw new TypeError(`請檢查 ${code} 的技能 ${id} 是否支援原版 normal 和轉換版 converted。`);
        }
        const used: EffectTypeDefinition[] = [];
        const normal = parseSkillEffect(version.normal, `${id}.normal`, used);
        const converted = parseSkillEffect(version.converted, `${id}.converted`, used);
        skills.push({ ...option, normal, converted, effectTypes: used.filter(Boolean) });
      }
      classSkillVersions.set(code, skills);
    }
    const effects = parseEffects(entry.effects, code + '.effects');
    // 挑戰雙隊有專屬設定時整份取代，即使是空物件。否則複製單隊效果，兩邊各自獨立。
    const challengeEffects = Object.hasOwn(entry, 'challengeEffects')
      ? parseEffects(entry.challengeEffects, code + '.challengeEffects') : { ...effects };
    profile.single = effects;
    profile.challenge = challengeEffects;
    classProfiles.push(profile);
  }
  if (classProfiles.length !== classes.length) {
    const missing = classes.filter(item => profilesById.get(item.id)!.single === pending).map(item => item.code);
    throw new TypeError(`隊伍增益缺少 ${missing.join('、')} 的效果資料。`);
  }
  const classesByInput = codesMatchIds && !needsAliases ? profilesById : indexClassAliases(classes, profilesById);

  const magazineTargets = new Set<string>();
  for (const option of loadoutOptions) {
    if (option.presentation !== undefined && option.presentation !== "background") {
      throw new Error(`Invalid presentation for loadout option ${option.id}`);
    }
    if (option.scope !== "per-team" || typeof option.defaultSelected !== "boolean") {
      throw new TypeError(`Invalid selection metadata for ${option.id}`);
    }
    if (option.userInput) {
      const input = option.userInput;
      if (input.kind === 'support-magazine') {
        if (!Object.hasOwn(GREEN_CONTROL_BUFF_COMPONENTS, input.target) || Object.keys(option.effects).length) throw new TypeError(`Invalid support magazine metadata for ${option.id}`);
        if (magazineTargets.has(input.target)) throw new TypeError('support magazine targets contains duplicate IDs');
        magazineTargets.add(input.target);
      } else if (input.kind !== 'percentage' || !["movementSpeedShoePercent", "skillDamageGlovePercent"].includes(input.parameter) || typeof input.helpText !== 'string') {
        throw new TypeError(`Invalid user input metadata for ${option.id}`);
      }
    }
    for (const key of Object.keys(option.effects)) {
      const definition = effectsByKey.get(key as EffectKey);
      if (!definition) throw new TypeError(`Unknown effect key ${key}`);
      const spec = option.effects[definition.key];
      if (spec?.kind === "fixed") effectValue(definition, spec.value, option.id);
      else if (spec?.kind === "scaled-parameter"
        && ["movementSpeedShoePercent", "skillDamageGlovePercent"].includes(spec.parameter)
        && !["critDamageAdditive", "bossDamageAdditive", "multiplicativeCritDamage", "legacyCompositeBuff"].includes(key)) {
        requireFinite(spec.factor, `${option.id}.factor`);
      } else throw new TypeError(`Invalid option effect for ${option.id}`);
    }
  }

  const parameters: CoreCatalog["parameters"] = {
    movementSpeedShoePercent: requireFinite(raw.loadoutDefaults.movementSpeedShoePercent, "movementSpeedShoePercent"),
    skillDamageGlovePercent: requireFinite(raw.loadoutDefaults.skillDamageGlovePercent, "skillDamageGlovePercent"),
    bossDamageReduction: requireFinite(raw.single.bossDamageReductionDefault, "single.bossDamageReductionDefault"),
    challengeBreakCoefficient: requireFinite(raw.challenge.defenseBreakCoefficient, "challenge.defenseBreakCoefficient"),
    actionSpeedCap: requireFinite(raw.actionSpeed.multiplicativeCap, "actionSpeed.multiplicativeCap"),
    superArmorRankLabels: raw.supportRank.labels.superArmor,
    controlTime: {
      ...raw.controlTime,
      capSeconds: requireFinite(raw.controlTime.capSeconds, "controlTime.capSeconds"),
      secondsPerResistancePoint: requireFinite(raw.controlTime.secondsPerResistancePoint, "controlTime.secondsPerResistancePoint"),
      categories: requireArray<ControlTimeCategory>(raw.controlTime.categories, "controlTime.categories").map((category) => ({
        ...category,
        coefficient: requireFinite(category.coefficient, `controlTime.${category.id}.coefficient`),
      })),
    },
  };

  return { classes, classesByInput, uniqueClassCodes, classProfiles, classSkillVersions,
    damageBase, effectTypes, effectsByKey, loadoutOptions, optionsById, parameters };
}

// 名稱或代碼相同時，依職業清單順序保留第一個啟用的職業。
function indexClassAliases(classes: ClassRecord[], profiles: ReadonlyMap<string, TeamClassProfile>) {
  const byInput = new Map<string, TeamClassProfile>();
  for (const item of classes) {
    if (!item.enabled) continue;
    const profile = profiles.get(item.id)!;
    const code = item.code.toLocaleLowerCase();
    if (!byInput.has(code)) byInput.set(code, profile);
    if (item.name && item.name !== item.code) {
      const name = item.name.toLocaleLowerCase();
      if (!byInput.has(name)) byInput.set(name, profile);
    }
  }
  return byInput;
}

export function parseSkillReferenceCatalog(payload: unknown, classes: readonly ClassRecord[]): SkillReferenceCatalog {
  if (!isRecord(payload)) throw new TypeError("skillReference must be an object");
  const skillReference = payload as unknown as SkillReferenceCatalog;
  if (!Array.isArray(skillReference.roles)) throw new TypeError("skillReference.roles must be a JSON array");
  const skillRoles = skillReference.roles;
  assertUnique(skillRoles.map((item) => item.code), "skillReference.roles");
  const classCodes = new Set(classes.map((item) => item.code));
  for (const role of skillRoles) {
    if (!classCodes.has(role.code)) throw new TypeError(`Unknown skill-reference class ${role.code}`);
    if (!Array.isArray(role.skills)) throw new TypeError(`Invalid skill-reference entry ${role.code}`);
  }
  if (skillRoles.length !== classCodes.size) throw new TypeError("skillReference must include every class");
  return skillReference;
}

// Production HTML points to hashed data. Source builds still load the separate files.
function dataUrl(name: string) {
  return typeof document === 'undefined' ? undefined : document.querySelector<HTMLMetaElement>(`meta[name="${name}-url"]`)?.content;
}
async function fetchJson(baseUrl: URL, path: string, fetcher: typeof fetch, versioned?: string): Promise<unknown> {
  const pending = versioned && fetcher === fetch && takeStartupCatalog(versioned);
  const prepared = pending ? await pending : undefined;
  const response = prepared?.response ?? await fetcher(versioned ? new URL(versioned, document.baseURI) : new URL(path, baseUrl),
    { cache: versioned ? "force-cache" : "no-cache" });
  if (!response.ok) throw new Error(`Unable to load ${path}: HTTP ${response.status}`);
  return prepared ? prepared.data : response.json() as Promise<unknown>;
}

/** Load version-controlled JSON from the site's same-origin data directory. */
export async function loadCoreCatalog(baseUrl: URL, fetcher: typeof fetch = fetch): Promise<CoreCatalog> {
  const teamUrl = dataUrl('team-data');
  const payloads = teamUrl
    ? await fetchJson(baseUrl, teamDataFile, fetcher, teamUrl) as CoreCatalogPayloads
    : await readCorePayloads(name => fetchJson(baseUrl, name, fetcher));
  return parseCoreCatalog(payloads, fetcher === fetch ? 'fresh-json' : 'copy');
}

export async function loadSkillReferenceCatalog(baseUrl: URL, classes: readonly ClassRecord[], fetcher: typeof fetch = fetch): Promise<SkillReferenceCatalog> {
  return parseSkillReferenceCatalog(await fetchJson(baseUrl, "skill-reference.json", fetcher, dataUrl('skill-reference')), classes);
}
