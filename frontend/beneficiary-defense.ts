import type { DamageBase } from '../features/buff-simulator/calculation/types.ts';
import { validDamageBase } from '../features/buff-simulator/frontend/damage-basis-state.ts';
import { createCatalogIndex, type CatalogIndex } from './catalog-index.ts';
import { invalidLoadoutFields } from './loadout-field-transfer.ts';
import type { GameData } from './data.ts';
import { parseState, type LoadoutState } from './state.ts';
import { equipmentDefenseRates, evaluateLoadout, projectDamage } from './projection.ts';

// Only the latest draft can be reused. Release its parsed fields as soon as damage validation finishes.
// 選項失效時 damage 為 null，仍可在需要時另取破防率。
type DraftSummary = { raw: string; rates?: number[]; damage: DamageBase | { error: unknown } | null; pendingValidation?: LoadoutState };
type DataSource = { url: string; request: Promise<GameData>; catalog?: CatalogIndex; latest?: DraftSummary };
let cached: DataSource | undefined;
function loadBeneficiaryData(dataUrl: string) {
  if (!cached || cached.url !== dataUrl) {
    const request = fetch(dataUrl, { cache: 'force-cache' }).then(async response => {
      if (!response.ok) throw new Error('無法讀取首頁遊戲資料');
      return response.json() as Promise<GameData>;
    });
    cached = { url: dataUrl, request };
    request.catch(() => { if (cached?.request === request) cached = undefined; });
  }
  return cached;
}

function parseDefenseDraft(raw: string) {
  const state = parseState(raw);
  if (!state) throw new Error('首頁配裝格式無效');
  return state;
}

/** Readonly bridge to the homepage engine; no second loadout format or persisted totals. */
export async function readBeneficiaryDefense(dataUrl: string, raw: string | null): Promise<{ rates: number[]; source: 'loadout' | 'empty' }> {
  if (!raw) return { rates: [0], source: 'empty' };
  if (cached?.url === dataUrl && cached.latest?.raw === raw && cached.latest.rates) {
    return { rates: cached.latest.rates.slice(), source: 'loadout' };
  }
  // 第一次先檢查草稿才下載資料。已有請求時，等同時發出的傷害引用完成再判斷是否需要解析。
  const state = cached?.url === dataUrl ? undefined : parseDefenseDraft(raw);
  const source = loadBeneficiaryData(dataUrl);
  const data = await source.request;
  const previous = source.latest?.raw === raw ? source.latest : undefined;
  if (previous?.rates) return { rates: previous.rates.slice(), source: 'loadout' };
  const summary = summarize(data, state ?? parseDefenseDraft(raw), raw, previous?.damage === null ? 'invalid' : 'pending');
  source.latest = summary;
  return { rates: summary.rates.slice(), source: 'loadout' };
}

function summarize(data: GameData, state: LoadoutState, raw: string, validation: 'pending' | 'valid' | 'invalid') {
  const evaluation = evaluateLoadout(data, state, false);
  if (!evaluation.attributes) throw evaluation.attributeError;
  const equipment = equipmentDefenseRates(evaluation);
  const rates = equipment.length ? equipment : [0];
  if (validation === 'invalid') return { raw, rates, damage: null };
  // Partial drafts and ambiguous lowerwear may still supply usable defense rates.
  let damage: DraftSummary['damage'];
  try {
    damage = evaluation.damage ? damageBase(state, evaluation.damage.result) : { error: evaluation.damageError };
  } catch (error) {
    damage = { error };
  }
  return { raw, rates, damage, pendingValidation: validation === 'pending' ? state : undefined };
}

function parseDamageDraft(raw: string) {
  let state;
  try { state = parseState(raw); } catch { throw new Error('首頁工作草稿格式無效。'); }
  if (!state) throw new Error('首頁工作草稿格式無效。');
  return state;
}

const invalidOptions = '首頁工作草稿含無效或已變更的選項，請在傷害計算機確認並保存後再引用。';
function validDraftOptions(data: GameData, state: LoadoutState, source?: DataSource) {
  // 同一份下載資料不會被修改，沿用讀取防禦時已建立的裝備索引。
  const catalog = source ? source.catalog ??= createCatalogIndex(data, source.url, 'reuse') : createCatalogIndex(data);
  const role = catalog.classById(state.Job);
  return !!role?.active && !invalidLoadoutFields(state, data, catalog).length;
}

function damageBase(state: LoadoutState, result: ReturnType<typeof projectDamage>['result']): DamageBase {
  if (!Number.isFinite(result.finalDamage.finalDamage) || result.finalDamage.finalDamage <= 0) {
    throw new Error('首頁工作草稿未能計算有效傷害。');
  }
  const crit = result.attributes.stats.critDamagePct;
  const boss = result.attributes.stats.bossDamagePct;
  if (!crit || !boss) throw new Error('首頁工作草稿缺少致命傷害或 Boss 傷害。');

  const effectiveCrit = (stats: number, damage: typeof result) => stats
    + damage.classCritDamagePassivePct + damage.multiplicativeCritDamage.value * 100;
  const base = { critDamagePct: effectiveCrit(crit.finalTotal, result), bossDamagePct: boss.finalTotal };
  if (state.lowerwearAlternativeEnabled && !state.bossHealthCondition?.enabled) {
    const actual = (stat: typeof crit, slot: 'lowerwearA' | 'lowerwearB') =>
      Math.min(stat.cap ?? Infinity, stat.sharedTotal + stat[slot]);
    const critIn = (slot: 'lowerwearA' | 'lowerwearB') => effectiveCrit(actual(crit, slot),
      result.lowerwearConfigurations?.find(entry => entry.configuration === slot)?.result ?? result);
    if (Math.abs(critIn('lowerwearA') - critIn('lowerwearB')) > 1e-9
      || Math.abs(actual(boss, 'lowerwearA') - actual(boss, 'lowerwearB')) > 1e-9) {
      throw new Error('下衣與強／排褲的致命傷害或 Boss 傷害不同。請在首頁選定單一情境，或自行設定。');
    }
  }
  if (!validDamageBase(base)) throw new Error('首頁工作草稿沒有合法的基礎傷害屬性。');

  return base;
}

/** Read the working draft with the same rules and effective totals as the calculator. */
export function projectBeneficiaryDamage(data: GameData, raw: string): DamageBase {
  const state = parseDamageDraft(raw);
  if (!validDraftOptions(data, state)) throw new Error(invalidOptions);
  return damageBase(state, projectDamage(data, state).result);
}

export async function readBeneficiaryDamage(dataUrl: string, raw: string): Promise<DamageBase> {
  const source = loadBeneficiaryData(dataUrl);
  let summary = source.latest;
  if (summary?.raw !== raw || summary.pendingValidation) {
    const data = await source.request;
    // 等待期間可能已有其他引用完成，重新確認草稿後才做驗證。
    summary = source.latest;
    if (summary?.raw !== raw) {
      const state = parseDamageDraft(raw);
      summary = source.latest = validDraftOptions(data, state, source)
        ? summarize(data, state, raw, 'valid') : { raw, damage: null };
    } else if (summary.pendingValidation) {
      // 選項失效時仍可沿用破防率，驗證完成後不再保留整份配裝。
      if (!validDraftOptions(data, summary.pendingValidation, source)) summary.damage = null;
      summary.pendingValidation = undefined;
    }
  }
  const { damage } = summary;
  if (damage === null) throw new Error(invalidOptions);
  if ('error' in damage) throw damage.error;
  return { ...damage };
}
