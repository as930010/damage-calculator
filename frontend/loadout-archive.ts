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
function decodeBlock(raw: RecordValue, words: string[]): LoadoutState {
  const values: Record<string, string | number> = {};
  for (const [code, cell] of Object.entries(record(raw.values))) {
    const field = /^\d+$/.test(code) && fieldIdForCode(code);
    if (!field) fail('未知欄位 ID：' + code.slice(0, 40));
    if (Array.isArray(cell) && cell.length === 1) values[field] = reference(words, cell[0]);
    else if (typeof cell === 'string' || typeof cell === 'number' && validNumber(cell)) values[field] = cell;
    else fail('欄位值格式無效：' + field);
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

export function decodeLibrary(file: RecordValue): LoadoutProfileStore {
  if (!['damage-calculator-profiles', 'damage-calculator-profile'].includes(String(file.format)) || (file.version !== 2 && file.version !== 3))
    fail('配置庫檔案格式或版本無效。');
  const words = dictionary(file);
  if (file.schemaVersion !== 1 || !Array.isArray(file.snapshots) || !Array.isArray(file.profiles)
    || file.format === 'damage-calculator-profile' && file.profiles.length !== 1) fail('配置庫 Schema 無效。');
  const states: LoadoutState[] = [], sizes: number[] = [];
  const used = new Set<number>();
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
      const set = decodeBlock({ values: block.set }, words).values;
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
    // Count strings before serializing or cloning a potentially expanded snapshot.
    reserve(cellSize(state));
    const size = byteLength(JSON.stringify(state));
    sizes.push(size); states.push(state);
  }
  function expand(id: unknown): LoadoutState {
    reserve(reference(sizes,id));
    used.add(id as number);
    return structuredClone(reference(states,id));
  }
  const profiles = file.profiles.map(value => {
    const entry = record(value);
    const { loadout, baseline, ...meta } = entry;
    return { ...meta, loadout: expand(loadout), ...(baseline === undefined ? {} : { baseline: baseline === null ? null : expand(baseline) }) };
  });
  if (used.size !== states.length) fail('備份含未使用的快照。');
  return { schemaVersion: 1, activeProfileId: file.activeProfileId, profiles } as LoadoutProfileStore;
}
