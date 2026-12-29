import groups from './legacy-catalog-v3.json' with { type: 'json' };
import type { LoadoutState } from './state.ts';

// Frozen labels from the last name-valued schema, scoped by its published field mapping.
type LegacyNames = Readonly<Partial<Record<string, string>>>;
const domains = new Map<string, LegacyNames>();
for (const group of groups) {
  for (const field of group.fields) domains.set(field, group.names);
}

function lookup(names: LegacyNames | undefined, label: unknown) {
  return names && typeof label === 'string' && Object.hasOwn(names, label) ? names[label] : undefined;
}

export function legacyCatalogName(field: string, id: string | number) {
  const names = domains.get(field);
  if (!names || id === '') return id;
  for (const name of Object.keys(names)) if (names[name] === id) return name;
  throw new RangeError('此欄位無法以舊版名稱匯出：' + field);
}

export function legacyCatalogId(field: string, name: string | number): string | number {
  const names = domains.get(field);
  if (!names || name === '') return name;
  const id = lookup(names, name);
  if (!id) throw new RangeError('無法辨識舊配裝欄位 ' + field + ' 的選項：' + name);
  return id;
}

export function upgradeCatalogState(state: LoadoutState): LoadoutState {
  if (state.schemaVersion === 4) {
    // The local Schema 4 preview still stored the original emblem labels.
    const field = 'Effect.Emblem';
    const label = state.values[field];
    const id = lookup(domains.get(field), label);
    return id ? { ...state, values: { ...state.values, [field]: id } } : state;
  }
  const values = Object.fromEntries(Object.entries(state.values).map(([field, value]) => [field, legacyCatalogId(field, value)]));
  return { ...state, schemaVersion: 4, values };
}
