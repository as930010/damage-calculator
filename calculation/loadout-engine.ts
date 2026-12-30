import { aggregateCharacterAttributes, aggregateStat, prepareCharacterAttributeInput } from "./attribute-aggregation.ts";
import { calculateAttack, calculateWeaponBaseAttack, resolveAttackParameters } from "./attack.ts";
import { calculateCombatRates } from "./engine.ts";
import { updateCriticalPenalty } from "./probability.ts";
import type { CombatRateEngineResult } from "./engine.ts";
import { resolveClassCritDamagePassivePct } from "./class-damage-passives.ts";
import { calculateFinalDamage } from "./final-damage.ts";
import { calculateProductStat } from "./multiplicative.ts";
import type { SimulatorEquipmentContributionGroups } from "./equipment-catalog.ts";
import { resolveCombatRateSources } from "./combat-rate-sources.ts";
import type {
  CombatRateSourceRulesDocument,
  CombatRateSourceValues,
} from "./combat-rate-sources.ts";
import type {
  AttackParametersDocument,
  AttackType,
  AttributeRule,
  CharacterAttributeResult,
  ClassCombatEffectsDocument,
  ClassDamagePassivesDocument,
  FinalDamageInput,
  FinalDamageResult,
  ProductStatEffect,
  ProductStatResult,
  ResolvedPercentEffect,
  StatContribution,
} from "./types.ts";

export interface LoadoutCalculationInput {
  classId: string;
  attackType: AttackType;
  attributeRules: readonly AttributeRule[];
  characterBaseStats: Readonly<Record<string, number>>;
  /** All attribute sources resolved from game data and user selections. */
  sources: SimulatorEquipmentContributionGroups;
  /** Additional products counted separately for each actually worn lowerwear configuration. */
  lowerwearBonusSources?: Readonly<Record<'lowerwearA' | 'lowerwearB', readonly StatContribution[]>>;
  bossHealthCondition?: 'above' | 'below';
  attackParameters: AttackParametersDocument;
  weaponEnhancementLevel: number;
  weaponAttackLevelOffset?: number;
  classCombatEffects: ClassCombatEffectsDocument;
  classDamagePassives: ClassDamagePassivesDocument;
  combatRateSourceRules: CombatRateSourceRulesDocument;
  combatRateSourceValues: CombatRateSourceValues;
  /** Independent sources, excluding class effects, yellow spirit stones and armor enhancement. */
  additionalCritRateEffects?: readonly ResolvedPercentEffect[];
  additionalExtremizationEffects?: readonly ResolvedPercentEffect[];
  targetCritPenaltyPct: number;
  stageAdaptabilityPenaltyPct: number;
  enemyDefensePct: number;
  externalDefenseBreakRate?: number;
  defenseIgnoreAdditive?: number;
  /** Percent of skill damage assigned to transcendence; the strong share is its complement. */
  transcendenceSkillDamageSharePct?: number;
  critDamageProductBasePct: number;
  critDamageProductBaselinePctToSubtract: number;
}

export interface LoadoutCalculationResult {
  attributes: CharacterAttributeResult;
  attack: ReturnType<typeof calculateAttack>;
  combatRates: CombatRateEngineResult;
  generalMultiplicativeDamage: ProductStatResult;
  multiplicativeCritDamage: ProductStatResult;
  classCritDamagePassivePct: number;
  finalDamage: FinalDamageResult;
  /** When present, summary product values are averages; factors on the summary contain common sources only. */
  lowerwearConfigurations?: readonly { configuration: 'lowerwearA' | 'lowerwearB'; result: LoadoutCalculationResult }[];
}

export interface CombatRateCalculationInput {
  classId: string;
  classCombatEffects: ClassCombatEffectsDocument;
  baseCritRatePct: number;
  baseExtremizationPct: number;
  combatRateSourceRules: CombatRateSourceRulesDocument;
  combatRateSourceValues: CombatRateSourceValues;
  additionalCritRateEffects?: readonly ResolvedPercentEffect[];
  additionalExtremizationEffects?: readonly ResolvedPercentEffect[];
  targetCritPenaltyPct: number;
}

