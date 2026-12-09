import type { GameData } from './data.ts';
import type { EquipmentCatalogItem } from '../calculation/equipment-catalog.ts';
import { getEquipmentOptionName } from '../calculation/equipment-catalog.ts';

type IdentityData = Pick<GameData, 'catalogs' | 'mapping' | 'otherEffects' | 'pets' | 'rightIceSets' | 'weaponGrades' | 'giantStones' | 'weaponAppraisals' | 'appraisals' | 'accessoryEffects' | 'chips' | 'chipSlots' | 'nephronArmor' | 'growth'>;
type Entry = { id: string; label: string; item?: EquipmentCatalogItem };
const cached = new WeakMap<IdentityData, ReturnType<typeof buildIndex>>();

function requiredSeriesName(series: ReadonlyMap<string, {name: string}>, id: string): string {
  const entry = series.get(id);
  if (!entry) throw new RangeError('裝備引用不存在的系列：' + id);
  return entry.name;
}

function buildIndex(data: IdentityData) {
  type Scope = ReadonlyMap<string, Entry>;
  const loaders = new Map<string, () => Scope>();
  function lazy(build: () => Scope): () => Scope {
    let entries: Scope | undefined;
    return () => entries ??= build();
  }
  const fields = {
    get: (field: string) => loaders.get(field)?.(),
    has: (field: string) => loaders.has(field),
  };
  const rows = (items: readonly Entry[]) => {
    const entries = new Map<string, Entry>();
    for (const entry of items) {
      if (entries.has(entry.id)) throw new RangeError('目錄中有重複的識別碼：' + entry.id);
      entries.set(entry.id, entry);
    }
    return entries;
  };
  const series = new Map(data.rightIceSets.series.map(entry => [entry.id, entry]));
  const scopes = new Map<string, () => Scope>();
  const stones = data.mapping.magicStoneSelections;
  for (const mapping of [...data.mapping.selections, ...stones.inputGroups.map(group => ({
    ...group, slotId: stones.slotId, catalogFile: stones.catalogFile,
  }))]) {
    const key = JSON.stringify([mapping.catalogFile, mapping.slotId, mapping.application]);
    let scope = scopes.get(key);
    if (!scope) {
      scope = lazy(() => rows(data.catalogs[mapping.catalogFile].items.filter(item => item.active && item.slotId === mapping.slotId
        && (!item.targetApplications || mapping.application && item.targetApplications[mapping.application])).map(item => ({
          id: item.id, item, label: item.targetApplications || !item.seriesId
            ? getEquipmentOptionName(item, mapping.application)
            : item.name ?? requiredSeriesName(series, item.seriesId),
        }))));
      scopes.set(key, scope);
    }
    loaders.set(mapping.selectionField, scope);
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
    const options = new Map(group.options.map(option => [option.id, option]));
    for (const override of Object.values(group.optionsByEquipmentId ?? {})) {
      for (const option of override) options.set(option.id, option);
    }
    register(group.inputFields, [...options.values()]);
  }
  return { fields, series };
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
