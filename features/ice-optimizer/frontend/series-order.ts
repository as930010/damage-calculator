import type { GameData } from '../../../frontend/data.ts';

const cache = new WeakMap<GameData, ReturnType<typeof buildIceSlots>>();
function buildIceSlots(data: GameData) {
  const slots = new Map<string, Map<string, string>>();
  const keys = new Map<string, string>();
  for (const mapping of data.mapping.selections.filter(m => m.catalogFile === 'equipment/right-ice.json')) {
    const items = new Map<string, string>();
    for (const item of data.catalogs[mapping.catalogFile].items.filter(i => i.active && i.slotId === mapping.slotId)) {
      const key = item.seriesId ?? item.id;
      if (items.has(key)) throw new RangeError('同部位、同系列存在重複候選：' + key);
      items.set(key, item.id);
      keys.set(item.id, key);
    }
    slots.set(mapping.selectionField, items);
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
  let index = cache.get(data);
  if (!index) { index = buildIceSlots(data); cache.set(data, index); }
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
