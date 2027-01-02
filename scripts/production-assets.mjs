import { build, transformSync } from 'esbuild';
import { indexLegacyFields } from '../frontend/field-lookup.ts';
import { FIELD_ID_TO_CODE } from '../frontend/field-transfer-codes.ts';
import { coreCatalogFiles, teamDataFile, teamManifestFile } from '../features/buff-simulator/frontend/catalog-files.ts';
import { DISCLOSURE_STORAGE_KEY, draftJournalKey } from '../features/buff-simulator/frontend/storage-keys.ts';
import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile, rm, lstat } from 'node:fs/promises';
import { dirname, resolve, relative, join, posix } from 'node:path';

export const contentHash = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const slash = path => path.replaceAll('\\', '/');

// 只壓縮空白與一般註解，保留授權註記，不合併規則或改寫選擇器。
export function minifyCss(source) {
  return transformSync(source, {
    loader: 'css', minifyWhitespace: true, charset: 'utf8', legalComments: 'inline',
  }).code.trim();
}

async function dataFiles(directory, prefix = 'data') {
  const files = new Map();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name), name = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) for (const pair of await dataFiles(path, name)) files.set(...pair);
    else if (entry.isFile()) files.set(name, await readFile(path));
    else throw new Error(`Unsupported build data entry: ${path}`);
  }
  return files;
}

// Follow only static imports. Lazy tools and workers have their own entry points.
export function staticModules(js, entry) {
  const modules = new Set([entry]);
  for (const name of modules) {
    for (const dep of js[name].imports) if (dep.kind === 'import-statement') modules.add(dep.path);
  }
  return modules;
}

function dataHint(path, prefix, role) {
  if (!path) throw new Error('Missing startup data asset');
  const attr = role === 'startup' ? ' id="startup-data"' : role === 'optional' ? ' fetchpriority="low"' : '';
  return `<link rel="preload" as="fetch" crossorigin${attr} href="${prefix}${path}">`;
}

// 和入口模組並行解析必要資料。評分頁沒有草稿時，連結仍在 template 內，不會發出請求。
function startCatalog() {
  const link = document.getElementById('startup-data');
  if (!link || link.catalog !== undefined) return;
  link.catalog = fetch(link.getAttribute('href'), { cache: 'force-cache' }).then(async response => ({
    response, data: response.ok ? await response.json() : undefined,
  }));
  // 入口程式可能稍晚才接手失敗的請求，交由各頁原本的錯誤處理顯示。
  link.catalog.catch(() => {});
  // 入口載入失敗或草稿已被其他分頁清除時，也要放掉無人取用的資料。
  addEventListener('load', () => { link.catalog = null; }, { once: true });
}

// 首次開啟與跨頁預取共用相同條件。儲存空間無法讀取時仍可由功能本身載入。
export function needsPreload(key, flag, pendingKey) {
  try {
    const storage = localStorage;
    if (pendingKey && storage.getItem(pendingKey) !== null) return false;
    const raw = storage.getItem(key);
    if (!raw) return false;
    return !flag || JSON.parse(raw)?.[flag] === true;
  } catch { return false; }
}

function conditionalPreload(id, links, key, { flag = '', pendingKey } = {}) {
  const { code } = transformSync(`{
    const template = document.getElementById("${id}");
    const { storageKey, openFlag, pendingKey } = template.dataset;
    if ((${needsPreload})(storageKey, openFlag, pendingKey)) document.head.append(template.content);
  }`, { target: 'es2022', minify: true });
  const pending = pendingKey ? ` data-pending-key="${pendingKey}"` : '';
  return `<template id="${id}" data-storage-key="${key}" data-open-flag="${flag}"${pending}>${links}</template><script>${code}</script>`;
}

export function preloadLinks(js, entry, dataPaths, prefix = './') {
  const hints = [...staticModules(js, entry)].map(path => `<link rel="modulepreload" href="${prefix}${path}">`);
  const dataHints = dataPaths.map(path => dataHint(path, prefix));
  return { hints, dataHints };
}

