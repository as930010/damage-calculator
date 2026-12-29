import { catalogIdentity, rightIceMappings } from '../../../frontend/catalog-identity.ts';
import { rightIceCooldown } from '../../../frontend/right-ice-cooldown.ts';
import { iceSlots, outfitItems } from './series-order.ts';
import { resolveRightIceSetEffects } from '../../../calculation/equipment-effects.ts';
import type { GameData } from '../../../frontend/data.ts';
import { minimumCooldown, createIceSeriesDomains, requiredIceSetNames } from './search-policy.ts';
import type { IceSearchConstraints, IceSearchDomain } from './search-policy.ts';

export interface IceResult extends IceResultAlternative {
  /** All exact outfit alternatives tied with this damage rank. */
  alternatives?: IceResultAlternative[];
}
export interface IceResultAlternative {
  choices: Record<string, string>;
  seriesIds: string[];
  damage: number;
  isBaseline?: boolean;
  /** Only the final merged recommendations carry display text from the worker. */
  attributeChanges?: string;
}
export interface IceProgress {
  evaluated: number;
  budgetUsed: number;
  phase: string;
  bestDamage: number | null;
  baselineMeetsCooldown: boolean;
  baselineDamage: number;
  baselineInScope: boolean;
  /** Only present when the formal recommendation ranking has changed. */
  results?: IceResult[];
  strategy?: 'A' | 'C';
  completedBudget?: number;
  completedEvaluated?: number;
}
export interface IceStructureStats {
  /** False means these are observed prefix counts, not totals for the entire legal space. */
  generationComplete: boolean;
  raw: number;
  tierRejected: number;
  infeasible: number;
  feasible: number;
  seedCandidates: number;
  seedAttempts: number;
  seedEvaluated: number;
  priorityThreeSetProfiles: number;
  priorityThreeSetSeeds: number;
  profilesBySelectedSetCount: number[];
}
export interface IceSearchResult {
  baseline: IceResultAlternative;
  baselineDamage: number;
  baselineInScope: boolean;
  /** Game legality is separate from this run's candidate policy and explicit constraints. */
  baselineGameLegal: boolean;
  baselineMeetsCooldown: boolean;
  candidatePolicy: IceSearchConstraints;
  bestSearchDomainDamage: number | null;
  belowBaselineEvaluated: number;
  evaluated: number;
  budgetUsed: number;
  mainEvaluated: number;
  duplicateCandidates: number;
  invalidCandidates: number;
  lnsDuplicateCandidates: number;
  structures: IceStructureStats;
  results: IceResult[];
  /** Complete right-ice outfit with three active sets of at least three pieces each. */
  scope: 'three-set-3x3-bounded';
  globallyOptimalProven: false;
  exploredSetCounts: number[];
  localOptimality: 'current-best' | 'single-local' | 'double-local';
  termination: 'completed' | 'budget-exhausted';
  hybrid?: { a: IceStrategyMetrics; c: IceStrategyMetrics; mergeMs: number; totalMs: number };
}
export interface IceStrategyMetrics {
  elapsedMs: number;
  budgetUsed: number;
  evaluated: number;
  duplicateCandidates: number;
  lnsDuplicateCandidates: number;
  termination: IceSearchResult['termination'];
  bestDamage: number | null;
  results: IceResult[];
}
type Domain = IceSearchDomain;
type StructureSeed = { seriesIds: string[]; counts: number[]; choices: Record<string, string>; variant: number };

const STRUCTURE_ASSIGNMENT_VARIANTS = 6;

export function iceFields(data: GameData) {
  const right = rightIceMappings(data);
  if (right.length !== 12 || new Set(right.map(entry => entry.selectionField)).size !== 12
    || new Set(right.map(entry => entry.slotId)).size !== 12
    || !right.some(entry => entry.selectionField === 'Ice.Weapon.Set' && entry.slotId === 'weapon')) {
    throw new RangeError('冰裝資料必須包含武器及完整的 12 個右冰部位。');
  }
  return { right, setFields: data.rightIceSets.selectionFields };
}

