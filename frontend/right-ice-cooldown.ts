import { resolveRightIceSetEffects, type RightIceSetEffect } from '../calculation/equipment-effects.ts';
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

/** Nominal percentage points only. Collect source rows only for the expanded UI. */
export function rightIceCooldown(data: GameData, values: Readonly<Record<string, string | number>>,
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