export function preloadStartup(html, js, entry, dataPaths, prefix = './', loadout) {
  const { hints } = preloadLinks(js, entry, [], prefix);
  const dataHints = dataPaths.map((path, index) => dataHint(path, prefix, index === 0 ? 'startup' : undefined));
  if (loadout) {
    const engine = preloadLinks(js, loadout.entry, [], prefix);
    const conditionalHints = engine.hints.filter(link => !hints.includes(link));
    // Decide before stylesheets block inline scripts. The app still works if storage is unavailable.
    // 切換配置完成前，評分頁和跨頁預取都不使用過渡中的草稿。
    const conditional = conditionalPreload('loadout-preloads', dataHints.join('') + conditionalHints.join(''),
      loadout.stateKey, { pendingKey: draftJournalKey });
    html = html.replace('<link rel="stylesheet"', conditional + '\n    <link rel="stylesheet"');
  } else {
    // Queue the game catalog alongside the entry, before the shared engine chunks.
    hints.unshift(...dataHints);
  }
  if (dataHints.length) {
    const { code } = transformSync(`(${startCatalog})()`, { target: 'es2022', minify: true });
    hints.push(`<script type="module" async id="start-catalog">${code}</script>`);
  }
  // 背景預取中或近期已成功的網址，不再因滑鼠停留重複要求 HTML。
  hints.push('<script type="speculationrules">{"prefetch":[{"where":{"selector_matches":".site-tabs a:not([aria-current]):not([data-tab-prefetch])"},"eagerness":"moderate"}]}</script>');
  // Module scripts run after parsing. Queue the entry before the deferred theme
  // controller so a slow picker download cannot hold up the calculator.
  html = html.replace(/<script type="module" src="[^"]+"><\/script>/, entryScript => {
    hints.push(entryScript);
    return '';
  });
  return html.replace('</head>', hints.join('\n') + '\n</head>');
}

const versionedPath = (path, bytes) => path.replace(/\.json$/, `.${contentHash(bytes)}.json`);

// Bundle the always-needed team data once. Keep the original revision string so a
// packaging change alone cannot invalidate an existing team-defense snapshot.
function packTeamData(files, data) {
  const payload = {};
  const revision = [];
  for (const [key, file] of Object.entries(coreCatalogFiles)) {
    const path = 'data/' + file;
    const url = data[path];
    if (!url || !files.has(url)) throw new Error('Missing team catalog: ' + file);
    revision.push(url);
    payload[key] = JSON.parse(files.get(url));
    files.delete(url);
    delete data[path];
  }
  const bytes = Buffer.from(JSON.stringify(payload) + '\n');
  const path = 'data/' + teamDataFile;
  if (data[path]) throw new Error('Generated team data conflicts with source file: ' + path);
  const url = versionedPath(path, bytes);
  data[path] = url;
  files.set(url, bytes);
  const teamRevision = revision.join('|');
  // A snapshot freshness check only needs this subset of the deployment manifest.
  files.set(teamManifestFile, Buffer.from(JSON.stringify({ teamRevision, data: { [path]: url } })));
  return teamRevision;
}

// 歷史名稱仍隨程式提供，離線也能轉換。所有內容直接取自原始對照表。
export const legacyCatalogPlugin = {
  name: 'legacy-catalog',
  setup(builder) {
    // 大型欄位表交給 JSON 解析器。保留原始代碼與順序，不依欄位位置重新編號。
    builder.onLoad({ filter: /[\\/]frontend[\\/]field-transfer-codes\.[jt]s$/ }, () => {
      const json = JSON.stringify(FIELD_ID_TO_CODE);
      return {
        loader: 'js',
        contents: `export const FIELD_ID_TO_CODE = Object.freeze(JSON.parse(${JSON.stringify(json)}));`,
      };
    });
    builder.onLoad({ filter: /[\\/]legacy-catalog-v3\.json$/ }, async ({ path }) => {
      const groups = JSON.parse(await readFile(path, 'utf8'));
      const emblem = groups.find(group => group.fields.includes('Effect.Emblem'));
      if (!emblem) throw new Error('舊版配裝缺少徽章名稱對照表');
      const names = groups.map(group => group.names);
      // 只產生數字索引的引用，原始名稱一律由 JSON 序列化。
      const byCode = indexLegacyFields(groups, (_, index) => `names[${index}]`);
      return {
        loader: 'js',
        contents: `export default {
          emblemNames: ${JSON.stringify(emblem.names)},
          get groups() { const names = ${JSON.stringify(names)}; return [${byCode.join(',')}]; }
        };`,
      };
    });
  },
};

