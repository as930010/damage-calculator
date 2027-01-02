import type { CombatAttribute, PercentEffect } from "./types.ts";

export type CombatRateSourceRule =
  | {
      id: string;
      attributes: readonly CombatAttribute[];
      method: "multiplicative";
      valueSource: { kind: "parameter"; key: string };
      condition?: { selectionKey: string; equals: string };
    }
  | {
      id: string;
      attributes: readonly CombatAttribute[];
      method: "multiplicative";
      valueSource: {
        kind: "enhancementText";
        inputFieldId: string;
        bonusPct: number;
        note?: string;
      };
      condition?: { selectionKey: string; equals: string };
    };

export interface CombatRateSourceRulesDocument {
  schemaVersion: 2;
  sources: readonly CombatRateSourceRule[];
}

export interface ResolvedCombatRateSources {
  critRate: readonly PercentEffect[];
  extremization: readonly PercentEffect[];
}

export interface CombatRateSourceValues {
  parameters: Readonly<Record<string, number>>;
  selections: Readonly<Record<string, string | number | null | undefined>>;
}

const enhancementDigits = /[0-9]+/;
function resolveRuleValue(rule: CombatRateSourceRule, values: CombatRateSourceValues): number {
  if (rule.valueSource.kind === "parameter") {
    const value = values.parameters[rule.valueSource.key];
    if (value === undefined || !Number.isFinite(value)) {
      throw new RangeError("Missing finite combat-rate parameter: " + rule.valueSource.key);
    }
    return value;
  }

  const raw = values.selections[rule.valueSource.inputFieldId];
  const text = String(raw ?? "");
  if (text.trim() === "") {
    throw new RangeError("Missing enhancement selection: " + rule.valueSource.inputFieldId);
  }
  const levelText = enhancementDigits.exec(text)?.[0];
  if (levelText === undefined) {
    throw new RangeError("No enhancement level found in " + rule.valueSource.inputFieldId + ": " + raw);
  }
  const level = Number(levelText);
  if (!Number.isSafeInteger(level) || !Number.isFinite(rule.valueSource.bonusPct)) {
    throw new TypeError("Invalid enhancement rate source: " + rule.id);
  }
  return level + rule.valueSource.bonusPct;
}

// 通常只有幾個來源，直接比對前面的代碼。長清單才建立索引，避免逐項回查。
export function rateSourceIndex(sources: readonly unknown[]) {
  return sources.length > 8 ? new Set<string>() : undefined;
}

export function repeatedRateSource<K extends string>(sources: readonly Record<K, string>[], i: number,
  key: K, seen: Set<string> | undefined): boolean {
  const id = sources[i][key];
  if (seen) {
    if (seen.has(id)) return true;
    seen.add(id);
    return false;
  }
  for (let j = 0; j < i; j++) if (sources[j][key] === id) return true;
  return false;
}

/** Resolve multiplicative rate sources from JSON and simulator inputs. */
export function resolveCombatRateSources(
  document: CombatRateSourceRulesDocument,
  values: CombatRateSourceValues,
): ResolvedCombatRateSources {
  return mapCombatRateSources(document, values, ({ id, method }, valuePct) => ({ id, method, valuePct }));
}

/** 配裝試算可直接產生含來源代碼的明細，公開查詢仍沿用原本的欄位。 */
export function mapCombatRateSources<T>(
  document: CombatRateSourceRulesDocument,
  values: CombatRateSourceValues,
  makeEffect: (rule: CombatRateSourceRule, valuePct: number) => T,
) {
  if (document.schemaVersion !== 2) throw new TypeError("Unsupported combat-rate source rules.");
  const result: Record<CombatAttribute, T[]> = { critRate: [], extremization: [] };
  const ids = rateSourceIndex(document.sources);
  for (let i = 0; i < document.sources.length; i++) {
    const rule = document.sources[i];
    if (!rule.id.trim()) throw new TypeError("Combat-rate source id must not be empty.");
    if (repeatedRateSource(document.sources, i, "id", ids)) throw new TypeError("Duplicate combat-rate source id: " + rule.id);
    if (rule.condition && values.selections[rule.condition.selectionKey] !== rule.condition.equals) continue;
    const valuePct = resolveRuleValue(rule, values);
    if (!Number.isFinite(valuePct)) throw new TypeError(rule.id + " must resolve to a finite percentage.");
    for (let j = 0; j < rule.attributes.length; j++) {
      result[rule.attributes[j]].push(makeEffect(rule, valuePct));
    }
  }
  return result;
}
