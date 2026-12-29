// The simulator also builds on its own, so the common boundary rule lives with its arithmetic.
import { snapToBoundary } from '../features/buff-simulator/calculation/aggregation.ts';
export { snapToBoundary };

export function snapToInteger(value: number): number {
  return snapToBoundary(value, Math.round(value) || 0);
}

export function relativeGain(after: number, before: number): number {
  return snapToBoundary(after / before, 1) - 1;
}
