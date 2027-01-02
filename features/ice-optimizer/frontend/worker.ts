import { iceSlots } from './series-order.ts';
import { rankIceRecommendations, searchIcePair, withSelections } from './search.ts';
import { createIceCandidateCheck } from './search-shared.ts';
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
    let mergeMs = 0;
    let check: ReturnType<typeof createIceCandidateCheck> | undefined;
    const merge = (groups: readonly IceResult[], baselineDamage: number | null) => {
      const before = performance.now();
      // 上一輪保留的候選已通過同一份搜尋條件，只需檢查新送進來的配裝。
      const candidates = merged.flatMap(group => group.alternatives ?? [group]);
      for (const group of groups) for (const candidate of group.alternatives ?? [group]) {
        check ??= createIceCandidateCheck(event.data.data, event.data.state.values, event.data.constraints);
        if (check(candidate.choices, candidate.seriesIds)) candidates.push(candidate);
      }
      merged = rankIceRecommendations(candidates, baselineDamage, undefined, iceSlots(event.data.data));
      mergeMs += performance.now() - before;
      return merged;
    };
    const { data, state, constraints, externalDefenseBreakRate = 0, defenseIgnoreAdditive = 0 } = event.data;
    const { a, c, elapsedA, elapsedC } = searchIcePair(data, state, progress => {
      const results = progress.results ? merge(progress.results, progress.baselineMeetsCooldown ? progress.baselineDamage : null) : undefined;
      self.postMessage({ type: 'progress', searchId, progress: { ...progress, results,
        bestDamage: bestAvailable(progress.bestDamage, merged[0]?.damage ?? null) } });
    }, constraints, externalDefenseBreakRate, defenseIgnoreAdditive);
    // 最終排名已由各策略的最後一次進度回呼合併。
    const metrics = (result: IceSearchResult, elapsedMs: number): IceStrategyMetrics => ({
      elapsedMs, budgetUsed: result.budgetUsed, evaluated: result.evaluated,
      duplicateCandidates: result.duplicateCandidates, lnsDuplicateCandidates: result.lnsDuplicateCandidates,
      termination: result.termination, bestDamage: result.bestSearchDomainDamage, results: result.results,
    });
    // Compute display-only differences once, after both strategies agree on the final ranks.
    const project = (loadout: LoadoutState) => projectDamage(data, loadout, externalDefenseBreakRate, defenseIgnoreAdditive);
    let baseline: ReturnType<typeof project> | undefined;
    for (const group of merged) for (const item of group.alternatives ?? [group]) {
      if (item.isBaseline) continue;
      baseline ??= project(state);
      const outfit = withSelections(state, item.choices, item.seriesIds, data.rightIceSets.selectionFields);
      item.attributeChanges = attributeDifferences(data, state.Job, baseline, project(outfit)).join('、');
    }
    const result: IceSearchResult = { ...c, results: merged,
      evaluated: a.evaluated + c.evaluated,
      budgetUsed: a.budgetUsed + c.budgetUsed,
      mainEvaluated: a.mainEvaluated + c.mainEvaluated,
      duplicateCandidates: a.duplicateCandidates + c.duplicateCandidates,
      invalidCandidates: a.invalidCandidates + c.invalidCandidates,
      lnsDuplicateCandidates: a.lnsDuplicateCandidates + c.lnsDuplicateCandidates,
      belowBaselineEvaluated: a.belowBaselineEvaluated + c.belowBaselineEvaluated,
      bestSearchDomainDamage: bestAvailable(a.bestSearchDomainDamage, c.bestSearchDomainDamage),
      localOptimality: 'current-best',
      termination: a.termination === 'budget-exhausted' || c.termination === 'budget-exhausted'
        ? 'budget-exhausted' : 'completed',
      hybrid: { a: metrics(a, elapsedA), c: metrics(c, elapsedC), mergeMs, totalMs: performance.now() - started } };
    self.postMessage({ type: 'complete', searchId, result });
  } catch (error) {
    self.postMessage({ type: 'error', searchId,
      message: error instanceof Error ? error.message : '冰裝搜尋失敗。' });
  }
});
