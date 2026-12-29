import { createAttributeTrial, isEquivalenceKey, MAX_DELTA_PCT, type EquivalenceKey } from './attribute-equivalence.ts';
import { sharedTrialTotal } from './attribute-aggregation.ts';
import { calculateLoadoutCombatRates, type LoadoutCalculationInput, type LoadoutCalculationResult } from './loadout-engine.ts';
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

function trialRates(input: LoadoutCalculationInput, result: LoadoutCalculationResult, mode: BenefitMode, points: number) {
  function rawTotal(key: 'critRatePct' | 'extremizationPct') {
    const detail = result.attributes.stats[key];
    const valuePct = mode === 'added' ? points : -Math.min(points, Math.max(0, detail.finalTotal));
    return sharedTrialTotal(detail, input.sources.lowerwearAlternativeEnabled !== false, valuePct);
  }
  return calculateLoadoutCombatRates({
    ...input, baseCritRatePct: rawTotal('critRatePct'), baseExtremizationPct: rawTotal('extremizationPct'),
  });
}

export function rankAttributeBenefits(attributes: readonly BenefitAttribute[], input: LoadoutCalculationInput | undefined,
  result: LoadoutCalculationResult | undefined, mode: BenefitMode, points: number) {
  const current = result?.finalDamage.finalDamage;
  if (!input || !result || !current || !Number.isFinite(current) || current <= 0 ||
      !Number.isFinite(points) || points <= 0 || points > MAX_DELTA_PCT) {
    return attributes.map(({ key }) => ({ key, gainPct: null }));
  }
  const calculator = createAttributeTrial(input, result);
  let rates: ReturnType<typeof trialRates> | undefined;
  const gain = (key: BenefitKey) => {
    try {
      let trial: number | null;
      if (key === 'critRatePct' || key === 'extremizationPct') {
        // The rate engine resolves both independently. Change just one in each damage trial.
        rates ??= trialRates(input, result, mode, points);
        trial = key === 'critRatePct'
          ? calculator.damageAtRate('critRate', rates.critRate.finalRate)
          : calculator.damageAtRate('extremizationRate', rates.extremization.finalRate);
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
