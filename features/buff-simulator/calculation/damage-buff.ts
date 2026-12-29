import parameters from '../data/calculation-parameters.json' with { type: 'json' };
import { multiplyBonuses } from './aggregation.ts';
import type { DamageAdditiveSource, DamageBuffDetails, EffectValues, SelectedMember, SelectedOption, TeamCalculationInput } from './types.ts';

export const damageAdditiveKeys = ['critDamageAdditive', 'bossDamageAdditive'] as const;

export function damageAdditiveSources(effects: EffectValues, id: string, label: string): DamageAdditiveSource[] {
  const sources: DamageAdditiveSource[] = [];
  for (const key of damageAdditiveKeys) {
    const value = effects[key] ?? 0;
    if (value !== 0) sources.push({ id, label, key, value });
  }
  return sources;
}

/** Calculate against the same beneficiary before and after applying the sources active in this scope. */
export function calculateDamageBuff(input: TeamCalculationInput, members: SelectedMember[], options: SelectedOption[],
  attackFactor: number): DamageBuffDetails | undefined {
  const bySource = new Map<string, DamageAdditiveSource>();
  const productSources: DamageBuffDetails['productSources'] = [];
  const legacySources: DamageBuffDetails['legacySources'] = [];
  function collect(effects: EffectValues, id: string, label: string, additive = damageAdditiveSources(effects, id, label)) {
    for (const source of additive) bySource.set(source.key + ':' + source.id, source);
    const product = effects.multiplicativeCritDamage ?? 0;
    const legacy = effects.legacyCompositeBuff ?? 0;
    if (product !== 0) productSources.push({ id, label, value: product });
    if (legacy !== 0) legacySources.push({ label, value: legacy });
  }
  for (const member of members) collect(member.effects, 'class:' + member.classId, member.classCode, member.additiveSources);
  for (const option of options) collect(option.effects, 'loadout:' + option.id, option.id);
  const sources = [...bySource.values()];
  const base = input.damageBase;
  if (!base) {
    if (!sources.length && !productSources.length) return undefined;
    throw new RangeError('缺少基礎傷害屬性');
  }

  if (!Number.isFinite(base.critDamagePct) || base.critDamagePct <= 0 || !Number.isFinite(base.bossDamagePct) || base.bossDamagePct < 0) {
    throw new RangeError('基礎致命傷害必須大於 0%，Boss 額外傷害不得小於 0%。');
  }
  let critPoints = 0, bossPoints = 0;
  for (const source of sources) {
    if (source.key === 'critDamageAdditive') critPoints += source.value * 100;
    if (source.key === 'bossDamageAdditive') bossPoints += source.value * 100;
  }
  const critProduct = multiplyBonuses(productSources.map(({ value }) => value));
  const critProductPoints = parameters.criticalDamage.characterBasePercent * (critProduct - 1);
  const critFactor = (base.critDamagePct + critPoints + critProductPoints) / base.critDamagePct;
  const bossFactor = 1 + bossPoints / (100 + base.bossDamagePct);
  if (!Number.isFinite(attackFactor * critFactor * bossFactor)) throw new RangeError('基礎傷害屬性超出可計算範圍。');
  return { base, sources, attackFactor, critPoints, critFactor, bossPoints, bossFactor,
    productSources, critProduct, critProductPoints, legacySources };
}
