import { catalogIdentity } from '../../../frontend/catalog-identity.ts';
import { rightIceCooldown } from '../../../frontend/right-ice-cooldown.ts';
import { iceSlots, outfitItems } from './series-order.ts';
import { upgradeCatalogState } from '../../../frontend/legacy-catalog.ts';
import { evaluateLoadout, projectDamage } from '../../../frontend/projection.ts';
import { prepareIceDamage } from './candidate-damage.ts';
import { resolveRightIceSetEffects } from '../../../calculation/equipment-effects.ts';
import type { GameData } from '../../../frontend/data.ts';
import { resolveBossDefenseInput, type LoadoutState } from '../../../frontend/state.ts';
import { minimumCooldown, cooldownUnavailable, createIceSeriesDomains, requiredIceSetNames, snapshotIceSearchConstraints } from './search-policy.ts';
import type { IceSearchConstraints } from './search-policy.ts';
import { activeSetNames, combinations, damageTolerance, generateStructuresBySeries, iceFields, sameDamage } from './search-shared.ts';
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

function rank<T extends { damage: number }>(items: T[], limit: number, order: IceOrder): T[] {
  const key = (item: T) => JSON.stringify(item, (_, value) => typeof value === 'string' ? order.tieKey(value) : value);
  return items.sort((a, b) => b.damage - a.damage || key(a).localeCompare(key(b), 'en'))
    .slice(0, limit);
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
  candidates.sort((a, b) => b.damage - a.damage);
  const groups: IceResult[] = [];
  for (let start = 0; start < candidates.length && groups.length < limit;) {
    const first = candidates[start];
    let end = start + 1;
    while (end < candidates.length && sameDamage(first.damage, candidates[end].damage)) end += 1;
    let alternatives = candidates.slice(start, end);
    if (alternatives.length > 1) {
      alternatives = alternatives.map(candidate => ({ candidate, tie: resultIdentity(candidate, order) }))
        .sort((a, b) => b.candidate.damage - a.candidate.damage || a.tie.localeCompare(b.tie, 'en')
          || resultIdentity(a.candidate).localeCompare(resultIdentity(b.candidate), 'en'))
        .map(entry => entry.candidate);
    }
    groups.push({ ...alternatives[0], alternatives });
    start = end;
  }
  return groups;
}

/** A null floor allows lower damage when the baseline misses the cooldown requirement. */
export function rankIceRecommendations(candidates: readonly IceResultAlternative[], baselineDamage: number | null,
  limit = RESULT_LIMIT, order = defaultOrder): IceResult[] {
  return groupIceResults(candidates.filter(candidate => baselineDamage === null || candidate.damage > baselineDamage
    || sameDamage(candidate.damage, baselineDamage)), limit, order);
}

