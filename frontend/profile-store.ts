import { profilesKey } from '../features/buff-simulator/frontend/storage-keys.ts';
import { headCooldownStoneAttribute } from '../calculation/equipment-effects.ts';
import { archiveLimit, encodeLibrary, validNumber } from './loadout-archive-format.ts';
import { FIELD_ID_TO_CODE } from './field-transfer-codes.ts';
import { upgradeCatalogState } from './legacy-catalog.ts';
import { clearInvalidHeadCooldown, parseFieldValue, parseRegisteredFieldValue, parseStateValue, type LoadoutState } from './state.ts';
import { invalidBeastSkillFields } from '../calculation/beast-armor-skill.ts';
import { invalidWeaponEngravingFields } from '../calculation/weapon-engravings.ts';

export { profilesKey };
export interface SavedLoadoutProfile {
  id: string;
  name: string;
  loadout: LoadoutState;
  baseline?: LoadoutState | null;
  createdAt: string;
  updatedAt: string;
}
export interface LoadoutProfileStore {
  schemaVersion: 1;
  profiles: SavedLoadoutProfile[];
  activeProfileId: string | null;
}
export type ProfileErrorCode = 'invalid-data' | 'invalid-name' | 'duplicate-name' | 'not-found' | 'read-failed' | 'write-failed' | 'quota-exceeded' | 'conflict' | 'not-loaded' | 'read-only';
export class ProfileError extends Error {
  readonly code: ProfileErrorCode;
  constructor(code: ProfileErrorCode, message: string) { super(message); this.code = code; this.name = 'ProfileError'; }
}
export type ProfileResult<T> = { ok: true; value: T } | { ok: false; error: ProfileError };
type ProfileStorage = Pick<Storage, 'getItem' | 'setItem'>;
const emptyStore = (): LoadoutProfileStore => ({ schemaVersion: 1, profiles: [], activeProfileId: null });

// 設定只包含單一值或具名欄位。技能版本與 Boss 條件也逐欄比對，忽略排列順序。
function sameSettings(left: unknown, right: unknown): boolean {
  if (left === right) return typeof left !== 'number' || validNumber(left);
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object'
    || Array.isArray(left) || Array.isArray(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key)
      || !sameSettings((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])) return false;
  }
  return true;
}
// 只快取欄位順序。需要建立副本時才產生空白欄位表。
type FieldOrder = { keys: string[]; inputOrder?: string[]; repeated?: boolean; empty?: LoadoutState['values'] };
let lastFields: FieldOrder = { keys: [] };
let orderedFieldIds: string[] | undefined;

// 大型配裝的欄位組合不同時，共用永久 ID 的排序。小配裝直接排序比掃描整份清單快。
function registeredOrder(values: LoadoutState['values'], count: number) {
  if (count < 64) return;
  orderedFieldIds ??= Object.keys(FIELD_ID_TO_CODE).sort((a, b) => a.localeCompare(b));
  const enumerable = Object.prototype.propertyIsEnumerable;
  const keys = orderedFieldIds.filter(key => enumerable.call(values, key));
  // 含未知欄位時改用完整輸入，保留原本的錯誤欄位及回報順序。
  if (keys.length === count) return keys;
}

type StorageRead = { alternate?: FieldOrder; previousValues?: LoadoutState['values'] };
type SnapshotOptions = { readPreviousHeadCooldown?: boolean; clearedFields?: string[] };
export function snapshot(value: unknown, options: SnapshotOptions = {}): LoadoutState {
  return checkedSnapshot(value, options);
}

