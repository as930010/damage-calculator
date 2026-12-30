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

type StatSources = {
  sharedSources?: EffectValueDetail[];
  lowerwearA?: EffectValueDetail[];
  lowerwearB?: EffectValueDetail[];
};

// 同一張表負責檢查屬性名稱與收集三組來源。沒有數值的部位不必建立清單。
function indexRules(rules: readonly AttributeRule[], selected?: ReadonlySet<string>) {
  const byKey = new Map<string, StatSources | null>();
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
    // null 代表欄位合法，仍檢查每個來源，但這次不需要它的明細。
    byKey.set(rule.key, selected && !selected.has(rule.key) ? null : {});
  }
  return byKey;
}

// Append in source order while validating, so each stat needs only its own entries.
function collectSources(
  sources: readonly StatContribution[],
  byKey: ReadonlyMap<string, StatSources | null>,
  label: keyof StatSources,
): void {
  for (const source of sources) {
    if (!source.sourceId.trim()) {
      throw new TypeError(`${label} sourceId must be a non-empty string.`);
    }
    for (const key in source.stats) {
      if (!Object.hasOwn(source.stats, key)) continue;
      const bucket = byKey.get(key);
      if (bucket === undefined) {
        throw new Error(`${label} source ${source.sourceId} uses unknown stat ${key}.`);
      }
      const valuePct = source.stats[key];
      if (!Number.isFinite(valuePct)) throw new TypeError(`${label}.${source.sourceId}.${key} must be a finite number.`);
      if (bucket === null) continue;
      const detail = { sourceId: source.sourceId, valuePct };
      const details = bucket[label];
      if (details) details.push(detail);
      else bucket[label] = [detail];
    }
  }
}

function sumDetails(details: readonly EffectValueDetail[]): number {
  let total = 0;
  for (let i = 0; i < details.length; i++) total += details[i].valuePct;
  return total;
}

function hasStats(stats: StatContribution['stats']) {
  for (const key in stats) if (Object.hasOwn(stats, key)) return true;
  return false;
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
  characterBase?: StatContribution,
): PreparedCharacterAttributeInput {
  const stronger: EffectValueDetail[] = [];
  const heat: EffectValueDetail[] = [];
  const generalMultiplicativeEffects: ProductStatEffect[] = [];
  const multiplicativeCritDamageEffects: ProductStatEffect[] = [];
  const removeConditionalStats = (sources: readonly StatContribution[], base?: StatContribution): StatContribution[] => {
    const ordinary: StatContribution[] = [];
    // 基礎屬性永遠排在裝備之前，與裝備使用相同的條件屬性分流規則。
    if (base) append(base);
    for (const source of sources) append(source);
    return ordinary;

    function append(source: StatContribution) {
      // Ordinary gear already has exactly the read-only stats needed by aggregation.
      const values = source.stats;
      if (!('strongerPct' in values || 'heatPct' in values ||
        'multiplicativeDamagePct' in values || 'multiplicativeCritDamagePct' in values)) {
        if (hasStats(values)) ordinary.push(source);
        return;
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
      if (hasStats(stats)) ordinary.push({ sourceId: source.sourceId, stats });
    }
  };

  return {
    attributeInput: {
      rules,
      sharedSources: removeConditionalStats(groups.shared, characterBase),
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
  selected?: ReadonlySet<string>,
): CharacterAttributeResult {
  const byKey = indexRules(input.rules, selected);
  collectSources(input.sharedSources, byKey, "sharedSources");
  collectSources(input.lowerwearA, byKey, "lowerwearA");
  collectSources(input.lowerwearB, byKey, "lowerwearB");
  const dual = input.lowerwearAlternativeEnabled !== false;
  const stats: Record<string, AggregatedAttributeDetail> = {};
  for (const rule of input.rules) {
    const key = rule.key;
    const sources = byKey.get(key);
    if (!sources) continue;
    stats[key] = aggregateStat(rule, dual, sources.sharedSources ?? [], sources.lowerwearA ?? [], dual ? sources.lowerwearB ?? [] : []);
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
  return aggregateCharacterAttributes(input, new Set(['attackLevel'])).stats.attackLevel?.finalTotal ?? 0;
}
