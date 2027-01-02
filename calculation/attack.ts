import type {
  AttackParametersDocument,
  AttackCalculationInput,
  AttackCalculationResult,
  ClassAttackCoefficients,
  ResolvedAttackParameters,
} from "./types.ts";
import { snapToInteger } from "./precision.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate attack coefficients and enhancement multipliers loaded from JSON. */
export function parseAttackParameters(value: unknown): AttackParametersDocument {
  if (!isRecord(value) || value.schemaVersion !== 2) {
    throw new TypeError("Unsupported attack parameters document.");
  }
  if (!isRecord(value.classes) || Object.keys(value.classes).length === 0) {
    throw new TypeError("Attack parameters must include class coefficients.");
  }
  const classes: Record<string, ClassAttackCoefficients> = {};
  for (const [classId, raw] of Object.entries(value.classes)) {
    if (!classId.trim() || !isRecord(raw)) {
      throw new TypeError("Class attack coefficient entries must be keyed objects.");
    }
    const { physical, magical } = raw;
    if (
      typeof physical !== "number" || !Number.isFinite(physical) ||
      typeof magical !== "number" || !Number.isFinite(magical)
    ) {
      throw new TypeError(`Class ${classId} must have finite physical and magical coefficients.`);
    }
    classes[classId] = { physical, magical };
  }

  if (!isRecord(value.weaponEnhancementFactors)) {
    throw new TypeError("weaponEnhancementFactors must be an object.");
  }
  const weaponEnhancementFactors: Record<string, number> = {};
  for (const [level, factor] of Object.entries(value.weaponEnhancementFactors)) {
    if (!/^\d+$/.test(level) || typeof factor !== "number" || !Number.isFinite(factor)) {
      throw new TypeError("Weapon enhancement entries must map integer levels to finite factors.");
    }
    weaponEnhancementFactors[level] = factor;
  }

  return { schemaVersion: 2, classes, weaponEnhancementFactors };
}

/** Resolve class attack coefficients and the weapon enhancement multiplier. */
export function resolveAttackParameters(
  document: AttackParametersDocument,
  classId: string,
  weaponEnhancementLevel: number,
  weaponAttackLevelOffset?: number,
): ResolvedAttackParameters {
  const profile = document.classes[classId];
  if (!profile) {
    throw new Error(`No attack coefficient profile is configured for ${classId}.`);
  }
  if (!Number.isInteger(weaponEnhancementLevel)) {
    throw new TypeError("weaponEnhancementLevel must be an integer.");
  }
  const weaponEnhancementFactor = document.weaponEnhancementFactors[String(weaponEnhancementLevel)];
  if (weaponEnhancementFactor === undefined) {
    throw new Error(`No weapon enhancement factor is configured for Lv.${weaponEnhancementLevel}.`);
  }
  return {
    physicalClassCoefficient: profile.physical,
    magicalClassCoefficient: profile.magical,
    weaponEnhancementFactor,
    ...(weaponAttackLevelOffset === undefined ? {} : { weaponAttackLevelOffset }),
  };
}

function requireFiniteInputs(input: AttackCalculationInput): void {
  for (const key in input) {
    if (key === "attackType" || !Object.hasOwn(input, key)) continue;
    if (!Number.isFinite(input[key as keyof AttackCalculationInput])) {
      throw new TypeError(`Attack calculation input ${key} must be a finite number.`);
    }
  }
  if (input.attackType !== "physical" && input.attackType !== "magical") {
    throw new TypeError("attackType must be physical or magical.");
  }
}

function floorMath(value: number): number {
  return Math.floor(snapToInteger(value));
}

export type WeaponBaseAttackInput = Pick<AttackCalculationInput,
  "attackLevel" | keyof ResolvedAttackParameters
>;

/** Weapon attack before enhancement and model-specific rounding. */
export function unroundedWeaponAttack(classCoefficient: number, attackLevel: number, weaponAttackLevelOffset = 50): number {
  return 0.85 * classCoefficient - 0.7775 * 400 +
    (0.15 * classCoefficient - 0.0225 * 400) * (99 + attackLevel + weaponAttackLevelOffset) + 0.5;
}