/** The search policy is stricter than the game's general set-effect rules. */
export function isThreeSetIceCandidate(data: GameData, choices: Readonly<Record<string, string>>,
  selected: readonly string[], constraints: IceSearchConstraints = {},
  currentChoices: Readonly<Record<string, string | number>> = choices): boolean {
  if (selected.length !== 3 || new Set(selected).size !== 3) return false;
  try { if (!requiredIceSetNames(data, constraints).every(name => selected.includes(name))) return false; }
  catch { return false; }
  const order = iceSlots(data);
  const {keys} = order;
  const fields = iceFields(data).right;
  const counts = new Map(selected.map(name => [name, 0]));
  let domains: IceSearchDomain[];
  const baselineChoices = Object.fromEntries(fields.map(field => [field.selectionField,
    keys.get(String(currentChoices[field.selectionField] ?? '')) ?? '']));
  try { domains = createIceSeriesDomains(data, baselineChoices, constraints); }
  catch { return false; }
  for (const field of fields) {
    const name = keys.get(choices[field.selectionField]);
    if (!name || order.slots.get(field.selectionField)?.get(name) !== choices[field.selectionField]
      || !domains.some(domain => domain.field === field.selectionField && domain.names.includes(name))) return false;
    if (counts.has(name)) counts.set(name, counts.get(name)! + 1);
  }
  if ([...counts.values()].some(count => count < 3)) return false;
  try {
    const resolved = resolveRightIceSetEffects(data.rightIceSets,
      fields.map(field => keys.get(choices[field.selectionField])), selected);
    const { effects } = catalogIdentity(data).rightIce();
    const effective = new Set(resolved.map(source => effects.get(source.sourceId)?.seriesId));
    const minimum = minimumCooldown(data, constraints);
    return selected.every(name => effective.has(name))
      && (!minimum || rightIceCooldown(data, choices, { resolved }) >= minimum);
  } catch { return false; }
}

export function damageTolerance(value: number): number {
  return Math.max(1e-6, Math.abs(value) * 1e-12);
}

export function sameDamage(left: number, right: number): boolean {
  return Math.abs(left - right) <= Math.max(damageTolerance(left), damageTolerance(right));
}

export function describeIceSearchStatus(search: Pick<IceSearchResult,
  'baselineDamage' | 'baselineInScope' | 'bestSearchDomainDamage' | 'results' | 'termination' | 'localOptimality' | 'baselineMeetsCooldown'>): string {
  const hasImprovement = search.results.some(result => result.damage > search.baselineDamage
    && !sameDamage(result.damage, search.baselineDamage));
  const completion = search.termination === 'budget-exhausted' ? '已達搜尋次數上限' : '本輪搜尋已完成';
  if (search.baselineMeetsCooldown === false) {
    return search.results.length
      ? `${completion}，目前配裝未達冷卻需求，以下為符合需求的目前已知最佳解。`
      : `${completion}，本輪搜尋未找到符合需求的配置。`;
  }
  if (!hasImprovement) {
    if (search.baselineInScope) {
      return `${completion}；未找到更高傷害配置。`;
    }
    const found = search.bestSearchDomainDamage;
    if (found !== null && found < search.baselineDamage && !sameDamage(found, search.baselineDamage)) {
      return `${completion}；目前配裝僅作基準，傷害高於已找到的合法候選。`;
    }
    if (found !== null && sameDamage(found, search.baselineDamage)) {
      return `${completion}；已找到與目前基準等傷害的合法候選。`;
    }
    return `${completion}；目前配裝僅作基準，尚無優於基準的合法推薦。`;
  }
  const local = search.localOptimality === 'single-local'
    ? '，第一名已檢查完整單部位鄰域。尚未證明全域最佳' : '';
  return `${completion}；已找到符合本次搜尋條件的更高傷害配置${local}。`;
}