function checkedSnapshot(value: unknown, options: SnapshotOptions, storageRead?: StorageRead): LoadoutState {
  const input = value as LoadoutState | null;
  if (!input?.values || Array.isArray(input.values) || typeof input.values !== 'object' || !Object.hasOwn(input, 'values')) {
    throw new ProfileError('invalid-data', '配裝必須是完整有效的 配裝狀態。');
  }
  // Validate metadata separately from the flat map of field values.
  const metadata = { ...input, values: null };
  const parsed = parseStateValue(metadata);
  if (!parsed || !sameSettings(metadata, { ...parsed, values: null })) {
    throw new ProfileError('invalid-data', '配裝必須是完整有效的 配裝狀態。');
  }
  const names = Object.keys(input.values);
  function matches(keys: string[]) {
    if (names.length !== keys.length) return false;
    for (let i = 0; i < keys.length; i++) if (names[i] !== keys[i]) return false;
    return true;
  }
  let fields = lastFields;
  let ordered = matches(fields.keys);
  if (!ordered && storageRead?.alternate && matches(storageRead.alternate.keys)) {
    fields = storageRead.alternate;
    ordered = true;
  }
  // 匯入依數字代碼排列，存檔依欄位名稱排列。相同輸入順序只需逐一核對名稱。
  const sameInput = !ordered && fields.inputOrder && matches(fields.inputOrder);
  const sameFields = ordered || sameInput || (names.length === fields.keys.length
    && fields.keys.every(key => Object.prototype.propertyIsEnumerable.call(input.values, key)));
  let registered = sameFields;
  if (!sameFields) {
    ordered = names.every((name, i) => !i || names[i - 1].localeCompare(name) <= 0);
    const known = !ordered && fields.keys.length ? registeredOrder(input.values, names.length) : undefined;
    registered = known !== undefined;
    fields = { keys: ordered ? names : known ?? [...names].sort((a, b) => a.localeCompare(b)) };
  }
  // 只有剛從本機 JSON 解析、順序正確的欄位表可直接使用。外部輸入一律複製。
  // 不同配置可能只有配裝與其基準共用欄位。再次使用這組欄位時才值得建立空白範本。
  const values = storageRead && ordered ? input.values : fields.repeated
    ? { ...(fields.empty ??= Object.fromEntries(fields.keys.map(key => [key, '']))) } : {};
  parsed.values = values;
  // 欄位排列只在整份快照通過驗證後才會保留。欄位名稱相同仍須檢查本次數值。
  const parse = registered ? parseRegisteredFieldValue : parseFieldValue;
  const previousValues = storageRead?.previousValues;
  for (const key of fields.keys) {
    const item = input.values[key];
    // 同一批已通過檢查的同欄位、同型別、同值才可沿用。跨欄位限制仍按每套配置驗證。
    const previous = previousValues?.[key];
    if (previousValues && item === previous && Object.hasOwn(previousValues, key)) {
      values[key] = previous;
      continue;
    }
    if (parse(key, item, true) === null || typeof item === 'number' && !validNumber(item)) {
      throw new ProfileError('invalid-data', '配裝含無效欄位（' + key.slice(0,100) + '）。');
    }
    values[key] = item === 0 ? 0 : item;
  }
  if (options.readPreviousHeadCooldown && values['MasterBeast.Head.CustomAttribute'] === headCooldownStoneAttribute) {
    const roll = values['MasterBeast.Head.CustomValue'];
    const previous = typeof roll === 'number' || typeof roll === 'string' ? Number(roll) : NaN;
    if (previous >= 5.5 && previous <= 8 && Number.isInteger(previous * 2) && String(previous) === String(roll)) {
      delete values['MasterBeast.Head.CustomValue'];
      options.clearedFields?.push('MasterBeast.Head.CustomValue');
    }
  }
  if (clearInvalidHeadCooldown(values)) {
    throw new ProfileError('invalid-data', '配裝含無效欄位（MasterBeast.Head.CustomValue）。');
  }
  const invalidEngravings = invalidWeaponEngravingFields(values);
  if (invalidEngravings.length) {
    throw new ProfileError('invalid-data', '刻印石含無效或重複欄位（' + invalidEngravings.join('、') + '）。');
  }
  const invalidBeastSkill = invalidBeastSkillFields(values);
  if (invalidBeastSkill.length) {
    throw new ProfileError('invalid-data', '聖獸技能含無效欄位（' + invalidBeastSkill.join('、') + '）。');
  }
  const result = upgradeCatalogState(parsed, 'in-place');
  fields.repeated = sameFields;
  if (!ordered && !sameInput) fields.inputOrder = names;
  // 配裝和比較基準常有兩種欄位排列。第二種只保留到本批讀取結束。
  if (storageRead) {
    if (fields !== lastFields) storageRead.alternate = lastFields;
    storageRead.previousValues = result.values;
  }
  lastFields = fields;
  return result;
}
function profileName(value: string): string {
  if (typeof value !== 'string') throw new ProfileError('invalid-name', '配置名稱必須為文字。');
  const name = value.trim();
  if (!name || Array.from(name).length > 40) throw new ProfileError('invalid-name', '配置名稱需為 1～40 字元。');
  return name;
}
export function parseProfileStore(raw: string | null): LoadoutProfileStore {
  if (raw === null) return emptyStore();
  let data: LoadoutProfileStore;
  try { data = JSON.parse(raw); }
  catch { throw new ProfileError('invalid-data', '配置庫 JSON 語法無效。'); }
  return validateProfileStore(data, { fromStorage: true });
}

