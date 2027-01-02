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
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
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
    byKey.set(rule.key, selected && !selected.has(rule.key) ? null : {
      sharedSources: undefined, lowerwearA: undefined, lowerwearB: undefined,
    });
  }
  return byKey;
}

function appendDetails(list: EffectValueDetail[] | undefined, sources: readonly StatContribution[],
  start: number, end: number, valuePct: number) {
  if (!list && end === start + 1) return [{ sourceId: sources[start].sourceId, valuePct }];
  const details = list ?? new Array<EffectValueDetail>(end - start);
  let next = list?.length ?? 0;
  for (let i = start; i < end; i++) details[next++] = { sourceId: sources[i].sourceId, valuePct };
  return details;
}

// 驗證時依原順序直接歸入對應的來源清單，保留各組原本的加總順序。
function collectSources(
  sources: readonly StatContribution[],
  byKey: ReadonlyMap<string, StatSources | null>,
  label: keyof StatSources,
  include = true,
): void {
  for (let start = 0; start < sources.length;) {
    const source = sources[start];
    if (!source.sourceId.trim()) {
      throw new TypeError(`${label} sourceId must be a non-empty string.`);
    }
    // 連續孔位共用同一份屬性時只查一次數值。遇到無效來源就留給下一輪，維持報錯順序。
    const stats = source.stats;
    let end = start + 1;
    while (end < sources.length) {
      const next = sources[end];
      if (!next || next.stats !== stats || typeof next.sourceId !== "string" || !next.sourceId.trim()) break;
      end++;
    }
    for (const key in stats) {
      if (!Object.hasOwn(stats, key)) continue;
      const bucket = byKey.get(key);
      if (bucket === undefined) {
        throw new Error(`${label} source ${source.sourceId} uses unknown stat ${key}.`);
      }
      const valuePct = stats[key];
      if (!Number.isFinite(valuePct)) throw new TypeError(`${label}.${source.sourceId}.${key} must be a finite number.`);
      if (!include || bucket === null) continue;
      if (label === "sharedSources") bucket.sharedSources = appendDetails(bucket.sharedSources, sources, start, end, valuePct);
      else if (label === "lowerwearA") bucket.lowerwearA = appendDetails(bucket.lowerwearA, sources, start, end, valuePct);
      else bucket.lowerwearB = appendDetails(bucket.lowerwearB, sources, start, end, valuePct);
    }
    start = end;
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
) {
  const stronger: EffectValueDetail[] = [];
  const heat: EffectValueDetail[] = [];
  const generalMultiplicativeEffects: ProductStatEffect[] = [];
  const multiplicativeCritDamageEffects: ProductStatEffect[] = [];
  const removeConditionalStats = (sources: readonly StatContribution[], base?: StatContribution): StatContribution[] => {
    const ordinary: StatContribution[] = [];
    // 基礎屬性永遠排在裝備之前，與裝備使用相同的條件屬性分流規則。
    if (base) append(base);
    for (let i = 0; i < sources.length; i++) append(sources[i]);
    return ordinary;

    function append(source: StatContribution) {
      const values = source.stats;
      // 只有純一般屬性會保留原物件。含條件或乘算的來源仍逐件拆分。
      if (ordinary.length && ordinary[ordinary.length - 1].stats === values) {
        ordinary.push(source);
        return;
      }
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
      lowerwearB: groups.lowerwearAlternativeEnabled === false ? [] : removeConditionalStats(groups.lowerwearB),
      lowerwearAlternativeEnabled: groups.lowerwearAlternativeEnabled,
      conditionalDamage: { stronger, heat },
    },
    generalMultiplicativeEffects,
    multiplicativeCritDamageEffects,
  } satisfies PreparedCharacterAttributeInput;
}

export function aggregateConditionalSources(
  sources: readonly EffectValueDetail[],
  label: string,
): { totalPct: number; sources: readonly EffectValueDetail[] } {
  let total = 0;
  const ids = sources.length > 1 ? new Set<string>() : undefined;
  for (let i = 0; i < sources.length; i++) {
    const source = sources[i];
    if (!source.sourceId.trim()) {
      throw new TypeError(`${label} sourceId must be a non-empty string.`);
    }
    if (ids?.has(source.sourceId)) {
      throw new TypeError(`${label} sourceId duplicates ${source.sourceId}.`);
    }
    ids?.add(source.sourceId);
    if (!Number.isFinite(source.valuePct)) throw new TypeError(`${label}.${source.sourceId}.valuePct must be a finite number.`);
    total += source.valuePct;
  }
  return { totalPct: snapToInteger(total), sources: sources.slice() };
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
  const dual = input.lowerwearAlternativeEnabled !== false;
  // 單下衣仍檢查另一套的輸入，但不建立不會顯示或加總的明細。
  collectSources(input.lowerwearB, byKey, "lowerwearB", dual);
  const stats: Record<string, AggregatedAttributeDetail> = {};
  for (let i = 0; i < input.rules.length; i++) {
    const rule = input.rules[i];
    const key = rule.key;
    const sources = byKey.get(key);
    if (!sources) continue;
    stats[key] = aggregateStat(rule, dual, sources.sharedSources ?? [], sources.lowerwearA ?? [], sources.lowerwearB ?? []);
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

function statTotals(sharedTotal: number, lowerwearA: number, lowerwearB: number, dual: boolean, cap?: number,
  totals = { lowerwearAverage: 0, totalBeforeCap: 0, finalTotal: 0 }) {
  const lowerwearAverage = dual ? (lowerwearA + lowerwearB) / 2 : lowerwearA;
  const total = sharedTotal + lowerwearAverage;
  const totalBeforeCap = cap === undefined ? snapToInteger(total) : snapToBoundary(total, cap);
  const finalTotal = cap === undefined ? totalBeforeCap
    : dual ? capLowerwearTotals({ sharedTotal, lowerwearA, lowerwearB }, cap).average : Math.min(cap, totalBeforeCap);
  totals.lowerwearAverage = lowerwearAverage;
  totals.totalBeforeCap = totalBeforeCap;
  totals.finalTotal = finalTotal;
  return totals;
}

/** Appending a shared source leaves both lowerwear sums unchanged. */
export function sharedTrialTotal(detail: AggregatedAttributeDetail, dual: boolean, delta: number): number {
  return statTotals(detail.sharedTotal + delta, detail.lowerwearA, detail.lowerwearB, dual, detail.cap).finalTotal;
}

function updateStatTotals(detail: AggregatedAttributeDetail, dual: boolean) {
  statTotals(detail.sharedTotal, detail.lowerwearA, detail.lowerwearB, dual, detail.cap, detail);
  return detail;
}

/** 反覆替換共用來源時沿用兩套下衣的加總。回傳的試算明細只供當次讀取，原始明細不變。 */
export function prepareSharedStatTrial(detail: AggregatedAttributeDetail, dual: boolean) {
  const trial = { ...detail };
  return (sources: readonly EffectValueDetail[]) => {
    trial.sharedSources = sources;
    trial.sharedTotal = sumDetails(sources);
    return updateStatTotals(trial, dual);
  };
}

export function aggregateStat(rule: AttributeRule, dual: boolean, sharedSources: readonly EffectValueDetail[],
  lowerwearASources: readonly EffectValueDetail[], lowerwearBSources: readonly EffectValueDetail[]): AggregatedAttributeDetail {
  const sharedTotal = sumDetails(sharedSources);
  const lowerwearA = sumDetails(lowerwearASources);
  const lowerwearB = sumDetails(lowerwearBSources);
  const cap = rule.cap?.value;
  const detail: AggregatedAttributeDetail = {
    key: rule.key, sharedSources, lowerwearASources, lowerwearBSources, sharedTotal, lowerwearA, lowerwearB,
    lowerwearAverage: 0, totalBeforeCap: 0, finalTotal: 0,
  };
  if (cap !== undefined) detail.cap = cap;
  return updateStatTotals(detail, dual);
}

/** 只用於尚未交付的彙總結果。武器基礎值排在最後，沿用未套用上限的各組加總。 */
export function appendWeaponAttack(detail: AggregatedAttributeDetail, dual: boolean, source: EffectValueDetail) {
  detail.sharedSources = detail.sharedSources.concat(source);
  detail.sharedTotal += source.valuePct;
  updateStatTotals(detail, dual);
}

/** Validate the ordinary inputs, then resolve only the preliminary stat required by weapon-base attack. */
export function aggregatePreliminaryAttackLevel(input: CharacterAttributeInput): number {
  return aggregateCharacterAttributes(input, new Set(['attackLevel'])).stats.attackLevel?.finalTotal ?? 0;
}
