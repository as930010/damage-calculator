import groups from './legacy-catalog-v3.json' with { type: 'json' };
import { codeForFieldId, indexLegacyFields } from './field-lookup.ts';
import type { LoadoutState } from './state.ts';

// Frozen labels from the last name-valued schema, scoped by its published field mapping.
type LegacyNames = Readonly<Partial<Record<string, string>>>;
const emblem = 'Effect.Emblem';
// 正式包依永久欄位代碼排好對照表。直接執行原始檔時才需要自行整理。
type LegacyCatalog = { emblemNames?: LegacyNames; readonly groups: readonly (LegacyNames | undefined)[] };
function catalogSource(source: typeof groups | LegacyCatalog): LegacyCatalog {
  if (!Array.isArray(source)) return source;
  return {
    emblemNames: source.find(group => group.fields.includes(emblem))?.names,
    get groups() { return indexLegacyFields(source, group => group.names); },
  };
}
const catalog = catalogSource(groups);
let domains: LegacyCatalog['groups'] | undefined;

// 新版配裝只需相容預覽版的徽章名稱。讀寫舊版時才建立其他欄位的對照表。
// 工作配裝使用欄位 ID，舊檔匯入、匯出則可直接沿用核對過的數字代碼。
function namesFor(field: string | number) {
  const code = typeof field === 'number' ? field : codeForFieldId(field);
  if (code === undefined) return;
  domains ??= catalog.groups;
  return Object.hasOwn(domains, code) ? domains[code] : undefined;
}

function lookup(names: LegacyNames | undefined, label: unknown) {
  return names && typeof label === 'string' && Object.hasOwn(names, label) ? names[label] : undefined;
}

export function legacyCatalogName(field: string | number, id: string | number) {
  if (id === '') return id;
  const names = namesFor(field);
  if (!names) return id;
  for (const name in names) if (Object.hasOwn(names, name) && names[name] === id) return name;
  throw new RangeError('此欄位無法以舊版名稱匯出：' + field);
}

export function legacyCatalogId(field: string | number, name: string | number, errorField = field): string | number {
  if (name === '') return name;
  const names = namesFor(field);
  if (!names) return name;
  const id = lookup(names, name);
  if (!id) throw new RangeError('無法辨識舊配裝欄位 ' + errorField + ' 的選項：' + name);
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
    if (!id) return state;
    if (mode !== 'in-place') return { ...state, values: { ...state.values, [emblem]: id } };
    state.values[emblem] = id;
    return state;
  }
  const values = upgradeLegacyValues(state.values, mode);
  if (mode !== 'in-place') return { ...state, schemaVersion: 4, values };
  state.schemaVersion = 4;
  return state;
}