// esbuild groups files reached by the same entries. Give the small, browser-independent
// helpers common importers so they don't become a dozen separate network requests.
// Only entries that already process a loadout share the heavier projection engine.
function groupSharedModules(compiled, entries, scriptOverrides) {
  const shared = [
    'frontend/battle-defense-state', 'frontend/damage-number', 'frontend/ice-optimizer-handoff',
    'features/buff-simulator/frontend/boss-defense-migration',
    'features/buff-simulator/frontend/catalog-files', 'features/buff-simulator/calculation/aggregation',
    'features/buff-simulator/calculation/class-skill-definitions',
  ];
  const loadout = [...shared, 'frontend/attribute-label', 'frontend/projection', 'frontend/right-ice-cooldown'];
  const groups = new Map(Object.values(entries).map(path => [path, loadout]));
  groups.set(join(compiled, 'frontend/loadout-transfer.js'), loadout);
  groups.set(entries['transformation-score'], shared);
  groups.set(entries['ice-optimizer'], shared);
  groups.set(join(compiled, 'frontend/team-defense-reference.js'), shared);
  return { name: 'shared-modules', setup(builder) {
    // 讀取首頁草稿時，將這兩個模組用到的函式直接打包進入口檔。
    // 兩個入口各自保留輕量的重試機制，配裝驗證本身仍共用同一個按需載入的檔案。
    // 驗證傷害只需 validDamageBase，避免跨頁引用時額外下載隊伍傷害設定解析器。
    builder.onResolve({ filter: /\/(?:loadout-transfer-loader|damage-basis-state)\.js$/ }, ({ importer, path, resolveDir }) => {
      if (importer === entries['beneficiary-defense']) return { path: resolve(resolveDir, path), suffix: '?beneficiary' };
    });
    builder.onLoad({ filter: /\.js$/ }, async ({ path }) => {
      const group = groups.get(path);
      if (!group) return;
      const source = scriptOverrides[slash(relative(compiled, path))] ?? await readFile(path, 'utf8');
      const imports = group.map(file => `import "./${slash(relative(dirname(path), join(compiled, file)))}.js";`);
      return { contents: [source, ...imports].join('\n') };
    });
  } };
}

async function bundleScripts({ root, compiled, buff, files, js, treeShaking, scriptOverrides }) {
  const site = resolve(root, 'site-dist');
  const entryPoints = { main: join(compiled, 'frontend/main.js') };
  if (!buff) Object.assign(entryPoints, {
    'ice-optimizer': join(compiled, 'features/ice-optimizer/frontend/main.js'),
    'ice-worker': join(compiled, 'features/ice-optimizer/frontend/worker.js'),
    'transformation-score': join(compiled, 'features/transformation-score/main.js'),
    'ice-loadout': join(compiled, 'features/transformation-score/loadout.js'),
    'beneficiary-defense': join(compiled, 'frontend/beneficiary-bridge.js'),
  });
  const result = await build({ absWorkingDir: root, entryPoints, outdir: join(site, 'assets'),
    bundle: true, minify: true, treeShaking, splitting: true, format: 'esm', target: 'es2022',
    charset: 'utf8', entryNames: '[name]-[hash]', chunkNames: 'chunks/[name]-[hash]',
    metafile: true, write: false, plugins: buff ? [] : [legacyCatalogPlugin, groupSharedModules(compiled, entryPoints, scriptOverrides)] });
  const bySource = new Map();
  for (const output of result.outputFiles) {
    const path = slash(relative(site, output.path));
    const meta = result.metafile.outputs[slash(relative(root, output.path))];
    if (!meta || files.has(path)) throw new Error(`Missing metadata or duplicate script: ${path}`);
    files.set(path, output.contents);
    js[path] = { imports: meta.imports.filter(item => !item.external).map(item => ({
      path: slash(relative(site, resolve(root, item.path))), kind: item.kind,
    })) };
    if (meta.entryPoint) bySource.set(slash(meta.entryPoint), path);
  }
  const entries = {};
  for (const [name, source] of Object.entries(entryPoints)) {
    const path = bySource.get(slash(relative(root, source)));
    if (!path) throw new Error(`Missing production entry: ${name}`);
    entries[name] = path;
  }
  return { entries, metafile: result.metafile };
}

// Keep versioned JSON URLs in the document so balance updates reuse the cached JS.
function dataLinks(data) {
  const links = [];
  for (const [name, path] of Object.entries(data)) {
    if (!name.endsWith('.json')) continue;
    const match = /^data\/([\w/-]+)\.json$/.exec(name);
    if (!match || !/^data\/[\w/-]+\.[a-f0-9]{16}\.json$/.test(path)) throw Error('Invalid JSON asset path: ' + name);
    links.push(`<meta name="${match[1]}-url" content="./${path}">`);
  }
  return links;
}

