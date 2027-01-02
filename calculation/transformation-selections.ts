import type { WeaponTransformationDocument, WeaponTransformationRule } from './weapon-transformations.ts';

export const UNRELATED_TRANSFORMATION = '無關傷害';
export interface TransformationSelection { choice: string; roll: number | null }

function lastRollIndex(rule: WeaponTransformationRule): number {
  return Math.round((rule.maxRoll - rule.minRoll) / rule.step);
}

function rollAt(rule: WeaponTransformationRule, index: number): number {
  return (rule.minRoll * 10 + index * rule.step * 10) / 10;
}

export function transformationRolls(rule: WeaponTransformationRule): number[] {
  return Array.from({ length: lastRollIndex(rule) + 1 }, (_, i) => rollAt(rule, i));
}

/** Stored percentages are fractions; levels are unscaled numeric values. */
export function validTransformationValue(rule: WeaponTransformationRule, raw: unknown): boolean {
  if (typeof raw !== 'number' && typeof raw !== 'string') return false;
  if (typeof raw === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim())) return false;
  const roll = Number(raw) * rule.valueMultiplier;
  if (!Number.isFinite(roll)) return false;
  // 檔位等距，只需比對最近一檔。沿用選單的計算方式，保留舊存檔的小數容差。
  const index = Math.round((roll - rule.minRoll) / rule.step);
  return index >= 0 && index <= lastRollIndex(rule) && Math.abs(rollAt(rule, index) - roll) <= 1e-8;
}

function ruleForChoice(rules: readonly WeaponTransformationRule[], choice: string) {
  // 沒有現成索引時，四個欄位直接查表即可。與 Map 一樣採用最後一筆。
  for (let i = rules.length - 1; i >= 0; i--) {
    if (rules[i].choice === choice) return rules[i];
  }
}

export function normalizeTransformationValues(document: WeaponTransformationDocument,
  values: Record<string, unknown>, rules?: ReadonlyMap<string, WeaponTransformationRule>,
  writableValues?: () => Record<string, unknown>): { fields: string[]; messages: string[]; changed: boolean } {
  const fields: string[] = [], messages: string[] = [];
  let normalizedUnrelated = false;
  for (let index = 0; index < document.slots.length; index++) {
    const slot = document.slots[index];
    const choice = String(values[slot.choiceField] ?? '');
    const raw = values[slot.valueField];
    if (choice === UNRELATED_TRANSFORMATION) {
      if (raw !== 0) {
        if (writableValues) values = writableValues();
        values[slot.valueField] = 0;
        normalizedUnrelated = true;
      }
      continue;
    }
    if (raw === undefined || raw === '') continue;
    const rule = rules ? rules.get(choice) : ruleForChoice(document.rules, choice);
    if (rule && validTransformationValue(rule, raw)) continue;
    if (writableValues) values = writableValues();
    delete values[slot.valueField];
    fields.push(slot.valueField);
    const numeric = Number(raw);
    const display = rule && Number.isFinite(numeric)
      ? String(Number((numeric * rule.valueMultiplier).toFixed(8))) + (rule.valueMultiplier === 1 ? ' 級' : '%') : String(raw);
    const reason = rule ? '不符合 ' + rule.minRoll + '～' + rule.maxRoll + (rule.valueMultiplier === 1 ? ' 級' : '%') + '、步進 ' + rule.step + ' 的有效檔位'
      : '沒有可對應的有效傷害屬性';
    messages.push('武器變換第 ' + (index + 1) + ' 條「' + (rule?.label ?? (choice || '未設定')) + '」的數值 ' + display + ' ' + reason + '，已清空。');
  }
  return { fields, messages, changed: normalizedUnrelated || fields.length > 0 };
}

/** Keep the first effective choice. Blank and explicitly unrelated slots have no roll. */
export function normalizeTransformationSelections(lines: readonly TransformationSelection[]): TransformationSelection[] {
  const used = new Set<string>();
  return lines.map(line => {
    if (!line.choice || line.choice === UNRELATED_TRANSFORMATION) return { choice: line.choice, roll: null };
    if (used.has(line.choice)) return { choice: '', roll: null };
    used.add(line.choice);
    return { ...line };
  });
}