export function* combinations<T>(items: readonly T[], count: number): Generator<T[]> {
  function* visit(start: number, selected: T[]): Generator<T[]> {
    if (selected.length === count) { yield selected; return; }
    for (let index = start; index <= items.length - (count - selected.length); index += 1) {
      yield* visit(index + 1, [...selected, items[index]]);
    }
  }
  if (count <= items.length) yield* visit(0, []);
}

function countVectors(slotCount: number, setCount: number, minimum = 3): number[][] {
  const result: number[][] = [];
  const visit = (remaining: number, prefix: number[]): void => {
    if (prefix.length === setCount - 1) {
      if (remaining >= minimum) result.push([...prefix, remaining]);
      return;
    }
    const left = setCount - prefix.length - 1;
    for (let count = minimum; count <= remaining - minimum * left; count += 1) {
      visit(remaining - count, [...prefix, count]);
    }
  };
  for (let total = minimum * setCount; total <= slotCount; total += 1) visit(total, []);
  return result;
}

export function activeSetNames(data: GameData, steps: readonly Domain[]): string[] {
  const available = new Set(steps.flatMap(step => step.names));
  return [...new Set(data.rightIceSets.effects.filter(effect => effect.active && available.has(effect.seriesId))
    .map(effect => effect.seriesId))];
}

/** A set's tier depends only on its own piece count. Cache even the missing tiers
 * for this generation, without retaining entries across catalog changes. */
function tierLookup(data: GameData) {
  const tiers = new Map<string, (number | null)[]>();
  return (series: string, count: number) => {
    let byCount = tiers.get(series);
    if (!byCount) {
      byCount = [];
      tiers.set(series, byCount);
    }
    if (byCount[count] === undefined) {
      try {
        const [source] = resolveRightIceSetEffects(data.rightIceSets, Array(count).fill(series), [series]);
        byCount[count] = source
          ? catalogIdentity(data).rightIce().effects.get(source.sourceId)?.cooldownReductionPct ?? 0
          : null;
      } catch { byCount[count] = null; }
    }
    return byCount[count];
  };
}

/**
 * Exact b-matching feasibility for set pieces versus equipment slots.
 * Each piece of a set has the same eligible slots, so Hall's condition only
 * needs the unions of complete set categories. Larger slot grids use the
 * existing assignment search instead of overflowing a 32-bit mask.
 */
export function canAssignSetCounts(supportMasks: readonly number[], counts: readonly number[],
  slotCount: number): boolean {
  if (slotCount > 30 || supportMasks.length > 30) return true;
  for (let subset = 1; subset < 1 << supportMasks.length; subset += 1) {
    let slots = 0;
    let demand = 0;
    for (let index = 0; index < supportMasks.length; index += 1) {
      if (subset & (1 << index)) {
        slots |= supportMasks[index];
        demand += counts[index];
      }
    }
    let available = 0;
    while (slots) { slots &= slots - 1; available += 1; }
    if (available < demand) return false;
  }
  return true;
}

function setSupportMasks(steps: readonly Domain[], names: readonly string[]): ReadonlyMap<string, number> {
  if (steps.length > 30) return new Map();
  return new Map(names.map(name => [name, steps.reduce((mask, step, index) =>
    step.names.includes(name) ? mask | (1 << index) : mask, 0)]));
}

function structurallyFeasible(masks: ReadonlyMap<string, number>, seriesIds: readonly string[],
  counts: readonly number[], slotCount: number): boolean {
  return canAssignSetCounts(seriesIds.map(name => masks.get(name) ?? 0), counts, slotCount);
}

type AssignmentDomain = Domain & { reduction: (key: string) => number; maxReduction: number };

