import { catalogIdentity, rightIceMappings } from '../../../frontend/catalog-identity.ts';
import { rightIceCooldown } from '../../../frontend/right-ice-cooldown.ts';
import { iceSlots, outfitItems } from './series-order.ts';
import { resolveRightIceSetCounts } from '../../../calculation/equipment-effects.ts';
import type { GameData } from '../../../frontend/data.ts';
import { iceCooldownIndex, minimumCooldown, fixedSeriesChoices, prepareIceDomains } from './search-policy.ts';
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

/** 同一批結果共用部位限制。每次搜尋或還原各自建立，不跨配裝或資料版本沿用。 */
export function createIceCandidateCheck(data: GameData, currentChoices: Readonly<Record<string, string | number>>,
  constraints: IceSearchConstraints = {}) {
  iceFields(data);
  const current = fixedSeriesChoices(data, currentChoices, constraints);
  return candidateCheck(data, iceStructurePlan(data, current, constraints));
}

function candidateCheck(data: GameData, plan: ReturnType<typeof iceStructurePlan>) {
  const { keys, slots } = iceSlots(data);
  const { domains, requiredSets: required, minimum } = plan;
  const { effects } = catalogIdentity(data).rightIce();
  type Resolved = ReturnType<typeof resolveRightIceSetCounts>;
  let last: { series: string[]; counts: number[]; resolved: Resolved } | undefined;
  return (choices: Readonly<Record<string, string>>, selected: readonly string[]): boolean => {
    if (selected.length !== 3 || new Set(selected).size !== 3 || !required.every(id => selected.includes(id))) return false;
    const counts = [0, 0, 0];
    for (const { field, names } of domains) {
      const id = choices[field];
      const name = keys.get(id);
      if (!name || slots.get(field)?.get(name) !== id || !names.includes(name)) return false;
      const index = selected.indexOf(name);
      if (index >= 0) counts[index]++;
    }
    if (counts.some(count => count < 3)) return false;
    // 只沿用上一組相同系列、相同件數的套效。個別裝備的冷卻仍按本次選擇計算。
    const previous = last;
    let resolved = previous?.series.every((id, i) => id === selected[i] && previous.counts[i] === counts[i])
      ? previous.resolved : undefined;
    if (!resolved) {
      try {
        resolved = resolveRightIceSetCounts(data.rightIceSets, selected, counts);
      } catch { return false; }
      const effective = new Set(resolved.map(source => effects.get(source.sourceId)?.seriesId));
      if (!selected.every(name => effective.has(name))) return false;
      last = { series: [...selected], counts, resolved };
    }
    return !minimum || rightIceCooldown(data, choices, { resolved }) >= minimum;
  };
}

