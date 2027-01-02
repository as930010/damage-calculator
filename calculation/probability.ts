import type {
  EffectValueDetail,
  MultiplierDetail,
  RateCalculationInput,
  RateCalculationResult,
  ResolvedPercentEffect,
} from "./types.ts";
import { snapToInteger } from "./precision.ts";
import { rateSourceIndex, repeatedRateSource } from "./combat-rate-sources.ts";

function requireFinite(value: number, label: string, suffix = ""): void {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${label}${suffix} must be a finite number.`);
  }
}

/** Diminishing returns for critical hit chance. */
export function criticalTierRate(rawCritPct: number): number {
  requireFinite(rawCritPct, "rawCritPct");
  const raw = rawCritPct / 100;
  return (
    Math.min(Math.max(0, raw), 0.4) +
    0.8 * Math.min(Math.max(0, raw - 0.4), 0.35) +
    0.6 * Math.min(Math.max(0, raw - 0.75), 0.3) +
    0.4 * Math.min(Math.max(0, raw - 1.05), 0.35)
  );
}

/** Diminishing returns for extremization. */
export function extremizationTierRate(rawExtremizationPct: number): number {
  requireFinite(rawExtremizationPct, "rawExtremizationPct");
  const raw = rawExtremizationPct / 100;
  return (
    Math.min(Math.max(0, raw), 0.4) +
    0.75 * Math.min(Math.max(0, raw - 0.4), 0.4) +
    0.5 * Math.min(Math.max(0, raw - 0.8), 0.4) +
    0.25 * Math.min(Math.max(0, raw - 1.2), 0.4)
  );
}

function calculateRate(
  input: RateCalculationInput,
  tierRateForStat: (rawStatPct: number) => number,
): RateCalculationResult {
  requireFinite(input.baseRawStatPct, "baseRawStatPct");
  const finalAdjustmentPct = input.finalAdjustmentPct ?? 0;
  requireFinite(finalAdjustmentPct, "finalAdjustmentPct");

  // 保留原有各類來源的累計順序，建立明細時同步加總。
  let diminishingAddedPct = 0;
  let multiplierProduct = 1;
  let nonDiminishingPct = 0;
  const multipliers: MultiplierDetail[] = [];
  const nonDiminishingSources: EffectValueDetail[] = [];
  const seenSourceIds = rateSourceIndex(input.effects);

  for (let i = 0; i < input.effects.length; i++) {
    const effect = input.effects[i];
    requireFinite(effect.valuePct, effect.sourceId, ".valuePct");
    if (!effect.sourceId.trim()) {
      throw new TypeError("Effect sourceId must be a non-empty string.");
    }
    if (repeatedRateSource(input.effects, i, "sourceId", seenSourceIds)) {
      throw new TypeError(`Effect sourceId duplicates ${effect.sourceId}.`);
    }

    if (effect.method === "diminishing") {
      diminishingAddedPct += effect.valuePct;
    } else if (effect.method === "multiplicative") {
      const factor = 1 + effect.valuePct / 100;
      multiplierProduct *= factor;
      multipliers.push({ sourceId: effect.sourceId, valuePct: effect.valuePct, factor });
    } else if (effect.method === "nonDiminishing") {
      nonDiminishingPct += effect.valuePct;
      nonDiminishingSources.push({ sourceId: effect.sourceId, valuePct: effect.valuePct });
    } else {
      throw new TypeError(`Unsupported calculation method for ${effect.sourceId}.`);
    }
  }

  const rawStatPct = input.baseRawStatPct + diminishingAddedPct;
  const tierRate = tierRateForStat(rawStatPct);
  return {
    baseRawStatPct: input.baseRawStatPct,
    diminishingAddedPct,
    rawStatPct,
    tierRate,
    multipliers,
    multiplierProduct,
    nonDiminishingSources,
    nonDiminishingPct,
    ...finalRateAdjustment(tierRate, multiplierProduct, nonDiminishingPct, finalAdjustmentPct),
  };
}

// Use the unrounded factors, never the previous capped rate, when a stage penalty changes.
function finalRateAdjustment(tierRate: number, multiplierProduct: number, nonDiminishingPct: number, finalAdjustmentPct: number) {
  const valueBeforeUpperCap = snapToInteger(
    tierRate * multiplierProduct + nonDiminishingPct / 100 + finalAdjustmentPct / 100,
  );
  return {
    finalAdjustmentPct,
    valueBeforeUpperCap,
    // The source formula uses MIN(1, value), without a lower clamp.
    finalRate: Math.min(1, valueBeforeUpperCap),
  };
}

export function updateCriticalPenalty(previous: RateCalculationResult, penaltyPct: number): RateCalculationResult {
  requireFinite(penaltyPct, "targetCritPenaltyPct");
  return { ...previous, ...finalRateAdjustment(previous.tierRate, previous.multiplierProduct, previous.nonDiminishingPct, -penaltyPct) };
}

export function calculateCriticalRate(input: RateCalculationInput): RateCalculationResult {
  return calculateRate(input, criticalTierRate);
}

export function calculateExtremizationRate(
  input: RateCalculationInput,
): RateCalculationResult {
  return calculateRate(input, extremizationTierRate);
}

export function combineEffects(
  groups: readonly (readonly ResolvedPercentEffect[])[],
): readonly ResolvedPercentEffect[] {
  return groups.flat();
}