/** Bounded heuristic over complete right ice with exactly three active 3-piece-or-higher bonuses. */
// Run in a dedicated Worker. The page receives progress and terminates the
// Worker directly, so the search need not wait for a timer between batches.
export async function searchIce(data: GameData, base: LoadoutState,
  onProgress: (progress: IceProgress) => void, constraints: IceSearchConstraints = {},
  strategy: 'A' | 'C' = 'A', externalDefenseBreakRate = 0, defenseIgnoreAdditive = 0): Promise<IceSearchResult> {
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
  const steps = createIceSeriesDomains(data, rawChoices, constraints);
  const rightFieldOrder = fields.right.map(entry => entry.selectionField);
  const fieldOrder = steps.map(step => step.field);
  const allowedNames = new Map(steps.map(step => [step.field, new Set(step.names)]));
  const { effects: effectsById } = catalogIdentity(data).rightIce();
  const currentChoices = Object.fromEntries(fieldOrder.map(field => [field, rawChoices[field]]));
  const allSuitNames = activeSetNames(data, steps);
  const requiredSets = requiredIceSetNames(data, constraints);
  let evaluated = 1;
  // One shared candidate-attempt budget includes full engine calls and cheap invalid candidates.
  let budgetUsed = 1;
  let mainEvaluated = 0;
  let duplicateCandidates = 0;
  let invalidCandidates = 0;
  let lnsDuplicateCandidates = 0;
  let belowBaselineEvaluated = 0;
  let budgetExhausted = false;
  let singleComplete = false;
  let results: IceResult[] = [];
  let bestMain: IceResult | null = null;
  let rankingDirty = true;
  let lastRankingSignature = '';
  let lastProgressAt = -Infinity;
  let lastRankingAt = -Infinity;
  // Exact per-search cache: the full ice state is in the key and all non-ice inputs
  // are fixed by `base`. It stores numbers only and cannot exceed the 50k evaluation cap.
  const scored = new Map<string, number | null>();
  const resultPool = new Map<string, IceResult>();
  let eliteByStructure: Map<string, IceResult> | undefined = new Map();
  const better = (candidate: IceResult | null, incumbent: IceResult) =>
    candidate !== null && candidate.damage > incumbent.damage + damageTolerance(incumbent.damage);
  let nextResultPoolPrune = MAX_RESULT_POOL;
  const currentResults = () => {
    if (rankingDirty) {
      results = groupUniqueResults([...resultPool.values()], RESULT_LIMIT, order);
      rankingDirty = false;
    }
    return results;
  };
  const equippedCounts = (choices: Record<string, string>, names: readonly string[]) =>
    names.map(name => rightFieldOrder.filter(field => choices[field] === name).length);
  const structureKey = (choices: Record<string, string>, names: readonly string[]) => {
    const sorted = [...names].sort();
    return JSON.stringify([sorted, equippedCounts(choices, sorted)]);
  };
  // Equality only, scoped to one search. Fixed slot order, then the selected sets.
  // Ranking, exports and saved configurations always use the original permanent IDs.
  const ordinals = new Map<string, number>();
  const ordinal = (id: string) => {
    const existing = ordinals.get(id);
    if (existing !== undefined) return existing;
    const next = ordinals.size;
    ordinals.set(id, next);
    return next;
  };
  const cacheKey = (choices: Record<string, string>, names: readonly string[]) => {
    const indices = fieldOrder.map(field => ordinal(choices[field] ?? ''));
    for (const name of names) indices.push(ordinal(name));
    return indices.join(',');
  };
  const candidateKey = (candidate: IceResultAlternative) =>
    cacheKey(candidate.choices, [...candidate.seriesIds].sort(order.compareSeries));
  const selectedEffects = (choices: Record<string, string>, selected: readonly string[], allowed = allowedNames) => {
    if (selected.length > data.rightIceSets.maxSelectedSets
      || selected.length > data.rightIceSets.selectionFields.length
      || new Set(selected).size !== selected.length
      || steps.some(step => !allowed.get(step.field)!.has(choices[step.field] ?? ''))) return null;
    try {
      const effects = resolveRightIceSetEffects(data.rightIceSets,
        rightFieldOrder.map(field => choices[field] ?? ''), selected);
      const resolvedNames = new Set(effects.map(source => effectsById.get(source.sourceId)?.seriesId));
      return selected.every(name => resolvedNames.has(name)) ? effects : null;
    } catch { return null; }
  };
  const meetsThreeSetPolicy = (choices: Record<string, string>, selected: readonly string[]) =>
    selected.length === 3 && new Set(selected).size === 3
    && requiredSets.every(name => selected.includes(name))
    && selected.every(name => rightFieldOrder.filter(field => choices[field] === name).length >= 3);
  const baselineSetNames = fields.setFields.map(field => String(base.values[field] ?? ''))
    .filter(Boolean).sort(order.compareSeries);
  const baselineCandidate: IceResultAlternative = {
    choices: { ...currentChoices }, seriesIds: baselineSetNames, damage: baselineDamage, isBaseline: true,
  };
  const minimum = minimumCooldown(data, constraints);
  const baselineMeetsCooldown = !minimum || rightIceCooldown(data, base.values) >= minimum;
  const damageFloor = baselineMeetsCooldown ? baselineDamage : null;
  const baselineInScope = baselineMeetsCooldown && meetsThreeSetPolicy(currentChoices, baselineSetNames)
    && selectedEffects(currentChoices, baselineSetNames) !== null;
  const gameAllowedNames = new Map(createIceSeriesDomains(data, currentChoices)
    .map(step => [step.field, new Set(step.names)]));
  const baselineGameLegal = selectedEffects(currentChoices, baselineSetNames, gameAllowedNames) !== null;
  const exportResult = (result: IceResult): IceResult => ({
    ...result, choices: outfitItems(data, result.choices),
    ...(result.alternatives ? {alternatives: result.alternatives.map(exportResult)} : {}),
  });
  const progress = (phase: string, force = false) => {
    const now = performance.now();
    if (!force && now - lastProgressAt < 160) return;
    lastProgressAt = now;
    const update: IceProgress = { evaluated, budgetUsed, phase,
      bestDamage: damageFloor === null ? bestMain?.damage ?? null : Math.max(bestMain?.damage ?? damageFloor, damageFloor),
      baselineMeetsCooldown,
      baselineDamage, baselineInScope };
    if (force || now - lastRankingAt >= 500) {
      lastRankingAt = now;
      const ranked = rankIceRecommendations([
        ...resultPool.values(), ...(baselineInScope ? [baselineCandidate] : []),
      ], damageFloor, RESULT_LIMIT, order);
      const signature = JSON.stringify(ranked.map(group => group.alternatives?.map(item =>
        [candidateKey(item), item.damage, Boolean(item.isBaseline)])));
      if (signature !== lastRankingSignature || force) {
        update.results = ranked.map(exportResult);
        lastRankingSignature = signature;
      }
    }
    onProgress(update);
  };
  const rememberMain = (key: string, candidate: IceResult) => {
    const previous = resultPool.get(key);
    const retained = { ...candidate, isBaseline: Boolean(previous?.isBaseline || candidate.isBaseline) };
    if (!previous || better(retained, previous) || retained.isBaseline !== previous.isBaseline) {
      resultPool.set(key, retained);
      rankingDirty = true;
    }
    if (resultPool.size >= nextResultPoolPrune) {
      const keep = new Set(currentResults()
        .flatMap(group => group.alternatives ?? [group]).map(candidateKey));
      for (const storedKey of resultPool.keys()) if (!keep.has(storedKey)) resultPool.delete(storedKey);
      nextResultPoolPrune = resultPool.size + MAX_RESULT_POOL;
      rankingDirty = true;
    }
    if (eliteByStructure) {
      const profileKey = structureKey(retained.choices, retained.seriesIds);
      const previousElite = eliteByStructure.get(profileKey);
      if (!previousElite || better(retained, previousElite)) eliteByStructure.set(profileKey, retained);
    }
    if (!bestMain || retained.damage > bestMain.damage) bestMain = retained;
  };
  if (baselineInScope) {
    const key = candidateKey(baselineCandidate);
    scored.set(key, baselineDamage);
    rememberMain(key, baselineCandidate);
  }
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
    prepared = prepareIceDamage(data, evaluation.comparisonInput, effects);
    const value = evaluation.damage.result.finalDamage.finalDamage;
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const score = (choices: Record<string, string>, selected: readonly string[], ceiling: number): IceResult | null | undefined => {
    const names = [...selected].sort(order.compareSeries);
    const key = cacheKey(choices, names);
    if (scored.has(key)) {
      duplicateCandidates += 1;
      const cached = scored.get(key) ?? null;
      const candidate = cached === null ? null : { choices: { ...choices }, seriesIds: names, damage: cached };
      if (candidate && !resultPool.has(key)) rememberMain(key, candidate);
      return candidate;
    }
    if (budgetUsed >= ceiling) { budgetExhausted = true; return undefined; }
    budgetUsed += 1;
    const effects = meetsThreeSetPolicy(choices, names) ? selectedEffects(choices, names) : null;
    const items = effects && outfitItems(data, choices);
    if (!effects || !items || (minimum && rightIceCooldown(data, items, { resolved: effects }) < minimum)) {
      invalidCandidates += 1;
      scored.set(key, null);
      return null;
    }
    const value = candidateDamage(items, names, effects);
    evaluated += 1;
    mainEvaluated += 1;
    const candidate = value === null ? null : { choices: { ...choices }, seriesIds: names, damage: value };
    if (candidate && candidate.damage < baselineDamage
      && !sameDamage(candidate.damage, baselineDamage)) belowBaselineEvaluated += 1;
    scored.set(key, candidate?.damage ?? null);
    if (candidate) rememberMain(key, candidate);
    return candidate;
  };

  progress('正在整理合法套效結構', true);
  // Seeds are unique: a full outfit fixes the selected-set piece-count profile;
  // variants within that profile are deduplicated. Only the baseline can already
  // be cached here. This prefix therefore includes the first budget-stopping
  // attempt even if that one cached baseline is encountered along the way.
  const generated = generateStructuresBySeries(data, currentChoices, constraints, EXPLORATION_LIMIT + 1);
  if (!generated.seeds.length) {
    if (minimum && generated.stats.generationComplete) throw new RangeError(cooldownUnavailable);
    throw new RangeError('搜尋約束無可行解：無法組成三組各至少三件的有效右冰套效。');
  }
  let seedsAttempted = 0;
  const evaluationsBeforeSeeds = mainEvaluated;
  // Every structural seed meets the three-active-set, three-piece minimum policy.
  // Pop in generation order so evaluated seeds do not stay alive alongside the ranking pool.
  generated.seeds.reverse();
  while (generated.seeds.length) {
    const seed = generated.seeds.pop()!;
    const candidate = score(seed.choices, seed.seriesIds, EXPLORATION_LIMIT);
    if (candidate === undefined) { budgetExhausted = true; break; }
    seedsAttempted += 1;
    if (seedsAttempted % 120 === 0) {
      progress('合法套效結構初始評估 ' + seedsAttempted + '/' + generated.stats.seedCandidates);
    }
    if (budgetExhausted) break;
  }
  generated.seeds.length = 0; // Later phases only use the structure counts.
  const seedEvaluated = mainEvaluated - evaluationsBeforeSeeds;
  progress('合法套效結構初始評估完成');

  const distance = (a: IceResult, b: IceResult) =>
    fieldOrder.filter(field => a.choices[field] !== b.choices[field]).length;
  const diverseStarts = (items: readonly IceResult[], limit: number): IceResult[] => {
    const unique = new Map<string, IceResult>();
    for (const item of items) unique.set(cacheKey(item.choices, item.seriesIds), item);
    const candidates = rank([...unique.values()], Math.max(limit * 14, limit), order);
    const starts: IceResult[] = [];
    const suiteProfiles = new Set<string>();
    const setCountQuota = strategy === 'C' ? limit : Math.max(1, Math.floor(limit / (Math.min(data.rightIceSets.maxSelectedSets,
      data.rightIceSets.selectionFields.length) + 1)));
    for (let setCount = 0; setCount <= data.rightIceSets.maxSelectedSets; setCount += 1) {
      let count = 0;
      for (const candidate of candidates) {
        if (candidate.seriesIds.length !== setCount) continue;
        const suites = [...candidate.seriesIds].sort().join('|');
        if (suiteProfiles.has(suites) || starts.some(item => distance(item, candidate) < 2)) continue;
        suiteProfiles.add(suites);
        starts.push(candidate);
        count += 1;
        if (starts.length >= limit || count >= setCountQuota) break;
      }
      if (starts.length >= limit) return starts;
    }
    for (const candidate of candidates) {
      // Identical keys already have zero slot distance, regardless of set order.
      if (starts.some(item => distance(item, candidate) < 1)) continue;
      starts.push(candidate);
      if (starts.length >= limit) break;
    }
    return starts;
  };

  const completedSingleScans = new Set<string>();
  const improveSingles = (start: IceResult, ceiling: number): { result: IceResult; complete: boolean } => {
    let current = start;
    for (;;) {
      const scanKey = candidateKey(current);
      if (strategy === 'C' && completedSingleScans.has(scanKey)) return { result: current, complete: true };
      let best = current;
      for (const [index, domain] of steps.entries()) {
        for (const name of domain.names) {
          if (name === current.choices[domain.field]) continue;
          const choices = { ...current.choices, [domain.field]: name };
          if (!meetsThreeSetPolicy(choices, current.seriesIds)) continue;
          const trial = score(choices, current.seriesIds, ceiling);
          if (trial === undefined) return { result: best, complete: false };
          if (better(trial, best)) best = trial!;
        }
        if (index % 4 === 3) {
          progress('單部位局部改善 ' + (index + 1) + '/' + steps.length);
        }
      }
      const currentNames = [...current.seriesIds];
      const neighbors = new Map<string, string[]>();
      const addSetNeighbor = (names: string[]) => {
        const normalized = [...new Set(names)].sort(order.compareSeries);
        if (normalized.length <= data.rightIceSets.maxSelectedSets) {
          neighbors.set(JSON.stringify(normalized), normalized);
        }
      };
      for (let index = 0; index < currentNames.length; index += 1) for (const name of allSuitNames) {
        if (currentNames.includes(name)) continue;
        const replacement = [...currentNames];
        replacement[index] = name;
        addSetNeighbor(replacement);
      }
      for (const names of neighbors.values()) {
        if (!meetsThreeSetPolicy(current.choices, names)) continue;
        const trial = score(current.choices, names, ceiling);
        if (trial === undefined) return { result: best, complete: false };
        if (better(trial, best)) best = trial!;
      }
      if (!better(best, current)) {
        if (strategy === 'C') completedSingleScans.add(scanKey);
        return { result: current, complete: true };
      }
      current = best;
      progress('單部位找到改善，重新掃描完整鄰域');
    }
  };

  const localStarts = diverseStarts([...eliteByStructure.values(), ...resultPool.values()], LOCAL_STARTS);
  for (const [index, start] of localStarts.entries()) {
    const refined = improveSingles(start, EXPLORATION_LIMIT);
    if (!refined.complete) { budgetExhausted = true; break; }
    progress('結構內局部改善 ' + (index + 1) + '/' + localStarts.length);
  }

  function* pairNeighborhood(start: IceResult): Generator<Record<string, string>> {
    for (let i = 0; i < steps.length; i += 1) for (let j = i + 1; j < steps.length; j += 1) {
      const first = steps[i], second = steps[j];
      for (const a of first.names) for (const b of second.names) {
        if (a === start.choices[first.field] || b === start.choices[second.field]) continue;
        const choices = { ...start.choices, [first.field]: a, [second.field]: b };
        if (meetsThreeSetPolicy(choices, start.seriesIds)) yield choices;
      }
    }
  }
  const pairStarts = diverseStarts([...resultPool.values(), ...eliteByStructure.values()], PAIR_STARTS);
  const pairStates = pairStarts.map(start => ({ start, iterator: pairNeighborhood(start), tried: 0, done: false }));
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
      const trial = score(next.value, state.start.seriesIds, EXPLORATION_LIMIT);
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

  const lnsStarts = diverseStarts([...resultPool.values(), ...eliteByStructure.values()], LNS_STARTS);
  // No later phase selects starting outfits. Keep only the chosen starts and the ranking pool.
  eliteByStructure = undefined;
  const lnsSeen = new Set<string>();
  const makeAlternatives = (start: IceResult, startIndex: number) => {
    const options = new Map<string, string[]>();
    for (const [fieldIndex, domain] of steps.entries()) {
      const individual: { name: string; damage: number }[] = [];
      for (const name of domain.names) {
        if (name === start.choices[domain.field]) continue;
        const choices = { ...start.choices, [domain.field]: name };
        if (!meetsThreeSetPolicy(choices, start.seriesIds)) continue;
        const trial = score(choices, start.seriesIds, EXPLORATION_LIMIT);
        if (trial === undefined) { budgetExhausted = true; break; }
        if (trial) individual.push({ name, damage: trial.damage });
      }
      const bestIndividual = rank(individual, individual.length, order)[0]?.name;
      const target = start.seriesIds[(fieldIndex + startIndex + 1) % start.seriesIds.length];
      let structural = domain.names.find(name => name !== start.choices[domain.field]
        && name !== bestIndividual && name === target);
      const outsider = domain.names.find(name => name !== start.choices[domain.field]
        && name !== bestIndividual && name !== structural && !start.seriesIds.includes(name));
      if (!structural) structural = domain.names.find(name => name !== start.choices[domain.field]
        && name !== bestIndividual);
      options.set(domain.field, [...new Set([bestIndividual, structural, outsider]
        .filter((name): name is string => name !== undefined))]);
    }
    return options;
  };
  function* product(start: IceResult, selectedFields: readonly string[],
    options: ReadonlyMap<string, string[]>): Generator<Record<string, string>> {
    const visit = function* (index: number, choices: Record<string, string>): Generator<Record<string, string>> {
      if (index === selectedFields.length) {
        if (meetsThreeSetPolicy(choices, start.seriesIds)) yield choices;
        return;
      }
      const field = selectedFields[index];
      for (const name of options.get(field) ?? []) {
        yield* visit(index + 1, { ...choices, [field]: name });
      }
    };
    yield* visit(0, { ...start.choices });
  }
  function* lnsNeighborhood(start: IceResult,
    options: ReadonlyMap<string, string[]>): Generator<Record<string, string>> {
    for (const size of [3, 4]) for (const selectedFields of combinations(fieldOrder, size)) {
      yield* product(start, selectedFields, options);
    }
  }
  const lnsStates: Array<{ start: IceResult; iterator: Generator<Record<string, string>>; done: boolean }> = [];
  for (const [index, start] of lnsStarts.entries()) {
    lnsStates.push({ start, iterator: lnsNeighborhood(start, makeAlternatives(start, index)), done: false });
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
      const key = cacheKey(next.value, state.start.seriesIds);
      if (lnsSeen.has(key)) { lnsDuplicateCandidates += 1; continue; }
      lnsSeen.add(key);
      const previous = bestMain;
      const trial = score(next.value, state.start.seriesIds, EXPLORATION_LIMIT);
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
    const items = outfitItems(data, representative.choices);
    const verified = damage(data, withSelections(base, items, representative.seriesIds, fields.setFields), externalDefenseBreakRate, defenseIgnoreAdditive);
    evaluated += 1;
    if (verified === null || Math.abs(verified - result.damage) > damageTolerance(result.damage)) {
      throw new RangeError('冰裝排名與完整傷害引擎的驗算結果不一致。');
    }
  }
  const bestSearchDomainDamage = currentResults()[0]?.damage ?? null;
  const recommendations = rankIceRecommendations([
    ...resultPool.values(), ...(baselineInScope ? [baselineCandidate] : []),
  ], damageFloor, RESULT_LIMIT, order);
  progress('搜尋結束', true);
  return {
    baseline: exportResult(baselineCandidate), baselineDamage, baselineInScope, baselineGameLegal, baselineMeetsCooldown,
    candidatePolicy: snapshotIceSearchConstraints(constraints), bestSearchDomainDamage, belowBaselineEvaluated,
    evaluated, budgetUsed, mainEvaluated, duplicateCandidates, invalidCandidates, lnsDuplicateCandidates,
    structures: { ...generated.stats, seedAttempts: seedsAttempted, seedEvaluated },
    results: recommendations.map(exportResult), scope: 'three-set-3x3-bounded', globallyOptimalProven: false,
    exploredSetCounts: generated.stats.profilesBySelectedSetCount
      .map((count, setCount) => count > 0 ? setCount : -1).filter(setCount => setCount >= 0),
    localOptimality: singleComplete ? 'single-local' : 'current-best',
    termination: budgetExhausted ? 'budget-exhausted' : 'completed',
  };
}
