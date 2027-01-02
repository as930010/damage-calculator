// Order also identifies the saved team-defense revision. Keep optional skills out of this list.
export const teamDataFile = 'team-data.json';
export const teamManifestFile = 'team-asset-manifest.json';
export const coreCatalogFiles = {
  classes: 'classes.json',
  classEffects: 'class-effects.json',
  effectTypes: 'effect-types.json',
  loadoutOptions: 'loadout-options.json',
  calculationParameters: 'calculation-parameters.json',
} as const;
export type CoreCatalogPayloads = Record<keyof typeof coreCatalogFiles, unknown>;

// 啟動資料只交給第一個讀取者。若入口模組先到，標記已接手，避免稍後再下載一次。
export function takeStartupCatalog(url: string) {
  const link = document.getElementById?.('startup-data') as (HTMLLinkElement & {
    catalog?: Promise<{ response: Response; data: unknown }> | null;
  }) | null;
  if (!link || link.getAttribute('href') !== url) return;
  const catalog = link.catalog;
  link.catalog = null;
  return catalog;
}

export async function readCorePayloads(read: (name: string, index: number) => Promise<unknown>): Promise<CoreCatalogPayloads> {
  const entries = await Promise.all(Object.entries(coreCatalogFiles).map(async ([key, name], index) =>
    [key, await read(name, index)] as const));
  return Object.fromEntries(entries) as CoreCatalogPayloads;
}
