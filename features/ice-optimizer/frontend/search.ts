import { catalogIdentity } from '../../../frontend/catalog-identity.ts';
import { rightIceCooldown } from '../../../frontend/right-ice-cooldown.ts';
import { iceSlots, outfitItems } from './series-order.ts';
import { upgradeCatalogState } from '../../../frontend/legacy-catalog.ts';
import { evaluateLoadout, projectDamage } from '../../../frontend/projection.ts';
import { prepareIceDamage } from './candidate-damage.ts';
import { resolveRightIceSetCounts, resolveRightIceSetEffects } from '../../../calculation/equipment-effects.ts';
import type { GameData } from '../../../frontend/data.ts';
import { resolveBossDefenseInput, type LoadoutState } from '../../../frontend/state.ts';
import { cooldownUnavailable, snapshotIceSearchConstraints } from './search-policy.ts';
import type { IceSearchConstraints, IceSearchDomain } from './search-policy.ts';
import { combinations, damageTolerance, iceStructurePlan, visitIceStructures, iceFields, sameDamage } from './search-shared.ts';
import type { IceProgress, IceResult, IceResultAlternative, IceSearchResult } from './search-shared.ts';

export { canAssignSetCounts, damageTolerance, describeIceSearchStatus, generateIceSearchStructures, generateThreeSetStructures,
  iceFields, isThreeSetIceCandidate, sameDamage } from './search-shared.ts';
export type { IceProgress, IceResult, IceResultAlternative, IceSearchResult, IceStrategyMetrics, IceStructureStats } from './search-shared.ts';

const RESULT_LIMIT = 5;
const MAX_EVALUATIONS = 50_000;
const FINAL_SINGLE_RESERVE = 1_500;
const EXPLORATION_LIMIT = MAX_EVALUATIONS - FINAL_SINGLE_RESERVE - RESULT_LIMIT;
const MAX_RESULT_POOL = 500;
const LOCAL_STARTS = 24;
const PAIR_STARTS = 8;
const PAIR_CANDIDATES_PER_START = 1_500;
const LNS_STARTS = 8;

export function withSelections(base: LoadoutState, items: Record<string, string>, seriesIds: readonly string[],
  setFields: readonly string[]): LoadoutState {
  const values = { ...base.values, ...items };
  for (const [index, field] of setFields.entries()) values[field] = seriesIds[index] ?? '';
  return { ...base, values };
}

function damage(data: GameData, state: LoadoutState, externalDefenseBreakRate = 0, defenseIgnoreAdditive = 0): number | null {
  try {
    const value = projectDamage(data, state, externalDefenseBreakRate, defenseIgnoreAdditive).result.finalDamage.finalDamage;
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch { return null; }
}

type IceOrder = Pick<ReturnType<typeof iceSlots>, 'tieKey' | 'compareSeries'>;
const defaultOrder: IceOrder = { tieKey: id => id, compareSeries: (a, b) => a.localeCompare(b, 'zh-Hant') };

function byDamageDescending(a: { damage: number }, b: { damage: number }): number {
  return a.damage > b.damage ? -1 : a.damage < b.damage ? 1 : 0;
}

// 起點只看傷害完全相同的並列。取足起點就停止，不再轉換後面的配裝。
function* rank<T extends { damage: number }>(items: T[], limit: number, order: IceOrder): Generator<T, undefined> {
  items.sort(byDamageDescending);
  for (let start = 0; start < items.length && start < limit;) {
    let end = start + 1;
    while (end < items.length && items[end].damage === items[start].damage) end++;
    if (end === start + 1) yield items[start];
    else {
      // 即使截點落在並列中間，也要先按原有的配裝順序排完整組。
      const tied = items.slice(start, end).map(item => ({
        item, key: JSON.stringify(item, (_, part) => typeof part === 'string' ? order.tieKey(part) : part),
      })).sort((a, b) => a.key.localeCompare(b.key, 'en'));
      for (let i = start; i < end && i < limit; i++) yield tied[i - start].item;
    }
    start = end;
  }
}

function resultIdentity(result: IceResultAlternative, order = defaultOrder): string {
  return JSON.stringify([Object.entries(result.choices).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([field, id]) => [field, order.tieKey(id)]),
    [...result.seriesIds].sort(order.compareSeries).map(order.tieKey)]);
}

/** Groups full-engine results by a tight, explicit floating-point tolerance. */
export function groupIceResults(candidates: readonly IceResultAlternative[], limit = RESULT_LIMIT, order = defaultOrder): IceResult[] {
  const unique = new Map<string, IceResultAlternative>();
  for (const candidate of candidates) {
    const key = resultIdentity(candidate);
    const previous = unique.get(key);
    if (!previous || candidate.damage > previous.damage
      || (candidate.isBaseline && !previous.isBaseline)) {
      unique.set(key, { ...candidate, isBaseline: Boolean(previous?.isBaseline || candidate.isBaseline) });
    }
  }
  return groupUniqueResults([...unique.values()], limit, order);
}

