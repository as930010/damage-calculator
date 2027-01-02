import { combineDefenseRates, requireDefenseRate } from './battle-defense.ts';
import { snapToBoundary } from './precision.ts';
import type { FinalDamageInput, FinalDamageResult } from "./types.ts";

function requireFiniteInputs(input: FinalDamageInput): void {
  for (const key in input) {
    if (Object.hasOwn(input, key) && !Number.isFinite(input[key as keyof FinalDamageInput])) {
      throw new TypeError(`Final damage input ${key} must be a finite number.`);
    }
  }
}

function ratio(pct: number): number {
  return pct / 100;
}

/** 批次試算只取數值，仍使用相同的輸入檢查、公式與乘算順序。 */
export function calculateFinalDamage(input: FinalDamageInput, mode: 'value'): number;
export function calculateFinalDamage(input: FinalDamageInput): FinalDamageResult;
export function calculateFinalDamage(input: FinalDamageInput, mode?: 'value'): FinalDamageResult | number {
  requireFiniteInputs(input);

  const extremizedBase =
    (input.lowerDamage +
      (input.upperDamage - input.lowerDamage) * input.extremizationRate) /
      2 +
    input.upperDamage / 2;
  const critFactor =
    input.critRate *
      (ratio(input.critDamagePct) +
        ratio(input.classCritDamagePassivePct) +
        input.multiplicativeCritDamageOffset) +
    (1 - input.critRate);
  const transcendenceSharePct = input.transcendenceSkillDamageSharePct ?? 100;
  if (!Number.isFinite(transcendenceSharePct) || transcendenceSharePct < 0 || transcendenceSharePct > 100) {
    throw new RangeError("Transcendence skill damage share must be between 0 and 100.");
  }
  const strongSharePct = 100 - transcendenceSharePct;
  const transcendenceFactor = 1 + ratio(input.transcendenceSkillDamagePct);
  const strongFactor = 1 + ratio(input.strongSkillDamagePct);
  const combinedSkillDamageFactor =
    transcendenceFactor * ratio(transcendenceSharePct) +
    strongFactor * ratio(strongSharePct);
  const bossDamage = 1 + ratio(input.bossDamagePct);
  const polarization = 1 + ratio(input.polarizationPct);
  const allSkillDamage = 1 + ratio(input.allSkillDamagePct);
  const bleedDamage = 1 + ratio(input.bleedDamagePct);
  const fullHealthKillDamage = 1 + ratio(input.fullHealthKillDamagePct);

  const strongerFactor = 1 + ratio(input.strongerPct);
  const heatFactor = 1 + ratio(input.heatPct);
  if (input.bossHighHealthShare !== undefined && input.bossHighHealthShare !== 0 && input.bossHighHealthShare !== 1) {
    throw new RangeError('Boss health condition must select the high or low HP range.');
  }
  if ((input.bossHighHealthShare !== 0 && strongerFactor === 0) || (input.bossHighHealthShare !== 1 && heatFactor === 0)) {
    throw new RangeError("Conditional damage source denominator is zero.");
  }
  let conditionalFactor: number;
  if (input.bossHighHealthShare === 1) conditionalFactor = strongerFactor;
  else if (input.bossHighHealthShare === 0) conditionalFactor = heatFactor;
  else {
    const conditionalDenominator = 0.5 / strongerFactor + 0.5 / heatFactor;
    if (conditionalDenominator === 0) throw new RangeError("Conditional damage denominator is zero.");
    conditionalFactor = 1 / conditionalDenominator;
  }

  const adaptationFactor = snapToBoundary(
    1 - ratio(input.stageAdaptabilityPenaltyPct) +
    ratio(input.adaptabilityPct) +
    ratio(input.superAdaptabilityPct), 0);
  const equipmentRate = snapToBoundary(ratio(input.defenseIgnorePct), 1);
  const externalRate = input.externalDefenseBreakRate ?? 0;
  const defenseIgnoreAdditive = input.defenseIgnoreAdditive ?? 0;
  const effectiveRate = combineDefenseRates(equipmentRate, externalRate, defenseIgnoreAdditive);
  const bossDefenseRate = requireDefenseRate(ratio(input.enemyDefensePct), 'Boss 防禦');
  const defenseDenominator = 1 - bossDefenseRate * effectiveRate;
  if (defenseDenominator === 0) {
    throw new RangeError("Defense factor denominator is zero.");
  }
  const defenseFactor = 1 / defenseDenominator;

  const finalDamage =
    extremizedBase *
    critFactor *
    bossDamage *
    polarization *
    combinedSkillDamageFactor *
    allSkillDamage *
    bleedDamage *
    fullHealthKillDamage *
    conditionalFactor *
    input.generalMultiplicativeDamage *
    adaptationFactor *
    defenseFactor;

  if (!Number.isFinite(finalDamage)) {
    throw new RangeError("Final damage produced a non-finite value.");
  }
  if (mode === 'value') return finalDamage;

  return {
    extremizedBase,
    critFactor,
    damageFactors: {
      bossDamage, polarization, skillDamage: combinedSkillDamageFactor, allSkillDamage, bleedDamage, fullHealthKillDamage,
    },
    skillDamageWeighting: {
      transcendenceSharePct,
      strongSharePct,
      transcendenceFactor,
      strongFactor,
      combinedFactor: combinedSkillDamageFactor,
    },
    conditionalFactor,
    adaptationFactor,
    defenseFactor,
    ...(externalRate === 0 && defenseIgnoreAdditive === 0 ? {} : { defenseContext: { equipmentRate, externalRate, effectiveRate, bossDefenseRate,
      ...(defenseIgnoreAdditive === 0 ? {} : { defenseIgnoreAdditive, adjustedEquipmentRate: snapToBoundary(equipmentRate + defenseIgnoreAdditive, 1) }) } }),
    finalDamage,
  };
}