export async function bundleStylesheets({ root, html, files, buff = false, cssOverrides = {} }) {
  const css = [];
  html = html.replace(/href="\.\/frontend\/([^"?]+\.css)(?:\?[^"]*)?"/g, (_match, name) => {
    if (name.includes('/') || name.includes('\\') || css.some(item => item.source === name)) throw new Error('Invalid stylesheet reference');
    css.push({ source: name });
    return `href="__CSS_${css.length - 1}__"`;
  });
  if (!css.length) throw new Error('Missing production CSS');
  const stylesheets = new Map(await Promise.all(css.map(async ({ source }) => [
    source, minifyCss(cssOverrides[source] ?? await readFile(join(root, 'frontend', source), 'utf8')),
  ])));
  // Only combine adjacent, unconditional homepage links. Keep the source order,
  // both manifest entries and the separate site-shell URL shared by the four tools.
  const pair = /(<link rel="stylesheet" href="__CSS_0__"\s*\/?>)\s*<link rel="stylesheet" href="__CSS_1__"\s*\/?>/;
  const combine = !buff && css[0].source === 'styles.css' && css[1]?.source === 'polish.css'
    && pair.test(html) && !/@(?:charset|import|namespace)\b/i.test(stylesheets.get('polish.css'));
  if (combine) html = html.replace(pair, '$1');
  for (const [i, item] of css.entries()) {
    if (combine && i === 1) {
      item.path = css[0].path;
      continue;
    }
    const content = stylesheets.get(item.source);
    const bytes = Buffer.from(combine && i === 0 ? content + '\n' + stylesheets.get('polish.css') : content);
    item.path = `assets/${item.source.replace(/\.css$/, `-${contentHash(bytes)}.css`)}`;
    files.set(item.path, bytes);
    html = html.replace(`__CSS_${i}__`, `./${item.path}`);
  }
  return { html, css, stylesheets };
}

/** Bundle already compiled ESM once. Returns files in memory for version/update tests. */
export async function productionAssets({ root, compiled, buff = false, html, cssOverrides = {}, dataOverrides = {}, treeShaking = true, scriptOverrides = {} }) {
  if (!html || html.includes('<!-- site-')) throw new Error('Expected rendered HTML before asset generation');
  const files = new Map(), data = {};
  for (const [path, original] of await dataFiles(join(compiled, 'data'))) {
    const bytes = dataOverrides[path] ?? original;
    const name = versionedPath(path, bytes);
    files.set(name, bytes);
    data[path] = name;
  }
  const teamRevision = buff ? packTeamData(files, data) : undefined;
  const js = {};
  const { entries, metafile } = await bundleScripts({ root, compiled, buff, files, js, treeShaking, scriptOverrides });
  const entry = entries.main;
  const transfer = buff ? undefined : js[entry].imports.find(item => item.kind === 'dynamic-import' && /\/loadout-transfer-/.test(item.path))?.path;
  if (!buff && !transfer) throw new Error('Missing loadout transfer chunk');
  const { html: linkedHtml, css, stylesheets } = await bundleStylesheets({ root, html, files, buff, cssOverrides });
  html = linkedHtml;
  html = html.replace(/src="\.\/frontend\/main\.js(?:\?[^"]*)?"/, `src="./${entry}"`);
  const links = dataLinks(data);
  if (buff) {
    links.push(conditionalPreload('skill-preloads', dataHint(data['data/skill-reference.json'], './', 'optional'),
      DISCLOSURE_STORAGE_KEY, { flag: 'skillReferenceOpen' }));
  } else {
    html = html.replace('content="__BUILD_REVISION__"', `content="${contentHash(files.get(data['data/game-data.json']))}"`);
    links.push(`<meta name="loadout-transfer-url" content="./${transfer}">`);
    // Start only the requested, build-listed example alongside the app, before CSS blocks scripts.
    links.push('<script id="sample-preload">{const id=new URLSearchParams(location.search).get("sample"),'
      + 'meta=id&&document.getElementsByName("examples/"+id+"-url")[0];'
      + 'if(meta){const link=document.createElement("link");link.rel="preload";link.setAttribute("as","fetch");'
      + 'link.crossOrigin="anonymous";link.href=meta.content;document.head.append(link)}}</script>');
  }
  const anchor = '<link rel="stylesheet"';
  html = html.replace(anchor, links.join('\n') + '\n' + anchor);
  const startup = buff ? teamDataFile : 'game-data.json';
  files.set('index.html', Buffer.from(preloadStartup(html, js, entry, [data['data/' + startup]])));
  files.set('.nojekyll', Buffer.alloc(0));
  const manifest = { format: 1, entry, js, css, data, ...(teamRevision ? { teamRevision } : {}), ...(transfer ? { transfer } : {}), files: Object.fromEntries(
    [...files].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([name, bytes]) => [name, { bytes: bytes.length, hash: contentHash(bytes) }])) };
  validateAssets(files, manifest);
  files.set('asset-manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
  return { files, manifest, metafile, entries, stylesheets };
}

