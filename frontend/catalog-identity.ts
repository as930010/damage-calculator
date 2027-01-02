import type { GameData } from './data.ts';
import type { EquipmentApplication, EquipmentCatalogItem, SimulatorEquipmentSelectionMapping } from '../calculation/equipment-catalog.ts';
import { getEquipmentOptionName } from '../calculation/equipment-catalog.ts';

type IdentityData = Pick<GameData, 'catalogs' | 'mapping' | 'otherEffects' | 'pets' | 'rightIceSets' | 'weaponGrades' | 'giantStones' | 'weaponAppraisals' | 'appraisals' | 'accessoryEffects' | 'chips' | 'chipSlots' | 'nephronArmor' | 'growth'>;
type Entry = { id: string; label: string; item?: EquipmentCatalogItem };
const cached = new WeakMap<IdentityData, ReturnType<typeof buildIndex>>();

function requiredSeriesName(series: ReadonlyMap<string, {name: string}>, id: string): string {
  const entry = series.get(id);
  if (!entry) throw new RangeError('裝備引用不存在的系列：' + id);
  return entry.name;
}

function isRightIce(mapping: SimulatorEquipmentSelectionMapping) {
  return mapping.catalogFile === 'equipment/right-ice.json';
}

/** Validate the slot layout before loading any catalog or display metadata. */
export function rightIceMappings(data: Pick<GameData, 'mapping'>) {
  return data.mapping.selections.filter(isRightIce);
}

/** Keep catalog order within each group, followed by standalone items and finally the knight set. */
export function rightIceDisplayGroup(seriesId?: string) {
  return seriesId === 'ice-series-01' ? 2 : seriesId ? 0 : 1;
}

// Looking up stats by permanent ID must not require display names from another catalog.
class EquipmentEntry implements Entry {
  readonly item: EquipmentCatalogItem;
  private readonly mapping: SimulatorEquipmentSelectionMapping;
  private readonly series: ReadonlyMap<string, {name: string}>;

  constructor(item: EquipmentCatalogItem, mapping: SimulatorEquipmentSelectionMapping, series: ReadonlyMap<string, {name: string}>) {
    this.item = item;
    this.mapping = mapping;
    this.series = series;
  }
  get id() { return this.item.id; }
  get label() {
    const { item } = this;
    return item.targetApplications || !item.seriesId
      ? getEquipmentOptionName(item, this.mapping.application)
      : item.name ?? requiredSeriesName(this.series, item.seriesId);
  }
}

function lazy<T>(build: () => T): () => T {
  let entries: T | undefined;
  return () => entries ??= build();
}

type ChoiceSource = readonly { id: string; name: string }[]
  | IdentityData['rightIceSets'] | IdentityData['accessoryEffects']['groups'][number];

// 欄位只登記資料來源。同一份選項第一次被讀取時才整理 ID 和顯示名稱。
function choiceIndex(data: IdentityData, series: ReadonlyMap<string, { name: string }>) {
  const sources = new Map<string, ChoiceSource>();
  const resolved = new Map<ChoiceSource, ReadonlyMap<string, Entry>>();
  function register(keys: string | readonly string[], source: ChoiceSource) {
    if (typeof keys === 'string') sources.set(keys, source);
    else for (const key of keys) sources.set(key, source);
  }
  register(data.rightIceSets.selectionFields, data.rightIceSets);
  register('Effect.Title', data.otherEffects.titles);
  for (const effect of data.otherEffects.binaryEffects) register(effect.settingKey, effect.options);
  register('Effect.Consumable', data.otherEffects.consumables);
  register('Effect.Environment', data.otherEffects.environments);
  register('Peak.Option', data.otherEffects.peakOptions);
  register('Pet.Passive', data.pets.options);
  register(data.weaponGrades.settingKey, data.weaponGrades.options);
  register('Weapon.Type', data.growth.weapons);
  for (const color of data.weaponGrades.colorGroups) register(color.settingKeys, color.options);
  register(data.giantStones.settingKeys, data.giantStones.options);
  for (const group of Object.values(data.weaponAppraisals.groups)) register(group.settingKey, group.options);
  for (const slot of data.appraisals.slots) register(slot.inputFields, data.appraisals.options);
  for (const slot of data.chipSlots.slots) register(slot.attributeField, data.chips.chips);
  for (const slot of data.nephronArmor.fields) register(slot.magazineField, data.nephronArmor.magazines);
  for (const group of data.accessoryEffects.groups) register(group.inputFields, group);

  function get(field: string) {
    const source = sources.get(field);
    if (!source) return undefined;
    const cached = resolved.get(source);
    if (cached) return cached;
    const entries = new Map<string, Entry>();
    if ('selectionFields' in source) {
      for (const { seriesId: id } of source.effects) {
        if (!entries.has(id)) entries.set(id, { id, label: requiredSeriesName(series, id) });
      }
    } else if ('inputFields' in source) {
      for (const { id, name } of source.options) entries.set(id, { id, label: name });
      if (source.optionsByEquipmentId) for (const override of Object.values(source.optionsByEquipmentId)) {
        for (const { id, name } of override) entries.set(id, { id, label: name });
      }
    } else {
      for (const entry of source.map(({ id, name }) => ({ id, label: name }))) {
        if (entries.has(entry.id)) throw new RangeError('目錄中有重複的識別碼：' + entry.id);
        entries.set(entry.id, entry);
      }
    }
    resolved.set(source, entries);
    return entries;
  }
  return { get, has: (field: string) => sources.has(field) };
}

