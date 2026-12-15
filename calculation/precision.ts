/** Resolve round-off at a known decision boundary without rounding intermediate game values. */
export function snapToBoundary(value: number, boundary: number): number {
  const tolerance = 16 * Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(boundary));
  return Number.isFinite(tolerance) && Math.abs(value - boundary) <= tolerance ? boundary : value;
}

export function snapToInteger(value: number): number {
  return snapToBoundary(value, Math.round(value) || 0);
}

export function relativeGain(after: number, before: number): number {
  return snapToBoundary(after / before, 1) - 1;
}
