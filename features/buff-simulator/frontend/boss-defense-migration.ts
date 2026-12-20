// The first publication stamps this instant once. Later releases must keep it.
export const bossDefenseCutoff = Date.parse('2026-12-20T21:43:51.187Z');

type Snapshot = { values: Record<string, string | number> };
const presets = [[83.94, 83.91], [96.01, 95.86]] as const;

export function migrateImportedBossDefense(updatedAt: unknown, loadout: Snapshot, baseline?: Snapshot | null) {
  if (typeof updatedAt === 'string' && Date.parse(updatedAt) < bossDefenseCutoff) {
    migrateBossDefense(loadout);
    migrateBossDefense(baseline);
  }
}

export function migrateBossDefense(state?: Snapshot | null): boolean {
  if (!state?.values) return false;
  const value = state.values['Stage.BossDEF'];
  for (const [old, next] of presets) {
    if (value !== old && value !== String(old)) continue;
    state.values['Stage.BossDEF'] = typeof value === 'string' ? String(next) : next;
    return true;
  }
  return false;
}

const teamKey = 'buff-team-simulator.state.v1';
const libraryKey = 'damage-calculator.profiles.v1';
const draftKeys = ['dab-loadout-v1', 'dab-baseline-v1'];

function upgradeDocument(key: string, raw: string): string {
  const data = JSON.parse(raw);
  let changed = false;
  if (key === teamKey && data?.version === 1) {
    for (const mode of ['single', 'challenge']) {
      const fraction = data.bossReductions?.[mode];
      for (const [old, next] of presets) {
        // Input divides by 100, while presets may have stored a decimal literal.
        if (fraction === old / 100 || fraction === Number((old / 100).toFixed(4))) {
          data.bossReductions[mode] = Number((next / 100).toFixed(4));
          changed = true;
        }
      }
    }
  } else if (key === libraryKey && data?.schemaVersion === 1 && Array.isArray(data.profiles)) {
    for (const profile of data.profiles) {
      if (migrateBossDefense(profile?.loadout)) changed = true;
      if (migrateBossDefense(profile?.baseline)) changed = true;
    }
  } else if (draftKeys.includes(key) && [3, 4].includes(data?.schemaVersion)) {
    changed = migrateBossDefense(data);
  }
  return changed ? JSON.stringify(data) : raw;
}

// Shared by every entry page. Record even absent keys so a new user's first
// manually entered defense is never mistaken for an old preset on reload.
export function migrateStoredBossDefense(provided?: Pick<Storage, 'getItem' | 'setItem'>) {
  const marker = 'damage-calculator.boss-defense.20261221';
  try {
    const storage = provided ?? window.localStorage;
    const previous = storage.getItem(marker);
    if (previous === 'done') return;
    const keys = [teamKey, libraryKey, ...draftKeys];
    const completed = new Set(previous ? previous.split('|') : []);
    for (const key of keys) {
      if (completed.has(key)) continue;
      // Only the calculator can finish recovery of an interrupted profile switch.
      if (draftKeys.includes(key) && storage.getItem('damage-calculator.profile-switch.v1') !== null) continue;
      try {
        const raw = storage.getItem(key);
        if (raw !== null) {
          const next = upgradeDocument(key, raw);
          if (storage.getItem(key) !== raw) continue;
          if (next !== raw) storage.setItem(key, next);
        }
        completed.add(key);
      } catch { /* Leave unreadable or unwritable documents intact and retry later. */ }
    }
    const status = keys.every(key => completed.has(key)) ? 'done' : [...completed].join('|');
    if (status !== previous) storage.setItem(marker, status);
  } catch { /* Storage may be unavailable in private browsing. */ }
}
