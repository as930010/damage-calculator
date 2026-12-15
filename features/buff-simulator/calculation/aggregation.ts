import type { EffectValues, SupportRank } from "./types.ts";

const value = (effects: EffectValues, key: keyof EffectValues): number =>
  effects[key] ?? 0;

// The team simulator is built independently. Only absorb round-off at a rule boundary.
export function snapToBoundary(value: number, boundary: number): number {
  const tolerance = 16 * Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(boundary));
  return Number.isFinite(tolerance) && Math.abs(value - boundary) <= tolerance ? boundary : value;
}

export function multiplyBonuses(values: number[]): number {
  return values.reduce((result, bonus) => result * (1 + bonus), 1);
}

export function combineDefenseBreak(values: number[]): number {
  return 1 - values.reduce((remaining, amount) => remaining * (1 - amount), 1);
}

export function combineShield(values: number[]): number {
  return 1 - values.reduce((remaining, amount) => remaining * (1 - amount), 1);
}

export function sumEffects(values: number[]): number {
  const total = values.reduce((sum, amount) => sum + amount, 0);
  return snapToBoundary(total, Math.round(total));
}

export function rankSupport(values: number[]): SupportRank {
  const count = sumEffects(values);
  if (count === 1) return "has";
  if (count === 2) return "good";
  if (count >= 3) return "strong";
  return "none";
}

export function cappedMultiplicativeBonus(values: number[], cap: number): number {
  return Math.min(cap, snapToBoundary(multiplyBonuses(values) - 1, cap));
}

export function collectValues(
  members: EffectValues[],
  options: EffectValues[],
  key: keyof EffectValues,
): number[] {
  return [...members, ...options].map((effects) => value(effects, key));
}
