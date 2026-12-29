import type { GameData } from '../../../frontend/data.ts';
import { catalogIdentity } from '../../../frontend/catalog-identity.ts';

type Catalog = ReturnType<typeof catalogIdentity>;
const cache = new WeakMap<Catalog, ReturnType<typeof buildIceSlots>>();
function buildIceSlots(data: GameData, catalog: Catalog) {
  const slots = new Map<string, Map<string, string>>();
  const keys = new Map<string, string>();
  for (const { field, items: entries } of catalog.rightIce().fields) {
    const items = new Map<string, string>();
    for (const { item } of entries.values()) {
      if (!item) continue;
      const key = item.seriesId ?? item.id;
      if (items.has(key)) throw new RangeError('同部位、同系列存在重複候選：' + key);
      items.set(key, item.id);
      keys.set(item.id, key);
    }
    slots.set(field, items);
  }
  // The two historical sort orders are part of the bounded search policy.
  // Choices with identical damage must not start different searches after a translation change.
  const order = (ids: readonly string[] | undefined) => new Map((ids ?? []).map((id, pos) => [id, String(pos + 1).padStart(6, '0')]));
  const outfit = order(data.rightIceSets.tieOrder?.outfit);
  const selection = order(data.rightIceSets.tieOrder?.selection);
  const tieKey = (id: string) => outfit.get(keys.get(id) ?? id) ?? id;
  const compareSeries = (a: string, b: string) => (selection.get(a) ?? a).localeCompare(selection.get(b) ?? b, 'zh-Hant');
  return { slots, keys, tieKey, compareSeries };
}

export function iceSlots(data: GameData) {
  const catalog = catalogIdentity(data);
  let index = cache.get(catalog);
  if (!index) { index = buildIceSlots(data, catalog); cache.set(catalog, index); }
  return index;
}

export function outfitItems(data: GameData, choices: Readonly<Record<string, string>>) {
  const { slots } = iceSlots(data);
  return Object.fromEntries(Object.entries(choices).map(([field, key]) => {
    if (!key) return [field, ''];
    const id = slots.get(field)?.get(key);
    if (!id) throw new RangeError('冰裝候選不屬於此部位：' + field);
    return [field, id];
  }));
}
