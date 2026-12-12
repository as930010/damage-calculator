import { cooldownIndex } from '../../../frontend/right-ice-cooldown.ts';
import { iceSlots } from './series-order.ts';
import type { GameData } from '../../../frontend/data.ts';

export interface IceSearchConstraints {
  /** Keep these semantic selection fields at their current equipped values. */
  fixedFields?: readonly string[];
  /** Catalog item IDs, keyed by semantic selection field. Overrides exclusion for this field only. */
  requiredItemIds?: Readonly<Record<string, string>>;
  /** IDs of active effects identifying required set series. */
  requiredSetEffectIds?: readonly string[];
  allowedSeries?: readonly string[];
  minimumCooldownReductionPct?: number;
}

export const cooldownStep = 5;
export const cooldownUnavailable = '目前搜尋條件下無法達到指定冷卻減少。';

export function cooldownUpperBound(data: GameData) {
  const { fields, effects } = cooldownIndex(data);
  const items = fields.reduce((sum, { items }) =>
    sum + Math.max(0, ...Array.from(items.values(), entry => entry.item?.cooldownReductionPct ?? 0)), 0);
  const bySeries = new Map<string, number>();
  for (const effect of effects.values()) {
    if (effect.active && effect.cooldownReductionPct) {
      bySeries.set(effect.seriesId, Math.max(bySeries.get(effect.seriesId) ?? 0, effect.cooldownReductionPct));
    }
  }
  return items + [...bySeries.values()].sort((a, b) => b - a)
    .slice(0, data.rightIceSets.maxSelectedSets).reduce((sum, value) => sum + value, 0);
}

export function minimumCooldown(data: GameData, constraints: IceSearchConstraints) {
  const value = constraints.minimumCooldownReductionPct;
  if (value === undefined || value === 0) return 0;
  if (!Number.isFinite(value) || value < 0 || value % cooldownStep !== 0 || value > cooldownUpperBound(data)) {
    throw new RangeError('冷卻減少需求無效，請重新選擇。');
  }
  return value;
}

export function iceSeriesOrder(data: GameData): string[] {
  const ids = data.rightIceSets.series.map(entry => entry.id);
  const ordered = new Set(ids);
  if (data.catalogs['equipment/right-ice.json'].items.some(item => item.active && item.seriesId && !ordered.has(item.seriesId)))
    throw new RangeError('右冰系列尚未設定試算順序。');
  return ids;
}

export function iceSelectedSeries(data: GameData, constraints: IceSearchConstraints = {}): string[] | null {
  if (constraints.allowedSeries === undefined) return null;
  const valid = new Set(data.rightIceSets.effects.filter(effect => effect.active).map(effect => effect.seriesId));
  if (constraints.allowedSeries.some(name => !valid.has(name))) throw new RangeError('選取的套裝系列已不存在或無法使用。');
  return [...constraints.allowedSeries];
}

export function requiredIceSetNames(data: GameData, constraints: IceSearchConstraints = {}): string[] {
  const ids = constraints.requiredSetEffectIds ?? [];
  if (ids.length > 3) throw new RangeError('最多指定三組必選套效。');
  const names = ids.map(id => {
    const effect = data.rightIceSets.effects.find(entry => entry.id === id && entry.active);
    if (!effect) throw new RangeError('指定的必選套效已不存在或無法使用。');
    return effect.seriesId;
  });
  if (new Set(names).size !== names.length) throw new RangeError('必選套效不可重複。');
  return names;
}

export interface IceSearchDomain {
  field: string;
  names: string[];
}

export function createIceSeriesDomains(data: GameData, currentChoices: Readonly<Record<string, string>>,
  constraints: IceSearchConstraints = {}): IceSearchDomain[] {
  const selections = data.mapping.selections.filter(entry => entry.catalogFile === 'equipment/right-ice.json');
  if (!selections.length) throw new RangeError('冰裝資料缺少右冰選擇欄位。');
  const fields = new Set(selections.map(entry => entry.selectionField));
  const fixed = new Set(constraints.fixedFields ?? []);
  const required = constraints.requiredItemIds ?? {};
  if (new Set([...fixed, ...Object.keys(required)]).size > 11) throw new RangeError('最多固定 11 個右冰部位。');
  const requiredSets = new Set(requiredIceSetNames(data, constraints));
  const range = iceSelectedSeries(data, constraints);
  const rangeNames = range ? new Set(range) : null;
  for (const field of [...fixed, ...Object.keys(required)]) {
    if (!fields.has(field)) throw new RangeError(`搜尋約束無可行解：未知的右冰部位 ${field}。`);
  }
  return selections.map(selection => {
    const catalog = data.catalogs[selection.catalogFile];
    if (!catalog) throw new RangeError('找不到冰裝候選資料：' + selection.catalogFile);
    const items = catalog.items.filter(item => item.active && item.slotId === selection.slotId);
    const current = String(currentChoices[selection.selectionField] ?? '');
    const keyFor = (item: typeof items[number]) => item.seriesId ?? item.id;
    const requiredId = required[selection.selectionField];
    if (requiredId !== undefined) {
      const item = items.find(item => item.id === requiredId);
      if (!item) throw new RangeError(`搜尋約束無可行解：指定裝備不屬於 ${selection.selectionField} 的有效候選。`);
      if (fixed.has(selection.selectionField) && keyFor(item) !== current) {
        throw new RangeError(`搜尋約束無可行解：${selection.selectionField} 的固定裝備與指定裝備衝突。`);
      }
      return { field: selection.selectionField, names: [keyFor(item)] };
    }
    if (fixed.has(selection.selectionField)) {
      if (!items.some(item => keyFor(item) === current)) {
        throw new RangeError(`搜尋約束無可行解：${selection.selectionField} 的目前裝備無法固定。`);
      }
      return { field: selection.selectionField, names: [current] };
    }
    const names = [...new Set(items.filter(item => requiredSets.has(keyFor(item))
      || (!rangeNames || rangeNames.has(keyFor(item)))).map(keyFor))];
    if (!names.length) throw new RangeError(`搜尋約束無可行解：${selection.selectionField} 沒有可用裝備。`);
    return { field: selection.selectionField, names };
  }).sort((a, b) => a.names.length - b.names.length || a.field.localeCompare(b.field, 'en'));
}

/** Keeps the policy snapshot serializable and detached from a caller's mutable constraints. */
export function snapshotIceSearchConstraints(constraints: IceSearchConstraints = {}): IceSearchConstraints {
  return { minimumCooldownReductionPct: constraints.minimumCooldownReductionPct === undefined ? 0 : constraints.minimumCooldownReductionPct,
    fixedFields: [...(constraints.fixedFields ?? [])], requiredItemIds: { ...constraints.requiredItemIds },
    requiredSetEffectIds: [...(constraints.requiredSetEffectIds ?? [])],
    allowedSeries: constraints.allowedSeries === undefined ? undefined : [...constraints.allowedSeries] };
}

/** Enumerate legal item IDs for each loadout field, including fixed-slot exceptions. */
export function createIceSearchDomains(data: GameData, values: Readonly<Record<string, string | number>>, constraints: IceSearchConstraints = {}) {
  const {slots, keys} = iceSlots(data);
  const current = Object.fromEntries([...slots.keys()].map(field => [field, keys.get(String(values[field] ?? '')) ?? '']));
  return createIceSeriesDomains(data, current, constraints).map(({field, names}) => ({
    field, itemIds: names.map(key => slots.get(field)!.get(key)!),
  }));
}
