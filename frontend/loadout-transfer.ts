import { assertCatalogSelections } from './catalog-identity.ts';
import type { CatalogData as TransferData, CatalogIndex } from './catalog-index.ts';
import type { LoadoutState } from './state.ts';
import { deserializeLoadout, type LoadoutImportResult } from './loadout-field-transfer.ts';
import { decodeSingle, encodeSingle, parseArchiveJson } from './loadout-archive.ts';
import { readProfileArchive, snapshot } from './loadout-profiles.ts';
import { migrateImportedBossDefense } from '../features/buff-simulator/frontend/boss-defense-migration.ts';

export { readProfileArchive };
export * from './loadout-field-transfer.ts';

export function exportWorkingLoadout(state: LoadoutState): string {
  return encodeSingle(snapshot(state));
}
export interface ImportedLoadout extends LoadoutImportResult {
  name?: string;
  baseline?: LoadoutState | null;
  exact?: boolean;
}
type JsonRecord = Record<string, unknown>;

export function parseLoadoutJson(json: string, current: LoadoutState, data: TransferData, suppliedIndex?: CatalogIndex): ImportedLoadout {
  return readLoadoutArchive(parseArchiveJson(json), current, data, suppliedIndex);
}

export function readLoadoutArchive(raw: JsonRecord, current: LoadoutState, data: TransferData, suppliedIndex?: CatalogIndex): ImportedLoadout {
  if (raw.format === 'damage-calculator-profile') {
    const [profile] = readProfileArchive(raw).profiles;
    assertCatalogSelections(data, profile.loadout.values);
    if (profile.baseline) assertCatalogSelections(data, profile.baseline.values);
    return { state: profile.loadout, name: profile.name, ...(Object.hasOwn(profile,'baseline') ? {baseline: profile.baseline} : {}), clearedFields: [], exact: true };
  }
  if (raw.format === 'damage-calculator-loadout' && (raw.formatVersion === 4 || raw.formatVersion === 5)) {
    const decoded = decodeSingle(raw);
    const state = snapshot(decoded, { readPreviousHeadCooldown: true });
    const clearedFields = Object.keys(decoded.values).filter(field => !Object.hasOwn(state.values, field));
    assertCatalogSelections(data, state.values);
    migrateImportedBossDefense(raw.updatedAt, state);
    return { state, clearedFields, exact: true };
  }
  return deserializeLoadout(raw, current, data, suppliedIndex);
}
