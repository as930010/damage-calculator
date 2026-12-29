import { applyAttackBonuses } from './attack.ts';
import { aggregateConditionalSources, capLowerwearTotals, sharedTrialTotal } from './attribute-aggregation.ts';
import { calculateFinalDamage } from './final-damage.ts';
import { finalDamageInputs, type LoadoutCalculationInput, type LoadoutCalculationResult } from './loadout-engine.ts';
import { calculateProductStat } from './multiplicative.ts';
import { relativeGain, snapToBoundary } from './precision.ts';
import type { EffectValueDetail, ProductStatResult } from './types.ts';

type Channel = 'attack' | 'final' | 'conditional' | 'product' | 'critProduct';

// Add a key here when an existing engine input gains a comparable source.
const channels = {
  doubleAttackPct: 'attack', skillTypeAttackPct: 'attack',
  critDamagePct: 'final', bossDamagePct: 'final', polarizationPct: 'final',
  allSkillDamagePct: 'final', strongSkillDamagePct: 'final', transcendenceSkillDamagePct: 'final',
  bleedDamagePct: 'final', fullHealthKillDamagePct: 'final', adaptabilityPct: 'final',
  superAdaptabilityPct: 'final', defenseIgnorePct: 'final',
  strongerPct: 'conditional', heatPct: 'conditional',
  multiplicativeDamagePct: 'product', multiplicativeCritDamagePct: 'critProduct',
} as const satisfies Record<string, Channel>;

export type EquivalenceKey = keyof typeof channels;
export interface EquivalenceAttribute { key: EquivalenceKey; name: string }
export type EquivalenceStatus = 'ok' | 'unreachable' | 'notApplicable';
export interface EquivalenceRow { key: EquivalenceKey; delta: number | null; gainPct: number | null; status: EquivalenceStatus }
export interface EquivalenceComparison { targetGainPct: number | null; rows: readonly EquivalenceRow[] }
export interface AttributeEquivalenceCalculator {
  baseDamage: number;
  damageWith(key: EquivalenceKey, delta: number): number | null;
  compare(baseKey: EquivalenceKey, delta: number): EquivalenceComparison;
}

export interface CombinedAttributeComparison {
  baseDamage: number;
  simulatedDamage: number;
  gainPct: number;
}

export const MAX_DELTA_PCT = 1_000_000;
export const isEquivalenceKey = (key: string): key is EquivalenceKey => Object.hasOwn(channels, key);

/** Labels and order come from the current game's attribute catalog. */
export function comparableAttributes(metadata: readonly { key: string; name: string; unit: string; active: boolean }[]): EquivalenceAttribute[] {
  return metadata.filter(entry => entry.active && entry.unit === 'percent' && isEquivalenceKey(entry.key))
    .map(entry => ({ key: entry.key as EquivalenceKey, name: entry.name }));
}

/** Conditional and product lists also contain lowerwear, bonus and base factors.
 * Keep their original order, including the position of the simulated shared source. */
function sharedEffectCounts(input: LoadoutCalculationInput) {
  const counts = { strongerPct: 0, heatPct: 0, multiplicativeDamagePct: 0, multiplicativeCritDamagePct: 0 };
  function count(stats: Readonly<Record<string, number>>) {
    if (stats.strongerPct !== undefined) counts.strongerPct++;
    if (stats.heatPct !== undefined) counts.heatPct++;
    if (stats.multiplicativeDamagePct !== undefined) counts.multiplicativeDamagePct++;
    if (stats.multiplicativeCritDamagePct !== undefined) counts.multiplicativeCritDamagePct++;
  }
  count(input.characterBaseStats);
  for (const source of input.sources.shared) count(source.stats);
  return counts;
}