/** Use the same final-damage inputs for a loadout and for temporary comparisons. */
export function finalDamageInputs(
  input: LoadoutCalculationInput,
  result: Pick<LoadoutCalculationResult,
    'attributes' | 'attack' | 'combatRates' | 'generalMultiplicativeDamage' | 'multiplicativeCritDamage' | 'classCritDamagePassivePct'>,
): FinalDamageInput {
  const { attributes, attack, combatRates, generalMultiplicativeDamage, multiplicativeCritDamage, classCritDamagePassivePct } = result;
  return {
    lowerDamage: attack.lowerDamage,
    upperDamage: attack.upperDamage,
    critRate: combatRates.critRate.finalRate,
    extremizationRate: combatRates.extremization.finalRate,
    critDamagePct: statTotal(attributes, 'critDamagePct'),
    classCritDamagePassivePct,
    multiplicativeCritDamageOffset: multiplicativeCritDamage.value,
    bossDamagePct: statTotal(attributes, 'bossDamagePct'),
    polarizationPct: statTotal(attributes, 'polarizationPct'),
    transcendenceSkillDamagePct: statTotal(attributes, 'transcendenceSkillDamagePct'),
    strongSkillDamagePct: statTotal(attributes, 'strongSkillDamagePct'),
    transcendenceSkillDamageSharePct: input.transcendenceSkillDamageSharePct ?? 100,
    allSkillDamagePct: statTotal(attributes, 'allSkillDamagePct'),
    bleedDamagePct: statTotal(attributes, 'bleedDamagePct'),
    fullHealthKillDamagePct: statTotal(attributes, 'fullHealthKillDamagePct'),
    strongerPct: attributes.conditionalDamage.strongerPct,
    heatPct: attributes.conditionalDamage.heatPct,
    ...(input.bossHealthCondition ? { bossHighHealthShare: (input.bossHealthCondition === 'above' ? 1 : 0) as 0 | 1 } : {}),
    generalMultiplicativeDamage: generalMultiplicativeDamage.value,
    adaptabilityPct: statTotal(attributes, 'adaptabilityPct'),
    superAdaptabilityPct: statTotal(attributes, 'superAdaptabilityPct'),
    stageAdaptabilityPenaltyPct: input.stageAdaptabilityPenaltyPct,
    enemyDefensePct: input.enemyDefensePct,
    defenseIgnorePct: statTotal(attributes, 'defenseIgnorePct'),
    externalDefenseBreakRate: input.externalDefenseBreakRate ?? 0,
    defenseIgnoreAdditive: input.defenseIgnoreAdditive ?? 0,
  };
}

function statTotal(result: CharacterAttributeResult, key: string): number {
  return result.stats[key]?.finalTotal ?? 0;
}

/** Calculate actual in-combat rates without requiring weapon attack inputs. */
export function calculateLoadoutCombatRates(input: CombatRateCalculationInput): CombatRateEngineResult {
  const resolvedRateSources = resolveCombatRateSources(
    input.combatRateSourceRules,
    input.combatRateSourceValues,
  );
  return calculateCombatRates({
    classId: input.classId,
    classEffects: input.classCombatEffects,
    baseCritRatePct: input.baseCritRatePct,
    baseExtremizationPct: input.baseExtremizationPct,
    otherCritEffects: [
      ...resolvedRateSources.critRate.map((effect) => ({ ...effect, sourceId: effect.id })),
      ...(input.additionalCritRateEffects ?? []),
    ],
    otherExtremizationEffects: [
      ...resolvedRateSources.extremization.map((effect) => ({ ...effect, sourceId: effect.id })),
      ...(input.additionalExtremizationEffects ?? []),
    ],
    targetCritPenaltyPct: input.targetCritPenaltyPct,
  });
}

export type LoadoutAttributeInput = Pick<LoadoutCalculationInput,
  'attributeRules' | 'sources' | 'characterBaseStats' | 'attackParameters' | 'classId' | 'weaponAttackLevelOffset'>
  & { weaponEnhancementLevel?: number };

const defenseKeys = new Set(["defenseIgnorePct", "attackLevel"]);

/** 只讀裝備無視防禦時仍需驗證攻擊力等級與武器，保留無效配裝原有的判定。 */
export function loadoutDefensePercent(input: LoadoutAttributeInput) {
  return prepareAttributes(input, false, true).attributes.stats.defenseIgnorePct?.finalTotal;
}

export function prepareLoadoutAttributes(input: LoadoutAttributeInput, requireWeapon = false) {
  return prepareAttributes(input, requireWeapon, false);
}