export function validateAssets(files, manifest, prefix = '') {
  for (const [name, info] of Object.entries(manifest.files)) {
    const bytes = files.get(prefix + name);
    if (!bytes || bytes.length !== info.bytes || contentHash(bytes) !== info.hash) throw new Error(`Invalid asset: ${prefix}${name}`);
  }
  const html = files.get(prefix + 'index.html').toString();
  const hasAsset = path => {
    const resolved = posix.normalize(prefix + path);
    return !resolved.startsWith('../') && files.has(resolved);
  };
  for (const name of Object.keys(manifest.files).filter(name => name.endsWith('.html'))) {
    const document = files.get(prefix + name).toString();
    for (const match of document.matchAll(/(?:src|href)="(\.\.?\/[^"?#]+\.(?:js|css))"/g)) {
      if (!hasAsset(posix.dirname(name) + '/' + match[1])) throw new Error(`Unresolved HTML asset: ${match[1]}`);
    }
  }
  for (const { path } of manifest.css) {
    if (!hasAsset(path)) throw new Error(`Unresolved CSS asset: ${path}`);
  }
  for (const item of Object.values(manifest.js)) for (const dependency of item.imports) {
    if (!files.has(prefix + dependency.path)) throw new Error(`Unresolved JS dependency: ${dependency.path}`);
  }
  for (const name of Object.values(manifest.data)) if (!files.has(prefix + name)) throw new Error(`Unresolved data: ${name}`);
  for (const link of dataLinks(manifest.data)) if (!html.includes(link)) throw new Error('Invalid JSON link: ' + link);
  if (manifest.transfer && (!manifest.js[manifest.transfer] || !html.includes(`name="loadout-transfer-url" content="./${manifest.transfer}"`))) throw new Error('Invalid transfer retry URL');
  if (!html.includes(`src="./${manifest.entry}"`) || /__(?:BUILD|STYLESHEET)_REVISION__/.test(html)) throw new Error('Invalid production HTML');
}

export async function cleanOutput(root, name) {
  if (!['dist', 'site-dist'].includes(name)) throw new Error('Unexpected build directory');
  const path = resolve(root, name);
  if (dirname(path) !== resolve(root)) throw new Error('Build path escaped its root');
  const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (info?.isSymbolicLink() || (info && !info.isDirectory())) throw new Error(`Refusing to clean non-directory or junction: ${path}`);
  // Check descendants before recursive removal; never follow user-created junctions.
  async function check(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (item.isSymbolicLink()) throw new Error(`Refusing to clean build symlink: ${join(dir, item.name)}`);
      if (item.isDirectory()) await check(join(dir, item.name));
    }
  }
  if (info) await check(path);
  await rm(path, { recursive: true, force: true });
}

/** A manifest is published last; preview/CI require it before accepting the output. */
export async function writeProduction(root, files) {
  const manifest = JSON.parse(files.get('asset-manifest.json'));
  validateAssets(files, manifest);
  for (const page of manifest.pages ?? []) {
    validateAssets(files, JSON.parse(files.get(page)), page.slice(0, -'asset-manifest.json'.length));
  }
  await cleanOutput(root, 'site-dist');
  const output = resolve(root, 'site-dist');
  for (const [name, bytes] of [...files].filter(([name]) => name !== 'asset-manifest.json')) {
    await mkdir(dirname(join(output, name)), { recursive: true });
    await writeFile(join(output, name), bytes);
  }
  await writeFile(join(output, 'asset-manifest.json'), files.get('asset-manifest.json'));
}