/** All signed changes apply together. None of these channels alters combat rates or weapon level. */
export function calculateCombinedAttributeChange(input: LoadoutCalculationInput, baseline: LoadoutCalculationResult,
  deltas: Readonly<Partial<Record<EquivalenceKey, number>>>): CombinedAttributeComparison | null {
  const baseDamage = baseline.finalDamage.finalDamage;
  if (!Number.isFinite(baseDamage) || baseDamage < 0) return null;
  const keys: EquivalenceKey[] = [];
  for (const key of Object.keys(deltas)) {
    if (!isEquivalenceKey(key)) return null;
    const value = deltas[key]!;
    if (!Number.isFinite(value) || Math.abs(value) > MAX_DELTA_PCT) return null;
    if (value !== 0) keys.push(key);
  }
  if (!keys.length) return { baseDamage, simulatedDamage: baseDamage, gainPct: 0 };
  if (baseDamage === 0) return null;
  try {
    let counts: ReturnType<typeof sharedEffectCounts> | undefined;
    function insertSharedEffect(key: keyof ReturnType<typeof sharedEffectCounts>, effects: readonly EffectValueDetail[], valuePct: number) {
      counts ??= sharedEffectCounts(input);
      const copy = effects.slice();
      copy.splice(counts[key], 0, { sourceId: 'attribute-equivalence:combined', valuePct });
      return copy;
    }
    const next = finalDamageInputs(input, baseline);
    const { conditionalDamage, stats: current } = baseline.attributes;
    const dual = input.sources.lowerwearAlternativeEnabled !== false;
    let doubleAttack: number | undefined;
    let skillAttack: number | undefined;
    for (const key of keys) {
      const delta = deltas[key]!;
      if (key === 'multiplicativeDamagePct' || key === 'multiplicativeCritDamagePct') continue;
      if (key === 'strongerPct' || key === 'heatPct') {
        const sources = key === 'strongerPct' ? conditionalDamage.strongerSources : conditionalDamage.heatSources;
        next[key] = aggregateConditionalSources(insertSharedEffect(key, sources, delta), key).totalPct;
        continue;
      }
      const total = sharedTrialTotal(current[key], dual, delta);
      if (key === 'doubleAttackPct') doubleAttack = total;
      else if (key === 'skillTypeAttackPct') skillAttack = total;
      else next[key] = total;
    }
    if (doubleAttack !== undefined || skillAttack !== undefined) {
      const attack = applyAttackBonuses(baseline.attack,
        doubleAttack ?? current.doubleAttackPct?.finalTotal ?? 0,
        skillAttack ?? current.skillTypeAttackPct?.finalTotal ?? 0);
      next.lowerDamage = attack.lowerDamage;
      next.upperDamage = attack.upperDamage;
    }
    function product(key: 'multiplicativeDamagePct' | 'multiplicativeCritDamagePct', original: ProductStatResult) {
      if (!keys.includes(key)) return original.value;
      return calculateProductStat(insertSharedEffect(key, original.factors, deltas[key]!), original.baselinePct).value;
    }
    function damage(result: LoadoutCalculationResult) {
      next.generalMultiplicativeDamage = product('multiplicativeDamagePct', result.generalMultiplicativeDamage);
      next.multiplicativeCritDamageOffset = product('multiplicativeCritDamagePct', result.multiplicativeCritDamage);
      return calculateFinalDamage(next).finalDamage;
    }
    const variants = baseline.lowerwearConfigurations;
    const simulatedDamage = variants ? (damage(variants[0].result) + damage(variants[1].result)) / 2 : damage(baseline);
    const gainPct = relativeGain(simulatedDamage, baseDamage) * 100;
    return Number.isFinite(simulatedDamage) && simulatedDamage >= 0 && Number.isFinite(gainPct)
      ? { baseDamage, simulatedDamage, gainPct } : null;
  } catch { return null; }
}