/** Exact joint field assignment; flexible slots retain the base item unless it breaks the target counts. */
function findExactAssignment(steps: readonly AssignmentDomain[], suiteNames: readonly string[], targetCounts: readonly number[],
  currentChoices: Record<string, string>, variant: number, minimum: number): Record<string, string> | null {
  const placed: Record<string, string> = {};
  const remainingCounts = [...targetCounts];
  for (const domain of steps) if (domain.names.length === 1) {
    placed[domain.field] = domain.names[0];
    if (minimum > 0) minimum -= domain.reduction(domain.names[0]);
    const suite = suiteNames.indexOf(domain.names[0]);
    if (suite >= 0) remainingCounts[suite] -= 1;
  }
  if (remainingCounts.some(count => count < 0)) return null;
  const suites = suiteNames.map((name, index) => ({ name, index }));
  const slots = steps.map((domain, index) => ({ domain, index,
    eligible: suites.filter(item => domain.names.includes(item.name)) }))
    .filter(slot => slot.domain.names.length > 1)
    .sort((a, b) => a.eligible.length - b.eligible.length
      || ((a.index - variant % steps.length + steps.length) % steps.length)
        - ((b.index - variant % steps.length + steps.length) % steps.length));
  // Only the remaining deficit matters. A slot's best item is a safe bound
  // even when that item would be incompatible with the remaining set counts.
  const upper = new Array<number>(slots.length + 1).fill(0);
  if (minimum > 0) {
    for (let i = slots.length - 1; i >= 0; i--) {
      upper[i] = upper[i + 1] + slots[i].domain.maxReduction;
    }
  }
  // Only slots left over after satisfying the exact set counts can use outside items.
  const spareSlots = slots.length - remainingCounts.reduce((sum, count) => sum + count, 0);
  if (spareSlots < 0) return null;
  const failed = new Set<string>();
  const visit = (position: number, remaining: number[], deficit: number, spare: number): boolean => {
    if (deficit > upper[position]) return false;
    if (position >= slots.length) return remaining.every(value => value === 0);
    // A successful first path never needs a memo key. Spare is determined by position and remaining.
    const key = () => position + ':' + remaining.join(',') + ':' + deficit;
    if (failed.size && failed.has(key())) return false;
    const { domain, eligible } = slots[position];
    const tryItem = (name: string, next: number[], nextSpare: number) => {
      placed[domain.field] = name;
      const value = deficit > 0 ? domain.reduction(name) : 0;
      return visit(position + 1, next, Math.max(0, deficit - value), nextSpare);
    };
    const options = eligible.filter(item => remaining[item.index] > 0)
      .sort((a, b) => remaining[b.index] - remaining[a.index]
        || ((a.index + variant) % suiteNames.length) - ((b.index + variant) % suiteNames.length));
    for (const item of options) {
      const next = [...remaining];
      next[item.index] -= 1;
      if (tryItem(item.name, next, spare)) return true;
    }
    const outside = spare > 0 ? domain.names.filter(name => !suiteNames.includes(name)) : [];
    if (outside.length) {
      const current = String(currentChoices[domain.field] ?? '');
      const preferred = outside.includes(current) ? current : outside[variant % outside.length];
      if (tryItem(preferred, remaining, spare - 1)) return true;
      // All outside items leave the same piece counts. Only the maximum can
      // improve feasibility after the preferred item has failed.
      if (deficit > 0) {
        const best = outside.reduce((a, b) => domain.reduction(b) > domain.reduction(a) ? b : a);
        if (best !== preferred && tryItem(best, remaining, spare - 1)) return true;
      }
    }
    failed.add(key());
    return false;
  };
  if (!visit(0, remainingCounts, Math.max(0, minimum), spareSlots)) return null;
  const choices: Record<string, string> = {};
  for (const { field, names } of steps) {
    choices[field] = placed[field] ?? names[0];
  }
  return choices;
}

