import type { CatalogIndex } from './catalog-index.ts';
import type { PickerOption } from './picker.ts';
import type { SimulatorEquipmentSelectionMapping } from '../calculation/equipment-catalog.ts';
import { catalogLabel } from './catalog-identity.ts';

/** Reuse the page's existing index; keep candidate identities within this data scope. */
export function createPickerChoices(catalogIndex: CatalogIndex, summary: (stats: Readonly<Record<string, number>>) => string) {
  const pickerOptionsByNames = new WeakMap<readonly string[], readonly PickerOption[]>();
  const options = (names: readonly string[]): readonly PickerOption[] => {
    let choices = pickerOptionsByNames.get(names);
    if (!choices) { choices = Object.freeze(names.map(name => Object.freeze({ value: name, label: name }))); pickerOptionsByNames.set(names, choices); }
    return choices;
  };
  const validationPickerChoices = new Map<string, readonly PickerOption[]>();
  const stonePickerChoices = new Map<ReturnType<CatalogIndex['equipmentItems']>, readonly PickerOption[]>();
  const magicStoneChoices = (mapping: SimulatorEquipmentSelectionMapping): readonly PickerOption[] => {
    const items = catalogIndex.equipmentItems(mapping);
    let choices = stonePickerChoices.get(items);
    if (!choices) {
      choices = Object.freeze(items.map(item => {
        const label = catalogLabel(catalogIndex.data, mapping.selectionField, item.id);
        const stats = mapping.application && item.targetApplications?.[mapping.application]?.stats;
        return Object.freeze({ value: item.id, label, detail: summary(stats ?? item.stats ?? {}) });
      }));
      stonePickerChoices.set(items, choices);
    }
    return choices;
  };
  const validationChoices = (fieldId: string, percentLabel = false): readonly PickerOption[] => {
    const catalog = catalogIndex.validationCatalog(fieldId);
    if (!catalog) return [];
    const key = JSON.stringify([catalog.options.length ? catalog.id : fieldId, percentLabel]);
    let choices = validationPickerChoices.get(key);
    if (!choices) {
      const values = catalogIndex.resolveFieldChoices(fieldId, {}) ?? [];
      choices = Object.freeze(values.map(option => {
        const value = String(option);
        return Object.freeze({ value, label: percentLabel && typeof option === 'number' ? value + '%' : value });
      }));
      validationPickerChoices.set(key, choices);
    }
    return choices;
  };
  return { options, magicStoneChoices, validationChoices };
}
