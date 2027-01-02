import { resolveRightIceSetCounts, resolveRightIceSetEffects, type RightIceSetEffect } from '../calculation/equipment-effects.ts';
import { catalogIdentity } from './catalog-identity.ts';
import type { GameData } from './data.ts';

export function cooldownDescription(value?: number, label = '所有技能冷卻') {
  return value ? `${label} -${value}%` : '';
}

export type CooldownSource = { sourceId: string; valuePct: number } & (
  | { field: string; effect?: never }
  | { effect: RightIceSetEffect; field?: never }
);

/** The search can supply effects already resolved for these exact item IDs. */
type SetSelection = readonly string[] | { resolved: ReturnType<typeof resolveRightIceSetEffects> };

type Values = Readonly<Record<string, string | number>>;

/** 選單可先讀件數，即使套效選擇有誤也能讓使用者修正。驗證與冷卻各在首次使用時執行。 */
class RightIceSelection {
  readonly selected: string[];
  readonly gear: { items: Values; counts: ReadonlyMap<string, number>; hasItems: boolean };
  private readonly data: GameData;
  private active?: ReturnType<typeof resolveRightIceSetEffects>;
  private reduction?: { total: number; sources: CooldownSource[] };

  constructor(data: GameData, gear: RightIceSelection['gear'], values: Values) {
    this.data = data;
    this.gear = gear;
    this.selected = data.rightIceSets.selectionFields.map(field => String(values[field] ?? ''));
  }

  sameGear(slots: ReturnType<typeof catalogIdentity>['rightIceSelections'], values: Values) {
    for (const { selectionField } of slots) {
      if (this.gear.items[selectionField] !== values[selectionField]) return false;
    }
    return true;
  }

  sameSets(values: Values) {
    const fields = this.data.rightIceSets.selectionFields;
    for (let i = 0; i < fields.length; i++) {
      if (this.selected[i] !== String(values[fields[i]] ?? '')) return false;
    }
    return true;
  }

  get resolved() {
    if (!this.active) {
      const selected: string[] = [], counts: number[] = [];
      for (const id of this.selected) {
        if (!id.trim()) continue;
        selected.push(id);
        counts.push(this.gear.counts.get(id) ?? 0);
      }
      this.active = resolveRightIceSetCounts(this.data.rightIceSets, selected, counts);
    }
    return this.active;
  }

  get cooldown() {
    if (!this.reduction) {
      const resolved = this.resolved;
      const sources: CooldownSource[] = [];
      const total = this.gear.hasItems ? rightIceCooldown(this.data, this.gear.items, { resolved }, sources) : 0;
      this.reduction = { total, sources };
    }
    return this.reduction;
  }
}

/** 首頁只保留目前一組右冰。只改套效時沿用穿戴資料，重載型錄時兩者都更新。 */
export function createRightIceReader(data: GameData) {
  let identity = catalogIdentity(data);
  let current: RightIceSelection | undefined;
  return (values: Values) => {
    const catalog = catalogIdentity(data);
    const slots = catalog.rightIceSelections;
    const previous = current;
    if (previous && catalog === identity && previous.sameGear(slots, values)) {
      if (previous.sameSets(values)) return previous;
      current = new RightIceSelection(data, previous.gear, values);
    } else {
      const items: Record<string, string | number> = {};
      const counts = new Map<string, number>();
      let hasItems = false;
      for (const { selectionField } of slots) {
        const item = items[selectionField] = values[selectionField];
        if (!item) continue;
        hasItems = true;
        const series = catalog.itemForField(selectionField, String(item))?.seriesId;
        if (series) counts.set(series, (counts.get(series) ?? 0) + 1);
      }
      current = new RightIceSelection(data, { items, counts, hasItems }, values);
      identity = catalog;
    }
    return current;
  };
}

export type RightIceReader = ReturnType<typeof createRightIceReader>;

/** Nominal percentage points only. Collect source rows only for the expanded UI. */
export function rightIceCooldown(data: GameData, values: Values,
  selected: SetSelection = data.rightIceSets.selectionFields.map(field => String(values[field] ?? '')),
  sources?: CooldownSource[]): number {
  const identity = catalogIdentity(data);
  if (!('resolved' in selected) && !identity.rightIceSelections.some(({ selectionField }) => values[selectionField])) {
    // 空裝備仍要檢查手動選擇的套效，不必為每個空部位建立物品清單。
    resolveRightIceSetEffects(data.rightIceSets, [], selected);
    return 0;
  }
  const { fields, effects } = identity.rightIce();
  let total = 0;
  const equipped: (string | undefined)[] | undefined = 'resolved' in selected ? undefined : [];
  for (const { field, items } of fields) {
    const item = items.get(String(values[field] ?? ''))?.item;
    if (!item) continue;
    equipped?.push(item.seriesId);
    if (item.cooldownReductionPct) {
      total += item.cooldownReductionPct;
      sources?.push({ sourceId: item.id, field, valuePct: item.cooldownReductionPct });
    }
  }
  const active = 'resolved' in selected ? selected.resolved : resolveRightIceSetEffects(data.rightIceSets, equipped!, selected);
  for (const { sourceId } of active) {
    const effect = effects.get(sourceId)!;
    if (effect.cooldownReductionPct) {
      total += effect.cooldownReductionPct;
      sources?.push({ sourceId, effect, valuePct: effect.cooldownReductionPct });
    }
  }
  return total;
}