// The search pool is already unique. Only ties inside a retained rank need
// full outfit identities, including all alternatives on the last rank.
function groupUniqueResults(candidates: IceResultAlternative[], limit: number, order: IceOrder): IceResult[] {
  candidates.sort(byDamageDescending);
  const groups: IceResult[] = [];
  for (let start = 0; start < candidates.length && groups.length < limit;) {
    const first = candidates[start];
    let end = start + 1;
    while (end < candidates.length && sameDamage(first.damage, candidates[end].damage)) end += 1;
    let alternatives = candidates.slice(start, end);
    if (alternatives.length > 1) {
      alternatives = alternatives.map(candidate => ({ candidate, tie: resultIdentity(candidate, order) }))
        .sort((a, b) => byDamageDescending(a.candidate, b.candidate) || a.tie.localeCompare(b.tie, 'en')
          || resultIdentity(a.candidate).localeCompare(resultIdentity(b.candidate), 'en'))
        .map(entry => entry.candidate);
    }
    groups.push({ ...alternatives[0], alternatives });
    start = end;
  }
  return groups;
}

function meetsDamageFloor(damage: number, floor: number | null): boolean {
  return floor === null || damage > floor || sameDamage(damage, floor);
}

/** A null floor allows lower damage when the baseline misses the cooldown requirement. */
export function rankIceRecommendations(candidates: readonly IceResultAlternative[], baselineDamage: number | null,
  limit = RESULT_LIMIT, order = defaultOrder): IceResult[] {
  return groupIceResults(candidates.filter(candidate => meetsDamageFloor(candidate.damage, baselineDamage)), limit, order);
}

type IceProfile = {
  names: string[];
  counts: number[];
  key: string;
  effects?: ReturnType<typeof resolveRightIceSetEffects> | null;
};
type Neighbor = { choices: Record<string, string>; profile: IceProfile };

/** 同一組系列的起點與鄰近配裝共用套效。件數決定套效，單件屬性和冷卻仍須逐套確認。 */
function createProfileLookup(fields: readonly string[], required: readonly string[], order: IceOrder,
  ordinal: (id: string) => string) {
  const groups = new WeakMap<readonly string[], { names: string[]; key: string; profiles: Map<number, IceProfile> }>();
  const radix = fields.length + 1;
  return (choices: Record<string, string>, selected: readonly string[], counts?: readonly number[], seed = false): IceProfile | null => {
    let group = groups.get(selected);
    if (!group) {
      if (selected.length !== 3 || new Set(selected).size !== 3 || !required.every(id => selected.includes(id))) return null;
      const names = [...selected].sort(order.compareSeries);
      group = { names, key: names.map(ordinal).join(''), profiles: new Map() };
      groups.set(selected, group);
      // 起點按系列連續產生，換組就能釋放整組套效。局部搜尋才需要從排名回查。
      if (!seed) groups.set(names, group);
    }
    const { names, profiles } = group;
    let a = 0, b = 0, c = 0;
    if (counts) {
      // 搜尋起點及多部位換裝已統計件數，依排名使用的系列順序讀取。
      a = counts[selected.indexOf(names[0])];
      b = counts[selected.indexOf(names[1])];
      c = counts[selected.indexOf(names[2])];
    } else {
      for (let i = 0; i < fields.length; i++) {
        const name = choices[fields[i]];
        if (name === names[0]) a++;
        else if (name === names[1]) b++;
        else if (name === names[2]) c++;
      }
    }
    if (a < 3 || b < 3 || c < 3) return null;
    // 每套件數都小於 radix，三個件數可對應到唯一索引。
    const index = (a * radix + b) * radix + c;
    let profile = profiles.get(index);
    if (!profile) {
      profile = { names, counts: [a, b, c], key: group.key + index };
      profiles.set(index, profile);
    }
    return profile;
  };
}

/** Bounded heuristic over complete right ice with exactly three active 3-piece-or-higher bonuses. */
// Run in a dedicated Worker. The page receives progress and terminates the
// Worker directly, so the search need not wait for a timer between batches.
export async function searchIce(data: GameData, base: LoadoutState,
  onProgress: (progress: IceProgress) => void, constraints: IceSearchConstraints = {},
  strategy: 'A' | 'C' = 'A', externalDefenseBreakRate = 0, defenseIgnoreAdditive = 0): Promise<IceSearchResult> {
  return runIceStrategy(prepareSearch(data, base, constraints, externalDefenseBreakRate, defenseIgnoreAdditive), onProgress, strategy);
}

type InitialRanking = {
  scores: Map<string, number | null>;
  scoresFromA: Map<string, number | null>;
  pool: Map<string, IceResult>;
  elite: Map<string, { key: string; candidate: IceResult }>;
  best: IceResult | null;
  nextPrune: number;
  budgetUsed: number;
  budgetExhausted: boolean;
  stats: IceSearchResult['structures'];
};

// 同一次搜尋共用初始排名與相同配裝的分數，兩種策略各自選擇起點、計算預算與驗算排名。
export function searchIcePair(data: GameData, base: LoadoutState, onProgress: (progress: IceProgress) => void,
  constraints: IceSearchConstraints = {}, externalDefenseBreakRate = 0, defenseIgnoreAdditive = 0) {
  const start = performance.now();
  const setup = prepareSearch(data, base, constraints, externalDefenseBreakRate, defenseIgnoreAdditive);
  const shared: { initial?: InitialRanking } = {};
  const a = runIceStrategy(setup, update => onProgress({ ...update, strategy: 'A' }), 'A', shared);
  const split = performance.now();
  const c = runIceStrategy(setup, update => onProgress({ ...update, strategy: 'C',
    completedBudget: a.budgetUsed, completedEvaluated: a.evaluated }), 'C', shared);
  return { a, c, elapsedA: split - start, elapsedC: performance.now() - split };
}