/** Keep all hypothetical inputs outside the saved loadout and reuse the existing engine stages. */
export function createAttributeTrial(input: LoadoutCalculationInput, baseline: LoadoutCalculationResult) {
  const baseDamage = baseline.finalDamage.finalDamage;
  const configurations = baseline.lowerwearConfigurations?.map(({ result }) => result) ?? [baseline];
  const baseFinalInput = finalDamageInputs(input, baseline);
  const averagesLowerwear = input.sources.lowerwearAlternativeEnabled !== false;
  const stat = (key: string) => baseline.attributes.stats[key]?.finalTotal ?? 0;
  const effectiveTotal = (key: EquivalenceKey, delta: number) => {
    const detail = baseline.attributes.stats[key];
    if (!detail) return 0;
    if (averagesLowerwear && detail.cap !== undefined) return capLowerwearTotals(detail, detail.cap, delta).average;
    const total = detail.totalBeforeCap + delta;
    return detail.cap === undefined ? total : Math.min(detail.cap, snapToBoundary(total, detail.cap));
  };
  const maximumDelta = (key: EquivalenceKey) => {
    const detail = baseline.attributes.stats[key];
    if (detail?.cap !== undefined) {
      const lowestRaw = averagesLowerwear
        ? detail.sharedTotal + Math.min(detail.lowerwearA, detail.lowerwearB) : detail.totalBeforeCap;
      return Math.max(0, Math.min(MAX_DELTA_PCT, detail.cap - snapToBoundary(lowestRaw, detail.cap)));
    }
    if (key === 'defenseIgnorePct') {
      // Equipment and team additive ignore share the same 100% limit.
      return Math.max(0, 100 * (1 - (input.defenseIgnoreAdditive ?? 0)) - baseFinalInput.defenseIgnorePct);
    }
    return MAX_DELTA_PCT;
  };

  const reducedTotal = (key: EquivalenceKey, delta: number) => {
    const detail = baseline.attributes.stats[key];
    const reduce = (value: number) => Math.max(0, value - delta);
    if (averagesLowerwear && detail?.cap !== undefined) {
      // Remove effective points on each side before averaging, ignoring existing overflow.
      const { effectiveA, effectiveB } = capLowerwearTotals(detail, detail.cap);
      return (reduce(effectiveA) + reduce(effectiveB)) / 2;
    }
    return reduce(key === 'strongerPct' || key === 'heatPct' ? baseFinalInput[key] : stat(key));
  };
  // Only the two products differ between lowerwear configurations. Compute
  // shared changes once, then apply each configuration's own factors.
  function damage(next: typeof baseFinalInput, channel?: Channel, delta = 0): number | null {
    let total = 0;
    for (const { generalMultiplicativeDamage: general, multiplicativeCritDamage: crit } of configurations) {
      next.generalMultiplicativeDamage = channel === 'product'
        ? calculateProductStat([...general.factors, { sourceId: 'attribute-equivalence:temporary', valuePct: delta }]).value
        : general.value;
      next.multiplicativeCritDamageOffset = channel === 'critProduct'
        ? calculateProductStat([...crit.factors, { sourceId: 'attribute-equivalence:temporary', valuePct: delta }], crit.baselinePct).value
        : crit.value;
      const value = calculateFinalDamage(next).finalDamage;
      if (!Number.isFinite(value) || value < 0) return null;
      total += value;
    }
    return total / configurations.length;
  }
  function damageAtRate(key: 'critRate' | 'extremizationRate', rate: number) {
    if (baseFinalInput[key] === rate) return baseDamage;
    return damage({ ...baseFinalInput, [key]: rate });
  }
  const trial = (key: EquivalenceKey, delta: number, subtract: boolean): number | null => {
    if (delta === 0) return baseDamage;
    if (!Number.isFinite(delta) || delta < 0 || delta > MAX_DELTA_PCT) return null;
    if (subtract && (channels[key] === 'product' || channels[key] === 'critProduct')) return null;
    const target = subtract ? reducedTotal(key, delta) : undefined;
    const next = { ...baseFinalInput };
    try {
      switch (channels[key]) {
        case 'attack': {
          const attack = applyAttackBonuses(baseline.attack,
            key === 'doubleAttackPct' ? target ?? effectiveTotal(key, delta) : stat('doubleAttackPct'),
            key === 'skillTypeAttackPct' ? target ?? effectiveTotal(key, delta) : stat('skillTypeAttackPct'));
          next.lowerDamage = attack.lowerDamage; next.upperDamage = attack.upperDamage;
          break;
        }
        case 'conditional':
        case 'final': {
          const field = key as EquivalenceKey & keyof typeof next;
          next[field] = target ?? (channels[key] === 'conditional' ? baseFinalInput[field] + delta : effectiveTotal(key, delta));
          break;
        }
      }
      return damage(next, channels[key], delta);
    } catch { return null; }
  };

  const damageWith = (key: EquivalenceKey, delta: number) => trial(key, delta, false);
  const damageWithout = (key: EquivalenceKey, delta: number) => trial(key, delta, true);
  return { baseDamage, maximumDelta, damageWith, damageWithout, damageAtRate };
}

function bisect(high: number, reaches: (delta: number) => boolean) {
  let low = 0;
  for (let iteration = 0; iteration < 40; iteration++) {
    const middle = (low + high) / 2;
    if (middle === low || middle === high) break;
    if (reaches(middle)) high = middle;
    else low = middle;
    if (high - low <= Math.max(1e-9, high * 1e-10)) break;
  }
  return { low, high };
}