export function validateImportedProfiles(data: LoadoutProfileStore): LoadoutProfileStore {
  return validateProfileStore(data);
}

function validateProfileStore(data: LoadoutProfileStore, { checked, fromStorage }: {
  checked?: ReadonlySet<LoadoutState>; fromStorage?: boolean;
} = {}): LoadoutProfileStore {
  try {
    if (!data || data.schemaVersion !== 1 || !Array.isArray(data.profiles)) throw Error();
    const ids = new Set<string>(), names = new Set<string>();
    const storageRead = fromStorage ? {} : undefined;
    const profiles = [];
    const options = { readPreviousHeadCooldown: true };
    for (const original of data.profiles) {
      const profile = { ...original };
      if (!profile || typeof profile.id !== 'string' || !profile.id.trim()) throw new ProfileError('invalid-data','配置 ID 無效。');
      const name = profileName(profile.name);
      if (ids.has(profile.id)) throw new ProfileError('invalid-data','「' + name + '」的配置 ID 重複。');
      if (name !== profile.name || names.has(name)) throw new ProfileError('invalid-data','配置名稱無效或重複（' + name + '）。');
      ids.add(profile.id); names.add(name);
      if (typeof profile.createdAt !== 'string' || typeof profile.updatedAt !== 'string') throw Error();
      const created = Date.parse(profile.createdAt), updated = Date.parse(profile.updatedAt);
      if (!Number.isFinite(created) || !Number.isFinite(updated) || updated < created) throw Error();
      for (const field of ['loadout', 'baseline'] as const) {
        const value = profile[field];
        if (field === 'baseline' && value == null) continue;
        if (value && checked?.has(value)) continue;
        try {
          profile[field] = checkedSnapshot(value, options, storageRead);
        } catch (error) { throw new ProfileError('invalid-data','「' + name + '」的 ' + field + ' 無效。' + (error instanceof ProfileError ? error.message : '請檢查資料格式。')); }
      }
      if (Object.keys(profile).some(key => !['id','name','loadout','baseline','createdAt','updatedAt'].includes(key))) throw Error();
      profiles.push(profile);
    }
    if (data.activeProfileId !== null && !ids.has(data.activeProfileId)) throw Error();
    if (Object.keys(data).some(key => !['schemaVersion','profiles','activeProfileId'].includes(key))) throw Error();
    return { ...data, profiles };
  } catch (error) {
    if (error instanceof ProfileError) throw error;
    throw new ProfileError('invalid-data', '配置庫 Schema、時間或關聯資料無效；原資料已保留。');
  }
}

