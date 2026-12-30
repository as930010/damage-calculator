import type { GameData } from './data.ts';
import type { EquipmentCatalogItem, SimulatorEquipmentSelectionMapping } from '../calculation/equipment-catalog.ts';
import { getEquipmentOptionName } from '../calculation/equipment-catalog.ts';

type IdentityData = Pick<GameData, 'catalogs' | 'mapping' | 'otherEffects' | 'pets' | 'rightIceSets' | 'weaponGrades' | 'giantStones' | 'weaponAppraisals' | 'appraisals' | 'accessoryEffects' | 'chips' | 'chipSlots' | 'nephronArmor' | 'growth'>;
type Entry = { id: string; label: string; item?: EquipmentCatalogItem };
const cached = new WeakMap<IdentityData, ReturnType<typeof buildIndex>>();

function requiredSeriesName(series: ReadonlyMap<string, {name: string}>, id: string): string {
  const entry = series.get(id);
  if (!entry) throw new RangeError('裝備引用不存在的系列：' + id);
  return entry.name;
}

/** Validate the slot layout before loading any catalog or display metadata. */
export function rightIceMappings(data: Pick<GameData, 'mapping'>) {
  return data.mapping.selections.filter(row => row.catalogFile === 'equipment/right-ice.json');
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

function buildIndex(data: IdentityData) {
  type Scope = ReadonlyMap<string, Entry>;
  const loaders = new Map<string, () => Scope>();
  function lazy<T>(build: () => T): () => T {
    let entries: T | undefined;
    return () => entries ??= build();
  }
  const rows = (items: readonly Entry[]) => {
    const entries = new Map<string, Entry>();
    for (const entry of items) {
      if (entries.has(entry.id)) throw new RangeError('目錄中有重複的識別碼：' + entry.id);
      entries.set(entry.id, entry);
    }
    return entries;
  };
  const series = new Map(data.rightIceSets.series.map(entry => [entry.id, entry]));
  // All fields using the same file, slot and application share one ordered selection.
  const catalogs = new Map<string, Map<string, EquipmentCatalogItem[]>>();
  function buildEquipment(mapping: SimulatorEquipmentSelectionMapping) {
    const { catalogFile, slotId, application } = mapping;
    let slots = catalogs.get(catalogFile);
    if (!slots) {
      slots = new Map();
      for (const item of data.catalogs[catalogFile].items) {
        if (!item.active) continue;
        const bucket = slots.get(item.slotId);
        if (bucket) bucket.push(item);
        else slots.set(item.slotId, [item]);
      }
      catalogs.set(catalogFile, slots);
    }
    const candidates = slots.get(slotId) ?? [];
    const items = candidates.some(item => item.targetApplications)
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
  type EquipmentScope = () => ReturnType<typeof buildEquipment>;
  const scopes = new Map<string, EquipmentScope>();
  const mappings = new Map<string, SimulatorEquipmentSelectionMapping>();
  const byField = new Map<string, EquipmentScope>();
  function equipmentScope(mapping: SimulatorEquipmentSelectionMapping) {
    const key = JSON.stringify([mapping.catalogFile, mapping.slotId, mapping.application]);
    let scope = scopes.get(key);
    if (!scope) {
      scope = lazy(() => buildEquipment(mapping));
      scopes.set(key, scope);
    }
    return scope;
  }
  for (const mapping of data.mapping.selections) {
    mappings.set(mapping.selectionField, mapping);
    byField.set(mapping.selectionField, equipmentScope(mapping));
  }
  const { catalogFile, slotId, inputGroups } = data.mapping.magicStoneSelections;
  const stoneScopes = new Map<string, EquipmentScope>();
  for (const group of inputGroups) {
    const mapping = { ...group, catalogFile, slotId };
    const scope = stoneScopes.get(group.application) ?? equipmentScope(mapping);
    stoneScopes.set(group.application, scope);
    mappings.set(group.selectionField, mapping);
    byField.set(group.selectionField, scope);
  }
  function equipmentEntries(field: string) {
    const scope = byField.get(field)?.();
    if (scope?.duplicate !== undefined) throw new RangeError('目錄中有重複的識別碼：' + scope.duplicate);
    return scope?.entries;
  }
  const fields = {
    get: (field: string) => loaders.get(field)?.() ?? equipmentEntries(field),
    has: (field: string) => loaders.has(field) || byField.has(field),
  };
  function equipment(mapping: SimulatorEquipmentSelectionMapping) {
    const registered = mappings.get(mapping.selectionField);
    if (!registered || registered.slotId !== mapping.slotId || registered.catalogFile !== mapping.catalogFile
        || registered.application !== mapping.application) return undefined;
    return byField.get(mapping.selectionField)!();
  }
  const seriesOptions = lazy(() => rows([...new Set(data.rightIceSets.effects.map(effect => effect.seriesId))].map(id => ({id, label: requiredSeriesName(series, id)}))));
  for (const field of data.rightIceSets.selectionFields) loaders.set(field, seriesOptions);
  function register(keys: readonly string[], options: readonly {id: string; name: string}[]) {
    const entries = lazy(() => rows(options.map(option => ({id: option.id, label: option.name}))));
    for (const key of keys) loaders.set(key, entries);
  }
  register(['Effect.Title'], data.otherEffects.titles);
  for (const effect of data.otherEffects.binaryEffects) register([effect.settingKey], effect.options);
  register(['Effect.Consumable'], data.otherEffects.consumables);
  register(['Effect.Environment'], data.otherEffects.environments);
  register(['Peak.Option'], data.otherEffects.peakOptions);
  register(['Pet.Passive'], data.pets.options);
  register([data.weaponGrades.settingKey], data.weaponGrades.options);
  register(['Weapon.Type'], data.growth.weapons);
  for (const color of data.weaponGrades.colorGroups) register(color.settingKeys, color.options);
  register(data.giantStones.settingKeys, data.giantStones.options);
  for (const group of Object.values(data.weaponAppraisals.groups)) register([group.settingKey], group.options);
  register(data.appraisals.slots.flatMap(slot => slot.inputFields), data.appraisals.options);
  register(data.chipSlots.slots.map(slot => slot.attributeField), data.chips.chips);
  register(data.nephronArmor.fields.map(slot => slot.magazineField), data.nephronArmor.magazines);
  for (const group of data.accessoryEffects.groups) {
    const entries = lazy(() => {
      const options = new Map<string, Entry>();
      for (const option of group.options) options.set(option.id, {id: option.id, label: option.name});
      for (const override of Object.values(group.optionsByEquipmentId ?? {})) {
        for (const option of override) options.set(option.id, {id: option.id, label: option.name});
      }
      return options;
    });
    for (const field of group.inputFields) loaders.set(field, entries);
  }
  const itemForField = (field: string, id: string) => equipmentEntries(field)?.get(id)?.item;
  const accessoryFields = data.mapping.selections.filter(row => row.catalogFile.endsWith('accessories.json'))
    .map(row => row.selectionField);
  const rightIceSelections = rightIceMappings(data);
  // Derived lookups share the lifetime of this catalog revision, including in-place data reloads.
  const rightIce = lazy(() => ({
    fields: rightIceSelections.map(({ selectionField }) => ({ field: selectionField, items: fields.get(selectionField)! })),
    effects: new Map(data.rightIceSets.effects.map(effect => [effect.id, effect])),
  }));
  return { fields, series, equipment, itemForField, accessoryFields, rightIceSelections, rightIce,
    mappings: mappings as ReadonlyMap<string, SimulatorEquipmentSelectionMapping> };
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
  for (const [field, id] of Object.entries(values)) {
    const scope = fields.get(field);
    if (scope && id !== '' && (typeof id !== 'string' || !scope.has(id))) {
      throw new RangeError('裝備欄位 ' + field + ' 含有無效的識別碼。');
    }
  }
}

export function catalogLabel(data: IdentityData, field: string, value: string): string {
  const scope = catalogIdentity(data).fields.get(field);
  return scope ? scope.get(value)?.label ?? '' : value;
}
