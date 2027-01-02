import { fieldIdForCode } from './field-lookup.ts';
import type { LoadoutState } from './state.ts';
import type { LoadoutProfileStore } from './profile-store.ts';
import { byteLength, cellSize, expandedLimit, fail, record, validNumber, type RecordValue } from './loadout-archive-format.ts';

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
type FieldLayout = { codes: string[]; fields: string[]; empty: LoadoutState['values'] };
let lastLayout: FieldLayout | undefined;

function decodeBlock(raw: RecordValue, words: string[], patch = false): LoadoutState {
  const cells = record(raw.values);
  const codes = Object.keys(cells);
  const last = patch ? undefined : lastLayout;
  const matched = last && codes.length === last.codes.length && codes.every((code, i) => code === last.codes[i])
    ? last : undefined;
  const values: LoadoutState['values'] = matched ? { ...matched.empty } : {};
  const fields = matched?.fields ?? [];
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    const cell = cells[code];
    const field = fields[i] ?? fieldIdForCode(code);
    if (!field) fail('未知欄位 ID：' + code.slice(0, 40));
    if (!matched && !patch) fields.push(field);
    if (Array.isArray(cell) && cell.length === 1) values[field] = reference(words, cell[0]);
    else if (typeof cell === 'string' || typeof cell === 'number' && validNumber(cell)) values[field] = cell;
    else fail('欄位值格式無效：' + field);
  }
  if (!matched && !patch) {
    lastLayout = { codes, fields, empty: Object.fromEntries(fields.map(field => [field, ''])) };
  }
  return { ...raw, values } as LoadoutState;
}
export function decodeSingle(file: RecordValue): LoadoutState {
  if (file.format !== 'damage-calculator-loadout' || (file.formatVersion !== 4 && file.formatVersion !== 5)) fail('不支援的配裝版本。');
  const words = dictionary(file);
  const { format, formatVersion, fieldMapVersion, valueCodecVersion, strings, updatedAt, ...block } = file;
  if (block.schemaVersion !== (formatVersion === 4 ? 3 : 4)) fail('配裝版本與快照格式不符。');
  const state = decodeBlock(block, words);
  if (cellSize(state) > expandedLimit) fail('還原後的配裝資料過大。');
  return state;
}

export function decodeLibrary(file: RecordValue, mode: 'copy' | 'for-validation' = 'copy'): LoadoutProfileStore {
  if (!['damage-calculator-profiles', 'damage-calculator-profile'].includes(String(file.format)) || (file.version !== 2 && file.version !== 3))
    fail('配置庫檔案格式或版本無效。');
  const words = dictionary(file);
  if (file.schemaVersion !== 1 || !Array.isArray(file.snapshots) || !Array.isArray(file.profiles)
    || file.format === 'damage-calculator-profile' && file.profiles.length !== 1) fail('配置庫 Schema 無效。');
  const states: LoadoutState[] = [], sizes: number[] = [];
  const uses = new Map<number, number>();
  let upperBound = 0;
  let exact = false;
  let remaining = expandedLimit;
  function reserve(size: number) {
    remaining -= size;
    if (remaining < 0) fail('還原後的配置資料過大。');
  }
  for (const item of file.snapshots) {
    const block = record(item);
    let state: LoadoutState;
    if (Object.hasOwn(block,'base')) {
      const parent = reference(states, block.base);
      if (Object.hasOwn(file.snapshots[block.base as number], 'base') || !Array.isArray(block.remove)
        || Object.keys(block).some(k => !['base','set','remove'].includes(k))) fail('比較基準差異格式無效。');
      const set = decodeBlock({ values: block.set }, words, true).values;
      const values = { ...parent.values };
      for (const code of block.remove) {
        const key = typeof code === 'string' && fieldIdForCode(code);
        if (!key || !Object.hasOwn(values,key) || Object.hasOwn(set,key)) fail('比較基準移除欄位無效。');
        delete values[key];
      }
      state = { ...parent, values: Object.assign(values, set) };
    } else {
      if (block.schemaVersion !== (file.version === 2 ? 3 : 4)) fail('配置版本與快照格式不符。');
      state = decodeBlock(block, words);
    }
    // 欄位用量只扣一次。另估算每次還原所需的 JSON 大小，先不展開整份字典文字。
    let cells = 0;
    let size = JSON.stringify({ ...state, values: null }).length * 3;
    for (const field of Object.keys(state.values)) {
      const value = state.values[field];
      cells += typeof value === 'string' ? value.length : 1;
      // 每個字元最多跳脫成 6 個位元組，另計鍵和值的引號、冒號及逗號。
      size += (field.length + 1) * 6 + (typeof value === 'string' ? value.length * 6 : String(value).length);
    }
    reserve(cells);
    sizes.push(size); states.push(state);
  }
  function expand(id: unknown): LoadoutState {
    const state = reference(states,id);
    const index = id as number;
    uses.set(index, (uses.get(index) ?? 0) + 1);
    if (exact) reserve(sizes[index]);
    else {
      upperBound += sizes[index];
      if (upperBound > remaining) {
        // 只有可能超限時才轉成 UTF-8 精算，包含至今每次引用，之後沿用精確大小。
        exact = true;
        for (let i = 0; i < states.length; i++) {
          sizes[i] = byteLength(JSON.stringify(states[i]));
          reserve(sizes[i] * (uses.get(i) ?? 0));
        }
      }
    }
    // 驗證會為每筆配置建立獨立副本，此處只需解析參照，展開容量仍逐筆計入。
    return mode === 'for-validation' ? state : structuredClone(state);
  }
  const profiles = file.profiles.map(value => {
    const entry = record(value);
    const { loadout, baseline, ...meta } = entry;
    return { ...meta, loadout: expand(loadout), ...(baseline === undefined ? {} : { baseline: baseline === null ? null : expand(baseline) }) };
  });
  if (uses.size !== states.length) fail('備份含未使用的快照。');
  return { schemaVersion: 1, activeProfileId: file.activeProfileId, profiles } as LoadoutProfileStore;
}