// 只記錄本次寫入前已經驗證、尚未對外提供的內部快照。合併後仍檢查 ID、名稱及關聯。
function rememberSnapshots(checked: Set<LoadoutState>, store: LoadoutProfileStore) {
  for (const profile of store.profiles) {
    checked.add(profile.loadout);
    if (profile.baseline) checked.add(profile.baseline);
  }
}

/** Compare the displayed draft and its baseline without re-serializing the field maps. */
export function isProfileDirty(profile: SavedLoadoutProfile, current: LoadoutState, baseline: LoadoutState | null = null): boolean {
  const settings = (state: LoadoutState) => ({...state, values: null, suppressionTitleEnabled: state.suppressionTitleEnabled === true});
  const changed = (saved: LoadoutState, working: LoadoutState) => {
    const left = upgradeCatalogState(saved), right = upgradeCatalogState(working);
    const keys = Object.keys(left.values);
    if (keys.length !== Object.keys(right.values).length) return true;
    // A saved number and its picker text represent the same selection.
    for (const key of keys) {
      if (!Object.hasOwn(right.values, key) || String(left.values[key]) !== String(right.values[key])) return true;
    }
    return !sameSettings(settings(left), settings(right));
  };
  return changed(profile.loadout, current) || (profile.baseline && baseline
    ? changed(profile.baseline, baseline) : (profile.baseline ?? null) !== baseline);
}

/** Explicit persistence only. No constructor reads, startup writes or draft/history integration. */
export class LoadoutProfiles {
  private state: LoadoutProfileStore | null = null;
  private stored: string | null = null;
  private readonly storage: () => ProfileStorage;
  private readonly readOnly: boolean;
  constructor(storage: () => ProfileStorage = () => localStorage, readOnly = false) { this.storage = storage; this.readOnly = readOnly; }

