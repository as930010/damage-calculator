import { headCooldownStoneAttribute, headCooldownStoneRolls } from '../calculation/equipment-effects.ts';
import { legacyCatalogId } from './legacy-catalog.ts';
import { catalogIdentity, resetCatalogIdentity } from './catalog-identity.ts';
import type { EquipmentCatalogItem, SimulatorEquipmentSelectionMapping } from '../calculation/equipment-catalog.ts';
import type { GameData } from './data.ts';
import { createValidationCatalogIndex } from './input-validation.ts';
import { isFieldId } from './field-lookup.ts';
import { createClassCodeResolver } from './class-code.ts';
import { UNRELATED_TRANSFORMATION } from '../calculation/transformation-selections.ts';
import { beastSkillEnabledChoices, beastSkills, beastSkillValueChoices } from '../calculation/beast-armor-skill.ts';

export type CatalogData = Pick<GameData,
  | 'classes' | 'mapping' | 'catalogs' | 'simulatorInputs' | 'masterBeast'
  | 'layout' | 'attack' | 'innerwear' | 'appraisals' | 'chips' | 'chipSlots' | 'circuits'
  | 'transformations' | 'growth' | 'weaponAppraisals' | 'weaponGrades' | 'giantStones' | 'nephronArmor'
  | 'accessoryEffects' | 'colorSetEffects' | 'spiritRecord' | 'otherEffects' | 'pets' | 'rightIceSets'>;
type Choices = readonly (string | number)[];
type Values = Readonly<Record<string, unknown>>;
const emptyChoices: Choices = Object.freeze([]);
const emptyItems: readonly EquipmentCatalogItem[] = Object.freeze([]);

/** Stable compact-v3 code; keep the original hash and byte order. */
export function equipmentTransferCode(itemId: string): number {
  let hash = 2166136261;
  for (const byte of new TextEncoder().encode(itemId)) hash = Math.imul(hash ^ byte, 16777619);
  return hash >>> 0;
}

function frozenChoices(factory: () => Choices): Choices {
  return Object.freeze(factory());
}

function memoizeChoices(factory: () => Choices): () => Choices {
  let choices: Choices | undefined;
  return () => choices ??= frozenChoices(factory);
}

function deferredClassResolver(codes: readonly string[]) {
  let resolve: ReturnType<typeof createClassCodeResolver> | undefined;
  return (value: string) => {
    resolve ??= createClassCodeResolver(codes);
    return resolve(value);
  };
}

function firstBy<T>(items: readonly T[], key: (item: T) => string) {
  const result = new Map<string, T>();
  for (const item of items) {
    const id = key(item);
    if (!result.has(id)) result.set(id, item);
  }
  return result;
}

// 變換檔位與芯片調校都依上層選項決定。沒有選取時，不必建立各自的選項清單。
function dependentChoices<T>(items: readonly T[], key: (item: T) => string, options: (item: T) => Choices) {
  let byKey: Map<string, T> | undefined;
  const choices = new Map<string, Choices>();
  return (id: unknown) => {
    if (typeof id !== 'string' || !id) return emptyChoices;
    const cached = choices.get(id);
    if (cached) return cached;
    const item = (byKey ??= firstBy(items, key)).get(id);
    if (item === undefined) return emptyChoices;
    const result = Object.freeze(options(item));
    choices.set(id, result);
    return result;
  };
}

