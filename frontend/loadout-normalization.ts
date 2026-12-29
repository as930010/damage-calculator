import type { GameData } from './data.ts';
import type { LoadoutState } from './state.ts';
import { catalogIdentity } from './catalog-identity.ts';

export function clearInvalidAccessoryAppraisals(data: GameData, target: LoadoutState): string[] {
  const clearedFields: string[] = [];
  const { itemForField } = catalogIdentity(data);
  for (const group of data.accessoryEffects.groups) {
    const itemId = String(target.values[group.selectionField] ?? '');
    const item = itemId ? itemForField(group.selectionField, itemId) : undefined;
    const options = itemId ? group.optionsByEquipmentId?.[itemId] ?? group.options : group.options;
    const effectCount = item?.slotId === group.slotId && item.appraisal?.canAppraise && Number.isInteger(item.appraisal.effectCount)
      && item.appraisal.effectCount! > 0 && item.appraisal.effectCount! <= group.inputFields.length
      ? item.appraisal.effectCount!
      : 0;
    for (const [index, fieldId] of group.inputFields.entries()) {
      const value = String(target.values[fieldId] ?? '');
      if (!value || value === 'appraisal-neutral' || (index < effectCount && options.some(option => option.id === value))) continue;
      delete target.values[fieldId];
      clearedFields.push(fieldId);
    }
  }
  return clearedFields;
}

export function clearDuplicateTransformationChoices(data: GameData, target: LoadoutState): string[] {
  const seen = new Set<string>();
  const clearedFields: string[] = [];
  for (const slot of data.transformations.slots) {
    const choice = String(target.values[slot.choiceField] ?? '');
    if (!choice || choice === '無關傷害') continue;
    if (seen.has(choice)) {
      delete target.values[slot.choiceField];
      delete target.values[slot.valueField];
      clearedFields.push(slot.choiceField);
    } else seen.add(choice);
  }
  return clearedFields;
}

export function clearDuplicateNephronTransformationChoices(data: GameData, target: LoadoutState): string[] {
  const clearedFields: string[] = [];
  for (const field of data.nephronArmor.fields) {
    const seen = new Set<string>();
    for (const transform of field.transformFields) {
      const choice = String(target.values[transform.attributeField] ?? '');
      if (!choice || choice === '無關傷害') continue;
      if (seen.has(choice)) {
        delete target.values[transform.attributeField];
        delete target.values[transform.valueField];
        clearedFields.push(transform.attributeField, transform.valueField);
      } else seen.add(choice);
    }
  }
  return clearedFields;
}

export function applyWeaponMagicStonePreset(data: GameData, target: LoadoutState, grade: string, overwrite = false): void {
  if (!grade) return;
  if (!overwrite && data.weaponGrades.colorGroups.some(group =>
    group.settingKeys.some(fieldId => target.values[fieldId] !== undefined))) return;
  for (const colorGroup of data.weaponGrades.colorGroups) {
    const optionId = colorGroup.presetByGrade[grade];
    const option = colorGroup.options.find(entry => entry.id === optionId);
    if (!option) continue;
    for (const fieldId of colorGroup.settingKeys) target.values[fieldId] = option.id;
  }
}