function buildIndex(data: IdentityData) {
  const series = new Map<string, IdentityData['rightIceSets']['series'][number]>();
  for (const entry of data.rightIceSets.series) series.set(entry.id, entry);
  // 純計算只需要裝備。顯示選項、驗證及轉檔才需要其他欄位的名稱。
  const choices = lazy(() => choiceIndex(data, series));
  // 每份目錄只分組一次，同一部位的選項按用途共用，武器與防具的魔法石分開。
  type EquipmentOptions = ReturnType<typeof buildEquipment>;
  type Candidates = { candidates: EquipmentCatalogItem[]; targeted: boolean };
  type Slot = Candidates & Partial<Record<'default' | EquipmentApplication, EquipmentOptions>>;
  const catalogs = new Map<string, Map<string, Slot>>();
  function equipmentScope(mapping: SimulatorEquipmentSelectionMapping) {
    const { catalogFile, slotId, application } = mapping;
    let slots = catalogs.get(catalogFile);
    if (!slots) {
      slots = new Map();
      for (const item of data.catalogs[catalogFile].items) {
        if (!item.active) continue;
        const bucket = slots.get(item.slotId);
        if (bucket) {
          bucket.candidates.push(item);
          if (item.targetApplications) bucket.targeted = true;
        } else slots.set(item.slotId, { candidates: [item], targeted: !!item.targetApplications });
      }
      catalogs.set(catalogFile, slots);
    }
    let slot = slots.get(slotId);
    if (!slot) {
      slot = { candidates: [], targeted: false };
      slots.set(slotId, slot);
    }
    return slot[application ?? 'default'] ??= buildEquipment(mapping, slot);
  }
  function buildEquipment(mapping: SimulatorEquipmentSelectionMapping, { candidates, targeted }: Candidates) {
    const { application } = mapping;
    const items = targeted
      ? candidates.filter(item => !item.targetApplications || application && item.targetApplications[application])
      : candidates;
    const entries = new Map<string, Entry>();
    let duplicate: string | undefined;
    for (const item of items) {
      const id = item.id;
      if (entries.has(id)) {
        // A transfer must never silently select one of two items with the same ID.
        duplicate ??= id;
        entries.set(id, { id, label: '' });
        continue;
      }
      entries.set(id, new EquipmentEntry(item, mapping, series));
    }
    return { items: Object.freeze(items), entries, duplicate };
  }
  // 魔法石先按原始順序登記孔位索引，只有用到的孔位才補上共用的目錄與部位。
  const byField = new Map<string, SimulatorEquipmentSelectionMapping | number>();
  const accessoryFields: string[] = [];
  const rightIceSelections: SimulatorEquipmentSelectionMapping[] = [];
  for (const mapping of data.mapping.selections) {
    byField.set(mapping.selectionField, mapping);
    if (isRightIce(mapping)) rightIceSelections.push(mapping);
    else if (mapping.catalogFile.endsWith('accessories.json')) accessoryFields.push(mapping.selectionField);
  }
  let stones: IdentityData['mapping']['magicStoneSelections'] | undefined;
  function indexStones() {
    stones = data.mapping.magicStoneSelections;
    const { inputGroups } = stones;
    for (let i = 0; i < inputGroups.length; i++) byField.set(inputGroups[i].selectionField, i);
  }
  function registeredMapping(field: string) {
    let mapping = byField.get(field);
    if (mapping === undefined && !stones) {
      indexStones();
      mapping = byField.get(field);
    }
    return mapping;
  }
  function mappingFor(field: string) {
    const mapping = registeredMapping(field);
    if (typeof mapping !== 'number') return mapping;
    const { catalogFile, slotId, inputGroups } = stones!;
    const full = { ...inputGroups[mapping], catalogFile, slotId };
    byField.set(field, full);
    return full;
  }
  const mappings = lazy(() => {
    if (!stones) indexStones();
    byField.forEach((mapping, field) => {
      if (typeof mapping === 'number') mappingFor(field);
    });
    return byField as ReadonlyMap<string, SimulatorEquipmentSelectionMapping>;
  });
  const resolved = new Map<string, EquipmentOptions>();
  function optionsFor(field: string) {
    const cached = resolved.get(field);
    if (cached) return cached;
    const mapping = mappingFor(field);
    if (!mapping) return undefined;
    const scope = equipmentScope(mapping);
    resolved.set(field, scope);
    return scope;
  }
  function equipmentEntries(field: string) {
    const scope = optionsFor(field);
    if (scope?.duplicate !== undefined) throw new RangeError('目錄中有重複的識別碼：' + scope.duplicate);
    return scope?.entries;
  }
  const fields = {
    // 先確認欄位來源。一般效果不用查裝備清單，確認孔位存在也不用展開魔法石設定。
    get: (field: string) => registeredMapping(field) === undefined ? choices().get(field) : equipmentEntries(field),
    has: (field: string) => registeredMapping(field) !== undefined || choices().has(field),
  };
  function equipment(mapping: SimulatorEquipmentSelectionMapping) {
    const registered = mappingFor(mapping.selectionField);
    if (!registered || registered.slotId !== mapping.slotId || registered.catalogFile !== mapping.catalogFile
        || registered.application !== mapping.application) return undefined;
    return optionsFor(mapping.selectionField);
  }
  // 空欄位沒有裝備，不需要先替整個部位建立選項。
  const equipmentEntry = (field: string, id: string) => id ? equipmentEntries(field)?.get(id) ?? null : null;
  const itemForField = (field: string, id: string) => equipmentEntry(field, id)?.item;
  // Derived lookups share the lifetime of this catalog revision, including in-place data reloads.
  const rightIce = lazy(() => ({
    fields: rightIceSelections.map(({ selectionField }) => ({ field: selectionField, items: fields.get(selectionField)! })),
    effects: new Map(data.rightIceSets.effects.map(effect => [effect.id, effect])),
  }));
  return { fields, series, mappingFor, equipment, equipmentEntry, itemForField, accessoryFields, rightIceSelections, rightIce,
    get mappings() { return mappings(); } };
}

export function resetCatalogIdentity(data: IdentityData) {
  cached.delete(data);
}

export function catalogIdentity(data: IdentityData) {
  let index = cached.get(data);
  if (!index) { index = buildIndex(data); cached.set(data, index); }
  return index;
}

export function assertCatalogSelections(data: IdentityData, values: Readonly<Record<string, unknown>>) {
  const {fields} = catalogIdentity(data);
  for (const field of Object.keys(values)) {
    const id = values[field];
    if (id === '') continue;
    const scope = fields.get(field);
    if (scope && (typeof id !== 'string' || !scope.has(id))) {
      throw new RangeError('裝備欄位 ' + field + ' 含有無效的識別碼。');
    }
  }
}

export function catalogLabel(data: IdentityData, field: string, value: string): string {
  const scope = catalogIdentity(data).fields.get(field);
  return scope ? scope.get(value)?.label ?? '' : value;
}