export function createAttributeEquivalenceCalculator(input: LoadoutCalculationInput, baseline: LoadoutCalculationResult,
  attributes: readonly EquivalenceAttribute[]): AttributeEquivalenceCalculator {
  const { baseDamage, maximumDelta, damageWith } = createAttributeTrial(input, baseline);
  const solve = (key: EquivalenceKey, targetDamage: number, startingDelta: number): EquivalenceRow => {
    const max = maximumDelta(key);
    const unavailable = (status: EquivalenceStatus): EquivalenceRow => ({ key, delta: null, gainPct: null, status });
    if (max <= 0) return unavailable('unreachable');
    const tolerance = Math.abs(targetDamage) * 1e-11;
    const threshold = targetDamage - tolerance;
    let high = Math.min(max, Math.max(1, startingDelta));
    let highDamage = damageWith(key, high);
    // Confirm inactive effects at the limit instead of doubling through the
    // entire range. A rounded first step alone cannot prove inactivity.
    if (highDamage === baseDamage && high < max && damageWith(key, max) === baseDamage) {
      return unavailable('notApplicable');
    }
    while (highDamage !== null && highDamage < threshold && high < max) {
      high = Math.min(max, high * 2);
      highDamage = damageWith(key, high);
    }
    // At 100% Boss defense the endpoint can be singular. The interval below
    // it may still contain a valid solution.
    if (highDamage === null && key !== 'defenseIgnorePct') return unavailable('unreachable');
    if (highDamage !== null && highDamage < threshold) {
      return unavailable(highDamage <= baseDamage + tolerance ? 'notApplicable' : 'unreachable');
    }
    const found = (delta: number, damage: number): EquivalenceRow =>
      ({ key, delta, gainPct: (damage / baseDamage - 1) * 100, status: 'ok' });
    // Guess a bracket on the original bisection grid. Attack rounding produces
    // discrete steps, so those rows always use the exact search below.
    if (highDamage !== null && highDamage > baseDamage && channels[key] !== 'attack') {
      let fraction = (threshold - baseDamage) / (highDamage - baseDamage);
      if (channels[key] === 'conditional' || key === 'defenseIgnorePct') {
        // Rational interpolation: the midpoint gives the ratio of the two
        // half-interval gains. Equal gains reduce to linear interpolation.
        const mid = damageWith(key, high / 2);
        if (mid !== null && mid > baseDamage && mid < highDamage) {
          const ratio = (mid - baseDamage) / (highDamage - mid);
          fraction /= fraction + ratio * (1 - fraction);
        }
      }
      const estimate = high * fraction;
      // Only accept a guess if both endpoint trials confirm it. This also
      // catches slope changes when one lowerwear configuration hits a cap.
      const bracket = bisect(high, delta => delta >= estimate);
      const upper = bracket.high === high ? highDamage : damageWith(key, bracket.high);
      if (upper !== null && upper >= threshold) {
        const lower = damageWith(key, bracket.low);
        if (lower !== null && lower < threshold) return found(bracket.high, upper);
      }
    }
    const bracket = bisect(high, delta => {
      const damage = damageWith(key, delta);
      if (damage !== null && damage < threshold) return false;
      highDamage = damage;
      return true;
    });
    return highDamage === null ? unavailable('unreachable') : found(bracket.high, highDamage);
  };

  return {
    baseDamage,
    damageWith,
    compare(baseKey: EquivalenceKey, delta: number): EquivalenceComparison {
      const notApplicable = (): EquivalenceComparison => ({ targetGainPct: null,
        rows: attributes.map(({ key }) => ({ key, delta: null, gainPct: null, status: 'notApplicable' })) });
      if (!attributes.some(attribute => attribute.key === baseKey) || !Number.isFinite(baseDamage) || baseDamage <= 0
        || !Number.isFinite(delta) || delta < 0 || delta > MAX_DELTA_PCT) return notApplicable();
      if (delta === 0) return { targetGainPct: 0,
        rows: attributes.map(({ key }) => ({ key, delta: 0, gainPct: 0, status: 'ok' })) };
      const targetDamage = damageWith(baseKey, delta);
      if (targetDamage === null || targetDamage <= baseDamage + Math.abs(baseDamage) * 1e-11) return notApplicable();
      return { targetGainPct: (targetDamage / baseDamage - 1) * 100,
        rows: attributes.map(({ key }) => key === baseKey
          ? { key, delta, gainPct: (targetDamage / baseDamage - 1) * 100, status: 'ok' }
          : solve(key, targetDamage, delta)) };
    },
  };
}
