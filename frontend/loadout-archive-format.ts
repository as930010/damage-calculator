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
export function parseArchiveJson(raw: string): RecordValue {
  if (byteLength(raw) > archiveLimit) fail('檔案上限為 5 MB。');
  try {
    return record(JSON.parse(raw, (key, value: unknown) => {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('備份含不支援的欄位名稱。');
      if (typeof value === 'number' && !validNumber(value)) fail('備份含非有限或超出安全範圍的數字。');
      return value;
    }));
  } catch (error) {
    if ((error as Error).name === 'SyntaxError') fail('檔案不是有效的 JSON。');
    throw error;
  }
}
function emit(payload: RecordValue): string {
  // The archive has its own timestamp. Keep each profile's edit time intact.
  const json = stable({ ...payload, updatedAt: new Date().toISOString() });
  if (byteLength(json) > archiveLimit) fail('此備份超過 5 MB，請分別匯出配置。');
  return json;
}
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}
function makeDictionary(states: LoadoutState[]) {
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const state of states) for (const value of Object.values(state.values)) {
    if (typeof value !== 'string' || value.length < 3) continue;
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return [...repeated].sort();
}
function encodeBlock(state: LoadoutState, ids: Map<string, number>): Block {
  const values: Record<string, Cell> = {};
  for (const [field, value] of Object.entries(state.values)) {
    const code = codeForFieldId(field);
    if (code === undefined) fail('未知的配裝欄位：' + field);
    if (typeof value === 'number' && !validNumber(value)) fail('配裝數字無效：' + field);
    const id = typeof value === 'string' ? ids.get(value) : undefined;
    values[code] = id === undefined ? value : [id];
  }
  return { ...state, values };
}
export function encodeSingle(state: LoadoutState): string {
  state = upgradeCatalogState(state);
  const strings = makeDictionary([state]);
  return emit({ format: 'damage-calculator-loadout', formatVersion: 5, ...versions, strings,
    ...encodeBlock(state, new Map(strings.map((word, i) => [word, i]))) });
}

export function cellSize(state: LoadoutState): number {
  return Object.values(state.values).reduce<number>((n,v) => n + (typeof v === 'string' ? v.length : 1), 0);
}

export function encodeLibrary(store: LoadoutProfileStore, singleProfile = false): string {
  const states: LoadoutState[] = [], bases: (number | undefined)[] = [];
  const known = new Map<string, number>();
  function intern(state: LoadoutState, base?: number): number {
    state = upgradeCatalogState(state);
    const key = stable(state);
    const found = known.get(key);
    if (found !== undefined) return found;
    const id = states.length;
    states.push(state); bases.push(base); known.set(key, id);
    return id;
  }
  const profiles: Entry[] = store.profiles.map(({ loadout, baseline, ...meta }) => {
    const id = intern(loadout);
    return { ...meta, loadout: id, ...(baseline === undefined ? {} : { baseline: baseline === null ? null : intern(baseline, id) }) };
  });
  const sizes = states.map(state => byteLength(JSON.stringify(state)));
  const expanded = profiles.reduce((sum, p) => sum + sizes[p.loadout] + (p.baseline == null ? 0 : sizes[p.baseline]), 0);
  if (expanded + states.reduce((sum, s) => sum + cellSize(s), 0) > expandedLimit) fail('配置庫過大，請分別匯出配置。');
  const strings = makeDictionary(states);
  const ids = new Map(strings.map((word, i) => [word, i]));
  const snapshots: (Block | Patch)[] = [];
  for (const [i, state] of states.entries()) {
    const block = encodeBlock(state, ids);
    const base = bases[i];
    const parent = base === undefined ? undefined : snapshots[base];
    if (base !== undefined && parent && 'values' in parent) {
      const { values, ...meta } = block, { values: original, ...baseMeta } = parent;
      if (stable(meta) === stable(baseMeta)) {
        const set = Object.fromEntries(Object.entries(values).filter(([k,v]) => JSON.stringify(original[k]) !== JSON.stringify(v)));
        const patch = { base, set, remove: Object.keys(original).filter(k => !Object.hasOwn(values,k)) };
        if (byteLength(JSON.stringify(patch)) < byteLength(JSON.stringify(block))) {
          snapshots.push(patch); continue;
        }
      }
    }
    snapshots.push(block);
  }
  return emit({ format: singleProfile ? 'damage-calculator-profile' : 'damage-calculator-profiles', version: 3,
    schemaVersion: store.schemaVersion, ...versions, strings, snapshots, profiles, activeProfileId: store.activeProfileId });
}