/** Resolve preliminary attack modifiers before adding weapon-base attributes. */
function prepareAttributes(input: LoadoutAttributeInput, requireWeapon: boolean, defenseOnly: boolean) {
  const prepared = prepareCharacterAttributeInput(
    input.attributeRules,
    input.sources,
    { sourceId: "character-base", stats: input.characterBaseStats },
  );
  const resolvedAttack = input.weaponEnhancementLevel === undefined && !requireWeapon ? undefined : resolveAttackParameters(
    input.attackParameters,
    input.classId,
    input.weaponEnhancementLevel!,
    input.weaponAttackLevelOffset,
  );
  const attributes = aggregateCharacterAttributes(prepared.attributeInput, defenseOnly ? defenseKeys : undefined);
  if (!resolvedAttack) return { attributes, prepared, resolvedAttack };
  const weapon = {
    sourceId: "weapon-base-attack",
    stats: calculateWeaponBaseAttack({ attackLevel: statTotal(attributes, "attackLevel"), ...resolvedAttack }),
  };
  // Only these two totals depend on the weapon. Append its finite values last,
  // preserving source order, per-lowerwear caps and the full breakdown.
  const stats = defenseOnly ? undefined : { ...attributes.stats };
  for (const key of ["physicalAttack", "magicalAttack"] as const) {
    const rule = input.attributeRules.find(rule => rule.key === key);
    if (!rule) throw new Error(`sharedSources source ${weapon.sourceId} uses unknown stat ${key}.`);
    if (!stats) continue;
    const detail = stats[key];
    stats[key] = aggregateStat(rule, input.sources.lowerwearAlternativeEnabled !== false,
      [...detail.sharedSources, { sourceId: weapon.sourceId, valuePct: weapon.stats[key] }],
      detail.lowerwearASources, detail.lowerwearBSources);
  }
  if (!stats) return { attributes, prepared, resolvedAttack };
  const attributeInput = prepared.attributeInput;
  return { attributes: { ...attributes, stats }, resolvedAttack,
    prepared: { ...prepared, attributeInput: { ...attributeInput, sharedSources: attributeInput.sharedSources.concat(weapon) } },
  };
}

function finishDamage(
  input: LoadoutCalculationInput,
  values: Omit<LoadoutCalculationResult, 'finalDamage' | 'lowerwearConfigurations'>,
  lowerwearConfigurations?: LoadoutCalculationResult['lowerwearConfigurations'],
): LoadoutCalculationResult {
  const finalDamage = calculateFinalDamage(finalDamageInputs(input, values));
  if (!lowerwearConfigurations) return { ...values, finalDamage };
  const [{ result: a }, { result: b }] = lowerwearConfigurations;
  return { ...values, finalDamage: { ...finalDamage,
    finalDamage: (a.finalDamage.finalDamage + b.finalDamage.finalDamage) / 2 }, lowerwearConfigurations };
}

/** Stage and skill weighting do not affect equipped attributes. Both pants use the same combat rates. */
export function updateBattleDamage<T extends LoadoutCalculationInput>(input: T, previous: LoadoutCalculationResult,
  changes: Partial<Pick<LoadoutCalculationInput, 'enemyDefensePct' | 'stageAdaptabilityPenaltyPct' |
    'targetCritPenaltyPct' | 'transcendenceSkillDamageSharePct' | 'externalDefenseBreakRate' | 'defenseIgnoreAdditive'>>) {
  const comparisonInput = { ...input, ...changes };
  const rates = comparisonInput.targetCritPenaltyPct === input.targetCritPenaltyPct
    ? previous.combatRates : { ...previous.combatRates, critRate: updateCriticalPenalty(previous.combatRates.critRate, comparisonInput.targetCritPenaltyPct) };
  const withRates = (result: LoadoutCalculationResult) => result.combatRates === rates ? result : { ...result, combatRates: rates };
  const variants = previous.lowerwearConfigurations?.map(({ configuration, result }) =>
    ({ configuration, result: finishDamage(comparisonInput, withRates(result)) }));
  return { comparisonInput, result: finishDamage(comparisonInput, withRates(previous), variants) };
}

/** External defense only enters the final formula, including each separate lowerwear result. */
export function updateLoadoutDefense<T extends LoadoutCalculationInput>(input: T, previous: LoadoutCalculationResult,
  externalDefenseBreakRate: number, defenseIgnoreAdditive: number) {
  return updateBattleDamage(input, previous, { externalDefenseBreakRate, defenseIgnoreAdditive });
}