export function isThreeSetIceCandidate(data: GameData, choices: Readonly<Record<string, string>>,
  selected: readonly string[], constraints: IceSearchConstraints = {},
  currentChoices: Readonly<Record<string, string | number>> = choices): boolean {
  try {
    return createIceCandidateCheck(data, currentChoices, constraints)(choices, selected);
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

// 預設交付獨立陣列。只在當次迭代內讀取組合的呼叫端，可傳入自己的暫存陣列。
export function* combinations<T>(items: readonly T[], count: number, scratch?: T[]): Generator<T[]> {
  if (!Number.isInteger(count) || count < 0 || count > items.length) return;
  const indices = Array.from({ length: count }, (_, i) => i);
  if (scratch) scratch.length = count;
  // 從最右邊尚可前進的位置換下一組。
  for (;;) {
    const selected = scratch ?? new Array<T>(count);
    for (let i = 0; i < count; i++) selected[i] = items[indices[i]];
    yield selected;
    let i = count - 1;
    while (i >= 0 && indices[i] === items.length - count + i) i--;
    if (i < 0) return;
    indices[i]++;
    for (let j = i + 1; j < count; j++) indices[j] = indices[j - 1] + 1;
  }
}

// 三套各至少三件。先依總件數，再依第一、第二套件數遞增，保留原搜尋順序。
function countVectors(slotCount: number): number[][] {
  const result: number[][] = [];
  const minimum = 3;
  for (let total = minimum * 3; total <= slotCount; total++) {
    for (let first = minimum; first <= total - minimum * 2; first++) {
      for (let second = minimum; second <= total - first - minimum; second++) {
        result.push([first, second, total - first - second]);
      }
    }
  }
  return result;
}

export function activeSetNames(data: GameData, steps: readonly Domain[]): string[] {
  const available = new Set<string>();
  for (const step of steps) for (const name of step.names) available.add(name);
  const result: string[] = [];
  for (const effect of data.rightIceSets.effects) {
    if (effect.active && available.delete(effect.seriesId)) result.push(effect.seriesId);
  }
  return result;
}

// 各套至少三件，單套最多拿走其餘兩套各留三件後的部位。只在本次搜尋共用套效。
function tierLookup(data: GameData, slotCount: number) {
  const tiers = new Map<string, { byCount: (number | null)[]; maximum: number }>();
  const effects = catalogIdentity(data).rightIce().effects;
  return (series: string) => {
    const cached = tiers.get(series);
    if (cached) return cached;
    const byCount = new Array<number | null>(slotCount + 1);
    let maximum = 0;
    for (let count = 3; count <= slotCount - 6;) {
      let value: number | null = null;
      try {
        const [source] = resolveRightIceSetCounts(data.rightIceSets, [series], [count]);
        if (source) value = effects.get(source.sourceId)?.cooldownReductionPct ?? 0;
      } catch { /* 缺少套效的件數由原本的逐筆檢查統計，不能整組排除。 */ }
      maximum = value === null ? Infinity : Math.max(maximum, value);
      // 下一個門檻前的套效相同。「恰好 N 件」在 N + 1 件時必須重新解析。
      let end = value === null ? count : slotCount - 6;
      for (const effect of data.rightIceSets.effects) {
        if (end === count) break;
        if (!effect.active || effect.seriesId !== series) continue;
        const rule = effect.requiredPieces;
        if (rule.count > count) end = Math.min(end, rule.count - 1);
        else if (rule.count === count && rule.operator === 'exactly') end = count;
      }
      byCount.fill(value, count, end + 1);
      count = end + 1;
    }
    const result = { byCount, maximum };
    tiers.set(series, result);
    return result;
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

type AssignmentDomain = Domain & { reduction: (key: string) => number; maxReduction: number };

// 只找一組可行穿搭時，可能只會用到前三套。其餘系列等用到再計算。
function setSupportLookup(steps: readonly AssignmentDomain[], maxOnly = false) {
  const masks = new Map<string, number>();
  return (name: string) => {
    if (steps.length > 30) return 0;
    const cached = masks.get(name);
    if (cached !== undefined) return cached;
    let mask = 0;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (!step.names.includes(name)) continue;
      if (maxOnly && step.maxReduction > 0 && Math.ceil(step.reduction(name)) < Math.ceil(step.maxReduction)) continue;
      mask |= 1 << i;
    }
    masks.set(name, mask);
    return mask;
  };
}

/** 同三套系列的不同件數共用部位限制。只有搜尋順序隨起點變化，件數與冷卻缺口每次重算。 */
function createAssignmentSearch(steps: readonly AssignmentDomain[], series: readonly string[],
  currentChoices: Record<string, string>, checkCooldown: boolean) {
  // 每次會完整覆寫可選部位。呼叫端排除重複起點後才複製配裝。
  const placed: Record<string, string> = {};
  const remaining: number[] = [];
  const fixedReductions: number[] = [];
  const fixedCounts = series.map(() => 0);
  const flexible: { domain: AssignmentDomain; index: number; mask: number; eligibleCount: number;
    outside?: string[]; preferred?: string; best?: string }[] = [];
  for (let index = 0; index < steps.length; index++) {
    const domain = steps[index];
    placed[domain.field] = domain.names[0];
    if (domain.names.length === 1) {
      if (checkCooldown) fixedReductions.push(domain.reduction(domain.names[0]));
      const suite = series.indexOf(domain.names[0]);
      if (suite >= 0) fixedCounts[suite]++;
      continue;
    }
    let mask = 0;
    let eligibleCount = 0;
    for (let i = 0; i < series.length; i++) {
      if (domain.names.includes(series[i])) { mask |= 1 << i; eligibleCount++; }
    }
    flexible.push({ domain, index, mask, eligibleCount });
  }

  function planFor(variant: number) {
    // 可選系列較少的部位優先。同數量時從本次起點依序輪替，系列順序則反向輪替。
    const slots: typeof flexible = [];
    const first = Math.max(0, flexible.findIndex(slot => slot.index >= variant % steps.length));
    for (let count = 0; count <= series.length; count++) {
      for (let i = 0; i < flexible.length; i++) {
        const slot = flexible[(first + i) % flexible.length];
        if (slot.eligibleCount === count) slots.push(slot);
      }
    }
    const order = series.map((_, i) => (i + series.length - variant % series.length) % series.length);
    const upper: number[] = [];
    if (checkCooldown) {
      upper[slots.length] = 0;
      for (let i = slots.length - 1; i >= 0; i--) upper[i] = upper[i + 1] + slots[i].domain.maxReduction;
    }
    return { slots, order, upper };
  }
  const plans: ReturnType<typeof planFor>[] = [];
  return (target: readonly number[], minimum: number, variant: number): Record<string, string> | null => {
    let spareSlots = flexible.length;
    for (let i = 0; i < target.length; i++) {
      remaining[i] = target[i] - fixedCounts[i];
      if (remaining[i] < 0) return null;
      spareSlots -= remaining[i];
    }
    if (spareSlots < 0) return null;
    for (let i = 0; minimum > 0 && i < fixedReductions.length; i++) minimum -= fixedReductions[i];
    const { slots, order, upper } = plans[variant] ??= planFor(variant);
    let failed: Set<string> | undefined;
    function stateKey(position: number, deficit: number) {
      return position + ':' + remaining.join(',') + ':' + deficit;
    }
    function visit(position: number, deficit: number, spare: number): boolean {
      if (deficit > 0 && deficit > upper[position]) return false;
      if (position === slots.length) return true; // 餘下部位數始終等於尚需件數加空位數。
      const key = failed && stateKey(position, deficit);
      if (key && failed?.has(key)) return false;
      const slot = slots[position];
      const { domain, mask } = slot;
      // 優先補缺件最多的系列。同件數沿用原本的起點順序，回溯時還原件數。
      let available = mask;
      while (available) {
        let chosen = -1;
        for (let j = 0; j < order.length; j++) {
          const i = order[j];
          if ((available & (1 << i)) && remaining[i] > 0 && (chosen < 0 || remaining[i] > remaining[chosen])) chosen = i;
        }
        if (chosen < 0) break;
        available &= ~(1 << chosen);
        const name = series[chosen];
        placed[domain.field] = name;
        remaining[chosen]--;
        const next = deficit > 0 ? Math.max(0, deficit - domain.reduction(name)) : 0;
        if (visit(position + 1, next, spare)) return true;
        remaining[chosen]++;
      }
      // 只有排到三套以外的空位才建立套外清單，各個起點仍共用同一份。
      if (spare > 0 && domain.names.length > slot.eligibleCount) {
        if (!slot.outside) {
          slot.outside = domain.names.filter(name => !series.includes(name));
          const current = currentChoices[domain.field];
          if (slot.outside.includes(current)) slot.preferred = current;
        }
        const name = slot.preferred ?? slot.outside[variant % slot.outside.length];
        placed[domain.field] = name;
        const next = deficit > 0 ? Math.max(0, deficit - domain.reduction(name)) : 0;
        if (visit(position + 1, next, spare - 1)) return true;
        // 套外裝備不影響件數。原選擇失敗時，只需再試冷卻最高的一件。
        if (deficit > 0 && slot.outside.length > 1) {
          const best = slot.best ??= slot.outside.reduce((a, b) => domain.reduction(b) > domain.reduction(a) ? b : a);
          if (best !== name) {
            placed[domain.field] = best;
            if (visit(position + 1, Math.max(0, deficit - domain.reduction(best)), spare - 1)) return true;
          }
        }
      }
      (failed ??= new Set()).add(key ?? stateKey(position, deficit));
      return false;
    }
    if (!visit(0, Math.max(0, minimum), spareSlots)) return null;
    return placed;
  };
}

export function iceStructurePlan(data: GameData, currentChoices: Record<string, string>, constraints: IceSearchConstraints) {
  const { domains, requiredSets } = prepareIceDomains(data, currentChoices, constraints);
  let suites: string[] | undefined;
  return { domains, requiredSets, minimum: minimumCooldown(data, constraints),
    get suites() { return suites ??= activeSetNames(data, domains); } };
}

// 搜尋時逐套評分，只為同一件數的去重保留至多六套。需要完整清單的呼叫者自行收集。
export function visitIceStructures(data: GameData, currentChoices: Record<string, string>,
  plan: ReturnType<typeof iceStructurePlan>, seedLimit: number, accept: (seed: StructureSeed) => void): IceStructureStats {
  if (seedLimit !== Infinity && (!Number.isSafeInteger(seedLimit) || seedLimit < 1)) throw new RangeError('Invalid structural seed limit.');
  const { domains, minimum, suites, requiredSets } = plan;
  // 未要求冷卻時，沿用各部位的候選，不建立冷卻查詢與上限。
  const cooldowns = minimum ? iceCooldownIndex(data).byField : undefined;
  const zero = () => 0;
  const steps = domains.map(({ field, names }) => {
    const values = cooldowns?.get(field);
    if (!values) return { field, names, reduction: zero, maxReduction: 0 };
    let maxReduction = 0;
    for (const [name, value] of values) {
      if (value > maxReduction && names.includes(name)) maxReduction = value;
    }
    return { field, names, reduction: (key: string) => values.get(key) ?? 0, maxReduction };
  });
  // 即使每個部位都用冷卻最高的裝備也不夠時，不必再逐件指派。上限向上取整以免低估。
  const itemCeiling = minimum ? steps.reduce((sum, step) => sum + Math.max(0, Math.ceil(step.maxReduction)), 0) : 0;
  let support: ReturnType<typeof setSupportLookup> | undefined;
  let maxCooldownSupport: ReturnType<typeof setSupportLookup> | undefined;
  const tier = tierLookup(data, steps.length);
  const vectors = countVectors(steps.length);
  const stats: IceStructureStats = { generationComplete: true, raw: 0, tierRejected: 0, infeasible: 0, feasible: 0, seedCandidates: 0,
    seedAttempts: 0, seedEvaluated: 0,
    priorityThreeSetProfiles: 0, priorityThreeSetSeeds: 0, profilesBySelectedSetCount: [0, 0, 0, 0] };
  const variants: Record<string, string>[] = [];
  priorityProfiles: for (const seriesIds of combinations(suites, 3)) {
    if (!requiredSets.every(name => seriesIds.includes(name))) continue;
    if (seriesIds.length > data.rightIceSets.maxSelectedSets) {
      stats.raw += vectors.length;
      stats.tierRejected += vectors.length;
      continue;
    }
    const tiers = seriesIds.map(tier);
    const needed = minimum - (tiers[0].maximum + tiers[1].maximum + tiers[2].maximum);
    if (needed > itemCeiling) {
      stats.raw += vectors.length;
      stats.infeasible += vectors.length;
      continue;
    }
    // 必須拿滿每一部位的冷卻時，先排除會損失冷卻的部位，再檢查件數是否排得下。
    const available = itemCeiling > 0 && needed === itemCeiling
      ? maxCooldownSupport ??= setSupportLookup(steps, true)
      : support ??= setSupportLookup(steps);
    const masks = seriesIds.map(available);
    let assign: ReturnType<typeof createAssignmentSearch> | undefined;
    profiles: for (const counts of vectors) {
      stats.raw += 1;
      let reduction = 0;
      for (let i = 0; i < seriesIds.length; i++) {
        const value = tiers[i].byCount[counts[i]];
        if (value === null) { stats.tierRejected++; continue profiles; }
        if (minimum) reduction += value;
      }
      if (minimum - reduction > itemCeiling || !canAssignSetCounts(masks, counts, steps.length)) {
        stats.infeasible += 1; continue;
      }
      assign ??= createAssignmentSearch(steps, seriesIds, currentChoices, minimum > 0);
      variants.length = 0;
      for (let variant = 0; variant < STRUCTURE_ASSIGNMENT_VARIANTS; variant++) {
        const candidate = assign(counts, minimum - reduction, variant);
        if (!candidate) {
          if (variant === 0) { stats.infeasible++; break; }
          continue;
        }
        if (variant === 0) stats.feasible++;
        // 同一件數最多六個起點，直接比對本組部位，避免序列化整份配裝。
        if (alreadyTried(candidate)) continue;
        const choices = { ...candidate };
        variants.push(choices);
        accept({ seriesIds, counts, choices, variant });
        if (++stats.seedCandidates >= seedLimit) { stats.generationComplete = false; break priorityProfiles; }
      }
    }
  }
  stats.priorityThreeSetProfiles = stats.feasible;
  stats.priorityThreeSetSeeds = stats.seedCandidates;
  stats.profilesBySelectedSetCount[3] = stats.feasible;
  return stats;

  function alreadyTried(candidate: Record<string, string>) {
    previous: for (let i = 0; i < variants.length; i++) {
      const outfit = variants[i];
      for (let j = 0; j < steps.length; j++) {
        const field = steps[j].field;
        if (outfit[field] !== candidate[field]) continue previous;
      }
      return true;
    }
    return false;
  }
}

type FeasibleOutfit = Pick<IceResultAlternative, 'choices' | 'seriesIds'>;

/** 檢查上次穿搭與尋找替代穿搭共用本次條件。只有固定部位需要讀取草稿。 */
export function findFeasibleIceOutfit(data: GameData, values: Readonly<Record<string, string | number>>,
  constraints: IceSearchConstraints, previous?: FeasibleOutfit): FeasibleOutfit | undefined {
  iceFields(data);
  const current = fixedSeriesChoices(data, values, constraints);
  const plan = iceStructurePlan(data, current, constraints);
  if (previous && candidateCheck(data, plan)(previous.choices, previous.seriesIds)) return previous;
  let outfit: FeasibleOutfit | undefined;
  visitIceStructures(data, current, plan, 1, seed => {
    outfit = { choices: outfitItems(data, seed.choices), seriesIds: seed.seriesIds };
  });
  return outfit;
}

/** Public candidates use the same per-slot item IDs as the saved loadout. */
export function generateThreeSetStructures(data: GameData, currentChoices: Record<string, string>,
  constraints: IceSearchConstraints = {}, seedLimit = Infinity) {
  const order = iceSlots(data);
  const {keys} = order;
  const current = Object.fromEntries(Object.entries(currentChoices).map(([field, id]) => [field, keys.get(id) ?? '']));
  const seeds: StructureSeed[] = [];
  const stats = visitIceStructures(data, current, iceStructurePlan(data, current, constraints), seedLimit,
    seed => seeds.push({ ...seed, choices: outfitItems(data, seed.choices) }));
  return { stats, seeds };
}

/** Only feasible three-set profiles with at least three pieces per active set enter the search. */
export function generateIceSearchStructures(data: GameData,
  currentChoices: Record<string, string>, constraints: IceSearchConstraints = {}, seedLimit = Infinity): { stats: IceStructureStats; seeds: StructureSeed[] } {
  iceFields(data);
  return generateThreeSetStructures(data, currentChoices, constraints, seedLimit);
}