function prepareSearch(data: GameData, base: LoadoutState, constraints: IceSearchConstraints,
  externalDefenseBreakRate: number, defenseIgnoreAdditive: number) {
  base = upgradeCatalogState(base);
  const order = iceSlots(data);
  const {keys} = order;
  constraints = snapshotIceSearchConstraints(constraints);
  const defense = base.values['Stage.BossDEF'];
  if ((typeof defense !== 'string' && typeof defense !== 'number') || resolveBossDefenseInput(String(defense)) === null) {
    throw new RangeError('搜尋設定無效：Stage.BossDEF 請輸入 0 至 100 的數值，最多兩位小數。');
  }
  for (const field of ['Stage.Adapt', 'Stage.CritRatePenalty']) {
    const input = data.simulatorInputs.inputs.find(entry => entry.fieldIds.includes(field));
    const catalog = data.simulatorInputs.catalogs.find(entry => entry.id === input?.catalogId);
    const value = base.values[field];
    if (value === '' || value === null || value === undefined || !catalog?.options.some(option => option.value === Number(value))) {
      throw new RangeError(`搜尋設定無效：${field} 必須是傷害計算機可選的關卡數值。`);
    }
  }
  const baselineDamage = projectDamage(data, base, externalDefenseBreakRate, defenseIgnoreAdditive).result.finalDamage.finalDamage;
  if (!Number.isFinite(baselineDamage) || baselineDamage <= 0) throw new RangeError('目前配裝無法取得有效的最終傷害。');
  const fields = iceFields(data);
  const rawChoices = Object.fromEntries(fields.right.map(entry => [entry.selectionField,
    keys.get(String(base.values[entry.selectionField] ?? '')) ?? '']));
  const plan = iceStructurePlan(data, rawChoices, constraints);
  const { domains: steps, requiredSets, minimum } = plan;
  const rightFieldOrder = fields.right.map(entry => entry.selectionField);
  const fieldOrder = steps.map(step => step.field);
  const allowedItems = steps.map(({ field, names }) => {
    const slot = order.slots.get(field)!;
    return { field, items: new Map(names.map(name => [name, slot.get(name)!])) };
  });
  const { effects: effectsById } = catalogIdentity(data).rightIce();
  const currentChoices = Object.fromEntries(fieldOrder.map(field => [field, rawChoices[field]]));
  // Equality only, scoped to one search. Fixed slot order, then the selected sets.
  // Ranking, exports and saved configurations always use the original permanent IDs.
  const ordinals = new Map<string, string>();
  const ordinal = (id: string) => {
    const existing = ordinals.get(id);
    if (existing !== undefined) return existing;
    // 常用系列各佔一個字元。保留最後一碼作為長編號前綴，避免擴充目錄時撞碼。
    const index = ordinals.size;
    const code = index < 255 ? String.fromCharCode(index) : '\xff' + index + ';';
    ordinals.set(id, code);
    return code;
  };
  const profileFor = createProfileLookup(rightFieldOrder, requiredSets, order, ordinal);
  const codes: string[] = [];
  const cacheKey = (choices: Record<string, string>, names: readonly string[]) => {
    for (let i = 0; i < fieldOrder.length; i++) codes[i] = ordinal(choices[fieldOrder[i]] ?? '');
    for (let i = 0; i < names.length; i++) codes[fieldOrder.length + i] = ordinal(names[i]);
    codes.length = fieldOrder.length + names.length;
    return codes.join('');
  };
  const candidateKey = (candidate: IceResultAlternative) => cacheKey(candidate.choices, candidate.seriesIds);
  const selectedEffects = (selected: readonly string[], counts?: readonly number[]) => {
    try {
      const effects = counts ? resolveRightIceSetCounts(data.rightIceSets, selected, counts)
        : resolveRightIceSetEffects(data.rightIceSets, rightFieldOrder.map(field => currentChoices[field] ?? ''), selected);
      const resolvedNames = new Set(effects.map(source => effectsById.get(source.sourceId)?.seriesId));
      return selected.every(name => resolvedNames.has(name)) ? effects : null;
    } catch { return null; }
  };
  // 僅供本次同步評分使用。輸出的候選仍各自保留獨立的配裝。
  const trialItems: Record<string, string> = {};
  const resolveItems = (choices: Record<string, string>) => {
    for (let i = 0; i < allowedItems.length; i++) {
      const { field, items: allowed } = allowedItems[i];
      const id = allowed.get(choices[field]);
      if (!id) return false;
      trialItems[field] = id;
    }
    return true;
  };
  const baselineSetNames = fields.setFields.map(field => String(base.values[field] ?? ''))
    .filter(Boolean).sort(order.compareSeries);
  const baselineCandidate: IceResultAlternative = {
    choices: { ...currentChoices }, seriesIds: baselineSetNames, damage: baselineDamage, isBaseline: true,
  };
  const baselineMeetsCooldown = !minimum || rightIceCooldown(data, base.values) >= minimum;
  const damageFloor = baselineMeetsCooldown ? baselineDamage : null;
  const baselineProfile = profileFor(currentChoices, baselineSetNames);
  const baselineGameLegal = rightFieldOrder.every(field => order.slots.get(field)!.has(currentChoices[field]))
    && selectedEffects(baselineSetNames, baselineProfile?.counts) !== null;
  const baselineInScope = baselineMeetsCooldown && baselineGameLegal && baselineProfile !== null && resolveItems(currentChoices);
  const exportResult = (result: IceResult): IceResult => ({
    ...result, seriesIds: [...result.seriesIds], choices: outfitItems(data, result.choices),
    ...(result.alternatives ? {alternatives: result.alternatives.map(exportResult)} : {}),
  });
  const baselineKey = baselineInScope ? candidateKey(baselineCandidate) : undefined;
  let prepared: ReturnType<typeof prepareIceDamage> | undefined;
  const candidateDamage = (items: Record<string, string>, names: string[], effects: ReturnType<typeof resolveRightIceSetEffects>) => {
    if (prepared) {
      try {
        const value = prepared(items, effects);
        return Number.isFinite(value) && value > 0 ? value : null;
      } catch {
        // A failed substitution cannot disqualify a candidate. Check the original projection.
        prepared = null;
      }
    }
    const state = withSelections(base, items, names, fields.setFields);
    if (prepared === null) return damage(data, state, externalDefenseBreakRate, defenseIgnoreAdditive);
    const evaluation = evaluateLoadout(data, state, false, true, externalDefenseBreakRate, defenseIgnoreAdditive);
    if (!evaluation.damage || !evaluation.comparisonInput) return null;
    prepared = prepareIceDamage(data, evaluation.comparisonInput, effects, evaluation.comparisonPreparation, evaluation.damage.result);
    const value = evaluation.damage.result.finalDamage.finalDamage;
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const evaluateCandidate = (choices: Record<string, string>, profile: IceProfile) => {
    if (profile.effects === undefined) profile.effects = selectedEffects(profile.names, profile.counts);
    const effects = profile.effects;
    if (!effects || !resolveItems(choices) || (minimum && rightIceCooldown(data, trialItems, { resolved: effects }) < minimum)) return;
    return candidateDamage(trialItems, profile.names, effects);
  };
  const verify = (candidate: IceResultAlternative) => {
    const items = outfitItems(data, candidate.choices);
    return damage(data, withSelections(base, items, candidate.seriesIds, fields.setFields), externalDefenseBreakRate, defenseIgnoreAdditive);
  };
  const baseline = { baselineDamage, baselineCandidate, baselineMeetsCooldown, baselineGameLegal,
    baselineInScope, baselineProfile, damageFloor, baselineKey };
  return { data, constraints, order, plan, fieldOrder, currentChoices, baseline,
    profileFor, evaluateCandidate, verify, candidateKey, cacheKey, exportResult };
}

function runIceStrategy(setup: ReturnType<typeof prepareSearch>, onProgress: (progress: IceProgress) => void,
  strategy: 'A' | 'C', shared?: { initial?: InitialRanking }): IceSearchResult {
  const { data, order, plan, fieldOrder, profileFor, candidateKey, cacheKey, exportResult } = setup;
  const { baselineDamage, baselineCandidate, baselineMeetsCooldown, baselineInScope,
    baselineProfile, damageFloor, baselineKey } = setup.baseline;
  const { domains: steps, suites: allSuitNames, minimum } = plan;
  let initial = shared?.initial;
  // 每個策略的搜尋上限都包含初評，實際計算次數只記一次。
  let evaluated = initial ? 0 : 1;
  let budgetUsed = initial?.budgetUsed ?? 1;
  let mainEvaluated = 0;
  let duplicateCandidates = 0;
  let invalidCandidates = 0;
  let lnsDuplicateCandidates = 0;
  let belowBaselineEvaluated = 0;
  let budgetExhausted = initial?.budgetExhausted ?? false;
  let singleComplete = false;
  let results: IceResult[] = [];
  let bestMain: IceResult | null = initial?.best ?? null;
  let rankingDirty = true;
  let lastRankingSignature = '';
  let lastProgressAt = -Infinity;
  let lastRankingAt = -Infinity;
  // 配裝鍵包含全部右冰部位和套效，其餘條件固定。分數表僅在這次搜尋內共用。
  let scored = initial?.scores ?? new Map<string, number | null>();
  const scoresFromA = initial?.scoresFromA;
  let seedScores: ReadonlyMap<string, number | null> | undefined;
  const resultPool = initial?.pool ?? new Map<string, IceResult>();
  let eliteByStructure: InitialRanking['elite'] | undefined = initial?.elite ?? new Map();
  const better = (candidate: IceResult | null, incumbent: IceResult) =>
    candidate !== null && candidate.damage > incumbent.damage + damageTolerance(incumbent.damage);
  let nextResultPoolPrune = initial?.nextPrune ?? MAX_RESULT_POOL;
  const currentResults = () => {
    if (rankingDirty) {
      results = groupUniqueResults([...resultPool.values()], RESULT_LIMIT, order);
      rankingDirty = false;
    }
    return results;
  };
  const recommendations = () => {
    if (damageFloor === null) return currentResults();
    // 搜尋池已按完整配裝去重。先排除低於基準的候選，再保留末位所有並列。
    const eligible: IceResultAlternative[] = [];
    for (const [key, candidate] of resultPool) {
      if (key !== baselineKey && meetsDamageFloor(candidate.damage, damageFloor)) eligible.push(candidate);
    }
    if (baselineInScope) eligible.push(baselineCandidate);
    return groupUniqueResults(eligible, RESULT_LIMIT, order);
  };
  const progress = (phase: string, force = false, finalRanking?: IceResult[]) => {
    const now = performance.now();
    if (!force && now - lastProgressAt < 160) return;
    lastProgressAt = now;
    const update: IceProgress = { evaluated, budgetUsed, phase,
      bestDamage: damageFloor === null ? bestMain?.damage ?? null : Math.max(bestMain?.damage ?? damageFloor, damageFloor),
      baselineMeetsCooldown,
      baselineDamage, baselineInScope };
    if (force || now - lastRankingAt >= 500) {
      lastRankingAt = now;
      const ranked = finalRanking ?? recommendations();
      const signature = finalRanking ? '' : JSON.stringify(ranked.map(group => group.alternatives?.map(item =>
        [candidateKey(item), item.damage, Boolean(item.isBaseline)])));
      if (signature !== lastRankingSignature || force) {
        update.results = ranked.map(exportResult);
        lastRankingSignature = signature;
      }
    }
    onProgress(update);
  };
  const rememberMain = (key: string, candidate: IceResult, profile: IceProfile) => {
    // 每個分數只計算一次。命中快取時只補回已從排名池移除的配裝。
    resultPool.set(key, candidate);
    rankingDirty = true;
    if (resultPool.size >= nextResultPoolPrune) {
      // 分組保留原候選的參照，刪除落榜者不影響剛排好的名次與並列。
      const keep = new Set<IceResultAlternative>();
      for (const group of currentResults()) for (const item of group.alternatives!) keep.add(item);
      resultPool.forEach((item, storedKey) => {
        if (!keep.has(item)) resultPool.delete(storedKey);
      });
      nextResultPoolPrune = resultPool.size + MAX_RESULT_POOL;
    }
    if (eliteByStructure) {
      const profileKey = profile.key;
      const previousElite = eliteByStructure.get(profileKey);
      if (!previousElite || better(candidate, previousElite.candidate)) eliteByStructure.set(profileKey, { key, candidate });
    }
    if (!bestMain || candidate.damage > bestMain.damage) bestMain = candidate;
  };
  if (!initial && baselineKey !== undefined && baselineProfile) {
    scored.set(baselineKey, baselineDamage);
    rememberMain(baselineKey, baselineCandidate, baselineProfile);
  }
  const score = (choices: Record<string, string>, profile: IceProfile, ceiling: number,
    key = cacheKey(choices, profile.names)): IceResult | null | undefined => {
    const { names } = profile;
    const local = scored.get(key);
    let cached = local === undefined ? seedScores?.get(key) : local;
    if (cached === undefined) {
      // C 第一次遇到 A 評過的配裝仍須扣一次預算，否則會改變能搜尋到的範圍。
      if (budgetUsed >= ceiling) { budgetExhausted = true; return undefined; }
      budgetUsed += 1;
      if (scoresFromA) {
        cached = scoresFromA.get(key);
        if (cached !== undefined) {
          scoresFromA.delete(key);
          scored.set(key, cached);
        }
      }
    }
    if (cached !== undefined) {
      duplicateCandidates += 1;
      if (cached === null) return null;
      const known = resultPool.get(key);
      if (known) return known;
      const candidate = { choices, seriesIds: names, damage: cached, isBaseline: false };
      rememberMain(key, candidate, profile);
      return candidate;
    }
    const value = setup.evaluateCandidate(choices, profile);
    if (value === undefined) {
      invalidCandidates += 1;
      scored.set(key, null);
      return null;
    }
    evaluated += 1;
    mainEvaluated += 1;
    // 每次變更部位都建立新的 choices，搜尋期間可安全共用，輸出時才換成裝備 ID。
    const candidate = value === null ? null : { choices, seriesIds: names, damage: value, isBaseline: false };
    if (candidate && candidate.damage < baselineDamage
      && !sameDamage(candidate.damage, baselineDamage)) belowBaselineEvaluated += 1;
    scored.set(key, candidate?.damage ?? null);
    if (candidate) rememberMain(key, candidate, profile);
    return candidate;
  };

  let stats: IceSearchResult['structures'];
  if (initial) {
    stats = initial.stats;
    initial = undefined;
    if (shared) shared.initial = undefined;
  } else {
    progress('正在整理合法套效結構', true);
    // Seeds are unique: a full outfit fixes the selected-set piece-count profile;
    // variants within that profile are deduplicated. Only the baseline can already
    // be cached here. This prefix therefore includes the first budget-stopping
    // attempt even if that one cached baseline is encountered along the way.
    let seedsAttempted = 0;
    stats = visitIceStructures(data, setup.currentChoices, plan, EXPLORATION_LIMIT + 1, seed => {
      if (budgetExhausted) return;
      const candidate = score(seed.choices, profileFor(seed.choices, seed.seriesIds, seed.counts, true)!, EXPLORATION_LIMIT);
      if (candidate === undefined) return;
      seedsAttempted += 1;
      if (seedsAttempted % 120 === 0) {
        progress('合法套效結構初始評估 ' + seedsAttempted + ' 套');
      }
    });
    if (!stats.seedCandidates) {
      if (minimum && stats.generationComplete) throw new RangeError(cooldownUnavailable);
      throw new RangeError('搜尋約束無可行解：無法組成三組各至少三件的有效右冰套效。');
    }
    stats.seedAttempts = seedsAttempted;
    stats.seedEvaluated = mainEvaluated;
    progress('合法套效結構初始評估完成');
    if (shared) {
      // A 的新增分數與初評分開存放。C 從初評開始，命中時才移入自己的分數表。
      shared.initial = { scores: scored, scoresFromA: new Map(), pool: new Map(resultPool), elite: new Map(eliteByStructure),
        best: bestMain, nextPrune: nextResultPoolPrune, budgetUsed, budgetExhausted, stats };
      seedScores = scored;
      scored = shared.initial.scoresFromA;
    }
  }

  const differsBy = (a: IceResult, b: IceResult, minimum: number) => {
    let count = 0;
    for (const field of fieldOrder) {
      if (a.choices[field] !== b.choices[field] && ++count >= minimum) return true;
    }
    return false;
  };
  const diverseStarts = (limit: number, eliteFirst = false): IceResult[] => {
    // 沿用評分時的配裝鍵，並保留各階段原有的同分起點順序。
    const unique = eliteFirst ? new Map<string, IceResult>() : new Map(resultPool);
    for (const { key, candidate } of eliteByStructure!.values()) unique.set(key, candidate);
    if (eliteFirst) resultPool.forEach((candidate, key) => unique.set(key, candidate));
    const candidates = rank([...unique.values()], limit * 14, order);
    const starts: IceResult[] = [];
    const suiteProfiles = new Set<string>();
    const setCountQuota = strategy === 'C' ? limit : Math.max(1, Math.floor(limit / (Math.min(data.rightIceSets.maxSelectedSets,
      data.rightIceSets.selectionFields.length) + 1)));
    // profileFor 已限定三組套效且排好系列順序。先挑不同套裝，再依原排名補齊。
    const skipped: IceResult[] = [];
    while (starts.length < setCountQuota) {
      const { value: candidate } = candidates.next();
      if (!candidate) break;
      const suites = candidate.seriesIds.join('|');
      if (suiteProfiles.has(suites) || starts.some(item => !differsBy(item, candidate, 2))) {
        skipped.push(candidate);
      } else {
        suiteProfiles.add(suites);
        starts.push(candidate);
      }
    }
    if (starts.length >= limit) return starts;
    for (const remaining of [skipped, candidates]) {
      for (const candidate of remaining) {
        if (starts.some(item => !differsBy(item, candidate, 1))) continue;
        starts.push(candidate);
        if (starts.length >= limit) return starts;
      }
    }
    return starts;
  };

  // 單件換裝不能拆掉已選系列的第三件。多件同時換裝仍可從其他部位補回。
  function equippedCounts(start: IceResult) {
    const counts = new Map<string, number>();
    for (const field of fieldOrder) {
      const name = start.choices[field];
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  }
  function singleOptions(start: IceResult, counts: ReadonlyMap<string, number>, domain: IceSearchDomain) {
    const name = start.choices[domain.field];
    return start.seriesIds.includes(name) && counts.get(name)! <= 3 ? [] : domain.names;
  }
  const completedSingleScans = new Set<string>();
  const improveSingles = (start: IceResult, ceiling: number): { result: IceResult; complete: boolean } => {
    let current = start;
    for (;;) {
      const scanKey = candidateKey(current);
      if (strategy === 'C' && completedSingleScans.has(scanKey)) return { result: current, complete: true };
      let best = current;
      const counts = equippedCounts(current);
      for (let index = 0; index < steps.length; index++) {
        const domain = steps[index];
        const options = singleOptions(current, counts, domain);
        for (let i = 0; i < options.length; i++) {
          const name = options[i];
          if (name === current.choices[domain.field]) continue;
          const choices = { ...current.choices, [domain.field]: name };
          const profile = profileFor(choices, current.seriesIds);
          if (!profile) continue;
          const trial = score(choices, profile, ceiling);
          if (trial === undefined) return { result: best, complete: false };
          if (better(trial, best)) best = trial!;
        }
        if (index % 4 === 3) {
          progress('單部位局部改善 ' + (index + 1) + '/' + steps.length);
        }
      }
      // 只換套效時，候選系列必須已穿滿三件。系列清單已去重，排序由 profileFor 統一處理。
      const replacements = allSuitNames.filter(name => (counts.get(name) ?? 0) >= 3 && !current.seriesIds.includes(name));
      for (let index = 0; index < current.seriesIds.length; index++) {
        for (const name of replacements) {
          const names = [...current.seriesIds];
          names[index] = name;
          const profile = profileFor(current.choices, names);
          if (!profile) continue;
          const trial = score(current.choices, profile, ceiling);
          if (trial === undefined) return { result: best, complete: false };
          if (better(trial, best)) best = trial!;
        }
      }
      if (!better(best, current)) {
        if (strategy === 'C') completedSingleScans.add(scanKey);
        return { result: current, complete: true };
      }
      current = best;
      progress('單部位找到改善，重新掃描完整鄰域');
    }
  };

  const localStarts = diverseStarts(LOCAL_STARTS, true);
  for (const [index, start] of localStarts.entries()) {
    const refined = improveSingles(start, EXPLORATION_LIMIT);
    if (!refined.complete) { budgetExhausted = true; break; }
    progress('結構內局部改善 ' + (index + 1) + '/' + localStarts.length);
  }

  // 雙部位替換與三、四部位重組都依原部位順序枚舉，最後一個部位先換。
  // 每個起點只用一份試穿配裝，符合套裝件數才複製，避免後續替換改到已入榜的配裝。
  function* neighbors(start: IceResult, options: IceSearchDomain[], sizes: number[]): Generator<Neighbor> {
    const choices = { ...start.choices };
    const equipped = equippedCounts(start);
    const initialCounts = start.seriesIds.map(name => equipped.get(name) ?? 0);
    const counts = [...initialCounts];
    const available = options.filter(option => option.names.length).map(({ field, names }) => {
      const series = names.map(name => start.seriesIds.indexOf(name));
      let supported = 0;
      for (const index of series) if (index >= 0) supported |= 1 << index;
      return { field, names, original: start.seriesIds.indexOf(start.choices[field]), series, supported };
    });
    // 每個位元代表一個已選系列。若剩餘部位都沒有該系列，就不可能補回缺件。
    const canRestore = (supported: number) => {
      for (let i = 0; i < counts.length; i++) {
        if (counts[i] < 3 && !(supported & (1 << i))) return false;
      }
      return true;
    };
    const positions = new Array<number>(Math.max(...sizes)).fill(0);
    const remainingSupport: number[] = [];
    const slots: typeof available = [];
    for (const size of sizes) for (const selected of combinations(available, size, slots)) {
      // 一次卸下要替換的部位。缺件總數超過剩餘空位時，後續怎麼換都無法湊足三套。
      for (let i = 0; i < counts.length; i++) counts[i] = initialCounts[i];
      let missing = 0;
      let supported = 0;
      for (let i = size - 1; i >= 0; i--) {
        const { original } = selected[i];
        if (original >= 0 && --counts[original] < 3) missing++;
        remainingSupport[i] = supported;
        supported |= selected[i].supported;
      }
      if (missing && !canRestore(supported)) continue;
      let depth = 0;
      while (depth >= 0) {
        const { field, names, series } = selected[depth];
        const position = positions[depth];
        if (position > 0) {
          const previous = series[position - 1];
          if (previous >= 0 && --counts[previous] < 3) missing++;
        }
        if (position === names.length) {
          choices[field] = start.choices[field];
          positions[depth] = 0;
          depth--;
          continue;
        }
        positions[depth]++;
        const next = series[position];
        if (next >= 0 && counts[next]++ < 3) missing--;
        if (missing && (missing > size - depth - 1 || !canRestore(remainingSupport[depth]))) continue;
        choices[field] = names[position];
        if (depth + 1 < size) {
          depth++;
          continue;
        }
        const profile = profileFor(choices, start.seriesIds, counts);
        if (profile) yield { choices: { ...choices }, profile };
      }
    }
  }
  const pairStarts = diverseStarts(PAIR_STARTS);
  const pairStates = pairStarts.map(start => {
    const options = steps.map(({ field, names }) => ({ field, names: names.filter(name => name !== start.choices[field]) }));
    return { iterator: neighbors(start, options, [2]), tried: 0, done: false };
  });
  let pairImprovement = false;
  while (budgetUsed < EXPLORATION_LIMIT) {
    let active = false;
    for (const state of pairStates) {
      if (state.done || state.tried >= PAIR_CANDIDATES_PER_START) continue;
      const next = state.iterator.next();
      if (next.done) { state.done = true; continue; }
      active = true;
      state.tried += 1;
      const previous = bestMain;
      const trial = score(next.value.choices, next.value.profile, EXPLORATION_LIMIT);
      if (trial === undefined) { budgetExhausted = true; break; }
      if (trial && previous && better(trial, previous)) pairImprovement = true;
      if (budgetUsed % 240 === 0) progress('跨結構雙部位交叉替換');
    }
    if (!active || budgetExhausted) break;
  }
  if (pairImprovement && bestMain && budgetUsed < EXPLORATION_LIMIT) {
    const refined = improveSingles(currentResults()[0], EXPLORATION_LIMIT);
    singleComplete = refined.complete;
    if (!refined.complete) budgetExhausted = true;
  }

  const lnsStarts = diverseStarts(LNS_STARTS);
  // No later phase selects starting outfits. Keep only the chosen starts and the ranking pool.
  eliteByStructure = undefined;
  const lnsSeen = new Set<string>();
  const makeAlternatives = (start: IceResult, startIndex: number) => {
    const options: IceSearchDomain[] = [];
    const counts = equippedCounts(start);
    for (const [fieldIndex, domain] of steps.entries()) {
      const individual: { name: string; damage: number }[] = [];
      for (const name of singleOptions(start, counts, domain)) {
        if (name === start.choices[domain.field]) continue;
        const choices = { ...start.choices, [domain.field]: name };
        const profile = profileFor(choices, start.seriesIds);
        if (!profile) continue;
        const trial = score(choices, profile, EXPLORATION_LIMIT);
        if (trial === undefined) { budgetExhausted = true; break; }
        if (trial) individual.push({ name, damage: trial.damage });
      }
      const bestIndividual = rank(individual, 1, order).next().value?.name;
      const target = start.seriesIds[(fieldIndex + startIndex + 1) % start.seriesIds.length];
      let structural = domain.names.find(name => name !== start.choices[domain.field]
        && name !== bestIndividual && name === target);
      const outsider = domain.names.find(name => name !== start.choices[domain.field]
        && name !== bestIndividual && name !== structural && !start.seriesIds.includes(name));
      if (!structural) structural = domain.names.find(name => name !== start.choices[domain.field]
        && name !== bestIndividual);
      const names = [...new Set([bestIndividual, structural, outsider]
        .filter((name): name is string => name !== undefined))];
      options.push({ field: domain.field, names });
    }
    return options;
  };
  const lnsStates: Array<{ iterator: Generator<Neighbor>; done: boolean }> = [];
  for (const [index, start] of lnsStarts.entries()) {
    lnsStates.push({ iterator: neighbors(start, makeAlternatives(start, index), [3, 4]), done: false });
  }
  let lnsImprovement = false;
  let lnsVisited = 0;
  while (budgetUsed < EXPLORATION_LIMIT) {
    let active = false;
    for (const state of lnsStates) {
      if (state.done) continue;
      const next = state.iterator.next();
      if (next.done) { state.done = true; continue; }
      // A duplicate still advances this iterator; later neighbors may be new.
      active = true;
      lnsVisited += 1;
      if (lnsVisited % 240 === 0) progress('三／四部位冰裝重組');
      const { choices, profile } = next.value;
      const key = cacheKey(choices, profile.names);
      if (lnsSeen.has(key)) { lnsDuplicateCandidates += 1; continue; }
      lnsSeen.add(key);
      const previous = bestMain;
      const trial = score(choices, profile, EXPLORATION_LIMIT, key);
      if (trial === undefined) { budgetExhausted = true; break; }
      if (trial && previous && better(trial, previous)) lnsImprovement = true;
      if (budgetUsed % 240 === 0) progress('三／四部位冰裝重組');
    }
    if (!active || budgetExhausted) break;
  }
  if ((lnsImprovement || pairImprovement) && bestMain && budgetUsed < EXPLORATION_LIMIT) {
    const refined = improveSingles(currentResults()[0], EXPLORATION_LIMIT);
    singleComplete = refined.complete;
    if (!refined.complete) budgetExhausted = true;
  }

  if (bestMain && budgetUsed < MAX_EVALUATIONS - RESULT_LIMIT) {
    const finalSingleCeiling = MAX_EVALUATIONS - RESULT_LIMIT;
    const finalSingle = improveSingles(currentResults()[0], finalSingleCeiling);
    singleComplete = finalSingle.complete;
    if (!singleComplete) budgetExhausted = true;
  }

  for (const result of currentResults()) {
    if (budgetUsed >= MAX_EVALUATIONS) { budgetExhausted = true; break; }
    budgetUsed += 1;
    const representative = result.alternatives?.[0] ?? result;
    const verified = setup.verify(representative);
    evaluated += 1;
    if (verified === null || Math.abs(verified - result.damage) > damageTolerance(result.damage)) {
      throw new RangeError('冰裝排名與完整傷害引擎的驗算結果不一致。');
    }
  }
  const bestSearchDomainDamage = currentResults()[0]?.damage ?? null;
  const finalRanking = recommendations();
  progress('搜尋結束', true, finalRanking);
  return {
    baseline: exportResult(baselineCandidate), baselineDamage, baselineInScope, baselineGameLegal: setup.baseline.baselineGameLegal, baselineMeetsCooldown,
    candidatePolicy: snapshotIceSearchConstraints(setup.constraints), bestSearchDomainDamage, belowBaselineEvaluated,
    evaluated, budgetUsed, mainEvaluated, duplicateCandidates, invalidCandidates, lnsDuplicateCandidates,
    structures: stats,
    results: finalRanking.map(exportResult), scope: 'three-set-3x3-bounded', globallyOptimalProven: false,
    exploredSetCounts: stats.profilesBySelectedSetCount
      .map((count, setCount) => count > 0 ? setCount : -1).filter(setCount => setCount >= 0),
    localOptimality: singleComplete ? 'single-local' : 'current-best',
    termination: budgetExhausted ? 'budget-exhausted' : 'completed',
  };
}
