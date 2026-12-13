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

function buildIndex(data: GameData) {
  const identity = catalogIdentity(data);
  const fields = data.mapping.selections.filter(entry => entry.catalogFile === 'equipment/right-ice.json')
    .map(({ selectionField }) => ({ field: selectionField, items: identity.fields.get(selectionField)! }));
  const effects = new Map(data.rightIceSets.effects.map(effect => [effect.id, effect]));
  return { fields, effects };
}

const indexes = new WeakMap<GameData, ReturnType<typeof buildIndex>>();
export function cooldownIndex(data: GameData) {
  let index = indexes.get(data);
  if (!index) {
    index = buildIndex(data);
    indexes.set(data, index);
  }
  return index;
}

/** Nominal percentage points only. Collect source rows only for the expanded UI. */
export function rightIceCooldown(data: GameData, values: Readonly<Record<string, string | number>>,
  selected: readonly string[] = data.rightIceSets.selectionFields.map(field => String(values[field] ?? '')),
  sources?: CooldownSource[]): number {
  const { fields, effects } = cooldownIndex(data);
  let total = 0;
  const equipped = [];
  for (const { field, items } of fields) {
    const item = items.get(String(values[field] ?? ''))?.item;
    if (!item) continue;
    equipped.push(item.seriesId);
    if (item.cooldownReductionPct) {
      total += item.cooldownReductionPct;
      sources?.push({ sourceId: item.id, field, valuePct: item.cooldownReductionPct });
    }
  }
  for (const { sourceId } of resolveRightIceSetEffects(data.rightIceSets, equipped, selected)) {
    const effect = effects.get(sourceId)!;
    if (effect.cooldownReductionPct) {
      total += effect.cooldownReductionPct;
      sources?.push({ sourceId, effect, valuePct: effect.cooldownReductionPct });
    }
  }
  return total;
}
