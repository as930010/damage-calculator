import { resolveClassId } from './class-effects.ts';
import type { ClassCombatEffectProfile, ClassCombatEffectsDocument, CombatAttribute, StatContribution } from './types.ts';
import { classSkillSourcePrefix, classSkillVersionOptions, getClassSkillVersionOptions as findClassSkillVersionOptions, normalizeSkillSelections, type ClassSkillVersionOption } from '../features/buff-simulator/calculation/class-skill-definitions.ts';

const calculatorOptions = classSkillVersionOptions.filter(option => option.scope === 'both');

export function getClassSkillVersionOptions(classId: string) {
  return findClassSkillVersionOptions(classId, 'calculator');
}

// Each option controls only its own effects.
const convertedCombatEffects: Readonly<Record<string, readonly { attribute: CombatAttribute; effectId: string }[]>> = {
  'FP.FatalShotConverted': [{ attribute: 'critRate', effectId: 'crit-1' }],
};

export function classSkillVersionSourceLabel(sourceId: string): string | undefined {
  if (sourceId.startsWith(classSkillSourcePrefix)) return classSkillVersionOptions.find(option => option.id === sourceId.slice(classSkillSourcePrefix.length))?.sourceLabel;
}

export function resolveClassSkillVersionContributions(classId: string,
  convertedStatEffects: Readonly<Record<string, StatContribution['stats']>>,
  selections?: Readonly<Record<string, boolean>>): StatContribution[] {
  const sources: StatContribution[] = [];
  if (!selections) return sources;
  for (const option of calculatorOptions) {
    if (option.classId !== classId || !isClassSkillVersionEnabled(option, selections)) continue;
    const effect = convertedStatEffects[option.id];
    if (effect) sources.push({ sourceId: classSkillSourcePrefix + option.id, stats: effect });
  }
  return sources;
}

export function isClassSkillVersionEnabled(option: ClassSkillVersionOption, selections?: Readonly<Record<string, boolean>>): boolean {
  return selections?.[option.id] === true;
}

/** Missing legacy settings remain unconverted without adding synthetic state. */
export function normalizeClassSkillVersions(value: unknown): Record<string, boolean> | undefined {
  return normalizeSkillSelections(value, calculatorOptions);
}

/** Select a class profile before passing it to the unchanged combat formulas. */
export function applyClassSkillVersions(document: ClassCombatEffectsDocument, requestedClassId: string,
  selections?: Readonly<Record<string, boolean>>): ClassCombatEffectsDocument {
  const classId = resolveClassId(document, requestedClassId);
  let profile: ClassCombatEffectProfile | undefined;
  for (const option of calculatorOptions) {
    if (option.classId !== classId || isClassSkillVersionEnabled(option, selections)) continue;
    const excluded = convertedCombatEffects[option.id];
    if (!excluded?.length) continue;
    profile ??= { ...document.classes[classId] };
    for (const { attribute, effectId } of excluded) {
      profile[attribute] = profile[attribute].filter(effect => effect.id !== effectId);
    }
  }
  if (!profile) return document;
  return { ...document, classes: { ...document.classes, [classId]: profile } };
}
