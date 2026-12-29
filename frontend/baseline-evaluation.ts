import type { GameData } from './data.ts';
import type { LoadoutState } from './state.ts';
import { evaluateLoadout } from './projection.ts';
import { freezeSnapshot, isSealedBaseline } from './history.ts';

// Compare against a detached input. Field order is irrelevant, but missing fields,
// undefined, non-finite numbers and signed zero must remain distinguishable.
function sameInput(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key) ||
      !sameInput((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])) return false;
  }
  return true;
}

/** One detached baseline result. A new data load/parameter revision must use a new token. */
export function createBaselineEvaluationCache() {
  let last: { data: GameData; revision: unknown; baseline: LoadoutState;
    externalDefenseBreakRate: number | null; defenseIgnoreAdditive: number | null;
    evaluation: ReturnType<typeof evaluateLoadout> } | undefined;
  return {
    clear() { last = undefined; },
    get(data: GameData, baseline: LoadoutState | null, revision: unknown, externalDefenseBreakRate: number | null = 0, defenseIgnoreAdditive: number | null = 0) {
      if (!baseline) { last = undefined; return null; }
      if (!last || last.data !== data || last.revision !== revision ||
        !Object.is(last.externalDefenseBreakRate, externalDefenseBreakRate) ||
        !Object.is(last.defenseIgnoreAdditive, defenseIgnoreAdditive) || !sameInput(last.baseline, baseline)) {
        const evaluation = freezeSnapshot(structuredClone(evaluateLoadout(data, baseline, false, false, externalDefenseBreakRate, defenseIgnoreAdditive)));
        last = { data, revision, baseline: isSealedBaseline(baseline) ? baseline : structuredClone(baseline),
          externalDefenseBreakRate, defenseIgnoreAdditive, evaluation };
      }
      return last.evaluation;
    },
  };
}
