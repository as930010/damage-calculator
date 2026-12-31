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
export interface TeamDefenseDraft {
  readonly raw: string | null;
  lastImport?: { raw: string; url: string; result: References };
}

/** Load the simulator's existing hashed data only when the user requests an import. */
export async function loadTeamDefenseReferences(source: string | null | TeamDefenseDraft, teamUrl: URL, requestedMode?: 'single' | 'challenge') {
  if (!source) throw new Error(NO_TEAM);
  const draft: TeamDefenseDraft = typeof source === 'string' ? { raw: source } : source;
  const { raw } = draft;
  if (!raw) throw new Error(NO_TEAM);
  const [{ teamDefenseReferences, parseCoreCatalog }, manifest] = await Promise.all([
    import('./team-defense-reference.ts'),
    loadTeamDefenseManifest(teamUrl),
  ]);
  const { bundle, paths, dataRevision } = manifest;
  // 每次都核對線上版本。只沿用這份隊伍最近一次的結果，不留整包職業與裝備資料。
  const url = bundle && new URL(bundle, teamUrl).href;
  const previous = draft.lastImport;
  if (url && previous?.url === url && previous.raw === raw
    && previous.result.dataRevision === dataRevision && previous.result.mode === requestedMode) {
    return structuredClone(previous.result);
  }
  async function read(path: string) {
    const result = await fetch(new URL(path, teamUrl), { cache: bundle ? 'force-cache' : 'default' });
    if (!result.ok) throw new Error(NO_TEAM);
    return result.json() as Promise<unknown>;
  }
  const payloads = bundle !== undefined
    ? await read(bundle) as CoreCatalogPayloads
    : await readCorePayloads((_, index) => read(paths[index]));
  const result = teamDefenseReferences(raw, parseCoreCatalog(payloads), dataRevision, requestedMode);
  if (url && requestedMode && typeof source !== 'string') draft.lastImport = { raw, url, result: structuredClone(result) };
  return result;
}
