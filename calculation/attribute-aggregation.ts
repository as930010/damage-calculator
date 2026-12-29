import type {
  AggregatedAttributeDetail,
  AttributeRule,
  CharacterAttributeInput,
  CharacterAttributeResult,
  EffectValueDetail,
  ProductStatEffect,
  StatContribution,
} from "./types.ts";
import type { SimulatorEquipmentContributionGroups } from "./equipment-catalog.ts";
import { snapToBoundary, snapToInteger } from "./precision.ts";

function requireFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number.`);
  }
}

function validateRules(rules: readonly AttributeRule[]): Map<string, AttributeRule> {
  const byKey = new Map<string, AttributeRule>();
  for (const rule of rules) {
    if (!rule.key.trim()) {
      throw new TypeError("Attribute rule keys must be non-empty strings.");
    }
    if (byKey.has(rule.key)) {
      throw new TypeError(`Duplicate attribute rule for ${rule.key}.`);
    }
    if (rule.aggregation !== "sum") {
      throw new TypeError(`Unsupported aggregation method for ${rule.key}.`);
    }
    if (rule.cap) {
      requireFinite(rule.cap.value, `${rule.key}.cap.value`);
      if (rule.cap.value < 0) {
        throw new RangeError(`${rule.key}.cap.value cannot be negative.`);
      }
      if (rule.cap.scope !== "characterTotal") {
        throw new TypeError(`${rule.key} cap must apply to characterTotal.`);
      }
    }
    byKey.set(rule.key, rule);
  }
  return byKey;
}

// Append in source order while validating, so each stat needs only its own entries.
function collectSources(
  sources: readonly StatContribution[],
  rules: ReadonlyMap<string, AttributeRule>,
  label: string,
  onlyKey?: string,
): Map<string, EffectValueDetail[]> {
  const byKey = new Map<string, EffectValueDetail[]>();
  for (const source of sources) {
    if (!source.sourceId.trim()) {
      throw new TypeError(`${label} sourceId must be a non-empty string.`);
    }
    for (const key in source.stats) {
      if (!Object.hasOwn(source.stats, key)) continue;
      if (!rules.has(key)) {
        throw new Error(`${label} source ${source.sourceId} uses unknown stat ${key}.`);
      }
      const valuePct = source.stats[key];
      if (!Number.isFinite(valuePct)) throw new TypeError(`${label}.${source.sourceId}.${key} must be a finite number.`);
      if (onlyKey !== undefined && key !== onlyKey) continue;
      const detail = { sourceId: source.sourceId, valuePct };
      const details = byKey.get(key);
      if (details) details.push(detail);
      else byKey.set(key, [detail]);
    }
  }
  return byKey;
}

function sumDetails(details: readonly EffectValueDetail[]): number {
  return details.reduce((sum, detail) => sum + detail.valuePct, 0);
}

/**
 * Route stronger/heat stats out of ordinary gear totals before lowerwear averaging.
 * All conditional sources apply in both boss-health states; the final damage equation
 * combines their full totals independently of the ordinary lowerwear average.
 */
export interface PreparedCharacterAttributeInput {
  attributeInput: CharacterAttributeInput;
  generalMultiplicativeEffects: readonly ProductStatEffect[];
  multiplicativeCritDamageEffects: readonly ProductStatEffect[];
}

export function prepareCharacterAttributeInput(
  rules: readonly AttributeRule[],
  groups: SimulatorEquipmentContributionGroups,
): PreparedCharacterAttributeInput {
  const stronger: EffectValueDetail[] = [];
  const heat: EffectValueDetail[] = [];
  const generalMultiplicativeEffects: ProductStatEffect[] = [];
  const multiplicativeCritDamageEffects: ProductStatEffect[] = [];
  const removeConditionalStats = (sources: readonly StatContribution[]): StatContribution[] => {
    const ordinary: StatContribution[] = [];
    for (const source of sources) {
      // Ordinary gear already has exactly the read-only stats needed by aggregation.
      const values = source.stats;
      if (!('strongerPct' in values || 'heatPct' in values ||
        'multiplicativeDamagePct' in values || 'multiplicativeCritDamagePct' in values)) {
        if (Object.keys(values).length) ordinary.push(source);
        continue;
      }
      const {
        strongerPct,
        heatPct,
        multiplicativeDamagePct,
        multiplicativeCritDamagePct,
        ...stats
      } = source.stats;
      if (strongerPct !== undefined) stronger.push({ sourceId: source.sourceId, valuePct: strongerPct });
      if (heatPct !== undefined) heat.push({ sourceId: source.sourceId, valuePct: heatPct });
      if (multiplicativeDamagePct !== undefined) {
        generalMultiplicativeEffects.push({ sourceId: source.sourceId, valuePct: multiplicativeDamagePct });
      }
      if (multiplicativeCritDamagePct !== undefined) {
        multiplicativeCritDamageEffects.push({ sourceId: source.sourceId, valuePct: multiplicativeCritDamagePct });
      }
      if (Object.keys(stats).length > 0) ordinary.push({ sourceId: source.sourceId, stats });
    }
    return ordinary;
  };

  return {
    attributeInput: {
      rules,
      sharedSources: removeConditionalStats(groups.shared),
      lowerwearA: removeConditionalStats(groups.lowerwearA),
      lowerwearB: removeConditionalStats(groups.lowerwearAlternativeEnabled === false ? [] : groups.lowerwearB),
      lowerwearAlternativeEnabled: groups.lowerwearAlternativeEnabled,
      conditionalDamage: { stronger, heat },
    },
    generalMultiplicativeEffects,
    multiplicativeCritDamageEffects,
  };
}

export function aggregateConditionalSources(
  sources: readonly EffectValueDetail[],
  label: string,
): { totalPct: number; sources: readonly EffectValueDetail[] } {
  const ids = new Set<string>();
  for (const source of sources) {
    if (!source.sourceId.trim()) {
      throw new TypeError(`${label} sourceId must be a non-empty string.`);
    }
    if (ids.has(source.sourceId)) {
      throw new TypeError(`${label} sourceId duplicates ${source.sourceId}.`);
    }
    ids.add(source.sourceId);
    requireFinite(source.valuePct, `${label}.${source.sourceId}.valuePct`);
  }
  return { totalPct: snapToInteger(sumDetails(sources)), sources: [...sources] };
}

/**
 * Apply character-total caps from JSON to each complete lowerwear total before averaging.
 * Uncapped attributes keep the ordinary shared total plus lowerwear source average.
 * Stronger/heat conditional bonuses stay separate for the conditional damage factor.
 */
export function aggregateCharacterAttributes(
  input: CharacterAttributeInput,
): CharacterAttributeResult {
  return aggregate(input);
}

function aggregate(input: CharacterAttributeInput, onlyKey?: string): CharacterAttributeResult {
  const rules = validateRules(input.rules);
  const shared = collectSources(input.sharedSources, rules, "sharedSources", onlyKey);
  const a = collectSources(input.lowerwearA, rules, "lowerwearA", onlyKey);
  const b = collectSources(input.lowerwearB, rules, "lowerwearB", onlyKey);
  const dual = input.lowerwearAlternativeEnabled !== false;
  const stats: Record<string, AggregatedAttributeDetail> = {};
  for (const [key, rule] of rules) {
    if (onlyKey !== undefined && key !== onlyKey) continue;
    stats[key] = aggregateStat(rule, dual, shared.get(key) ?? [], a.get(key) ?? [], dual ? b.get(key) ?? [] : []);
  }

  const stronger = aggregateConditionalSources(
    input.conditionalDamage?.stronger ?? [],
    "conditionalDamage.stronger",
  );
  const heat = aggregateConditionalSources(
    input.conditionalDamage?.heat ?? [],
    "conditionalDamage.heat",
  );

  return {
    stats,
    conditionalDamage: {
      strongerPct: stronger.totalPct,
      heatPct: heat.totalPct,
      strongerSources: stronger.sources,
      heatSources: heat.sources,
    },
  };
}

export function capLowerwearTotals(
  { sharedTotal, lowerwearA, lowerwearB }: Pick<AggregatedAttributeDetail, "sharedTotal" | "lowerwearA" | "lowerwearB">,
  cap: number,
  delta = 0,
) {
  const rawA = snapToBoundary(sharedTotal + lowerwearA + delta, cap);
  const rawB = snapToBoundary(sharedTotal + lowerwearB + delta, cap);
  const effectiveA = Math.min(cap, rawA);
  const effectiveB = Math.min(cap, rawB);
  return { rawA, rawB, effectiveA, effectiveB, average: (effectiveA + effectiveB) / 2 };
}

function statTotals(sharedTotal: number, lowerwearA: number, lowerwearB: number, dual: boolean, cap?: number) {
  const lowerwearAverage = dual ? (lowerwearA + lowerwearB) / 2 : lowerwearA;
  const total = sharedTotal + lowerwearAverage;
  const totalBeforeCap = cap === undefined ? snapToInteger(total) : snapToBoundary(total, cap);
  const finalTotal = cap === undefined ? totalBeforeCap
    : dual ? capLowerwearTotals({ sharedTotal, lowerwearA, lowerwearB }, cap).average : Math.min(cap, totalBeforeCap);
  return { lowerwearAverage, totalBeforeCap, finalTotal };
}

/** Appending a shared source leaves both lowerwear sums unchanged. */
export function sharedTrialTotal(detail: AggregatedAttributeDetail, dual: boolean, delta: number): number {
  return statTotals(detail.sharedTotal + delta, detail.lowerwearA, detail.lowerwearB, dual, detail.cap).finalTotal;
}

export function aggregateStat(rule: AttributeRule, dual: boolean, sharedSources: readonly EffectValueDetail[],
  lowerwearASources: readonly EffectValueDetail[], lowerwearBSources: readonly EffectValueDetail[]): AggregatedAttributeDetail {
  const sharedTotal = sumDetails(sharedSources);
  const lowerwearA = sumDetails(lowerwearASources);
  const lowerwearB = sumDetails(lowerwearBSources);
  const cap = rule.cap?.value;
  const { lowerwearAverage, totalBeforeCap, finalTotal } = statTotals(sharedTotal, lowerwearA, lowerwearB, dual, cap);
  return {
    key: rule.key, sharedSources, lowerwearASources, lowerwearBSources, sharedTotal, lowerwearA, lowerwearB,
    lowerwearAverage, totalBeforeCap, ...(cap === undefined ? {} : { cap }), finalTotal,
  };
}

/** Validate the ordinary inputs, then resolve only the preliminary stat required by weapon-base attack. */
export function aggregatePreliminaryAttackLevel(input: CharacterAttributeInput): number {
  return aggregate(input, "attackLevel").stats.attackLevel?.finalTotal ?? 0;
}
