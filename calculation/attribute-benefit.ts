import { createAttributeTrial, isEquivalenceKey, MAX_DELTA_PCT, type EquivalenceKey } from './attribute-equivalence.ts';
import { calculateLoadout, type LoadoutCalculationInput, type LoadoutCalculationResult } from './loadout-engine.ts';
import { relativeGain } from './precision.ts';

export type BenefitMode = 'current' | 'added';
type BenefitKey = Exclude<EquivalenceKey, 'multiplicativeDamagePct'> | 'critRatePct' | 'extremizationPct';
type Attribute = { key: string; name: string; unit: string; active: boolean };
export type BenefitAttribute = { key: BenefitKey; name: string };

export function benefitAttributes(metadata: readonly Attribute[]): BenefitAttribute[] {
  return metadata.flatMap(({ key, name, unit, active }) =>
    active && unit === 'percent' && (isEquivalenceKey(key) || key === 'critRatePct' || key === 'extremizationPct')
      && key !== 'multiplicativeDamagePct'
      ? [{ key, name }] : []);
}

export function rankAttributeBenefits(attributes: readonly BenefitAttribute[], input: LoadoutCalculationInput | undefined,
  result: LoadoutCalculationResult | undefined, mode: BenefitMode, points: number) {
  const current = result?.finalDamage.finalDamage;
  if (!input || !result || !current || !Number.isFinite(current) || current <= 0 ||
      !Number.isFinite(points) || points <= 0 || points > MAX_DELTA_PCT) {
    return attributes.map(({ key }) => ({ key, gainPct: null }));
  }
  const calculator = createAttributeTrial(input, result);
  const gain = (key: BenefitKey) => {
    try {
      let trial: number | null;
      if (key === 'critRatePct' || key === 'extremizationPct') {
        // Rates must pass through diminishing returns, class effects and stage penalties.
        const raw = result.attributes.stats[key].finalTotal;
        const delta = mode === 'added' ? points : -Math.min(points, Math.max(0, raw));
        const shared = [...input.sources.shared, { sourceId: 'attribute-benefit:trial', stats: { [key]: delta } }];
        trial = calculateLoadout({ ...input, sources: { ...input.sources, shared } }).finalDamage.finalDamage;
      } else {
        trial = mode === 'added' ? calculator.damageWith(key, points) : calculator.damageWithout(key, points);
      }
      if (trial === null || !Number.isFinite(trial) || trial < 0 || (mode === 'current' && trial === 0)) return null;
      const percent = (mode === 'added' ? relativeGain(trial, current) : relativeGain(current, trial)) * 100;
      return Number.isFinite(percent) ? percent : null;
    } catch {
      // A trial can exceed the legal defense range while the other rows remain valid.
      return null;
    }
  };
  // Stable sort keeps catalog order for equal gains and unavailable rows.
  return attributes.map(({ key }) => ({ key, gainPct: gain(key) }))
    .sort((a, b) => (b.gainPct ?? -Infinity) - (a.gainPct ?? -Infinity));
}
