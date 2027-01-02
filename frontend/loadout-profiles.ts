import { migrateImportedBossDefense } from '../features/buff-simulator/frontend/boss-defense-migration.ts';
import { decodeLibrary, parseArchiveJson } from './loadout-archive.ts';
import { validateImportedProfiles, type LoadoutProfileStore } from './profile-store.ts';

// 保留原有配置庫介面。開頁時直接使用 profile-store，匯入時才需要解開備份。
export * from './profile-store.ts';

export function readProfileArchive(file: Record<string, unknown>): LoadoutProfileStore {
  const store = validateImportedProfiles(file.format === 'damage-calculator-profiles' && file.version === 1
    ? file.library as LoadoutProfileStore : decodeLibrary(file, 'for-validation'));
  // Older libraries can contain profiles saved on either side of the cutoff.
  for (const profile of store.profiles) {
    migrateImportedBossDefense(file.updatedAt ?? profile.updatedAt, profile.loadout, profile.baseline);
  }
  return store;
}
export function parseProfileBackup(raw: string): LoadoutProfileStore {
  return readProfileArchive(parseArchiveJson(raw));
}
