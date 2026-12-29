import type { SupportRank } from "./types.ts";

/** Resolve round-off at a known decision boundary without rounding intermediate game values. */
export function snapToBoundary(value: number, boundary: number): number {
  const tolerance = 16 * Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(boundary));
  return Number.isFinite(tolerance) && Math.abs(value - boundary) <= tolerance ? boundary : value;
}

export function multiplyBonuses(values: number[]): number {
  return values.reduce((result, bonus) => result * (1 + bonus), 1);
}

/** Independent reductions act on the remaining fraction of defense or damage. */
function combineReductions(values: readonly number[]): number {
  return 1 - values.reduce((remaining, amount) => remaining * (1 - amount), 1);
}

export { combineReductions as combineDefenseBreak, combineReductions as combineShield };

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
