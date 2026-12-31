import groups from './legacy-catalog-v3.json' with { type: 'json' };
import type { LoadoutState } from './state.ts';

// Frozen labels from the last name-valued schema, scoped by its published field mapping.
type LegacyNames = Readonly<Partial<Record<string, string>>>;
const emblem = 'Effect.Emblem';
// 原始檔保留歷史陣列。正式包只先提供徽章，首次讀取舊版時才展開完整清單。
type LegacyCatalog = { emblemNames?: LegacyNames; readonly groups: typeof groups };
function catalogSource(source: typeof groups | LegacyCatalog): LegacyCatalog {
  if (!Array.isArray(source)) return source;
  return { emblemNames: source.find(group => group.fields.includes(emblem))?.names, groups: source };
}
const catalog = catalogSource(groups);
let domains: Map<string, LegacyNames> | undefined;

// 新版配裝只需相容預覽版的徽章名稱。讀寫舊版時才建立其他欄位的對照表。
function namesFor(field: string) {
  if (!domains) {
    domains = new Map();
    for (const group of catalog.groups) {
      for (const key of group.fields) domains.set(key, group.names);
    }
  }
  return domains.get(field);
}

function lookup(names: LegacyNames | undefined, label: unknown) {
  return names && typeof label === 'string' && Object.hasOwn(names, label) ? names[label] : undefined;
}

export function legacyCatalogName(field: string, id: string | number) {
  if (id === '') return id;
  const names = namesFor(field);
  if (!names) return id;
  for (const name in names) if (Object.hasOwn(names, name) && names[name] === id) return name;
  throw new RangeError('此欄位無法以舊版名稱匯出：' + field);
}

export function legacyCatalogId(field: string, name: string | number): string | number {
  if (name === '') return name;
  const names = namesFor(field);
  if (!names) return name;
  const id = lookup(names, name);
  if (!id) throw new RangeError('無法辨識舊配裝欄位 ' + field + ' 的選項：' + name);
  return id;
}

type ConversionMode = 'copy' | 'in-place';

/** 在同一次走訪完成複製與轉換。匯出或驗證可傳入清單，記錄並略過無法辨識的欄位。 */
export function upgradeLegacyValues(source: LoadoutState['values'], mode: ConversionMode, omittedFields?: string[]) {
  const values: LoadoutState['values'] = mode === 'in-place' ? source : {};
  for (const field of Object.keys(source)) {
    const value = source[field];
    let id;
    try {
      id = legacyCatalogId(field, value);
    } catch (error) {
      if (!omittedFields) throw error;
      if (values === source) delete values[field];
      omittedFields.push(field);
      continue;
    }
    if (values === source && id === value) continue;
    // 與 Object.fromEntries 相同，保留 JSON 自有欄位，不改動物件原型。
    if (field === '__proto__') Object.defineProperty(values, field, { value: id, enumerable: true, writable: true, configurable: true });
    else values[field] = id;
  }
  return values;
}

/** 預設保留原始配裝。只有剛解析、尚未交給其他地方使用的副本可以直接轉換。 */
export function upgradeCatalogState(state: LoadoutState, mode: ConversionMode = 'copy'): LoadoutState {
  if (state.schemaVersion === 4) {
    const id = lookup(catalog.emblemNames, state.values[emblem]);
    return id ? { ...state, values: { ...state.values, [emblem]: id } } : state;
  }
  const values = upgradeLegacyValues(state.values, mode);
  if (mode !== 'in-place') return { ...state, schemaVersion: 4, values };
  state.schemaVersion = 4;
  return state;
}
