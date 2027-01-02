import { codeForFieldId } from './field-lookup.ts';
import { upgradeCatalogState } from './legacy-catalog.ts';
import type { LoadoutState } from './state.ts';
import type { LoadoutProfileStore, SavedLoadoutProfile } from './profile-store.ts';

let utf8: TextEncoder | undefined;
export function byteLength(text: string): number {
  return (utf8 ??= new TextEncoder()).encode(text).length;
}
export const archiveLimit = 5 * 1024 * 1024;
export const expandedLimit = 32 * 1024 * 1024;
const versions = { fieldMapVersion: 1, valueCodecVersion: 1 } as const;
export type RecordValue = Record<string, unknown>;
type Cell = string | number | [number];
type Block = Omit<LoadoutState, 'values'> & { values: Record<string, Cell> };
type Patch = { base: number; set: Record<string, Cell>; remove: string[] };
type Entry = Omit<SavedLoadoutProfile, 'loadout' | 'baseline'> & { loadout: number; baseline?: number | null };

export function fail(reason: string): never { throw new TypeError(reason); }
export function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('備份物件結構無效。');
  return value as RecordValue;
}
export function validNumber(value: number): boolean {
  return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
}
// 先讓 JSON.parse 一次解析完成，再檢查所有層級，避免為每個欄位建立回呼所需的解析資料。
function checkArchiveValue(value: unknown): void {
  if (typeof value === 'number' && !validNumber(value)) fail('備份含非有限或超出安全範圍的數字。');
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) checkArchiveValue(item);
    return;
  }
  for (const key of Object.keys(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') fail('備份含不支援的欄位名稱。');
    checkArchiveValue((value as RecordValue)[key]);
  }
}
function exceedsArchiveLimit(json: string): boolean {
  // 每個 UTF-16 編碼單元最多需要 3 個 UTF-8 位元組。可能超限時才編碼確認。
  return json.length * 3 > archiveLimit && byteLength(json) > archiveLimit;
}
export function parseArchiveJson(raw: string): RecordValue {
  if (exceedsArchiveLimit(raw)) fail('檔案上限為 5 MB。');
  try {
    const data: unknown = JSON.parse(raw);
    checkArchiveValue(data);
    return record(data);
  } catch (error) {
    if ((error as Error).name === 'SyntaxError') fail('檔案不是有效的 JSON。');
    if ((error as Error).name === 'RangeError') fail('備份資料巢狀層級過深。');
    throw error;
  }
}
function emit(payload: RecordValue): string {
  // The archive has its own timestamp. Keep each profile's edit time intact.
  const json = stable({ ...payload, updatedAt: new Date().toISOString() }, true);
  if (exceedsArchiveLimit(json)) fail('此備份超過 5 MB，請分別匯出配置。');
  return json;
}
function stable(value: unknown, encoded = false): string {
  // 先排好物件的鍵，讓 JSON.stringify 不必對每一格配裝數值呼叫排序函式。
  function ordered(item: unknown): unknown {
    if (!item || typeof item !== 'object') return item;
    if (Array.isArray(item)) return item.map(ordered);
    const result: RecordValue = Object.create(null);
    for (const key of Object.keys(item).sort()) {
      const child = (item as RecordValue)[key];
      // 編碼後的欄位依數字代碼輸出，字典與移除清單也已排好順序。
      result[key] = encoded && (key === 'values' || key === 'set' || key === 'strings' || key === 'remove')
        ? child : ordered(child);
    }
    return result;
  }
  return JSON.stringify(ordered(value));
}

// 查重、建立字典及編碼共用這次匯出的欄位清單。
type ArchiveState = { state: LoadoutState; fields: string[] };
function prepareSnapshot(state: LoadoutState): ArchiveState {
  state = upgradeCatalogState(state);
  return { state, fields: Object.keys(state.values) };
}
function makeDictionary(states: ArchiveState[]) {
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const { state, fields } of states) for (const field of fields) {
    const value = state.values[field];
    if (typeof value !== 'string' || value.length < 3) continue;
    if (seen.has(value)) repeated.add(value);
    else seen.add(value);
  }
  return [...repeated].sort();
}
function dictionaryReferences(strings: string[]) {
  const ids = new Map<string, [number]>();
  strings.forEach((word, i) => ids.set(word, [i]));
  return ids;
}
function encodeBlock({ state, fields }: ArchiveState, ids: Map<string, [number]>): Block {
  const values: Record<string, Cell> = {};
  for (const field of fields) {
    const value = state.values[field];
    const code = codeForFieldId(field);
    if (code === undefined) fail('未知的配裝欄位：' + field);
    if (typeof value === 'number' && !validNumber(value)) fail('配裝數字無效：' + field);
    values[code] = typeof value === 'string' ? ids.get(value) ?? value : value;
  }
  return { ...state, values };
}
export function encodeSingle(state: LoadoutState): string {
  const current = prepareSnapshot(state);
  const strings = makeDictionary([current]);
  return emit({ format: 'damage-calculator-loadout', formatVersion: 5, ...versions, strings,
    ...encodeBlock(current, dictionaryReferences(strings)) });
}

