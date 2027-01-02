import type {
  CalculationMethod,
  ClassCombatEffectProfile,
  ClassCombatEffectsDocument,
  CombatAttribute,
  PercentEffect,
  ResolvedPercentEffect,
} from "./types.ts";

const METHODS = new Set<CalculationMethod>([
  "diminishing",
  "multiplicative",
  "nonDiminishing",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEffectList(value: unknown, context: string, methods: Record<CalculationMethod, string>): PercentEffect[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${context} 請用 [ ] 列出效果，沒有加成時填 []。`);
  }

  const seenIds = new Set<string>();
  return value.map((entry, index) => {
    const itemContext = `${context} 第 ${index + 1} 筆`;
    if (!isRecord(entry)) {
      throw new TypeError(`${itemContext} 請用 { } 填寫 id、method 和 valuePct。`);
    }

    const { id, method, valuePct } = entry;
    if (typeof id !== "string" || id.trim() === "") {
      throw new TypeError(`${itemContext} 的效果代碼 id 不可留空。`);
    }
    if (seenIds.has(id)) {
      throw new TypeError(`${itemContext} 的效果代碼 id「${id}」與前面的效果重複。請核對新增項目的代碼。`);
    }
    seenIds.add(id);

    if (typeof method !== "string" || !METHODS.has(method as CalculationMethod)) {
      const choices = [...METHODS].map(key => `${key}（${methods[key]}）`).join('、');
      throw new TypeError(`${itemContext} 的計算方式 method 請選填其中一種：${choices}。`);
    }
    if (typeof valuePct !== "number" || !Number.isFinite(valuePct)) {
      throw new TypeError(`${itemContext} 的加成 valuePct 請填數字。例如 15% 填 15，不加引號或百分號。`);
    }

    return { id, method: method as CalculationMethod, valuePct };
  });
}

function parseProfile(value: unknown, context: string, methods: Record<CalculationMethod, string>): ClassCombatEffectProfile {
  if (!isRecord(value)) {
    throw new TypeError(`${context} 請用 { } 填寫職業資料。`);
  }

  return {
    critRate: parseEffectList(value.critRate, `${context} 致命一擊 critRate`, methods),
    extremization: parseEffectList(value.extremization, `${context} 極大化 extremization`, methods),
  };
}

/** Parse and validate the static class effect JSON before calculation begins. */
export function parseClassCombatEffects(value: unknown): ClassCombatEffectsDocument {
  if (!isRecord(value)) {
    throw new TypeError("職業資料請用 { } 包住。");
  }
  if (value.schemaVersion !== 2) {
    throw new TypeError("職業資料版本 schemaVersion 應為 2。");
  }
  if (!isRecord(value.methods)) {
    throw new TypeError("請用 { } 填寫計算方式 methods。");
  }
  const methods = {} as Record<CalculationMethod, string>;
  for (const method of METHODS) {
    const label = value.methods[method];
    if (typeof label !== "string" || label.trim() === "") {
      throw new TypeError(`計算方式 methods.${method} 的顯示名稱不可留空。`);
    }
    methods[method] = label;
  }
  if (!isRecord(value.classes)) {
    throw new TypeError("找不到有效的職業清單 classes。");
  }

  const classes: Record<string, ClassCombatEffectProfile> = {};
  for (const [classId, profile] of Object.entries(value.classes)) {
    if (classId.trim() === "") {
      throw new TypeError("職業代碼不可留空。");
    }
    classes[classId] = parseProfile(profile, `職業「${classId}」`, methods);
  }

  let classCodeAliases: Record<string, string> | undefined;
  if (value.classCodeAliases !== undefined) {
    if (!isRecord(value.classCodeAliases)) {
      throw new TypeError("classCodeAliases must be an object when provided.");
    }
    classCodeAliases = {};
    for (const [alias, target] of Object.entries(value.classCodeAliases)) {
      if (alias.trim() === "" || typeof target !== "string" || target.trim() === "") {
        throw new TypeError("Class code aliases must map non-empty strings to non-empty strings.");
      }
      classCodeAliases[alias] = target;
    }
  }

  const document: ClassCombatEffectsDocument = {
    schemaVersion: 2,
    methods,
    ...(classCodeAliases ? { classCodeAliases } : {}),
    classes,
  };
  for (const alias of Object.keys(classCodeAliases ?? {})) {
    resolveClassId(document, alias);
  }
  return document;
}

/** Resolve known abbreviations without guessing unknown class codes. */
export function resolveClassId(
  document: ClassCombatEffectsDocument,
  requestedClassId: string,
): string {
  let visited: Set<string> | undefined;
  let current = requestedClassId;

  while (document.classCodeAliases?.[current]) {
    visited ??= new Set<string>();
    if (visited.has(current)) {
      throw new Error(`Class code alias cycle detected at ${current}.`);
    }
    visited.add(current);
    current = document.classCodeAliases[current];
  }

  if (!document.classes[current]) {
    throw new Error(`No combat effect profile is configured for class ${requestedClassId}.`);
  }
  return current;
}

/**
 * Return class effects with composite source IDs. Effects sharing a method are
 * intentionally kept as separate entries so each passive remains traceable.
 */
export function getClassEffects(
  document: ClassCombatEffectsDocument,
  requestedClassId: string,
  attribute: CombatAttribute,
): readonly ResolvedPercentEffect[] {
  const classId = resolveClassId(document, requestedClassId);
  return profileEffects(document.classes[classId], classId, attribute);
}

/** 同一職業的致命與極大化共用已確認的代碼及被動資料。 */
export function profileEffects(profile: ClassCombatEffectProfile, classId: string, attribute: CombatAttribute,
  other?: readonly ResolvedPercentEffect[]): ResolvedPercentEffect[] {
  const effects = profile[attribute];
  const result = new Array<ResolvedPercentEffect>(effects.length + (other?.length ?? 0));
  for (let i = 0; i < effects.length; i++) {
    const effect = effects[i];
    result[i] = { ...effect, sourceId: `${classId}:${attribute}:${effect.id}` };
  }
  // 職業效果在前，裝備和額外效果在後。只寫入本次計算的清單。
  if (other) {
    for (let i = 0; i < other.length; i++) result[effects.length + i] = other[i];
  }
  return result;
}