/** Resolve weapon base attacks after all attack-level bonuses are accumulated. */
export function calculateWeaponBaseAttack(input: WeaponBaseAttackInput): {
  physicalAttack: number;
  magicalAttack: number;
} {
  for (const key in input) {
    if (Object.hasOwn(input, key) && !Number.isFinite(input[key as keyof WeaponBaseAttackInput])) {
      throw new TypeError(`Weapon base ${key} must be finite.`);
    }
  }
  const calculate = (classCoefficient: number): number => {
    const classBase = unroundedWeaponAttack(classCoefficient, input.attackLevel, input.weaponAttackLevelOffset);
    const value = floorMath(classBase) * input.weaponEnhancementFactor;
    if (!Number.isFinite(value)) throw new RangeError("Weapon base attack must be finite.");
    return value;
  };
  return {
    physicalAttack: calculate(input.physicalClassCoefficient),
    magicalAttack: calculate(input.magicalClassCoefficient),
  };
}

/** Calculate attack power and damage bounds from resolved game parameters. */
export function calculateAttack(
  input: AttackCalculationInput,
): AttackCalculationResult {
  return calculateAttackWithWeapon(input);
}

/** 配裝彙總已算過武器雙攻時，沿用同一次計算的結果。 */
export function calculateAttackWithWeapon(
  input: AttackCalculationInput,
  preparedWeapon?: ReturnType<typeof calculateWeaponBaseAttack>,
): AttackCalculationResult {
  requireFiniteInputs(input);

  // Apply weapon enhancement after rounding down each class base attack.
  const weaponBase = preparedWeapon ?? calculateWeaponBaseAttack({
    attackLevel: input.attackLevel,
    physicalClassCoefficient: input.physicalClassCoefficient,
    magicalClassCoefficient: input.magicalClassCoefficient,
    weaponEnhancementFactor: input.weaponEnhancementFactor,
    ...(input.weaponAttackLevelOffset === undefined ? {} : { weaponAttackLevelOffset: input.weaponAttackLevelOffset }),
  });
  return applyAttackBonuses({
    attackType: input.attackType,
    selectedAttack: input.attackType === "physical" ? input.physicalAttack : input.magicalAttack,
    weaponPhysicalAttack: weaponBase.physicalAttack,
    weaponMagicalAttack: weaponBase.magicalAttack,
  }, input.doubleAttackPct, input.skillTypeAttackPct);
}

/** Percentage-only trials keep the selected attack and enhanced weapon unchanged. */
export function applyAttackBonuses(
  base: Pick<AttackCalculationResult, "attackType" | "selectedAttack" | "weaponPhysicalAttack" | "weaponMagicalAttack">,
  doubleAttackPct: number, skillTypeAttackPct: number,
): AttackCalculationResult {
  const { attackType, selectedAttack, weaponPhysicalAttack, weaponMagicalAttack } = base;
  const doubleAttackFactor = 1 + doubleAttackPct / 100;
  const skillTypeAttackFactor = 1 + skillTypeAttackPct / 100;
  const selectedWeaponBaseAttack = attackType === "physical" ? weaponPhysicalAttack : weaponMagicalAttack;

  const attackPower = floorMath(
    selectedAttack * doubleAttackFactor * skillTypeAttackFactor,
  );
  const lowerDamage = floorMath(
    (selectedAttack * skillTypeAttackFactor - 0.55 * selectedWeaponBaseAttack) *
      doubleAttackFactor,
  );
  const upperDamage = floorMath(
    (selectedAttack * skillTypeAttackFactor + 0.55 * selectedWeaponBaseAttack) *
      doubleAttackFactor,
  );

  const result = { attackType, selectedAttack, attackPower, weaponPhysicalAttack, weaponMagicalAttack, lowerDamage, upperDamage };
  for (const key in result) {
    if (key !== "attackType" && Object.hasOwn(result, key) && !Number.isFinite(result[key as keyof AttackCalculationResult])) {
      throw new RangeError(`Attack calculation produced non-finite ${key}.`);
    }
  }
  return result;
}