export function generateStructuresBySeries(data: GameData,
  currentChoices: Record<string, string>, constraints: IceSearchConstraints = {}, seedLimit = Infinity): { stats: IceStructureStats; seeds: StructureSeed[] } {
  if (seedLimit !== Infinity && (!Number.isSafeInteger(seedLimit) || seedLimit < 1)) throw new RangeError('Invalid structural seed limit.');
  const domains = createIceSeriesDomains(data, currentChoices, constraints);
  const minimum = minimumCooldown(data, constraints);
  const slots = iceSlots(data).slots;
  // Slot choices and their best possible cooldown are shared by every set combination and variant.
  const steps = domains.map(domain => {
    const ids = slots.get(domain.field)!;
    const items = catalogIdentity(data).fields.get(domain.field)!;
    const reduction = (key: string) =>
      items.get(ids.get(key)!)?.item?.cooldownReductionPct ?? 0;
    return { ...domain, reduction, maxReduction: minimum ? Math.max(...domain.names.map(reduction)) : 0 };
  });
  const suites = activeSetNames(data, steps);
  const requiredSets = requiredIceSetNames(data, constraints);
  const supportMasks = setSupportMasks(steps, suites);
  const tier = tierLookup(data);
  const fields = steps.map(step => step.field);
  const vectors = countVectors(steps.length, 3);
  const stats: IceStructureStats = { generationComplete: true, raw: 0, tierRejected: 0, infeasible: 0, feasible: 0, seedCandidates: 0,
    seedAttempts: 0, seedEvaluated: 0,
    priorityThreeSetProfiles: 0, priorityThreeSetSeeds: 0, profilesBySelectedSetCount: [0, 0, 0, 0] };
  const seeds: StructureSeed[] = [];
  priorityProfiles: for (const seriesIds of combinations(suites, 3)) for (const counts of vectors) {
    if (!requiredSets.every(name => seriesIds.includes(name))) continue;
    stats.raw += 1;
    let reduction = 0;
    const validTiers = seriesIds.every((id, index) => {
      const value = tier(id, counts[index]);
      if (value === null) return false;
      if (minimum) reduction += value;
      return true;
    });
    if (seriesIds.length > data.rightIceSets.maxSelectedSets || !validTiers) {
      stats.tierRejected += 1; continue;
    }
    if (!structurallyFeasible(supportMasks, seriesIds, counts, steps.length)) {
      stats.infeasible += 1; continue;
    }
    const assign = (variant: number) => findExactAssignment(steps, seriesIds, counts, currentChoices,
      variant, minimum - reduction);
    const first = assign(0);
    if (!first) { stats.infeasible += 1; continue; }
    stats.feasible += 1;
    const assigned = new Set<string>();
    for (let variant = 0; variant < STRUCTURE_ASSIGNMENT_VARIANTS; variant += 1) {
      const candidate = variant === 0 ? first
        : assign(variant);
      if (!candidate) continue;
      const key = JSON.stringify(fields.map(field => candidate[field] ?? ''));
      if (assigned.has(key)) continue;
      assigned.add(key);
      seeds.push({ seriesIds, counts, choices: candidate, variant });
      if (seeds.length >= seedLimit) { stats.generationComplete = false; break priorityProfiles; }
    }
  }
  stats.seedCandidates = seeds.length;
  stats.priorityThreeSetProfiles = stats.feasible;
  stats.priorityThreeSetSeeds = seeds.length;
  stats.profilesBySelectedSetCount[3] = stats.feasible;
  return { stats, seeds };
}

/** Public candidates use the same per-slot item IDs as the saved loadout. */
export function generateThreeSetStructures(data: GameData, currentChoices: Record<string, string>,
  constraints: IceSearchConstraints = {}, seedLimit = Infinity) {
  const order = iceSlots(data);
  const {keys} = order;
  const current = Object.fromEntries(Object.entries(currentChoices).map(([field, id]) => [field, keys.get(id) ?? '']));
  const generated = generateStructuresBySeries(data, current, constraints, seedLimit);
  return { stats: generated.stats, seeds: generated.seeds.map(seed => ({ ...seed, choices: outfitItems(data, seed.choices) })) };
}

/** Only feasible three-set profiles with at least three pieces per active set enter the search. */
export function generateIceSearchStructures(data: GameData,
  currentChoices: Record<string, string>, constraints: IceSearchConstraints = {}, seedLimit = Infinity): { stats: IceStructureStats; seeds: StructureSeed[] } {
  iceFields(data);
  return generateThreeSetStructures(data, currentChoices, constraints, seedLimit);
}