/** Preserve already completed rates if a later damage step rejects incomplete input. */
export function evaluatePreparedLoadout(
  input: LoadoutCalculationInput,
  preparation: ReturnType<typeof prepareLoadoutAttributes>,
): { result: LoadoutCalculationResult | null; combatRates: CombatRateEngineResult | null; error?: unknown } {
  const { attributes, prepared, resolvedAttack } = preparation;
  let combatRates: CombatRateEngineResult | null = null;
  try {
    if (!resolvedAttack) throw new RangeError('Loadout damage requires a weapon enhancement selection.');
    const attack = calculateAttack({
      attackType: input.attackType,
      physicalAttack: statTotal(attributes, "physicalAttack"),
      magicalAttack: statTotal(attributes, "magicalAttack"),
      doubleAttackPct: statTotal(attributes, "doubleAttackPct"),
      skillTypeAttackPct: statTotal(attributes, "skillTypeAttackPct"),
      attackLevel: statTotal(attributes, "attackLevel"),
      ...resolvedAttack,
    });
    combatRates = calculateLoadoutCombatRates({
      classId: input.classId,
      classCombatEffects: input.classCombatEffects,
      baseCritRatePct: statTotal(attributes, "critRatePct"),
      baseExtremizationPct: statTotal(attributes, "extremizationPct"),
      combatRateSourceRules: input.combatRateSourceRules,
      combatRateSourceValues: input.combatRateSourceValues,
      additionalCritRateEffects: input.additionalCritRateEffects,
      additionalExtremizationEffects: input.additionalExtremizationEffects,
      targetCritPenaltyPct: input.targetCritPenaltyPct,
    });

    const generalMultiplicativeDamage = calculateProductStat(
      prepared.generalMultiplicativeEffects,
    );
    const multiplicativeCritDamage = calculateProductStat(
      [
        ...prepared.multiplicativeCritDamageEffects,
        { sourceId: "character-base:crit-damage-product", valuePct: input.critDamageProductBasePct },
      ],
      input.critDamageProductBaselinePctToSubtract,
    );
    const classCritDamagePassivePct = resolveClassCritDamagePassivePct(
      input.classDamagePassives,
      input.classId,
    );
    const common = {
      attributes, attack, combatRates, generalMultiplicativeDamage, multiplicativeCritDamage, classCritDamagePassivePct,
    };
    if (!input.lowerwearBonusSources) {
      return { result: finishDamage(input, common), combatRates };
    }
    // Reuse the existing attributes, attack and rates. Only these new bonus products vary.
    const configurations = input.sources.lowerwearAlternativeEnabled === false
      ? ['lowerwearA'] as const : ['lowerwearA', 'lowerwearB'] as const;
    const lowerwearConfigurations = configurations.map(configuration => {
      const bonus = input.lowerwearBonusSources![configuration];
      const variant = {
        ...common,
        generalMultiplicativeDamage: calculateProductStat([
          ...prepared.generalMultiplicativeEffects, ...productEffectsFromSources(bonus, 'multiplicativeDamagePct'),
        ]),
        multiplicativeCritDamage: calculateProductStat([
          ...prepared.multiplicativeCritDamageEffects, ...productEffectsFromSources(bonus, 'multiplicativeCritDamagePct'),
          { sourceId: 'character-base:crit-damage-product', valuePct: input.critDamageProductBasePct },
        ], input.critDamageProductBaselinePctToSubtract),
      };
      return { configuration, result: finishDamage(input, variant) };
    });
    if (lowerwearConfigurations.length === 1) return { result: lowerwearConfigurations[0].result, combatRates };
    const [a, b] = lowerwearConfigurations.map(entry => entry.result);
    const averageProduct = (key: 'generalMultiplicativeDamage' | 'multiplicativeCritDamage'): ProductStatResult => ({
      ...common[key],
      productBeforeBaseline: (a[key].productBeforeBaseline + b[key].productBeforeBaseline) / 2,
      value: (a[key].value + b[key].value) / 2,
    });
    const averaged = { ...common,
      generalMultiplicativeDamage: averageProduct('generalMultiplicativeDamage'),
      multiplicativeCritDamage: averageProduct('multiplicativeCritDamage'),
    };
    return { result: finishDamage(input, averaged, lowerwearConfigurations), combatRates };
  } catch (error) {
    return { result: null, combatRates, error };
  }
}

/** Existing external calculation contract; failures still throw the original error. */
export function calculateLoadout(input: LoadoutCalculationInput): LoadoutCalculationResult {
  const evaluation = evaluatePreparedLoadout(input, prepareLoadoutAttributes(input, true));
  if (!evaluation.result) throw evaluation.error;
  return evaluation.result;
}

export function mergeLoadoutSources(
  ...groups: readonly SimulatorEquipmentContributionGroups[]
): SimulatorEquipmentContributionGroups {
  const explicitModes = new Set(groups.flatMap((group) =>
    group.lowerwearAlternativeEnabled === undefined ? [] : [group.lowerwearAlternativeEnabled],
  ));
  if (explicitModes.size > 1) {
    throw new TypeError("Cannot merge loadout sources with conflicting alternative-lowerwear settings.");
  }
  return {
    shared: groups.flatMap((group) => group.shared),
    lowerwearA: groups.flatMap((group) => group.lowerwearA),
    lowerwearB: groups.flatMap((group) => group.lowerwearB),
    lowerwearAlternativeEnabled: [...explicitModes][0],
  };
}

export function productEffectsFromSources(
  sources: readonly StatContribution[],
  statKey: "multiplicativeDamagePct" | "multiplicativeCritDamagePct",
): ProductStatEffect[] {
  return sources.flatMap((source) => {
    const valuePct = source.stats[statKey];
    return valuePct === undefined ? [] : [{ sourceId: source.sourceId, valuePct }];
  });
}
