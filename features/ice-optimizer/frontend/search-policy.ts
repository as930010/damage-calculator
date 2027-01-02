import { catalogIdentity } from '../../../frontend/catalog-identity.ts';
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

// 下拉選單、條件檢查、實際搜尋共用同一版目錄的冷卻資料，只記錄有冷卻的裝備。
const cooldownIndexes = new WeakMap<ReturnType<typeof catalogIdentity>, {
  upper: number; byField: Map<string, Map<string, number>>;
}>();

export function iceCooldownIndex(data: GameData) {
  const catalog = catalogIdentity(data);
  const cached = cooldownIndexes.get(catalog);
  if (cached) return cached;
  const { fields, effects } = catalog.rightIce();
  const byField = new Map<string, Map<string, number>>();
  let itemUpper = 0;
  for (const { field, items } of fields) {
    let maximum = 0;
    let reductions: Map<string, number> | undefined;
    for (const { item } of items.values()) {
      if (!item?.cooldownReductionPct) continue;
      reductions ??= new Map();
      reductions.set(item.seriesId ?? item.id, item.cooldownReductionPct);
      maximum = Math.max(maximum, item.cooldownReductionPct);
    }
    if (reductions) byField.set(field, reductions);
    itemUpper += maximum;
  }
  const bySeries = new Map<string, number>();
  for (const effect of effects.values()) {
    if (effect.active && effect.cooldownReductionPct) {
      bySeries.set(effect.seriesId, Math.max(bySeries.get(effect.seriesId) ?? 0, effect.cooldownReductionPct));
    }
  }
  const upper = itemUpper + [...bySeries.values()].sort((a, b) => b - a)
    .slice(0, data.rightIceSets.maxSelectedSets).reduce((sum, value) => sum + value, 0);
  const index = { upper, byField };
  cooldownIndexes.set(catalog, index);
  return index;
}

export function cooldownUpperBound(data: GameData) {
  return iceCooldownIndex(data).upper;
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
  const valid = new Set<string>();
  for (const effect of data.rightIceSets.effects) if (effect.active) valid.add(effect.seriesId);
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

export function prepareIceDomains(data: GameData, currentChoices: Readonly<Record<string, string>>,
  constraints: IceSearchConstraints) {
  const { slots, keys } = iceSlots(data);
  if (!slots.size) throw new RangeError('冰裝資料缺少右冰選擇欄位。');
  const fixed = new Set(constraints.fixedFields ?? []);
  const required = constraints.requiredItemIds ?? {};
  const restricted = new Set([...fixed, ...Object.keys(required)]);
  if (restricted.size > 11) throw new RangeError('最多固定 11 個右冰部位。');
  const requiredSets = requiredIceSetNames(data, constraints);
  const range = iceSelectedSeries(data, constraints);
  const rangeNames = range ? new Set(range) : null;
  for (const name of requiredSets) rangeNames?.add(name);
  for (const field of restricted) {
    if (!slots.has(field)) throw new RangeError(`搜尋約束無可行解：未知的右冰部位 ${field}。`);
  }
  const domains: IceSearchDomain[] = [];
  for (const [field, items] of slots) {
    const requiredId = required[field];
    if (requiredId !== undefined) {
      const key = keys.get(requiredId);
      if (!key || items.get(key) !== requiredId) throw new RangeError(`搜尋約束無可行解：指定裝備不屬於 ${field} 的有效候選。`);
      if (fixed.has(field) && key !== currentChoices[field]) {
        throw new RangeError(`搜尋約束無可行解：${field} 的固定裝備與指定裝備衝突。`);
      }
      domains.push({ field, names: [key] });
      continue;
    }
    if (fixed.has(field)) {
      const current = String(currentChoices[field] ?? '');
      if (!items.has(current)) {
        throw new RangeError(`搜尋約束無可行解：${field} 的目前裝備無法固定。`);
      }
      domains.push({ field, names: [current] });
      continue;
    }
    const names: string[] = [];
    for (const key of items.keys()) if (!rangeNames || rangeNames.has(key)) names.push(key);
    if (!names.length) throw new RangeError(`搜尋約束無可行解：${field} 沒有可用裝備。`);
    domains.push({ field, names });
  }
  domains.sort((a, b) => a.names.length - b.names.length || a.field.localeCompare(b.field, 'en'));
  return { domains, requiredSets };
}

/** Keeps the policy snapshot serializable and detached from a caller's mutable constraints. */
export function snapshotIceSearchConstraints(constraints: IceSearchConstraints = {}): IceSearchConstraints {
  return { minimumCooldownReductionPct: constraints.minimumCooldownReductionPct === undefined ? 0 : constraints.minimumCooldownReductionPct,
    fixedFields: [...(constraints.fixedFields ?? [])], requiredItemIds: { ...constraints.requiredItemIds },
    requiredSetEffectIds: [...(constraints.requiredSetEffectIds ?? [])],
    allowedSeries: constraints.allowedSeries === undefined ? undefined : [...constraints.allowedSeries] };
}

/** 篩選可用系列時，只有固定沿用的部位需要從原配裝取得系列。 */
export function fixedSeriesChoices(data: GameData, values: Readonly<Record<string, string | number>>, constraints: IceSearchConstraints) {
  const { keys } = iceSlots(data);
  const current: Record<string, string> = {};
  for (const field of constraints.fixedFields ?? []) current[field] = keys.get(String(values[field] ?? '')) ?? '';
  return current;
}

/** Enumerate legal item IDs for each loadout field, including fixed-slot exceptions. */
export function createIceSearchDomains(data: GameData, values: Readonly<Record<string, string | number>>, constraints: IceSearchConstraints = {}) {
  const { slots } = iceSlots(data);
  const current = fixedSeriesChoices(data, values, constraints);
  return prepareIceDomains(data, current, constraints).domains.map(({field, names}) => ({
    field, itemIds: names.map(key => slots.get(field)!.get(key)!),
  }));
}