/** Owned by one immutable data-load revision; candidates are materialized only on demand. */
export function createCatalogIndex(data: CatalogData, revision: unknown = Symbol('catalog-data'),
  identityMode: 'refresh' | 'reuse' = 'refresh') {
  const classById = firstBy(data.classes.classes, entry => entry.id);
  const activeClasses = Object.freeze(data.classes.classes.filter(entry => entry.active));
  const activeCodes = activeClasses.map(entry => entry.id);
  let activeIds: Set<string> | undefined;
  const resolveActiveClassCode = deferredClassResolver(activeCodes);
  const spiritClassCodes = Object.freeze(data.spiritRecord.classSelectors.classes.map(entry => entry.classCode));
  const resolveSpiritClassCode = activeCodes.length === spiritClassCodes.length
    && activeCodes.every((code, i) => code === spiritClassCodes[i])
    ? resolveActiveClassCode : deferredClassResolver(spiritClassCodes);
  const validationCatalog = createValidationCatalogIndex(data.simulatorInputs.inputs, data.simulatorInputs.catalogs);
  const innerwearById = firstBy(data.innerwear.slots, entry => entry.id);
  const gloveCircuit = data.circuits.inputs.find(entry => entry.slot === 'gloves');

  if (identityMode === 'refresh') resetCatalogIdentity(data);
  const identity = catalogIdentity(data);
  const resolvers = new Map<string, (values: Values) => Choices>();
  const register = (field: string, resolve: (values: Values) => Choices) => {
    if (!resolvers.has(field)) resolvers.set(field, resolve);
  };
  const registerAll = (fields: readonly string[], resolve: (values: Values) => Choices) => {
    for (const field of fields) register(field, resolve);
  };
  // 與選項來源一起登記父欄位，配裝檢查時只需複查父欄位有變動的選項。
  const choiceParents = new Map<string, string>();
  const registerDependent = (field: string, parent: string, choicesFor: (selection: unknown) => Choices) => {
    if (resolvers.has(field)) return;
    choiceParents.set(field, parent);
    register(field, values => choicesFor(values[parent]));
  };
  const names = (options: readonly { name: string }[]) => memoizeChoices(() => options.map(entry => entry.name));
  register('Atma.Element', memoizeChoices(() => ['火焰', '流水', '草木']));
  register('Atma.Color', memoizeChoices(() => ['藍色', '綠色', '紫色', '米色']));
  register('MasterBeast.OverallPotential', memoizeChoices(() => data.masterBeast.options.filter(entry => entry.category === 'overall').map(entry => entry.name)));
  for (const entry of data.otherEffects.guildFountain) register(entry.settingKey, names(entry.options));
  if (data.colorSetEffects.settingKey) register(data.colorSetEffects.settingKey, names(data.colorSetEffects.options));
  registerAll(data.spiritRecord.classSelectors.settingKeys, () => spiritClassCodes);
  const armorTypes = memoizeChoices(() => ['百億', '內布隆']);
  for (const slot of data.innerwear.slots) register(slot.typeField, armorTypes);
  const transformNames = names(data.nephronArmor.transformations);
  const tiersByName = dependentChoices(data.nephronArmor.transformations, entry => entry.name,
    entry => entry.tierValuesPct.map(value => value / 100));
  const magazineLevels = memoizeChoices(() => [...data.nephronArmor.levelLabels]);
  const fixedMagazineLevels = new Map<string, Choices>();
  for (const { id, fixedLevel } of data.nephronArmor.magazines) {
    if (fixedLevel !== undefined) fixedMagazineLevels.set(id, Object.freeze([`Lv.${fixedLevel}`]));
  }
  for (const field of data.nephronArmor.fields) {
    for (const transform of field.transformFields) {
      register(transform.attributeField, transformNames);
      registerDependent(transform.valueField, transform.attributeField, tiersByName);
    }
    registerDependent(field.magazineLevelField, field.magazineField, id => fixedMagazineLevels.get(String(id ?? '')) ?? magazineLevels());
  }
  const armorEnhancements = memoizeChoices(() => Object.keys(data.innerwear.enhancementStats).map(level => `Lv.${level}`));
  const forging = memoizeChoices(() => Object.keys(data.innerwear.forgingAttack));
  for (const slot of data.layout.slots) if (slot.innerwearId) {
    const innerwear = innerwearById.get(slot.innerwearId);
    if (innerwear) { register(innerwear.enhancementField, armorEnhancements); register(innerwear.forgingField, forging); }
  }
  register('Weapon.ENHC', memoizeChoices(() => Object.keys(data.attack.weaponEnhancementFactors).map(level => `Lv.${level}`)));
  register(data.growth.settingKey, names(data.growth.levels));
  register(data.growth.abyss.settingKey, names(data.growth.abyss.levels));
  const contextualAppraisals = new Set<string>();
  for (const group of data.accessoryEffects.groups) {
    if (!group.optionsByEquipmentId) continue;
    const ids = (options: typeof group.options) => memoizeChoices(() => options.map(entry => entry.id));
    const shared = ids(group.options);
    const overrides = new Map<string, () => Choices>();
    for (const [id, options] of Object.entries(group.optionsByEquipmentId)) overrides.set(id, ids(options));
    if (overrides.size) for (const field of group.inputFields) contextualAppraisals.add(field);
    const appraisalChoices = (id: unknown) => (overrides.get(String(id ?? '')) ?? shared)();
    for (const field of group.inputFields) registerDependent(field, group.selectionField, appraisalChoices);
  }
  const circuits = memoizeChoices(() => [...Object.keys(data.circuits.statKeyByAttributeName), '無關傷害']);
  for (const input of data.circuits.inputs) register(input.attributeField, circuits);
  const chipTunings = dependentChoices(data.chips.chips, entry => entry.id, entry => entry.tuningLevels.map(level => level.level));
  for (const slot of data.chipSlots.slots) {
    registerDependent(slot.tuningField, slot.attributeField, chipTunings);
  }
  const transformations = memoizeChoices(() => [...data.transformations.options, UNRELATED_TRANSFORMATION]);
  for (const slot of data.transformations.slots) register(slot.choiceField, transformations);
  for (const skill of beastSkills) {
    register(skill.enabled, () => beastSkillEnabledChoices);
    register(skill.effect, memoizeChoices(() => skill.effects.map(effect => effect.id)));
    registerDependent(skill.value, skill.effect, effect => beastSkillValueChoices(skill, effect));
  }
  const attributes = data.masterBeast.customAttributeOptions;
  register('MasterBeast.Head.CustomAttribute', memoizeChoices(() => [...attributes.head]));
  register('MasterBeast.Necklace.CustomAttribute', memoizeChoices(() => [...attributes.necklace]));
  registerAll(['MasterBeast.Ring1.CustomAttribute', 'MasterBeast.Ring2.CustomAttribute'], memoizeChoices(() => [...attributes.ring]));
  const mirror = memoizeChoices(() => [...attributes.mirror]);
  const validationChoices = new Map<string, Choices>();

  const codes = new Map<string, number>();
  const codeForItem = (id: string) => { let code = codes.get(id); if (code === undefined) { code = equipmentTransferCode(id); codes.set(id, code); } return code; };
  const equipmentItems = (mapping: SimulatorEquipmentSelectionMapping) => identity.equipment(mapping)?.items ?? emptyItems;
  function equipmentById(mapping: SimulatorEquipmentSelectionMapping, id: unknown) {
    if (typeof id !== 'string') return null;
    return identity.equipment(mapping)?.entries.get(id)?.item ?? null;
  }
  function matchEquipment(mapping: SimulatorEquipmentSelectionMapping, name: string) {
    let id;
    try { id = legacyCatalogId(mapping.selectionField, name); } catch { return emptyItems; }
    const item = equipmentById(mapping, id);
    return item ? [item] : emptyItems;
  }
  const transferCodes = new Map<readonly EquipmentCatalogItem[], Map<number, EquipmentCatalogItem | null>>();
  function resolveEquipmentCode(mapping: SimulatorEquipmentSelectionMapping, code: unknown) {
    if (typeof code !== 'number' || !Number.isInteger(code) || code < 0 || code > 0xffffffff) return null;
    const items = equipmentItems(mapping);
    let byCode = transferCodes.get(items);
    if (!byCode) {
      byCode = new Map();
      for (const item of items) {
        const itemCode = codeForItem(item.id);
        byCode.set(itemCode, byCode.has(itemCode) ? null : item);
      }
      transferCodes.set(items, byCode);
    }
    return byCode.get(code) ?? null;
  }
  choiceParents.set('MasterBeast.Head.CustomValue', 'MasterBeast.Head.CustomAttribute');
  const idChoices = new Map<ReadonlyMap<string, unknown>, Choices>();
  // 每份目錄只查一次欄位來源。連動選項保留查詢函式，每次都依當前配裝取值。
  type ChoiceSource = Choices | ((values: Values) => Choices);
  const sources = new Map<string, ChoiceSource | null>();
  function resolveFieldChoices(fieldId: string, values: Values): Choices | null {
    let source = sources.get(fieldId);
    if (source === undefined) {
      source = choiceSource(fieldId, values);
      // 頭部石頭會依屬性切換來源。未知欄位也不留在索引中。
      if (fieldId !== 'MasterBeast.Head.CustomValue' && isFieldId(fieldId)) sources.set(fieldId, source);
    }
    return typeof source === 'function' ? source(values) : source;
  }
  function choiceSource(fieldId: string, values: Values): ChoiceSource | null {
    if (contextualAppraisals.has(fieldId)) return resolvers.get(fieldId)!;
    const ids = identity.fields.get(fieldId);
    if (ids) {
      let choices = idChoices.get(ids);
      if (!choices) {
        choices = frozenChoices(() => [...ids.keys()]);
        idChoices.set(ids, choices);
      }
      return choices;
    }
    if (fieldId === 'MasterBeast.Head.CustomValue' && values['MasterBeast.Head.CustomAttribute'] === headCooldownStoneAttribute) {
      return headCooldownStoneRolls;
    }
    const custom = resolvers.get(fieldId);
    if (custom) return custom;
    if (/^MasterBeast\..+\.Mirror\.\d+\.Attribute$/.test(fieldId)) return mirror();
    const catalog = validationCatalog(fieldId);
    if (!catalog) return null;
    let choices = validationChoices.get(catalog.id);
    if (!choices) {
      choices = Object.freeze(catalog.options.map(entry => entry.value));
      validationChoices.set(catalog.id, choices);
    }
    return choices;
  }
  // 匯入、匯出才需要一份獨立的欄位清單。一般畫布直接使用原始設定與規則索引。
  let transferDocument: CatalogData['transformations'] | undefined;
  return Object.freeze({
    circuitAttributes: new Map(data.circuits.inputs.map(input => [input.attributeField, new Set(input.attributeOptions)])),
    contextualAppraisals: contextualAppraisals as ReadonlySet<string>,
    transformationRules: new Map(data.transformations.rules.map(rule => [rule.choice, rule])),
    get transformationDocument() {
      return transferDocument ??= { ...data.transformations, slots: data.transformations.slots.map(slot => ({ ...slot })) };
    },
    data, revision, activeClasses, spiritClassCodes, resolveActiveClassCode, resolveSpiritClassCode,
    classById: (id: string) => classById.get(id), isActiveClass: (id: string) => (activeIds ??= new Set(activeCodes)).has(id),
    innerwearById: (id: string) => innerwearById.get(id), gloveCircuit, validationCatalog,
    hasIdChoices: identity.fields.has, equipmentMapping: identity.mappingFor,
    get equipmentMappings() { return identity.mappings; }, equipmentItems,
    equipmentCode: codeForItem,
    equipmentById, equipmentEntry: identity.equipmentEntry, matchEquipment, resolveEquipmentCode,
    resolveFieldChoices, choiceParents: choiceParents as ReadonlyMap<string, string>,
  });
}
export type CatalogIndex = ReturnType<typeof createCatalogIndex>;

/** One retained revision; mutable callers must advance the token after any data change. */
export function createCatalogIndexScope() {
  let last: CatalogIndex | undefined;
  return { get(data: CatalogData, revision: unknown) {
    if (!last || last.data !== data || last.revision !== revision) last = createCatalogIndex(data, revision);
    return last;
  } };
}
