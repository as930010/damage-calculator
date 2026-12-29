import { NO_TEAM, teamRevision } from './battle-defense-state.ts';
import type { CoreCatalog } from '../features/buff-simulator/frontend/data-loader.ts';
import { parseSavedSimulatorState, resolveSavedMembers, resolveSavedOptions, resolveTeamClass } from '../features/buff-simulator/frontend/saved-state.ts';
import { calculateTeamDefense, sharedArenaSources } from '../features/buff-simulator/calculation/engine.ts';
import type { TeamDefenseSnapshot } from './battle-defense-state.ts';

export { parseCoreCatalog } from '../features/buff-simulator/frontend/data-loader.ts';

/** Reuses the simulator parser, defaults, option resolution, uniqueness and arena aggregation. */
export function teamDefenseReferences(raw: string | null, catalog: CoreCatalog, dataRevision: string, requestedMode?: 'single' | 'challenge') {
  let saved: ReturnType<typeof parseSavedSimulatorState>;
  try { saved = parseSavedSimulatorState(raw, catalog); } catch { throw new Error(NO_TEAM); }
  if (!saved) throw new Error(NO_TEAM);
  const mode = requestedMode ?? saved.mode;
  if (mode !== 'single' && mode !== 'challenge') throw new Error(NO_TEAM);
  const missing = requestedMode ? `目前尚無已保存的${mode === 'single' ? '單隊' : '挑戰雙隊'}配置。` : NO_TEAM;
  const activeTeams = mode === 'single' ? ['single'] as const : ['first', 'second'] as const;
  for (const team of activeTeams) {
    if ((saved.membersByTeam[team] ?? []).some(name => name.trim() && !resolveTeamClass(catalog, name))) throw new Error(NO_TEAM);
  }
  const team = (key: 'single' | 'first' | 'second') => ({
    members: resolveSavedMembers(catalog, saved.membersByTeam[key] ?? [], mode, saved.classSkillVersionsByTeam?.[key]),
    options: resolveSavedOptions(catalog, saved.optionsByTeam[key] ?? {}),
  });
  const { uniqueClassCodes } = catalog;
  const optionLabels = new Map(catalog.loadoutOptions.map(option => [option.id, option.label]));
  const reference = (target: TeamDefenseSnapshot['target'], label: string, sources: ReturnType<typeof team>) => {
    const result = calculateTeamDefense({ ...sources, uniqueClassCodes });
    return {
      target, label, rate: result.defenseBreak, defenseIgnoreAdditive: result.defenseIgnoreAdditive,
      contributions: result.defenseContributions.map(source => ({ ...source,
        label: source.id.startsWith('loadout:') ? optionLabels.get(source.label) ?? source.label : source.label })),
    };
  };
  const refs: ReturnType<typeof reference>[] = [];
  if (mode === 'single') {
    const single = team('single');
    if (!single.members.length) throw new Error(missing);
    refs.push(reference('single', '單隊', single));
  } else {
    const first = team('first'), second = team('second');
    if (!first.members.length && !second.members.length) throw new Error(missing);
    if (first.members.length) refs.push(reference('firstTeam', '第一隊', first));
    if (second.members.length) refs.push(reference('secondTeam', '第二隊', second));
    refs.push(reference('sharedArena', '雙隊共用場地', sharedArenaSources({ firstTeam: first, secondTeam: second, uniqueClassCodes })));
  }
  return { mode, sourceRevision: teamRevision(raw), dataRevision, refs };
}
