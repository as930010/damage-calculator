import { fieldIdForCode } from './field-lookup.ts';
import type { LoadoutState } from './state.ts';
import type { LoadoutProfileStore } from './profile-store.ts';
import { byteLength, expandedLimit, fail, record, validNumber, type RecordValue } from './loadout-archive-format.ts';

export { archiveLimit, encodeLibrary, encodeSingle, parseArchiveJson } from './loadout-archive-format.ts';

function reference<T>(list: readonly T[], id: unknown): T {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= list.length) fail('備份字典或快照 ID 無效。');
  return list[id];
}
function dictionary(file: RecordValue): string[] {
  if (file.fieldMapVersion !== 1 || file.valueCodecVersion !== 1) fail('不支援的欄位映射或字典編碼版本。');
  const words = file.strings;
  if (!Array.isArray(words) || words.some(word => typeof word !== 'string') || new Set(words).size !== words.length)
    fail('選項字典含有重複或無效項目。');
  return words;
}
// 僅保留最近一種完整欄位排列與空白範本，不保留配裝數值或字典內容。
type FieldLayout = { codes: string[]; fields: string[]; empty: LoadoutState['values'] | undefined };
let lastLayout: FieldLayout | undefined;

type Decoded = { state: LoadoutState; units: number; size: number; uses: number; templated: boolean };

function unitsFor(value: string | number) {
  return typeof value === 'string' ? value.length : 1;
}

// JSON 每個字元最多跳脫為 6 個位元組，另計引號、冒號及逗號。
// 有限數字連同符號、小數點及指數保守預留 32 位元組，接近上限再精算。
function fieldSizeBound(field: string, value: string | number) {
  return (field.length + 1) * 6 + (typeof value === 'string' ? value.length * 6 : 32);
}

function decodeBlock(raw: RecordValue, words: string[], parent?: Decoded): Decoded {
  const cells = record(raw.values);
  const codes = Object.keys(cells);
  const last = parent ? undefined : lastLayout;
  const matched = last && codes.length === last.codes.length && codes.every((code, i) => code === last.codes[i])
    ? last : undefined;
  // 只有再次遇到相同排列才建立範本，單次匯入及不同排列的配置不需另建一整份空欄位。
  if (matched && !matched.empty) matched.empty = Object.fromEntries(matched.fields.map(field => [field, '']));
  // 固定排列可直接複製範本。臨時逐欄建立的配裝用相同方式複製，降低展開物件的用量。
  const values: LoadoutState['values'] = { ...(parent?.templated ? parent.state.values : matched?.empty) };
  if (parent && !parent.templated) {
    const source = parent.state.values;
    const keys = Object.keys(source);
    for (let i = 0; i < keys.length; i++) values[keys[i]] = source[keys[i]];
  }
  let units = parent?.units ?? 0;
  let size = parent?.size ?? 0;
  const fields = matched?.fields ?? [];
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    const cell = cells[code];
    const field = fields[i] ?? fieldIdForCode(code);
    if (!field) fail('未知欄位 ID：' + code.slice(0, 40));
    if (!matched && !parent) fields.push(field);
    let value: string | number;
    if (Array.isArray(cell) && cell.length === 1) value = reference(words, cell[0]);
    else if (typeof cell === 'string' || typeof cell === 'number' && validNumber(cell)) value = cell;
    else fail('欄位值格式無效：' + field);
    if (parent && Object.hasOwn(values, field)) {
      units -= unitsFor(values[field]);
      size -= fieldSizeBound(field, values[field]);
    }
    values[field] = value;
    units += unitsFor(value);
    size += fieldSizeBound(field, value);
  }
  if (!matched && !parent) {
    lastLayout = { codes, fields, empty: undefined };
  }
  return { state: { ...(parent?.state ?? raw), values } as LoadoutState, units, size, uses: 0, templated: !!matched };
}
export function decodeSingle(file: RecordValue): LoadoutState {
  if (file.format !== 'damage-calculator-loadout' || (file.formatVersion !== 4 && file.formatVersion !== 5)) fail('不支援的配裝版本。');
  const words = dictionary(file);
  const { format, formatVersion, fieldMapVersion, valueCodecVersion, strings, updatedAt, ...block } = file;
  if (block.schemaVersion !== (formatVersion === 4 ? 3 : 4)) fail('配裝版本與快照格式不符。');
  const { state, units } = decodeBlock(block, words);
  if (units > expandedLimit) fail('還原後的配裝資料過大。');
  return state;
}

