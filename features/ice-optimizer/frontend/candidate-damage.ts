import { resolveEquipmentItemContribution } from '../../../calculation/equipment-catalog.ts';
import { calculateLoadout, type LoadoutCalculationInput } from '../../../calculation/loadout-engine.ts';
import type { StatContribution } from '../../../calculation/types.ts';
import type { GameData } from '../../../frontend/data.ts';
import { activePhaseSource } from '../../../frontend/projection.ts';
import { catalogIdentity } from '../../../frontend/catalog-identity.ts';

/**
 * One search fixes everything except right-ice slots and their active sets. Take
 * positions from a fully resolved candidate so even floating-point addition order
 * stays identical. Unusual mappings keep the full per-candidate projection.
 */
export function prepareIceDamage(data: GameData, input: LoadoutCalculationInput, effects: readonly StatContribution[]) {
  const { rightIceSelections: slots, itemForField } = catalogIdentity(data);
  const changing = new Set([...slots.map(row => row.selectionField), ...data.rightIceSets.selectionFields]);
  const { fixedEffects, optionalEffects, conditionalEffects } = data.parameters;
  if (slots.some(row => row.enabledBy || (row.configuration && row.configuration !== 'shared'))
    || [...fixedEffects, ...optionalEffects].some(row => row.requiredSelection && changing.has(row.requiredSelection.settingKey))
    || conditionalEffects.some(row => changing.has(row.settingKey))
    || data.accessoryEffects.groups.some(group => changing.has(group.selectionField))) return null;

  const shared = [...input.sources.shared];
  const positions = new Map(shared.map((source, index) => [source.sourceId, index]));
  if (positions.size !== shared.length) return null;
  const fields = slots.map(slot => {
    const sourceId = 'simulator:' + slot.selectionField;
    return { slot, sourceId, index: positions.get(sourceId), cache: new Map<string, StatContribution>() };
  });
  const setIndices = effects.map(effect => positions.get(effect.sourceId));
  if (fields.some(field => field.index === undefined) || setIndices.some(index => index === undefined)) return null;
  const trial = { ...input, sources: { ...input.sources, shared } };

  return (items: Record<string, string>, activeSets: readonly StatContribution[]) => {
    if (activeSets.length !== setIndices.length) throw new Error('套效數量與搜尋條件不符。');
    for (const { slot, sourceId, index, cache } of fields) {
      const id = items[slot.selectionField];
      let source = cache.get(id);
      if (!source) {
        source = activePhaseSource(resolveEquipmentItemContribution(
          data.catalogs[slot.catalogFile], id, slot.slotId, sourceId, slot.application, itemForField(slot.selectionField, id),
        ), input.bossHealthCondition);
        cache.set(id, source);
      }
      shared[index!] = source;
    }
    for (const [i, effect] of activeSets.entries()) {
      shared[setIndices[i]!] = activePhaseSource(effect, input.bossHealthCondition);
    }
    return calculateLoadout(trial).finalDamage.finalDamage;
  };
}
