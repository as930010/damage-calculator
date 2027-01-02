import { coreCatalogFiles, readCorePayloads, teamDataFile, teamManifestFile, type CoreCatalogPayloads } from '../features/buff-simulator/frontend/catalog-files.ts';
import { NO_TEAM } from './battle-defense-state.ts';

/** Manifest-only version check: never calculates a team or replaces a saved snapshot. */
async function loadTeamDefenseManifest(teamUrl: URL) {
  // Revalidate even in an already-open tab. Older deployments only have the full manifest.
  const request = (name: string) => fetch(new URL(name, teamUrl), { cache: 'no-cache' });
  let response = await request(teamManifestFile);
  if (response.status === 404) response = await request('asset-manifest.json');
  if (!response.ok) throw new Error(NO_TEAM);
  const manifest = await response.json() as { data?: Record<string, string>; teamRevision?: string } | null;
  const bundle = manifest?.data?.['data/' + teamDataFile];
  if (bundle !== undefined) {
    if (typeof bundle !== 'string' || !/^data\/team-data\.[a-f0-9]{16}\.json$/.test(bundle)
      || typeof manifest?.teamRevision !== 'string' || !manifest.teamRevision) throw new Error(NO_TEAM);
    return { bundle, dataRevision: manifest.teamRevision };
  }
  // A cached manifest from before bundling still points to the individual files.
  const paths = Object.values(coreCatalogFiles).map(name => manifest?.data?.['data/' + name]);
  if (paths.some(p => typeof p !== 'string' || !/^data\/[\w.-]+\.json$/.test(p))) throw new Error(NO_TEAM);
  const validPaths = paths as string[];
  return { paths: validPaths, dataRevision: validPaths.join('|') };
}

export async function loadTeamDefenseDataRevision(teamUrl: URL): Promise<string> {
  return (await loadTeamDefenseManifest(teamUrl)).dataRevision;
}

type References = ReturnType<typeof import('./team-defense-reference.ts').teamDefenseReferences>;
type TeamModule = typeof import('./team-defense-reference.ts');
type Catalog = ReturnType<TeamModule['parseCoreCatalog']>;
export interface TeamDefenseDraft {
  readonly raw: string | null;
  lastImport?: { raw: string; url: string; result: References };
  pending?: { url: string; dataRevision: string; catalog: Promise<Catalog> };
}

/** Load the simulator's existing hashed data only when the user requests an import. */
export async function loadTeamDefenseReferences(source: string | null | TeamDefenseDraft, teamUrl: URL, requestedMode?: 'single' | 'challenge') {
  if (!source) throw new Error(NO_TEAM);
  const draft: TeamDefenseDraft = typeof source === 'string' ? { raw: source } : source;
  const { raw } = draft;
  if (!raw) throw new Error(NO_TEAM);
  // 版本清單到達後就能下載資料，不必等隊伍計算模組載入完畢。
  const engine = import('./team-defense-reference.ts');
  const [{ teamDefenseReferences }, input] = await Promise.all([
    engine, prepareImport(draft, teamUrl, engine, requestedMode),
  ]);
  if (input.cached) return structuredClone(input.cached);
  const { url, dataRevision, catalog } = input;
  const result = teamDefenseReferences(raw, catalog, dataRevision, requestedMode);
  if (url && requestedMode && typeof source !== 'string') draft.lastImport = { raw, url, result: structuredClone(result) };
  return result;
}

async function prepareImport(draft: TeamDefenseDraft, teamUrl: URL, engine: Promise<TeamModule>,
  requestedMode?: 'single' | 'challenge') {
  const { bundle, paths, dataRevision } = await loadTeamDefenseManifest(teamUrl);
  // 每次都核對線上版本。只沿用這份隊伍最近一次的結果，不留整包職業與裝備資料。
  const url = bundle && new URL(bundle, teamUrl).href;
  const previous = draft.lastImport;
  if (url && previous?.url === url && previous.raw === draft.raw
    && previous.result.dataRevision === dataRevision && previous.result.mode === requestedMode) {
    return { cached: previous.result };
  }
  // 切換引用目標時只共用還在載入的同版本資料。隊伍與目標各自計算。
  const pending = draft.pending;
  if (url && pending?.url === url && pending.dataRevision === dataRevision) {
    return { url, dataRevision, catalog: await pending.catalog };
  }
  async function read(path: string) {
    const result = await fetch(new URL(path, teamUrl), { cache: bundle ? 'force-cache' : 'default' });
    if (!result.ok) throw new Error(NO_TEAM);
    return result.json() as Promise<unknown>;
  }
  const payloads = bundle !== undefined
    ? read(bundle) as Promise<CoreCatalogPayloads>
    : readCorePayloads((_, index) => read(paths[index]));
  const catalog = Promise.all([engine, payloads]).then(([module, data]) => module.parseCoreCatalog(data, 'fresh-json'));
  if (url) draft.pending = { url, dataRevision, catalog };
  try {
    return { url, dataRevision, catalog: await catalog };
  } finally {
    if (draft.pending?.catalog === catalog) delete draft.pending;
  }
}