export function cellSize(state: LoadoutState): number {
  return Object.values(state.values).reduce<number>((n,v) => n + (typeof v === 'string' ? v.length : 1), 0);
}

export function encodeLibrary(store: LoadoutProfileStore, singleProfile = false, order: 'unsorted' | 'normalized' = 'unsorted'): string {
  const states: ArchiveState[] = [], bases: (number | undefined)[] = [];
  const known = new Map<string, number>();
  let jsonLengthBound = 0;
  let commonFields: string[] | undefined;
  let fieldNamesLength = 0;

  function snapshotKey({ state, fields }: ArchiveState): string {
    if (order !== 'normalized') return stable(state);
    // 已驗證的配置通常共用同一組有序欄位。逐欄確認後，只需比較設定和依序排列的值。
    // 欄位不同就保留原物件，JSON 物件和陣列不會誤判成同一份快照。
    if (!commonFields) {
      commonFields = fields;
      fieldNamesLength = JSON.stringify(fields).length;
    }
    if (fields.length !== commonFields.length) return JSON.stringify(state);
    const values: (number | string)[] = [];
    for (let i = 0; i < fields.length; i++) {
      if (fields[i] !== commonFields[i]) return JSON.stringify(state);
      values.push(state.values[fields[i]]);
    }
    // 欄位名稱陣列的括號和逗號足以涵蓋原物件各欄的冒號。
    jsonLengthBound += fieldNamesLength;
    return JSON.stringify({ ...state, values });
  }
  function intern(state: LoadoutState, base?: number): number {
    const current = prepareSnapshot(state);
    const key = snapshotKey(current);
    // 即使共用快照，還原時每次引用都要計入，因此先累加再查重。
    jsonLengthBound += key.length;
    const found = known.get(key);
    if (found !== undefined) return found;
    const id = states.length;
    states.push(current); bases.push(base); known.set(key, id);
    return id;
  }
  const profiles: Entry[] = store.profiles.map(({ loadout, baseline, ...meta }) => {
    const id = intern(loadout);
    return { ...meta, loadout: id, ...(baseline === undefined ? {} : { baseline: baseline === null ? null : intern(baseline, id) }) };
  });
  // 每個 UTF-16 單元最多編成 3 個位元組，另加欄位用量（最多為 JSON 長度）。
  if (jsonLengthBound * 4 > expandedLimit) {
    // 僅在可能超限時精算。每次引用計入快照位元組，欄位用量只按不同快照計一次。
    const sizes = states.map(({ state }) => byteLength(JSON.stringify(state)));
    const expanded = profiles.reduce((sum, p) => sum + sizes[p.loadout] + (p.baseline == null ? 0 : sizes[p.baseline]), 0);
    if (expanded + states.reduce((sum, { state }) => sum + cellSize(state), 0) > expandedLimit) fail('配置庫過大，請分別匯出配置。');
  }
  const strings = makeDictionary(states);
  const ids = dictionaryReferences(strings);
  const snapshots: (Block | Patch)[] = [];
  for (const [i, current] of states.entries()) {
    const block = encodeBlock(current, ids);
    const base = bases[i];
    const parent = base === undefined ? undefined : snapshots[base];
    if (base !== undefined && parent && 'values' in parent) {
      const { values, ...meta } = block, { values: original, ...baseMeta } = parent;
      if (stable(meta) === stable(baseMeta)) {
        const set: Block['values'] = {};
        const keys = Object.keys(values);
        for (const k of keys) {
          // 每個字典編號都共用同一個參照，直接比較即可區分數字、文字與字典項目。
          if (original[k] !== values[k]) set[k] = values[k];
        }
        const patch = { base, set, remove: Object.keys(original).filter(k => !Object.hasOwn(values,k)) };
        // 完整物件每欄至少佔 6 位元組（例如 "1":0 加分隔符號或右括號）。
        // 差異已小於這個下限時，省去整份配裝的預先序列化。
        const patchSize = byteLength(JSON.stringify(patch));
        if (patchSize < keys.length * 6 || patchSize < byteLength(JSON.stringify(block))) {
          snapshots.push(patch); continue;
        }
      }
    }
    snapshots.push(block);
  }
  return emit({ format: singleProfile ? 'damage-calculator-profile' : 'damage-calculator-profiles', version: 3,
    schemaVersion: store.schemaVersion, ...versions, strings, snapshots, profiles, activeProfileId: store.activeProfileId });
}
