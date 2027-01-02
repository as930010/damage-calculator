import { parseState, type LoadoutState } from '../../../frontend/state.ts';
import type { IceResult, IceSearchResult } from './search-shared.ts';

// 分頁還原只需要最終排名。每組第一套就是代表配裝，保留全部並列與各自的屬性差異。
export function searchSnapshot(revision: string, baseRaw: string, result: IceSearchResult) {
  const { scope, globallyOptimalProven, candidatePolicy, baselineDamage, baselineInScope, baselineMeetsCooldown,
    bestSearchDomainDamage, termination, localOptimality, evaluated, budgetUsed } = result;
  return {
    format: 2 as const, revision, baseRaw,
    result: {
      scope, globallyOptimalProven, candidatePolicy, baselineDamage, baselineInScope, baselineMeetsCooldown,
      bestSearchDomainDamage, termination, localOptimality, evaluated, budgetUsed, hybrid: !!result.hybrid,
      results: result.results.map(group => group.alternatives ?? [group]),
    },
  };
}

type LegacySnapshot = {
  format?: undefined; revision: string; baseRaw: string; baseState: LoadoutState; result: IceSearchResult;
};

export function readSearchSnapshot(raw: string, revision: string, current?: { raw: string; state: LoadoutState }) {
  const saved = JSON.parse(raw) as LegacySnapshot | ReturnType<typeof searchSnapshot> | null;
  if (!saved || saved.revision !== revision || typeof saved.baseRaw !== 'string' || !saved.baseRaw) return;
  if (saved.format === undefined) {
    if (saved.baseState?.values && Number.isFinite(saved.result?.baseline?.damage)) return saved;
    return;
  }
  if (saved.format !== 2 || !Array.isArray(saved.result?.results)) return;
  // 草稿未變就沿用剛驗證的配裝。若已變更，仍可用原始快照檢視舊結果。
  const baseState = current?.raw === saved.baseRaw ? current.state : parseState(saved.baseRaw);
  if (!baseState) return;
  const results: IceResult[] = [];
  for (const alternatives of saved.result.results) {
    if (!Array.isArray(alternatives) || !alternatives.length) return;
    results.push({ ...alternatives[0], alternatives });
  }
  return { ...saved, baseState, result: { ...saved.result, results } };
}