export function decodeLibrary(file: RecordValue, mode: 'copy' | 'for-validation' = 'copy'): LoadoutProfileStore {
  if (!['damage-calculator-profiles', 'damage-calculator-profile'].includes(String(file.format)) || (file.version !== 2 && file.version !== 3))
    fail('配置庫檔案格式或版本無效。');
  const words = dictionary(file);
  if (file.schemaVersion !== 1 || !Array.isArray(file.snapshots) || !Array.isArray(file.profiles)
    || file.format === 'damage-calculator-profile' && file.profiles.length !== 1) fail('配置庫 Schema 無效。');
  const states: Decoded[] = [];
  let upperBound = 0;
  let exact = false;
  let remaining = expandedLimit;
  function reserve(size: number) {
    remaining -= size;
    if (remaining < 0) fail('還原後的配置資料過大。');
  }
  for (const item of file.snapshots) {
    const block = record(item);
    let decoded: Decoded;
    if (Object.hasOwn(block,'base')) {
      const parent = reference(states, block.base);
      if (Object.hasOwn(file.snapshots[block.base as number], 'base') || !Array.isArray(block.remove)
        || Object.keys(block).some(k => !['base','set','remove'].includes(k))) fail('比較基準差異格式無效。');
      // 差異快照沿用父配置的用量，只調整新增、替換和移除的欄位。
      const set = record(block.set);
      decoded = decodeBlock({ values: set }, words, parent);
      const values = decoded.state.values;
      for (const code of block.remove) {
        const key = typeof code === 'string' && fieldIdForCode(code);
        if (!key || !Object.hasOwn(values,key) || Object.hasOwn(set,code)) fail('比較基準移除欄位無效。');
        decoded.units -= unitsFor(values[key]);
        decoded.size -= fieldSizeBound(key, values[key]);
        delete values[key];
      }
    } else {
      if (block.schemaVersion !== (file.version === 2 ? 3 : 4)) fail('配置版本與快照格式不符。');
      decoded = decodeBlock(block, words);
      decoded.size += JSON.stringify({ ...decoded.state, values: null }).length * 3;
    }
    reserve(decoded.units);
    states.push(decoded);
  }
  function expand(id: unknown): LoadoutState {
    const decoded = reference(states,id);
    decoded.uses++;
    if (exact) reserve(decoded.size);
    else {
      upperBound += decoded.size;
      if (upperBound > remaining) {
        // 只有可能超限時才轉成 UTF-8 精算，包含至今每次引用，之後沿用精確大小。
        exact = true;
        for (const entry of states) {
          entry.size = byteLength(JSON.stringify(entry.state));
          reserve(entry.size * entry.uses);
        }
      }
    }
    // 驗證會為每筆配置建立獨立副本，此處只需解析參照，展開容量仍逐筆計入。
    return mode === 'for-validation' ? decoded.state : structuredClone(decoded.state);
  }
  const profiles = file.profiles.map(value => {
    const entry = record(value);
    const { loadout, baseline, ...meta } = entry;
    return { ...meta, loadout: expand(loadout), ...(baseline === undefined ? {} : { baseline: baseline === null ? null : expand(baseline) }) };
  });
  if (states.some(entry => !entry.uses)) fail('備份含未使用的快照。');
  return { schemaVersion: 1, activeProfileId: file.activeProfileId, profiles } as LoadoutProfileStore;
}
