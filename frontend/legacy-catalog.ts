import groups from './legacy-catalog-v3.json' with { type: 'json' };
import type { LoadoutState } from './state.ts';

// Frozen labels from the last name-valued schema, scoped by its published field mapping.
const domains = new Map<string, ReadonlyMap<string, string>>();
for (const group of groups) {
  const names = new Map(Object.entries(group.names) as [string, string][]);
  for (const field of group.fields) domains.set(field, names);
}

export function legacyCatalogName(field: string, id: string | number) {
  const names = domains.get(field);
  if (!names || id === '') return id;
  for (const [name, candidate] of names) if (candidate === id) return name;
  throw new RangeError('此欄位無法以舊版名稱匯出：' + field);
}

export function legacyCatalogId(field: string, name: string | number): string | number {
  const names = domains.get(field);
  if (!names || name === '') return name;
  const id = typeof name === 'string' && names.get(name);
  if (!id) throw new RangeError('無法辨識舊配裝欄位 ' + field + ' 的選項：' + name);
  return id;
}

export function upgradeCatalogState(state: LoadoutState): LoadoutState {
  if (state.schemaVersion === 4) {
    // The local Schema 4 preview still stored the original emblem labels.
    const field = 'Effect.Emblem';
    const label = state.values[field];
    const id = typeof label === 'string' && domains.get(field)?.get(label);
    return id ? { ...state, values: { ...state.values, [field]: id } } : state;
  }
  const values = Object.fromEntries(Object.entries(state.values).map(([field, value]) => [field, legacyCatalogId(field, value)]));
  return { ...state, schemaVersion: 4, values };
}