  private result<T>(operation: () => T): ProfileResult<T> {
    try { return { ok: true, value: operation() }; }
    catch (error) { return { ok: false, error: error instanceof ProfileError ? error : new ProfileError('invalid-data', '配置操作失敗。') }; }
  }
  private read(): string | null {
    try { return this.storage().getItem(profilesKey); }
    catch { throw new ProfileError('read-failed', '無法讀取配置庫。'); }
  }
  /** Call explicitly after a conflict to review the latest library before retrying. */
  load(): ProfileResult<void> {
    return this.result(() => {
      const raw = this.read();
      const next = parseProfileStore(raw);
      this.stored = raw; this.state = next;
    });
  }
  reload(): ProfileResult<LoadoutProfileStore> {
    const loaded = this.load();
    return loaded.ok ? this.getStore() : loaded;
  }
  listProfiles(): ProfileResult<Pick<SavedLoadoutProfile, 'id' | 'name'>[]> {
    return this.result(() => this.current().profiles.map(({id, name}) => ({id, name})));
  }
  checkCurrent(): ProfileResult<void> {
    return this.result(() => {
      this.current();
      if (this.read() !== this.stored) throw new ProfileError('conflict', '配置庫已在其他分頁更新。請先匯出目前草稿，再重新整理。');
    });
  }
  private current(): LoadoutProfileStore {
    if (!this.state) throw new ProfileError('not-loaded', '請先讀取配置庫。');
    return this.state;
  }
  getStore(): ProfileResult<LoadoutProfileStore> { return this.result(() => structuredClone(this.current())); }
  private find(store: LoadoutProfileStore, id: string): SavedLoadoutProfile {
    const profile = store.profiles.find(item => item.id === id);
    if (!profile) throw new ProfileError('not-found', '找不到指定配置。');
    return profile;
  }
  getProfile(id: string): ProfileResult<SavedLoadoutProfile> {
    return this.result(() => structuredClone(this.find(this.current(), id)));
  }
  // 僅匯出已驗證的內部存檔。畫面只取得文字，不再複製整庫交回來重新驗證。
  exportBackup(id?: string) {
    const store = this.current();
    if (id === undefined) return { json: encodeLibrary(store, false, 'normalized'), name: '全部配置' };
    const profile = this.find(store, id);
    return { json: encodeLibrary(singleProfileStore(profile), true, 'normalized'), name: profile.name };
  }
  // 跨分頁只需知道指定配置是否一致，不必複製兩份完整配裝交給畫面。
  hasSameProfile(id: string, other: LoadoutProfiles): boolean {
    const a = this.state?.profiles.find(profile => profile.id === id);
    const b = other.state?.profiles.find(profile => profile.id === id);
    return !!a && !!b && a.updatedAt === b.updatedAt && a.name === b.name
      && JSON.stringify(a) === JSON.stringify(b);
  }
  // The draft badge only needs two scalars. Keep both saved loadouts private.
  profileStatus(id: string, current: LoadoutState, baseline: LoadoutState | null) {
    return this.result(() => {
      const profile = this.find(this.current(), id);
      return { name: profile.name, dirty: isProfileDirty(profile, current, baseline) };
    });
  }
  private uniqueName(store: LoadoutProfileStore, name: string, id?: string): string {
    if (typeof name === 'string' && !name.trim()) {
      const used = new Set(store.profiles.filter(entry => entry.id !== id).map(entry => entry.name));
      let suffix = 0;
      while (used.has('未命名' + (suffix || ''))) suffix++;
      return '未命名' + (suffix || '');
    }
    const normalized = profileName(name);
    if (store.profiles.some(item => item.id !== id && item.name === normalized)) throw new ProfileError('duplicate-name', '已有同名配置。');
    return normalized;
  }
  private mutate<T>(change: (next: LoadoutProfileStore, checked: Set<LoadoutState>) => T, { forceWrite = false } = {}): ProfileResult<T> {
    return this.result(() => {
      if (this.readOnly) throw new ProfileError('read-only', '範例模式不保存命名配置。');
      const current = this.current();
      // Operations edit profile metadata and replace whole snapshots. Never edit a
      // nested loadout in place, so a failed write leaves the old library intact.
      const next = {...current, profiles: current.profiles.map(profile => ({...profile}))};
      const checked = new Set<LoadoutState>();
      const value = change(next, checked);
      const raw = JSON.stringify(next);
      const unchanged = !forceWrite && raw === this.stored;
      if (!unchanged) {
        rememberSnapshots(checked, current);
        validateProfileStore(next, { checked });
      }
      if (this.read() !== this.stored) throw new ProfileError('conflict', '配置庫已有更新。請先匯出目前草稿，再重新整理。');
      if (unchanged) return structuredClone(value);
      try { this.storage().setItem(profilesKey, raw); }
      catch (error) {
        const quota = error instanceof Error && error.name === 'QuotaExceededError';
        throw new ProfileError(quota ? 'quota-exceeded' : 'write-failed', quota ? '儲存空間不足；配置未更新。' : '無法保存配置。');
      }
      // Detect intervening writes where observable; localStorage has no atomic compare-and-swap.
      if (this.read() !== raw) throw new ProfileError('conflict', '保存期間配置庫已有更新。請先匯出目前草稿，再重新整理。');
      this.state = next; this.stored = raw;
      return structuredClone(value);
    });
  }
  createProfile(name: string, loadout: LoadoutState, baseline?: LoadoutState | null): ProfileResult<SavedLoadoutProfile> {
    return this.mutate(store => {
      const date = new Date().toISOString();
      const profile: SavedLoadoutProfile = { id: crypto.randomUUID(), name: this.uniqueName(store, name), loadout: snapshot(loadout), createdAt: date, updatedAt: date };
      if (baseline !== undefined) profile.baseline = baseline === null ? null : snapshot(baseline);
      store.profiles.push(profile);
      return profile;
    });
  }
  renameProfile(id: string, name: string): ProfileResult<SavedLoadoutProfile> {
    return this.mutate(store => {
      const profile = this.find(store, id);
      const normalized = this.uniqueName(store, name, id);
      if (profile.name === normalized) return profile;
      profile.name = normalized;
      profile.updatedAt = new Date(Math.max(Date.now(), Date.parse(profile.updatedAt))).toISOString();
      return profile;
    });
  }
  duplicateProfile(id: string): ProfileResult<SavedLoadoutProfile> {
    return this.mutate(store => {
      const original = this.find(store, id);
      let name = '', number = 1;
      do {
        const suffix = number === 1 ? '（副本）' : '（副本 ' + number + '）';
        name = Array.from(original.name).slice(0, 40 - Array.from(suffix).length).join('') + suffix;
        number++;
      } while (store.profiles.some(profile => profile.name === name));
      const date = new Date().toISOString();
      const profile = { ...structuredClone(original), id: crypto.randomUUID(), name, createdAt: date, updatedAt: date };
      store.profiles.push(profile);
      return profile;
    });
  }
  deleteProfile(id: string): ProfileResult<void> {
    return this.mutate(store => {
      this.find(store, id);
      store.profiles = store.profiles.filter(profile => profile.id !== id);
      if (store.activeProfileId === id) store.activeProfileId = null;
    });
  }
  /** Omit baseline to retain it; pass null to explicitly remove it. */
  saveProfile(id: string, loadout: LoadoutState, baseline?: LoadoutState | null): ProfileResult<SavedLoadoutProfile> {
    return this.mutate(store => {
      const profile = this.find(store, id);
      const updated = { ...profile, loadout: snapshot(loadout) };
      if (baseline !== undefined) updated.baseline = baseline === null ? null : snapshot(baseline);
      // Both sets of fields already have snapshot's deterministic key order.
      if (JSON.stringify(updated) === JSON.stringify(profile)) return profile;
      Object.assign(profile, updated);
      profile.updatedAt = new Date(Math.max(Date.now(), Date.parse(profile.updatedAt))).toISOString();
      return profile;
    });
  }
  /** Validate a complete backup before a single optimistic library write. */
  restoreProfiles(incoming: LoadoutProfileStore, mode: 'merge' | 'replace'): ProfileResult<LoadoutProfileStore> {
    const result = this.importProfiles(incoming, mode);
    return result.ok ? this.getStore() : result;
  }
  // 畫面只需要匯入結果，另有需要時才由 restoreProfiles 取出整庫副本。
  importProfiles(incoming: LoadoutProfileStore, mode: 'merge' | 'replace'): ProfileResult<void> {
    return this.mutate((store, checked) => {
      const validated = validateProfileStore(incoming);
      if (mode !== 'merge' && mode !== 'replace') throw new ProfileError('invalid-data', '請選擇還原方式。');
      rememberSnapshots(checked, validated);
      if (mode === 'replace') {
        store.profiles = validated.profiles;
        store.activeProfileId = validated.activeProfileId;
        return;
      }
      const ids = new Set(store.profiles.map(profile => profile.id));
      const names = new Set(store.profiles.map(profile => profile.name));
      for (const profile of validated.profiles) {
        if (ids.has(profile.id)) profile.id = crypto.randomUUID();
        const base = profile.name;
        let count = 1;
        while (names.has(profile.name)) {
          const suffix = '（匯入 ' + count++ + '）';
          profile.name = Array.from(base).slice(0, 40 - Array.from(suffix).length).join('') + suffix;
        }
        ids.add(profile.id);
        names.add(profile.name);
        store.profiles.push(profile);
      }
    }, { forceWrite: true }); // An explicit restore must verify storage even for an identical backup.
  }

}

export const profileBackupLimit = archiveLimit;
function singleProfileStore(profile: SavedLoadoutProfile): LoadoutProfileStore {
  return { schemaVersion: 1, activeProfileId: null, profiles: [profile] };
}
export function exportProfileBackup(store: LoadoutProfileStore): string {
  return encodeLibrary(validateProfileStore(store), false, 'normalized');
}
export function exportNamedProfile(profile: SavedLoadoutProfile): string {
  return encodeLibrary(validateProfileStore(singleProfileStore(profile)), true, 'normalized');
}
