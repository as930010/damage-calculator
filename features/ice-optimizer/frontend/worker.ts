import { iceSlots } from './series-order.ts';
import { isThreeSetIceCandidate, rankIceRecommendations, searchIce, withSelections } from './search.ts';
import { projectDamage } from '../../../frontend/projection.ts';
import { attributeDifferences } from './attribute-differences.ts';
import type { IceResult, IceSearchResult, IceStrategyMetrics } from './search.ts';
import type { GameData } from '../../../frontend/data.ts';
import type { LoadoutState } from '../../../frontend/state.ts';
import type { IceSearchConstraints } from './search-policy.ts';

function bestAvailable(a: number | null, b: number | null) {
  if (a === null) return b;
  return b === null ? a : Math.max(a, b);
}

self.addEventListener('message', async (event: MessageEvent<{
  type: 'start'; searchId: string; data: GameData; state: LoadoutState; constraints?: IceSearchConstraints; externalDefenseBreakRate?: number; defenseIgnoreAdditive?: number;
}>) => {
  if (event.data?.type !== 'start') return;
  const searchId = event.data.searchId;
  try {
    const started = performance.now();
    let merged: IceResult[] = [];
    let a: IceSearchResult | undefined;
    let mergeMs = 0;
    const merge = (groups: readonly IceResult[], baselineDamage: number | null) => {
      const before = performance.now();
      const candidates = [...merged, ...groups].flatMap(group => group.alternatives ?? [group])
        .filter(candidate => isThreeSetIceCandidate(event.data.data, candidate.choices, candidate.seriesIds,
          event.data.constraints, event.data.state.values));
      merged = rankIceRecommendations(candidates, baselineDamage, undefined, iceSlots(event.data.data));
      mergeMs += performance.now() - before;
      return merged;
    };
    const run = async (strategy: 'A' | 'C') => {
      const before = performance.now();
      const result = await searchIce(event.data.data, event.data.state, progress => {
        const results = progress.results ? merge(progress.results, progress.baselineMeetsCooldown ? progress.baselineDamage : null) : undefined;
        self.postMessage({ type: 'progress', searchId, progress: { ...progress, results, strategy,
          bestDamage: bestAvailable(progress.bestDamage, merged[0]?.damage ?? null),
          completedBudget: a?.budgetUsed ?? 0, completedEvaluated: a?.evaluated ?? 0 } });
      }, event.data.constraints, strategy, event.data.externalDefenseBreakRate ?? 0, event.data.defenseIgnoreAdditive ?? 0);
      merge(result.results, result.baselineMeetsCooldown ? result.baselineDamage : null);
      const metrics: IceStrategyMetrics = { elapsedMs: performance.now() - before,
        budgetUsed: result.budgetUsed, evaluated: result.evaluated,
        duplicateCandidates: result.duplicateCandidates, lnsDuplicateCandidates: result.lnsDuplicateCandidates,
        termination: result.termination, bestDamage: result.bestSearchDomainDamage, results: result.results };
      return { result, metrics };
    };
    const first = await run('A');
    a = first.result;
    const second = await run('C');
    // Compute display-only differences once, after both strategies agree on the final ranks.
    const { data, state, externalDefenseBreakRate = 0, defenseIgnoreAdditive = 0 } = event.data;
    const project = (loadout: LoadoutState) => projectDamage(data, loadout, externalDefenseBreakRate, defenseIgnoreAdditive);
    let baseline: ReturnType<typeof project> | undefined;
    for (const group of merged) for (const item of group.alternatives ?? [group]) {
      if (item.isBaseline) continue;
      baseline ??= project(state);
      const outfit = withSelections(state, item.choices, item.seriesIds, data.rightIceSets.selectionFields);
      item.attributeChanges = attributeDifferences(data, state.Job, baseline, project(outfit)).join('、');
    }
    const result: IceSearchResult = { ...second.result, results: merged,
      evaluated: a.evaluated + second.result.evaluated,
      budgetUsed: a.budgetUsed + second.result.budgetUsed,
      mainEvaluated: a.mainEvaluated + second.result.mainEvaluated,
      duplicateCandidates: a.duplicateCandidates + second.result.duplicateCandidates,
      invalidCandidates: a.invalidCandidates + second.result.invalidCandidates,
      lnsDuplicateCandidates: a.lnsDuplicateCandidates + second.result.lnsDuplicateCandidates,
      belowBaselineEvaluated: a.belowBaselineEvaluated + second.result.belowBaselineEvaluated,
      bestSearchDomainDamage: bestAvailable(a.bestSearchDomainDamage, second.result.bestSearchDomainDamage),
      localOptimality: 'current-best',
      termination: a.termination === 'budget-exhausted' || second.result.termination === 'budget-exhausted'
        ? 'budget-exhausted' : 'completed',
      hybrid: { a: first.metrics, c: second.metrics, mergeMs, totalMs: performance.now() - started } };
    self.postMessage({ type: 'complete', searchId, result });
  } catch (error) {
    self.postMessage({ type: 'error', searchId,
      message: error instanceof Error ? error.message : '冰裝搜尋失敗。' });
  }
});
