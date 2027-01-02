import { readSitePage } from '../scripts/site-shell.mjs';
import { loadThemes } from '../scripts/theme-resources.mjs';
import { JSDOM } from 'jsdom';
import { preparePageResources, shareSimulatorCss, integrateThemes } from '../scripts/site-resources.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, rmdir } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { draftJournalKey } from '../features/buff-simulator/frontend/storage-keys.ts';
import { FIELD_ID_TO_CODE } from '../frontend/field-transfer-codes.ts';
import { indexLegacyFields } from '../frontend/field-lookup.ts';
import { bundleStylesheets, legacyCatalogPlugin, preloadStartup, productionAssets, validateAssets, contentHash, writeProduction, cleanOutput } from '../scripts/production-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = { root, compiled: resolve(root, 'dist'), html: await readSitePage() };
let built;
const baseline = () => built ??= productionAssets(options);

test('舊版名稱對照只在舊檔首次使用時展開，保留每個欄位的雙向轉換', async () => {
  const groups = JSON.parse(await readFile(join(root, 'frontend/legacy-catalog-v3.json'), 'utf8'));
  const { outputFiles } = await build({
    stdin: { resolveDir: root, loader: 'ts', contents: `
      import table from './frontend/legacy-catalog-v3.json' with { type: 'json' };
      export { table };
      export { FIELD_ID_TO_CODE as codes } from './frontend/field-transfer-codes.ts';
      export { legacyCatalogId, legacyCatalogName, upgradeCatalogState } from './frontend/legacy-catalog.ts';
    ` },
    plugins: [legacyCatalogPlugin], bundle: true, format: 'esm', target: 'es2022', minify: true, write: false,
  });
  const { table, codes, legacyCatalogId, legacyCatalogName, upgradeCatalogState } =
    await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  assert.deepEqual(Object.entries(codes), Object.entries(FIELD_ID_TO_CODE), '正式包保留每個永久代碼與原始順序');
  assert.ok(Object.isFrozen(codes));
  const readGroups = Object.getOwnPropertyDescriptor(table, 'groups').get;
  let reads = 0;
  Object.defineProperty(table, 'groups', { get() { reads++; return readGroups.call(this); } });
  const current = { schemaVersion: 4, values: { 'Effect.Emblem': 'mark-present' } };
  assert.equal(upgradeCatalogState(current), current);
  assert.deepEqual(upgradeCatalogState({ schemaVersion: 4, values: { 'Effect.Emblem': '有' } }), current);
  assert.equal(reads, 0);
  const mappedFields = new Set(groups.flatMap(group => group.fields));
  for (const field of [...Object.keys(FIELD_ID_TO_CODE), '1', '__proto__', 'constructor']) {
    if (mappedFields.has(field)) continue;
    assert.equal(legacyCatalogId(field, '未轉換'), '未轉換', field);
    assert.equal(legacyCatalogName(field, '未轉換'), '未轉換', field);
  }
  for (const { fields, names } of groups) {
    for (const field of fields) {
      for (const [label, id] of Object.entries(names)) {
        assert.equal(legacyCatalogId(field, label), id, field);
        assert.equal(legacyCatalogName(field, id), label, field);
      }
    }
  }
  assert.throws(() => legacyCatalogId('Effect.Emblem', '__proto__'), RangeError);
  assert.equal(reads, 1);
});

test('舊版欄位索引依永久代碼共用同組資料，拒絕未知與重複欄位', () => {
  const group = { fields: ['Weapon.MagicStone.Red.2', 'Weapon.MagicStone.Red.1'] };
  const indexed = indexLegacyFields([group], item => item);
  for (const field of group.fields) assert.equal(indexed[FIELD_ID_TO_CODE[field]], group);
  assert.throws(() => indexLegacyFields([group, group], item => item), /欄位代碼重複/);
  assert.throws(() => indexLegacyFields([{ fields: ['__proto__'] }], item => item), /缺少欄位代碼/);
});

function staticScripts(js, entry) {
  const paths = new Set([entry]);
  for (const path of paths) {
    for (const dep of js[path].imports) if (dep.kind !== 'dynamic-import') paths.add(dep.path);
  }
  return paths;
}

// JSDOM does not implement showPopover or ToggleEvent. Exercise the same lifecycle
// that the browser dispatches for both the trigger and an outside click.
function toggleThemeMenu(window, newState) {
  const menu = window.document.getElementById('theme-popover');
  for (const type of ['beforetoggle', 'toggle']) {
    menu.dispatchEvent(Object.assign(new window.Event(type), { newState }));
  }
  assert.equal(window.document.querySelector('.theme-trigger').getAttribute('aria-expanded'), String(newState === 'open'));
}

test('repeat builds are byte-identical; linked CSS, JS and JSON have content versions', async () => {
  const first = await baseline(), second = await productionAssets(options);
  assert.deepEqual(first.files, second.files);
  validateAssets(first.files, first.manifest);
  for (const { path } of first.manifest.css) assert.ok(path.includes(contentHash(first.files.get(path))));
  for (const path of Object.values(first.manifest.data)) if (path.endsWith('.json')) assert.ok(path.includes(contentHash(first.files.get(path))));
  const eagerlyLoaded = staticScripts(first.manifest.js, first.manifest.entry);
  const initial = [...eagerlyLoaded].flatMap(path => first.manifest.js[path].imports);
  const lazy = initial.filter(item => item.kind === 'dynamic-import');
  assert.equal(lazy.length, 2, 'transfer and team reference are separate on-demand features');
  const transfer = lazy.find(item => /\/loadout-transfer-/.test(item.path)).path;
  const teamReference = lazy.find(item => /\/team-defense-reference-/.test(item.path)).path;
  assert.ok(!eagerlyLoaded.has(transfer));
  assert.ok(!eagerlyLoaded.has(teamReference));
  const extraScripts = entry => [...staticScripts(first.manifest.js, entry)].filter(path => !eagerlyLoaded.has(path));
  assert.deepEqual(extraScripts(transfer), [transfer], 'a failed transfer download can be retried by changing just its own URL');
  assert.deepEqual(extraScripts(teamReference), [teamReference], '首頁引用隊伍只需一個額外模組');
  const beneficiary = first.entries['beneficiary-defense'];
  assert.deepEqual(extraScripts(beneficiary), [beneficiary], '首頁切到隊伍頁後，讀取草稿只需一個額外模組');
  assert.ok(first.manifest.js[beneficiary].imports.some(dep => dep.kind === 'dynamic-import' && dep.path === transfer),
    '手動引用傷害時才載入首頁共用的驗證模組');
  // Checking a team snapshot needs its storage key, not the full roster parser.
  const teamParser = 'dist/features/buff-simulator/frontend/saved-state.js';
  const parserOutputs = Object.entries(first.metafile.outputs)
    .filter(([, output]) => output.inputs[teamParser]?.bytesInOutput > 0);
  assert.ok(parserOutputs.length, 'team import still includes the saved roster parser');
  for (const [path] of parserOutputs) assert.ok(!eagerlyLoaded.has(path.replace(/^site-dist\//, '')), path);
  assert.ok(first.files.get(teamReference).length > 0);
  assert.equal(first.manifest.transfer, transfer);
  assert.ok(first.files.get('index.html').toString().includes(`name="loadout-transfer-url" content="./${transfer}"`));
  assert.match(transfer, /loadout-transfer-/);
  assert.ok(first.files.get(transfer).length > 0);
});

test('only adjacent homepage styles share a request, in source order and with a joint cache key', async () => {
  const first = await baseline();
  const [base, polish, shell] = first.manifest.css;
  assert.equal(base.path, polish.path);
  assert.notEqual(base.path, shell.path);
  const html = first.files.get('index.html').toString();
  assert.equal(html.split(base.path).length, 2);
  const sheets = await Promise.all([base, polish].map(({ source }) => readFile(join(options.compiled, 'frontend', source), 'utf8')));
  assert.equal(first.files.get(base.path).toString(), sheets.join('\n'));
  const edited = await bundleStylesheets({ ...options, files: new Map(),
    cssOverrides: { 'polish.css': sheets[1] + '\n.test { color: red }' } });
  assert.notEqual(edited.css[0].path, base.path);
  assert.equal(edited.css[2].path, shell.path);
  const conditional = await bundleStylesheets({ ...options, files: new Map(),
    html: options.html.replace('href="./frontend/polish.css', 'media="print" href="./frontend/polish.css') });
  assert.notEqual(conditional.css[0].path, conditional.css[1].path);
  assert.ok(conditional.html.includes('media="print"'));
});

test('pages share one projection engine while search runs the engine only inside its worker', async () => {
  const { entries, manifest, metafile } = await baseline();
  const scriptsFor = source => Object.entries(metafile.outputs)
    .filter(([, output]) => output.inputs['dist/frontend/' + source + '.js']?.bytesInOutput > 0)
    .map(([path]) => path.replace(/^site-dist\//, ''));
  const engine = scriptsFor('projection');
  assert.equal(engine.length, 1);
  const search = Object.entries(metafile.outputs)
    .filter(([, output]) => output.inputs['dist/features/ice-optimizer/frontend/search.js']?.bytesInOutput > 0)
    .map(([path]) => path.replace(/^site-dist\//, ''));
  assert.equal(search.length, 1);
  const profiles = scriptsFor('profile-store');
  const archive = scriptsFor('loadout-archive-format');
  assert.ok(profiles.length && archive.length);
  const startup = staticScripts(manifest.js, entries.main);
  // Other entry points share number formatting, but only the homepage compares scores.
  assert.deepEqual(scriptsFor('damage-summary-view'), [entries.main]);
  for (const path of [...profiles, ...archive]) assert.ok(startup.has(path), 'saved backups work offline');
  for (const name of ['loadout-archive', 'loadout-profiles']) {
    assert.deepEqual(scriptsFor(name), [manifest.transfer], name + ' loads only on demand');
  }
  for (const [name, entry] of Object.entries(entries)) {
    const scripts = staticScripts(manifest.js, entry);
    assert.equal(scripts.has(engine[0]), name !== 'transformation-score' && name !== 'ice-optimizer', name);
    assert.equal(scripts.has(search[0]), name === 'ice-worker', name);
    if (name === 'ice-worker' || name === 'ice-optimizer' || name === 'ice-loadout' || name === 'beneficiary-defense') {
      for (const path of profiles) assert.ok(!scripts.has(path), name);
    }
    if (name === 'beneficiary-defense') {
      for (const path of [...archive, ...scriptsFor('catalog-index'), ...scriptsFor('loadout-field-transfer')]) {
        assert.ok(!scripts.has(path), '自動破防不需存檔與選項驗證程式 ' + path);
      }
    }
  }
});

test('failed asset writes cannot publish a ready manifest and a subsequent publish removes partial output', async () => {
  const temporary = await mkdtemp(join(root, '.build-verification-'));
  assert.equal(dirname(temporary), resolve(root), 'cleanup stays in the project workspace');
  const fixture = broken => {
    const files = new Map(broken ? [['assets', Buffer.from('force a file/directory collision')]] : []);
    files.set('index.html', Buffer.from('<script src="./assets/main.js"></script>'));
    files.set('assets/main.js', Buffer.from('export const value = 1;'));
    const manifest = { format: 1, entry: 'assets/main.js', js: { 'assets/main.js': { imports: [] } }, css: [], data: {},
      files: Object.fromEntries([...files].map(([name, bytes]) => [name, { bytes: bytes.length, hash: contentHash(bytes) }])) };
    files.set('asset-manifest.json', Buffer.from(JSON.stringify(manifest)));
    return { files, manifest };
  };
  try {
    await assert.rejects(writeProduction(temporary, fixture(true).files));
    await assert.rejects(readFile(join(temporary, 'site-dist/asset-manifest.json')), { code: 'ENOENT' });
    const good = fixture(false);
    await writeProduction(temporary, good.files);
    assert.deepEqual(JSON.parse(await readFile(join(temporary, 'site-dist/asset-manifest.json'))), good.manifest);
    assert.equal((await readFile(join(temporary, 'site-dist/assets/main.js'))).toString(), 'export const value = 1;');
  } finally {
    await cleanOutput(temporary, 'site-dist');
    await rmdir(temporary);
  }
});

test('editing a theme effect changes its URL independently and deleting a theme omits all its assets', async () => {
  const base = await integratedFixture(true);
  shareSimulatorCss(base);
  const variant = async catalog => {
    const result = { files: new Map(base.files), manifest: structuredClone(base.manifest) };
    await integrateThemes(root, result, catalog);
    validateAssets(result.files, result.manifest);
    return result;
  };
  const first = await variant(base.catalog);
  const renamed = await variant(base.catalog.map(theme => ({ ...theme, name: '森林 </script> & 草地' })));
  const controller = [...first.files.keys()].find(name => /^assets\/themes-.*\.js$/.test(name));
  assert.ok(renamed.files.has(controller), 'editing theme metadata keeps the shared selector cacheable');
  const page = renamed.files.get('index.html').toString();
  const preview = new JSDOM(page, { url: 'https://example.test/', runScripts: 'outside-only' });
  try {
    const { window } = preview;
    window.eval(page.match(/<!-- theme-bootstrap:start --><script>([\s\S]*?)<\/script>/)[1]);
    window.eval(renamed.files.get(controller).toString());
    toggleThemeMenu(window, 'open');
    assert.equal(window.document.querySelector('.theme-card-name').textContent, '森林 </script> & 草地');
  } finally { preview.window.close(); }
  const changed = await variant(base.catalog.map(t => t.effects ? { ...t, effects: t.effects + 'body {color: red}' } : t));
  assert.equal(first.manifest.entry, changed.manifest.entry);
  assert.deepEqual(first.manifest.css, changed.manifest.css);
  const removed = [...first.files.keys()].filter(name => !changed.files.has(name));
  assert.equal(removed.length, 1);
  assert.match(removed[0], /seasonal-effects-/);
  const empty = await variant([]);
  assert.deepEqual(empty.manifest.css.map(item => item.source), ['styles.css','polish.css','site-shell.css','equipment-workspace.css']);
  assert.ok(![...empty.files.keys()].some(name => /theme-|themes-|seasonal/.test(name)));
  assert.doesNotMatch(empty.files.get('index.html').toString(), /theme-control|theme-bootstrap/);
  for (const excluded of base.catalog) {
    const kept = base.catalog.filter(t => t !== excluded);
    const variantSite = await variant(kept);
    assert.ok(![...variantSite.files.keys()].some(name => name.includes('theme-card-' + excluded.id + '-') || name.includes(excluded.id + '-effects-')));
    const html = variantSite.files.get('index.html').toString();
    const dom = new JSDOM(html, { url: 'https://example.test/?preview-theme=' + excluded.id, runScripts: 'outside-only' });
    try {
      const {window} = dom;
      window.localStorage.setItem('damage-calculator-preview-theme', excluded.id);
      window.eval(html.match(/<!-- theme-bootstrap:start --><script>([\s\S]*?)<\/script>/)[1]);
      assert.equal(window.document.documentElement.dataset.siteTheme, kept[0].id);
      window.eval(variantSite.files.get([...variantSite.files.keys()].find(name => /assets\/themes-.*\.js$/.test(name))).toString());
      toggleThemeMenu(window, 'open');
      assert.deepEqual([...window.document.querySelectorAll('.theme-card')].map(card => card.dataset.theme), kept.map(t => t.id));
    } finally { dom.window.close(); }
  }
});

test('changing a lazy dependency versions the chunk and referencing entry without changing CSS', async () => {
  const first = await baseline();
  const source = 'frontend/loadout-transfer.js';
  const second = await productionAssets({ ...options, scriptOverrides: {
    [source]: await readFile(join(options.compiled, source), 'utf8') + '\nconsole.info("new-transfer-version");',
  } });
  const lazy = value => value.manifest.js[value.manifest.entry].imports.find(item => item.kind === 'dynamic-import' && /\/loadout-transfer-/.test(item.path)).path;
  assert.notEqual(lazy(first), lazy(second)); assert.notEqual(first.manifest.entry, second.manifest.entry);
  assert.deepEqual(first.manifest.css, second.manifest.css);
  validateAssets(second.files, second.manifest);
  const missing = new Map(second.files); missing.delete(lazy(second));
  assert.throws(() => validateAssets(missing, second.manifest), /Invalid asset|Unresolved/);
  const stale = new Map(second.files); stale.set(lazy(second), first.files.get(lazy(first)));
  assert.throws(() => validateAssets(stale, second.manifest), /Invalid asset/);
});

test('balance updates version the page and data URL while keeping script and stylesheet caches valid', async () => {
  const first = await baseline();
  const buffRoot = join(root, 'features/buff-simulator');
  const buffOptions = { root: buffRoot, compiled: join(buffRoot, 'dist'), buff: true,
    html: await readSitePage('features/buff-simulator/index.html'),
    cssOverrides: { 'site-shell.css': await readFile(join(root, 'frontend/site-shell.css'), 'utf8') } };
  const team = await productionAssets(buffOptions);
  for (const [settings, original, path, asset] of [
    [options, first, 'data/game-data.json', 'game-data'],
    [buffOptions, team, 'data/classes.json', 'team-data'],
    [buffOptions, team, 'data/skill-reference.json', 'skill-reference'],
  ]) {
    const source = await readFile(join(settings.compiled, path));
    const bytes = Buffer.concat([source, Buffer.from(' ')]);
    // The team packer discards whitespace. Use a distinct payload for its input.
    const override = asset === 'team-data' ? Buffer.from(JSON.stringify([...JSON.parse(source)].reverse())) : bytes;
    const updated = await productionAssets({ ...settings, dataOverrides: { [path]: override } });
    const key = 'data/' + asset + '.json';
    const from = original.manifest.data[key], to = updated.manifest.data[key];
    assert.notEqual(from, to);
    assert.notEqual(original.manifest.files['index.html'].hash, updated.manifest.files['index.html'].hash);
    assert.equal(original.manifest.entry, updated.manifest.entry);
    assert.deepEqual(original.manifest.js, updated.manifest.js);
    assert.deepEqual(original.manifest.css, updated.manifest.css);
    const html = updated.files.get('index.html').toString();
    assert.ok(html.includes(`name="${asset}-url" content="./${to}"`));
    assert.ok(!html.includes(from));
    const payload = JSON.parse(updated.files.get(to));
    if (asset === 'team-data') assert.deepEqual(payload.classes, JSON.parse(override));
    else assert.deepEqual(payload, JSON.parse(original.files.get(from)));
    validateAssets(updated.files, updated.manifest);
    const stale = new Map(updated.files);
    const wrong = Buffer.from(html.replace(`content="./${to}"`, `content="./${from}"`));
    stale.set('index.html', wrong);
    const manifest = structuredClone(updated.manifest);
    manifest.files['index.html'] = { bytes: wrong.length, hash: contentHash(wrong) };
    assert.throws(() => validateAssets(stale, manifest), /Invalid JSON link/);
  }
});

test('tree shaking removes unused emitted declarations under otherwise identical bundle settings', async () => {
  const first = await baseline(), unshaken = await productionAssets({ ...options, treeShaking: false });
  const total = value => Object.keys(value.manifest.js).reduce((sum, name) => sum + value.files.get(name).length, 0);
  assert.ok(total(first) < total(unshaken), 'actual project emits fewer JS bytes with tree shaking');
});

test('production minification preserves complete raw calculation outputs for fixed configurations', async () => {
  const entry = new URL('../dist/frontend/projection.js', import.meta.url);
  const original = await import(entry.href);
  const result = await build({ entryPoints: [fileURLToPath(entry)], bundle: true, minify: true,
    treeShaking: true, format: 'esm', target: 'es2022', charset: 'utf8', write: false });
  const optimized = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
  const data = JSON.parse(await readFile(join(root, 'dist/data/game-data.json'), 'utf8'));
  const state = JSON.parse(await readFile(join(root, 'data/examples/public-example-2026-09-28.json'), 'utf8'));
  const changed = structuredClone(state);
  Object.assign(changed.values, { 'Stage.Adapt': '80', 'Stage.CritRatePenalty': '10', 'Stage.BossDEF': '83.94' });
  for (const input of [state, changed]) assert.deepEqual(optimized.projectDamage(data, input), original.projectDamage(data, input));
});

test('page styles keep their position; shared, conditional and URL-dependent CSS stay external', () => {
  const sheets = {
    shell: 'body{color:red}', small: '.panel{color:green}', external: 'b{background:url(./b.png)}',
    print: 'body{color:black}', large: ' '.repeat(8193), unsafe: '/* </style> */',
  };
  const files = new Map(Object.entries(sheets).map(([id, css]) => [id + '.css', Buffer.from(css)]));
  const manifest = { files: Object.fromEntries(files), css: [...files.keys()].map(path => ({ path })) };
  const sheet = id => `<link rel="stylesheet" href="./${id}.css"${id === 'print' ? ' media="print"' : ''} />`;
  files.set('index.html', Buffer.from('<head>' + Object.keys(sheets).map(sheet).join('') + '</head>'));
  for (const page of ['ice-optimizer', 'transformation-score', 'buff-simulator']) {
    files.set(page + '/index.html', Buffer.from('<head><link rel="stylesheet" href="../shell.css" /></head>'));
  }
  preparePageResources({ files, manifest });
  const html = files.get('index.html').toString();
  assert.ok(html.includes(sheet('shell') + '<style data-page-style>' + sheets.small + '</style>' + sheet('external')));
  for (const id of Object.keys(sheets)) {
    const path = id + '.css';
    assert.equal(files.has(path), id !== 'small');
    assert.equal(Object.hasOwn(manifest.files, path), id !== 'small');
    assert.equal(manifest.css.some(item => item.path === path), id !== 'small');
    assert.equal(html.includes(sheet(id)), id !== 'small');
  }
  assert.ok(!files.get('buff-simulator/index.html').toString().includes('small.css'));
});

test('啟動資料只讀一次，保留回應標頭、草稿條件與失敗後重試', async t => {
  const { loadGameData } = await import('../frontend/data.ts');
  const { loadCoreCatalog } = await import('../features/buff-simulator/frontend/data-loader.ts');
  const js = { 'main.js': { imports: [] }, 'engine.js': { imports: [] } };
  const base = 'https://example.test/app/';
  const previous = globalThis.document;
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ready: true }, { headers: { 'cache-control': 'max-age=600' } }));
  function page(name, prefix, loadout) {
    const path = 'data/' + name + '.1234567890abcdef.json';
    const html = preloadStartup(`<head><meta name="${name}-url" content="${prefix}${path}">
      <link rel="stylesheet" href="./main.css"><script type="module" src="./main.js"></script></head>`,
      js, 'main.js', [path], prefix, loadout);
    const { window } = new JSDOM(html, { url: base, runScripts: 'outside-only' });
    t.after(() => window.close());
    globalThis.document = window.document;
    window.fetch = request;
    return () => window.eval(window.document.getElementById('start-catalog').textContent);
  }
  const start = page('game-data', '../', { stateKey: 'draft', entry: 'engine.js' });
  const checkDraft = () => document.defaultView.eval(document.querySelector('#loadout-preloads + script').textContent);
  checkDraft();
  start();
  assert.equal(request.mock.callCount(), 0);
  document.defaultView.localStorage.setItem('draft', '{}');
  checkDraft();
  start();
  assert.equal(request.mock.callCount(), 1);
  const link = document.getElementById('startup-data');
  const prepared = link.catalog;
  const data = await loadGameData(headers => assert.equal(headers.get('cache-control'), 'max-age=600'));
  assert.deepEqual(data, { ready: true });
  assert.equal(data, (await prepared).data);
  assert.equal(link.catalog, null);
  assert.equal(request.mock.callCount(), 1);

  const lateStart = page('game-data', './');
  const first = loadGameData();
  lateStart();
  await first;
  assert.equal(request.mock.callCount(), 2);

  request.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  page('team-data', './')();
  await assert.rejects(loadCoreCatalog(new URL(base)), /HTTP 503/);
  assert.equal(request.mock.callCount(), 3);
  request.mock.mockImplementationOnce(async () => new Response(null, { status: 502 }));
  await assert.rejects(loadCoreCatalog(new URL(base)), /HTTP 502/);
  assert.equal(request.mock.callCount(), 4);

  page('game-data', './')();
  const unused = document.getElementById('startup-data');
  assert.ok(unused.catalog);
  document.defaultView.dispatchEvent(new document.defaultView.Event('load'));
  assert.equal(unused.catalog, null);
});

function prefetchPage(optional = false) {
  const files = new Map();
  const routes = ['ice-optimizer/', 'transformation-score/', 'buff-simulator/'];
  const links = routes.map(route => `<a href="./${route}">${route}</a>`).join('');
  const home = `<head>
    <link rel="preload" as="fetch" href="./optional.json" fetchpriority="low">
    <script type="module" src="./main.js"></script></head><nav class="site-tabs">${links}</nav>`;
  files.set('main.js', Buffer.from(''));
  files.set('index.html', Buffer.from(preloadStartup(home, { 'main.js': { imports: [] } }, 'main.js',
    ['catalog.json', 'sample.json', 'cached.json'])));
  for (const file of ['catalog', 'sample', 'cached', 'optional']) files.set(file + '.json', Buffer.from('{}'));
  for (const route of routes) {
    const extra = optional && route === 'transformation-score/'
      ? `<template data-storage-key="dab-loadout-v1" data-pending-key="${draftJournalKey}"><link rel="modulepreload" href="./draft.js"></template>`
      : '';
    if (extra) files.set(route + 'draft.js', Buffer.from(''));
    files.set(route + 'index.html', Buffer.from(`<head><link rel="modulepreload" href="./tool.js">${extra}</head>`));
    files.set(route + 'tool.js', Buffer.from(''));
  }
  preparePageResources({ files, manifest: { css: [] } });
  return { routes, html: files.get('index.html').toString(), files };
}

test('隊伍頁引用首頁配裝後，切頁預取不重複排程共用模組與資料，只記住成功的請求', () => {
  const { files } = prefetchPage();
  const base = 'https://example.test/damage-calculator/';
  for (const earlyIdle of [false, true]) {
    const { window } = new JSDOM(files.get('buff-simulator/index.html').toString(), {
      url: base + 'buff-simulator/', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    try {
      const doc = window.document;
      const idle = [];
      window.requestIdleCallback = callback => idle.push(callback);
      const bridge = doc.createElement('template');
      bridge.id = 'beneficiary-preloads';
      bridge.innerHTML = '<link rel="modulepreload" href="../main.js"><link rel="preload" as="fetch" crossorigin href="../catalog.json">';
      const validation = doc.createElement('template');
      validation.id = 'beneficiary-validation-preloads';
      validation.innerHTML = '<link rel="modulepreload" href="../validation.js">';
      doc.head.append(bridge, validation);
      window.performance.getEntriesByName = () => [];
      bridge.content.querySelector('link[as=fetch]').relList.supports = rel => rel === 'preload';
      window.eval(doc.getElementById('tab-prefetch').textContent);
      if (earlyIdle) idle.shift()();
      doc.head.append(bridge.content);
      window.dispatchEvent(new window.Event('load'));
      idle.shift()();
      const hints = [...doc.querySelectorAll('link[rel=prefetch]')].map(link => link.href);
      assert.ok(hints.includes(base + 'sample.json'));
      assert.ok(!hints.includes(base + 'main.js'));
      assert.ok(!hints.includes(base + 'catalog.json'));
      if (earlyIdle) doc.head.append(validation.content);
      window.performance.getEntriesByType = () => [
        { name: base + 'main.js', responseStatus: 200 },
        { name: base + 'catalog.json', responseStatus: 503 },
        { name: base + 'validation.js', responseStatus: 200 },
      ];
      window.dispatchEvent(new window.Event('pagehide'));
      const { paths } = JSON.parse(window.sessionStorage.getItem('damage-calculator.tab-prefetch.v1'));
      assert.ok(paths.includes('/damage-calculator/main.js'));
      assert.equal(paths.includes('/damage-calculator/validation.js'), earlyIdle, '只登記已啟用的驗證預載');
      assert.ok(!paths.includes('/damage-calculator/catalog.json'));
    } finally { window.close(); }
  }
});

test('隊伍頁預取結束後才引用配裝，離頁時也能記住成功載入的共用檔案', () => {
  const { files } = prefetchPage();
  const base = 'https://example.test/damage-calculator/';
  const { window } = new JSDOM(files.get('buff-simulator/index.html').toString(), {
    url: base + 'buff-simulator/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  try {
    const doc = window.document;
    Object.defineProperty(doc, 'readyState', { value: 'complete' });
    const template = doc.createElement('template');
    template.id = 'beneficiary-preloads';
    template.innerHTML = '<link rel="modulepreload" href="../main.js"><link rel="preload" as="fetch" href="../catalog.json">';
    doc.head.append(template);
    const entries = [{ name: base + 'buff-simulator/tool.js', responseStatus: 200 }];
    window.performance.getEntriesByType = () => entries;
    window.requestIdleCallback = fn => fn();
    window.eval(doc.getElementById('tab-prefetch').textContent);
    for (const link of doc.querySelectorAll('link[rel=prefetch]')) link.dispatchEvent(new window.Event('error'));
    doc.head.append(template.content);
    entries.push({ name: base + 'main.js', responseStatus: 200 }, { name: base + 'catalog.json', responseStatus: 503 });
    window.dispatchEvent(new window.Event('pagehide'));
    const { paths } = JSON.parse(window.sessionStorage.getItem('damage-calculator.tab-prefetch.v1'));
    assert.ok(paths.includes('/damage-calculator/main.js'));
    assert.ok(!paths.includes('/damage-calculator/catalog.json'));
  } finally { window.close(); }
});

test('切頁時即使沒有其他檔案需要預取，也記住本頁後來成功的請求', () => {
  const { routes, html, files } = prefetchPage();
  const base = 'https://example.test/damage-calculator/';
  const key = 'damage-calculator.tab-prefetch.v1';
  const time = Date.now() - 30000;
  const paths = routes.flatMap(route => [route, route + 'tool.js']).map(path => new URL(path, base).pathname);
  const open = (page, route, saved, state = 'complete') => {
    const { window } = new JSDOM(page, { url: base + route, runScripts: 'outside-only', pretendToBeVisual: true });
    Object.defineProperty(window.document, 'readyState', { value: state });
    window.sessionStorage.setItem(key, JSON.stringify(saved));
    window.requestIdleCallback = callback => callback();
    return window;
  };
  const home = open(html, '', { time, paths }, 'interactive');
  let saved;
  try {
    home.performance.getEntriesByType = () => [
      { name: base + 'main.js', responseStatus: 200 },
      { name: base + 'cached.json', responseStatus: 503 },
      { name: base + 'unrelated.json', responseStatus: 200 },
    ];
    home.eval(home.document.getElementById('tab-prefetch').textContent);
    assert.equal(home.document.querySelector('link[rel=prefetch]'), null);
    home.dispatchEvent(new home.Event('pagehide'));
    const early = JSON.parse(home.sessionStorage.getItem(key));
    assert.ok(early.paths.includes('/damage-calculator/main.js'));
    assert.ok(!early.paths.includes('/damage-calculator/catalog.json'));
    home.performance.getEntriesByType = () => [{ name: base + 'catalog.json', responseStatus: 200 }];
    home.document.querySelector('script[src]').dispatchEvent(new home.Event('load'));
    saved = JSON.parse(home.sessionStorage.getItem(key));
    assert.equal(saved.time, time);
    assert.ok(!saved.paths.includes('/damage-calculator/unrelated.json'));
  } finally { home.close(); }
  const next = open(files.get(routes[0] + 'index.html').toString(), routes[0], saved);
  try {
    next.eval(next.document.getElementById('tab-prefetch').textContent);
    const hints = [...next.document.querySelectorAll('link[rel=prefetch]')].map(link => link.href);
    assert.deepEqual(hints.sort(), ['cached.json', 'optional.json', 'sample.json'].map(file => base + file));
  } finally { next.close(); }
});

test('預取先結束時，切頁前才完成的檔案仍能沿用，失敗的檔案會重試', () => {
  const { html, files } = prefetchPage();
  const base = 'https://example.test/damage-calculator/';
  const key = 'damage-calculator.tab-prefetch.v1';
  const open = (page, route = '') => {
    const { window } = new JSDOM(page, { url: base + route, runScripts: 'outside-only', pretendToBeVisual: true });
    Object.defineProperty(window.document, 'readyState', { value: 'complete' });
    window.requestIdleCallback = callback => callback();
    return window;
  };
  const home = open(html);
  const next = open(files.get('transformation-score/index.html').toString(), 'transformation-score/');
  try {
    const entries = [];
    home.performance.getEntriesByType = () => entries;
    home.eval(home.document.getElementById('tab-prefetch').textContent);
    for (const link of home.document.querySelectorAll('link[rel=prefetch]')) link.dispatchEvent(new home.Event('load'));
    for (const file of ['main.js', 'catalog.json', 'sample.json', 'optional.json']) {
      entries.push({ name: base + file, responseStatus: 200 });
    }
    entries.push({ name: base + 'cached.json', responseStatus: 503 });
    home.dispatchEvent(new home.Event('pagehide'));
    next.sessionStorage.setItem(key, home.sessionStorage.getItem(key));
    next.eval(next.document.getElementById('tab-prefetch').textContent);
    assert.deepEqual([...next.document.querySelectorAll('link[rel=prefetch]')].map(link => link.href), [base + 'cached.json']);
  } finally { home.close(); next.close(); }
});

test('啟動時已確認的資料不再查詢，只剩一個檔案時按網址核對成功回應', () => {
  const { html } = prefetchPage();
  const base = 'https://example.test/damage-calculator/';
  const key = 'damage-calculator.tab-prefetch.v1';
  const { window } = new JSDOM(html, { url: base, runScripts: 'outside-only', pretendToBeVisual: true });
  try {
    const doc = window.document;
    Object.defineProperty(doc, 'readyState', { value: 'complete' });
    for (const link of doc.querySelectorAll('link[as=fetch]')) link.relList.supports = rel => rel === 'preload';
    window.sessionStorage.setItem(key, JSON.stringify({
      time: Date.now(), paths: ['main.js', 'optional.json'].map(file => new URL(file, base).pathname),
    }));
    const checks = [];
    let scans = 0, loaded = false;
    window.performance.getEntriesByType = () => { scans++; return []; };
    window.performance.getEntriesByName = (name, type) => {
      assert.equal(type, 'resource');
      checks.push(name);
      if (!name.endsWith('/sample.json')) return [{ name, responseStatus: 200 }];
      return loaded ? [{ name, responseStatus: 503 }, { name, responseStatus: 200 }] : [{ name, responseStatus: 503 }];
    };
    window.requestIdleCallback = fn => fn();
    window.eval(doc.getElementById('tab-prefetch').textContent);
    for (const link of doc.querySelectorAll('link[rel=prefetch]')) link.dispatchEvent(new window.Event('load'));
    const saved = () => JSON.parse(window.sessionStorage.getItem(key)).paths;
    assert.ok(saved().includes('/damage-calculator/catalog.json'));
    assert.ok(!saved().includes('/damage-calculator/sample.json'));
    loaded = true;
    window.dispatchEvent(new window.Event('pagehide'));
    assert.ok(saved().includes('/damage-calculator/sample.json'));
    assert.equal(checks.filter(name => name === base + 'catalog.json').length, 1);
    assert.equal(scans, 0);
  } finally { window.close(); }
});

test('已確認本頁所有預載檔案後，切頁和後續預取不再讀取整頁下載紀錄', () => {
  const { routes, html } = prefetchPage();
  const base = 'https://example.test/damage-calculator/';
  const key = 'damage-calculator.tab-prefetch.v1';
  const paths = ['main.js', 'catalog.json', 'cached.json', 'sample.json', 'optional.json'];
  for (const cached of [false, true]) {
    const { window } = new JSDOM(html, { url: base, runScripts: 'outside-only', pretendToBeVisual: true });
    try {
      const doc = window.document;
      let scans = 0;
      window.performance.getEntriesByType = () => {
        scans++;
        return paths.map(file => ({ name: base + file, responseStatus: 200 }));
      };
      if (cached) window.sessionStorage.setItem(key, JSON.stringify({
        time: Date.now(), paths: paths.map(file => new URL(file, base).pathname),
      }));
      window.requestIdleCallback = fn => fn();
      window.eval(doc.getElementById('tab-prefetch').textContent);
      const finish = () => {
        const links = doc.querySelectorAll('link[rel=prefetch]');
        assert.equal(links.length, routes.length);
        for (const link of links) link.dispatchEvent(new window.Event('load'));
      };
      finish();
      doc.querySelector('script[src]').dispatchEvent(new window.Event('load'));
      finish();
      const saved = JSON.parse(window.sessionStorage.getItem(key));
      for (const file of paths) assert.ok(saved.paths.includes(new URL(file, base).pathname));
      assert.equal(scans, cached ? 0 : 1);
    } finally { window.close(); }
  }
});

test('導覽列就緒後，工具區移動及焦點切換不再觸發分頁查詢', () => {
  const { html } = prefetchPage();
  for (const delayed of [false, true]) {
    const { window } = new JSDOM(html, {
      url: 'https://example.test/damage-calculator/', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    try {
      const doc = window.document;
      const nav = doc.querySelector('.site-tabs');
      const control = doc.createElement('input');
      doc.body.append(control);
      let checks = 0;
      control.closest = () => { checks++; return null; };
      window.requestIdleCallback = () => {};
      if (delayed) nav.remove();
      window.eval(doc.getElementById('tab-prefetch').textContent);
      if (delayed) {
        doc.body.append(nav);
        doc.dispatchEvent(new window.Event('readystatechange'));
      }
      const signal = (node, type) => node.dispatchEvent(new window.Event(type, { bubbles: true }));
      signal(control, 'pointerover');
      signal(control, 'focusin');
      assert.equal(checks, 0);
      const links = nav.querySelectorAll('a');
      signal(links[0], 'pointerover');
      signal(links[1], 'focusin');
      const hints = [...doc.querySelectorAll('link[rel=prefetch]')].map(link => link.href);
      assert.deepEqual(hints, [links[0].href, links[0].href + 'tool.js', links[1].href, links[1].href + 'tool.js']);
    } finally { window.close(); }
  }
});

test('從上一頁快取返回時沿用其他頁成功的預取，晚到的回應不覆蓋新紀錄', () => {
  const { html } = prefetchPage(true);
  const base = 'https://example.test/damage-calculator/';
  const key = 'damage-calculator.tab-prefetch.v1';
  const { window } = new JSDOM(html, { url: base, runScripts: 'outside-only', pretendToBeVisual: true });
  try {
    const doc = window.document;
    Object.defineProperty(doc, 'readyState', { value: 'complete' });
    window.requestIdleCallback = fn => fn();
    window.eval(doc.getElementById('tab-prefetch').textContent);
    const pending = [...doc.querySelectorAll('link[rel=prefetch]')];
    const transition = type => window.dispatchEvent(new window.PageTransitionEvent(type, { persisted: true }));
    transition('pagehide');
    const saved = JSON.parse(window.sessionStorage.getItem(key));
    const draft = '/damage-calculator/transformation-score/draft.js';
    saved.paths.push(draft, '/damage-calculator/buff-simulator/');
    window.sessionStorage.setItem(key, JSON.stringify(saved));
    window.localStorage.setItem('dab-loadout-v1', '{}');
    transition('pageshow');
    for (const link of pending) link.dispatchEvent(new window.Event(link.href.endsWith('buff-simulator/') ? 'error' : 'load'));
    doc.querySelector('a[href="./transformation-score/"]').focus();
    assert.equal(doc.querySelector('link[rel=prefetch][href$="draft.js"]'), null);
    assert.ok(doc.querySelector('a[href="./buff-simulator/"]').hasAttribute('data-tab-prefetch'));
    const latest = JSON.parse(window.sessionStorage.getItem(key));
    assert.ok(latest.paths.includes(draft));
    assert.ok(latest.paths.includes('/damage-calculator/transformation-score/tool.js'));
    assert.equal(latest.time, saved.time);
  } finally { window.close(); }
});

test('主程式尚未載入時，再次指向或聚焦評分頁會補齊已存妥的配裝模組', () => {
  const { html } = prefetchPage(true);
  for (const type of ['pointerover', 'focusin']) {
    const { window } = new JSDOM(html, {
      url: 'https://example.test/damage-calculator/', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    try {
      const doc = window.document;
      const target = doc.querySelector('a[href="./transformation-score/"]');
      const visit = () => target.dispatchEvent(new window.Event(type, { bubbles: true }));
      const links = () => [...doc.querySelectorAll('link[rel=prefetch]')].map(link => link.href);
      const idle = [];
      window.requestIdleCallback = fn => idle.push(fn);
      window.eval(doc.getElementById('tab-prefetch').textContent);
      visit();
      const first = [target.href, target.href + 'tool.js'];
      assert.deepEqual(links(), first);
      window.localStorage.setItem('dab-loadout-v1', '{}');
      window.localStorage.setItem(draftJournalKey, '{}');
      const getItem = window.Storage.prototype.getItem;
      const reads = [];
      window.Storage.prototype.getItem = function(key) {
        reads.push(key);
        return getItem.call(this, key);
      };
      visit();
      assert.deepEqual(reads, [draftJournalKey], '切換期間不讀取過渡中的配裝');
      window.Storage.prototype.getItem = getItem;
      assert.deepEqual(links(), first);
      window.localStorage.removeItem(draftJournalKey);
      visit();
      visit();
      assert.deepEqual(links(), [...first, target.href + 'draft.js']);
      doc.querySelector('script[src]').dispatchEvent(new window.Event('load'));
      idle.shift()();
      assert.equal(links().filter(url => url.endsWith('/draft.js')).length, 1);
    } finally { window.close(); }
  }
});

test('省流量或慢速連線恢復後，只補抓使用者指定分頁的檔案', () => {
  const { html } = prefetchPage();
  for (const type of ['pointerenter', 'focus']) {
    const { window } = new JSDOM(html, {
      url: 'https://example.test/damage-calculator/', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    try {
      const doc = window.document;
      const target = doc.querySelector('a[href="./buff-simulator/"]');
      const visit = () => target.dispatchEvent(new window.Event(type));
      const links = () => [...doc.querySelectorAll('link[rel=prefetch]')].map(link => link.href);
      const connection = { saveData: true, effectiveType: '4g' };
      Object.defineProperty(window.navigator, 'connection', { value: connection });
      Object.defineProperty(doc, 'readyState', { value: 'complete' });
      window.requestIdleCallback = fn => fn();
      window.eval(doc.getElementById('tab-prefetch').textContent);
      visit();
      assert.deepEqual(links(), []);
      connection.saveData = false;
      connection.effectiveType = '3g';
      visit();
      assert.deepEqual(links(), []);
      connection.effectiveType = '4g';
      visit();
      visit();
      assert.deepEqual(links(), [target.href, target.href + 'tool.js']);
    } finally { window.close(); }
  }
});

test('切頁後滑鼠停留只預取未備妥的網址，導覽列較晚出現也能辨識', () => {
  const { html } = prefetchPage();
  for (const timing of ['complete', 'loading', 'expired', 'pending']) {
    const { window } = new JSDOM(html, {
      url: 'https://example.test/damage-calculator/', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    try {
      const doc = window.document;
      const nav = doc.querySelector('.site-tabs');
      const { prefetch: [rule] } = JSON.parse(doc.querySelector('script[type="speculationrules"]').textContent);
      const eligible = () => [...doc.querySelectorAll(rule.where.selector_matches)].map(link => link.pathname);
      const before = eligible();
      if (timing === 'pending') window.DOMTokenList.prototype.supports = rel => rel === 'prefetch';
      window.sessionStorage.setItem('damage-calculator.tab-prefetch.v1', JSON.stringify({
        time: Date.now() - (timing === 'expired' ? 120001 : 0), paths: ['/damage-calculator/buff-simulator/'],
      }));
      let state = timing === 'loading' ? 'loading' : 'complete';
      if (state === 'loading') nav.remove();
      Object.defineProperty(doc, 'readyState', { get: () => state });
      window.requestIdleCallback = callback => callback();
      window.eval(doc.getElementById('tab-prefetch').textContent);
      if (timing === 'expired') {
        assert.deepEqual(eligible(), before);
        continue;
      }
      assert.equal(doc.querySelector('link[rel=prefetch][href="./buff-simulator/"]'), null);
      if (timing === 'pending') {
        const score = doc.querySelector('link[rel=prefetch][href="./transformation-score/"]');
        assert.deepEqual(eligible(), [], '下載中不重複要求 HTML');
        score.dispatchEvent(new window.Event('error'));
        assert.deepEqual(eligible(), ['/damage-calculator/transformation-score/'], '只恢復失敗網址的滑鼠停留預取');
      } else if (state === 'loading') {
        doc.querySelector('link[rel=prefetch][href="./transformation-score/"]').dispatchEvent(new window.Event('load'));
        doc.body.append(nav);
        state = 'interactive';
        doc.dispatchEvent(new window.Event('readystatechange'));
        assert.deepEqual(eligible(), before.filter(path => !/\/(buff-simulator|transformation-score)\/$/.test(path)));
      } else {
        assert.deepEqual(eligible(), before.filter(path => !path.endsWith('/buff-simulator/')));
        assert.ok(doc.querySelector('link[rel=prefetch][href="./buff-simulator/tool.js"]'));
      }
    } finally { window.close(); }
  }
});

test('預取延後讀取頁首，閒置前已完成或失敗的資料不再等待', () => {
  const { routes, html } = prefetchPage();
  for (const saveData of [false, true]) {
    const { window } = new JSDOM(html, {
      url: 'https://example.test/damage-calculator/', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    try {
      const doc = window.document;
      const idle = [], checks = [];
      window.requestIdleCallback = fn => idle.push(fn);
      Object.defineProperty(window.navigator, 'connection', { value: { saveData } });
      const [catalog, sample] = doc.querySelectorAll('link[as=fetch]:not([fetchpriority=low])');
      for (const link of doc.querySelectorAll('link[as=fetch]')) link.relList.supports = rel => rel === 'preload';
      window.performance.getEntriesByName = url => { checks.push(url); return [{}]; };
      window.eval(doc.getElementById('tab-prefetch').textContent);
      catalog.dispatchEvent(new window.Event('load'));
      sample.dispatchEvent(new window.Event('error'));
      doc.querySelector('script[src]').dispatchEvent(new window.Event('load'));
      assert.deepEqual(checks, []);
      idle.shift()();
      assert.deepEqual(checks, saveData ? [] : ['https://example.test/damage-calculator/cached.json']);
      assert.equal(doc.querySelectorAll('link[rel=prefetch][href$=".js"]').length, saveData ? 0 : routes.length);
    } finally { window.close(); }
  }
});

test('背景預取等待必要資料，已完成、選用和載入失敗的資料不阻塞切頁', () => {
  const { routes, html } = prefetchPage();
  const { window } = new JSDOM(html, {
    url: 'https://example.test/damage-calculator/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  try {
    const doc = window.document;
    const [catalog, sample] = doc.querySelectorAll('link[as=fetch]:not([fetchpriority=low])');
    for (const link of doc.querySelectorAll('link[as=fetch]')) link.relList.supports = rel => rel === 'preload';
    window.performance.getEntriesByName = url => url.endsWith('/cached.json') ? [{}] : [];
    const idle = [];
    window.requestIdleCallback = fn => idle.push(fn);
    const scripts = () => [...doc.querySelectorAll('link[rel=prefetch][href$=".js"]')].map(link => link.href);
    window.eval(doc.getElementById('tab-prefetch').textContent);
    doc.querySelector('script[src]').dispatchEvent(new window.Event('load'));
    window.dispatchEvent(new window.Event('load'));
    idle.shift()();
    assert.equal(doc.querySelectorAll('link[rel=prefetch]').length, routes.length);
    const team = doc.querySelector('a[href="./buff-simulator/"]');
    const { prefetch: [rule] } = JSON.parse(doc.querySelector('script[type="speculationrules"]').textContent);
    assert.ok(team.matches(rule.where.selector_matches));
    doc.querySelector('link[rel=prefetch][href="./buff-simulator/"]').dispatchEvent(new window.Event('load'));
    doc.querySelector('link[rel=prefetch][href="./transformation-score/"]').dispatchEvent(new window.Event('error'));
    assert.ok(!team.matches(rule.where.selector_matches), '成功後不再重複預取 HTML');
    assert.ok(doc.querySelector('a[href="./transformation-score/"]').matches(rule.where.selector_matches), '失敗後仍可重試');
    team.focus();
    assert.deepEqual(scripts(), [team.href + 'tool.js']);
    catalog.dispatchEvent(new window.Event('load'));
    assert.equal(idle.length, 0);
    sample.dispatchEvent(new window.Event('error'));
    assert.equal(idle.length, 1);
    idle.shift()();
    assert.equal(new Set(scripts()).size, routes.length);
    assert.equal(scripts().length, routes.length);
  } finally { window.close(); }
});

test('tab prefetch warms documents on early idle, prioritizes the intended tab and fills missing resources once', async () => {
  const base = 'https://example.test/damage-calculator/';
  const pages = new Map();
  for (const route of ['', 'ice-optimizer/', 'transformation-score/', 'buff-simulator/']) {
    const html = await readFile(join(root, 'site-dist', route, 'index.html'), 'utf8');
    const dom = new JSDOM(html, { url: base + route });
    const doc = dom.window.document;
    const scripts = [...doc.scripts];
    const firstStyle = doc.querySelector('link[rel=stylesheet]');
    const before = (first, second) => !!(first.compareDocumentPosition(second) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    const hints = doc.querySelectorAll('link[rel=modulepreload],link[rel=preload][as=fetch]');
    const header = doc.querySelector('header.site-header');
    assert.match(doc.head.querySelector('style[data-header-style]').textContent, /\.site-tabs/);
    assert.ok(before(header, firstStyle));
    const styleHints = [...doc.head.querySelectorAll('link[rel=preload][as=style]')];
    const sheets = [...doc.querySelectorAll('link[rel=stylesheet]:not([disabled])')];
    assert.deepEqual(styleHints.map(link => link.href), sheets.filter(link => !link.hasAttribute('data-theme-style')).map(link => link.href));
    for (const hint of hints) assert.ok(before(styleHints[0], hint) && before(hint, header));
    for (const sheet of sheets) assert.ok(before(sheet, doc.querySelector('main')));
    for (const style of doc.querySelectorAll('style[data-page-style]')) {
      for (const hint of hints) assert.ok(before(hint, style));
      for (const theme of doc.querySelectorAll('link[data-theme-sheet], link[rel=stylesheet][href*="/themes-"]')) assert.ok(before(style, theme));
    }
    const picker = doc.querySelector('script[defer][src*="themes-"]');
    const entry = doc.querySelector('script[type="module"][src]');
    const prefetch = doc.getElementById('tab-prefetch');
    assert.ok(prefetch.hasAttribute('async') && before(prefetch, entry));
    for (const hint of hints) assert.ok(before(hint, prefetch));
    if (doc.querySelector('link[data-theme-sheet]')) assert.ok(before(scripts.find(script => script.textContent.includes('siteThemePreferences')), entry));
    if (picker) assert.ok(before(entry, picker));
    for (const script of scripts) {
      if (before(styleHints[0], script)) {
        assert.ok(script.defer || script.type === 'module' || script.type === 'speculationrules',
          'scripts after CSS must allow HTML parsing to continue');
      }
    }
    const links = doc.querySelectorAll('link[rel=modulepreload],link[rel=preload][as=fetch],link[rel=stylesheet]:not([disabled])');
    pages.set(base + route, { html, required: new Set([...links].map(link => link.href)) });
    dom.window.close();
  }
  for (const [url, { html, required }] of pages) {
    const expected = new Set([...pages.keys()].filter(path => path !== url));
    for (const page of pages.values()) for (const path of page.required) if (!required.has(path)) expected.add(path);
    for (const mode of ['ordinary', 'draft', 'pointer', 'keyboard', 'saveData', '3g', 'hidden', 'slowTheme', 'earlyEntry']) {
      const { window } = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: mode !== 'hidden' });
      try {
        const doc = window.document;
        const links = () => [...doc.querySelectorAll('link[rel=prefetch]')].map(link => link.href);
        let idle;
        const runIdle = () => {
          const callback = idle;
          idle = undefined;
          callback();
        };
        window.requestIdleCallback = fn => { assert.equal(idle, undefined); idle = fn; };
        let ready = mode === 'draft' ? 'loading' : 'interactive';
        Object.defineProperty(doc, 'readyState', { get: () => ready });
        Object.defineProperty(window.navigator, 'connection', { value: { saveData: mode === 'saveData', effectiveType: mode } });
        if (mode === 'draft') {
          window.localStorage.setItem('dab-loadout-v1', '{}');
          const startup = doc.querySelector('#loadout-preloads + script');
          if (startup) window.eval(startup.textContent);
        }
        window.eval(doc.getElementById('tab-prefetch').textContent);
        assert.deepEqual(links(), []);
        const early = new Set();
        // The first idle period can occur during parsing or while CSS is in flight.
        const entry = doc.querySelector('script[type="module"][src]');
        if (mode === 'earlyEntry') entry.dispatchEvent(new window.Event('load'));
        if (!['ordinary', 'pointer', 'earlyEntry'].includes(mode)) {
          runIdle();
          if (mode === 'keyboard' || mode === 'draft' || mode === 'slowTheme') {
            for (const page of pages.keys()) if (page !== url) early.add(page);
          }
          assert.deepEqual(links().sort(), [...early].sort(), mode);
        }
        if (mode === 'slowTheme' || mode === 'earlyEntry') {
          if (mode === 'slowTheme') {
            doc.querySelector('link[rel=stylesheet]').dispatchEvent(new window.Event('load'));
            assert.equal(idle, undefined, 'styles alone must not start the full prefetch');
            entry.dispatchEvent(new window.Event('load'));
            assert.deepEqual(new Set(links()), early, 'wait for the next idle period');
          }
          runIdle();
          assert.deepEqual(new Set(links()), expected, 'other tabs are ready to download before the theme picker');
          assert.equal(links().length, expected.size);
          ready = 'complete';
          window.dispatchEvent(new window.Event('load'));
          assert.equal(idle, undefined, 'page load must not schedule the same assets again');
          continue;
        }
        if (mode !== 'ordinary' && mode !== 'draft') {
          const hover = node => node.dispatchEvent(new window.Event('pointerover', { bubbles: true }));
          hover(doc.querySelector('.site-tabs a[aria-current]'));
          assert.deepEqual(new Set(links()), early);
          const target = doc.querySelector('.site-tabs a:not([aria-current])');
          if (mode === 'keyboard') target.focus();
          else hover(target.querySelector('span'));
          if (mode === 'pointer' || mode === 'keyboard') {
            early.add(target.href);
            for (const path of pages.get(target.href).required) if (!required.has(path)) early.add(path);
          }
          assert.deepEqual(new Set(links()), early, mode);
          assert.equal(links().length, early.size, 'targeting a warm document must not queue it again');
          doc.querySelectorAll('link[rel=prefetch]').forEach(link => link.dispatchEvent(new window.Event('load')));
          hover(target);
          assert.deepEqual(links(), [], 're-entering the same tab cannot queue it again');
        }
        const beforeLoad = links();
        ready = 'complete';
        window.dispatchEvent(new window.Event('load'));
        assert.deepEqual(links(), beforeLoad);
        if (mode === 'draft') doc.querySelectorAll('link[rel=prefetch]').forEach(link => link.dispatchEvent(new window.Event('load')));
        if (mode === 'hidden') {
          assert.deepEqual(links(), []);
          Object.defineProperty(doc, 'visibilityState', { value: 'visible' });
          doc.dispatchEvent(new window.Event('visibilitychange'));
          assert.deepEqual(links(), []);
        }
        runIdle();
        const paths = [...early, ...links()];
        assert.equal(new Set(paths).size, paths.length);
        if (mode === 'saveData' || mode === '3g') assert.deepEqual(paths, []);
        else if (mode === 'draft') {
          assert.equal(paths.some(path => path.includes('/ice-loadout-')), !doc.querySelector('#loadout-preloads'));
          assert.ok(paths.every(path => expected.has(path) || path.includes('/ice-loadout-')));
        } else assert.deepEqual(new Set(paths), expected, url);
        doc.querySelectorAll('link[rel=prefetch]').forEach((link, i) => {
          link.dispatchEvent(new window.Event(i % 2 ? 'error' : 'load'));
        });
        assert.deepEqual(links(), [], 'finished and failed hints are released');
      } finally { window.close(); }
    }
  }
});

test('切頁只略過近期成功的預取，失敗、新檔、逾時及無法儲存時仍能下載', async t => {
  const base = 'https://example.test/damage-calculator/';
  const open = async (route, saved, elapsed = 0, settings = {}) => {
    const html = await readFile(join(root, 'site-dist', route, 'index.html'), 'utf8');
    const { window } = new JSDOM(html, { url: base + route, runScripts: 'outside-only', pretendToBeVisual: true });
    t.after(() => window.close());
    const doc = window.document;
    Object.defineProperty(doc, 'readyState', { value: 'complete' });
    window.requestIdleCallback = callback => callback();
    window.Date.now = () => 1000000 + elapsed;
    if (saved === false) Object.defineProperty(window, 'sessionStorage', { get() { throw Error('禁止讀取'); } });
    else if (saved) for (const [name, value] of Object.entries(saved)) window.sessionStorage.setItem(name, value);
    const local = window.localStorage;
    for (const [name, value] of Object.entries(settings)) local.setItem(name, value);
    let settingsReads = 0;
    Object.defineProperty(window, 'localStorage', { get() { settingsReads++; return local; } });
    const preloaded = [...doc.querySelectorAll('link[rel=modulepreload], link[rel=preload]')];
    window.performance.getEntriesByType = () => preloaded.map(link => ({ name: link.href, responseStatus: 200 }));
    window.eval(doc.getElementById('tab-prefetch').textContent);
    const hints = [...doc.querySelectorAll('link[rel=prefetch]')];
    return { settingsReads, hints: hints.map(link => link.href), finish(failed, pending) {
      for (const link of hints) {
        if (link.href !== pending) link.dispatchEvent(new window.Event(link.href === failed ? 'error' : 'load'));
      }
      if (pending) window.dispatchEvent(new window.Event('pagehide'));
      assert.equal(doc.querySelectorAll('link[rel=prefetch]').length, pending ? 1 : 0);
      assert.deepEqual({ ...local }, settings);
      if (saved !== false) return { ...window.sessionStorage };
    } };
  };
  const home = await open('');
  const missed = home.hints.find(url => url.includes('/assets/transformation-score-') && url.endsWith('.js'));
  assert.ok(missed);
  const leaving = await open('');
  const score = base + 'transformation-score/';
  const partial = leaving.finish(score, missed);
  assert.deepEqual((await open('buff-simulator/', partial)).hints.sort(), [score, missed].sort(),
    '切頁時已完成的項目不再排程，失敗和未完成的項目仍可重試');
  const first = home.finish(missed);
  const team = await open('buff-simulator/', first);
  assert.deepEqual(team.hints, [missed]);
  const complete = team.finish();
  const again = await open('', complete);
  assert.deepEqual(again.hints, []);
  const settings = { 'dab-loadout-v1': '{}', 'buff-team-simulator.disclosures.v1': '{"skillReferenceOpen":true}' };
  const optional = await open('', complete, 0, settings);
  assert.equal(optional.hints.length, 2);
  const warmed = await open('', optional.finish(), 0, settings);
  assert.deepEqual(warmed.hints, []);
  assert.equal(warmed.settingsReads, 0, '資源已備妥時不需再讀取配裝和技能面板設定');
  const changed = JSON.parse(JSON.stringify(complete).replace(new URL(missed).pathname, '/previous.js'));
  assert.deepEqual((await open('', changed)).hints, [missed]);
  assert.deepEqual((await open('', complete, 120001)).hints, home.hints);
  const unavailable = await open('', false);
  assert.deepEqual(unavailable.hints, home.hints);
  unavailable.finish();
});

test('首次配裝在預取後才存入，指向評分頁時只補抓缺少的模組一次', async () => {
  const home = await readFile(join(root, 'site-dist/index.html'), 'utf8');
  for (const event of ['pointerenter', 'focus']) {
    const { window } = new JSDOM(home, {
      url: 'https://example.test/damage-calculator/', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    try {
      const doc = window.document;
      const connection = { saveData: false };
      Object.defineProperty(window.navigator, 'connection', { value: connection });
      Object.defineProperty(doc, 'readyState', { value: 'complete' });
      window.requestIdleCallback = callback => callback();
      window.eval(doc.getElementById('tab-prefetch').textContent);
      const hints = () => [...doc.querySelectorAll('link[rel=prefetch]')];
      const score = doc.querySelector('.site-tabs a[href="./transformation-score/"]');
      const visit = () => score.dispatchEvent(new window.Event(event));
      assert.ok(hints().some(link => link.href === score.href));
      assert.ok(!hints().some(link => link.href.includes('/ice-loadout-')));
      for (const link of hints()) link.dispatchEvent(new window.Event('load'));
      visit();
      assert.equal(hints().length, 0);
      window.localStorage.setItem('dab-loadout-v1', '{}');
      connection.saveData = true;
      visit();
      assert.equal(hints().length, 0);
      connection.saveData = false;
      window.localStorage.setItem(draftJournalKey, '{}');
      visit();
      assert.equal(hints().length, 0, '切換配置途中不預取評分引擎');
      window.localStorage.removeItem(draftJournalKey);
      visit();
      assert.equal(hints().length, 1);
      assert.match(hints()[0].href, /\/ice-loadout-/);
      hints()[0].dispatchEvent(new window.Event('load'));
      visit();
      assert.equal(hints().length, 0);
    } finally { window.close(); }
  }
});

test('只有上次展開技能參考時，才在直接開啟和切頁時提前讀取技能資料', async () => {
  const base = 'https://example.test/damage-calculator/';
  const key = 'buff-team-simulator.disclosures.v1';
  const team = await readFile(join(root, 'site-dist/buff-simulator/index.html'), 'utf8');
  const home = await readFile(join(root, 'site-dist/index.html'), 'utf8');
  const source = JSDOM.fragment(team).querySelector('meta[name="skill-reference-url"]').content;
  const target = new URL(source, base + 'buff-simulator/').href;
  for (const direct of [true, false]) {
    for (const raw of ['{"skillReferenceOpen":true}', '{"skillReferenceOpen":false}', '{"skillReferenceOpen":"true"}', '{', null]) {
      const { window } = new JSDOM(direct ? team : home, {
        url: direct ? base + 'buff-simulator/' : base, runScripts: 'outside-only', pretendToBeVisual: true,
      });
      try {
        const doc = window.document;
        if (raw === null) Object.defineProperty(window, 'localStorage', { get() { throw Error('禁止讀取'); } });
        else window.localStorage.setItem(key, raw);
        if (direct) {
          const script = doc.querySelector('#skill-preloads + script');
          window.eval(script.textContent);
          window.eval(script.textContent);
        } else {
          window.requestIdleCallback = () => {};
          window.eval(doc.getElementById('tab-prefetch').textContent);
          doc.querySelector('.site-tabs a[href="./buff-simulator/"]').focus();
        }
        const links = [...doc.head.querySelectorAll(direct ? 'link[rel=preload][as=fetch][crossorigin]' : 'link[rel=prefetch]')];
        const matches = links.filter(link => link.href === target);
        assert.equal(matches.length, raw === '{"skillReferenceOpen":true}' ? 1 : 0);
        if (direct && matches.length) assert.equal(matches[0].getAttribute('fetchpriority'), 'low');
      } finally { window.close(); }
    }
  }
});

test('production manifest covers exact emitted files, both pages, and GitHub Pages subpath imports', async () => {
  const deployment = resolve(root, 'site-dist');
  const all = new Map();
  async function walk(dir, prefix = '') {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (item.isDirectory()) await walk(join(dir, item.name), prefix + item.name + '/');
      else all.set(prefix + item.name, await readFile(join(dir, item.name)));
    }
  }
  await walk(deployment);
  const main = JSON.parse(all.get('asset-manifest.json'));
  const buff = JSON.parse(all.get('buff-simulator/asset-manifest.json'));
  assert.deepEqual(main.pages, ['buff-simulator/asset-manifest.json']);
  const teamPath = buff.data['data/team-data.json'];
  const bytes = all.get('buff-simulator/' + teamPath);
  assert.equal(teamPath, `data/team-data.${contentHash(bytes)}.json`);
  const packed = JSON.parse(bytes);
  const expectedTeam = {};
  const oldPaths = [];
  for (const name of ['classes', 'class-effects', 'effect-types', 'loadout-options', 'calculation-parameters']) {
    const original = await readFile(join(root, 'dist/buff-simulator/data', name + '.json'));
    oldPaths.push(`data/${name}.${contentHash(original)}.json`);
    expectedTeam[name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())] = JSON.parse(original);
    assert.equal(buff.data['data/' + name + '.json'], undefined);
  }
  assert.deepEqual(packed, expectedTeam, 'all five inputs are unchanged and optional skills remain separate');
  assert.equal(buff.teamRevision, oldPaths.join('|'), 'packaging must not invalidate saved team data');
  for (const page of ['', 'ice-optimizer/', 'transformation-score/', 'buff-simulator/']) {
    const manifest = page === 'buff-simulator/' ? buff : main;
    const base = manifest === buff ? '/buff-simulator/' : '/';
    const dom = new JSDOM(all.get(page + 'index.html').toString(), { url: 'https://example.test/' + page, runScripts: 'outside-only' });
    const doc = dom.window.document;
    const { prefetch: [rule] } = JSON.parse(doc.querySelector('script[type="speculationrules"]').textContent);
    assert.equal(rule.eagerness, 'moderate');
    const destinations = [...doc.querySelectorAll(rule.where.selector_matches)].map(link => link.href).sort();
    assert.deepEqual(destinations, ['', 'ice-optimizer/', 'transformation-score/', 'buff-simulator/']
      .filter(path => path !== page).map(path => 'https://example.test/' + path).sort());
    const entry = new URL(doc.querySelector('script[type="module"][src]').src).pathname.slice(base.length);
    const staticPaths = (js, start, prefix) => [...staticScripts(js, start)].map(path => prefix + path).sort();
    const expected = staticPaths(manifest.js, entry, base);
    const paths = selector => [...doc.querySelectorAll(selector)].map(link => new URL(link.href).pathname).sort();
    assert.deepEqual(paths('link[rel="modulepreload"]'), expected, page);
    if (page === 'ice-optimizer/') {
      const worker = new URL(doc.querySelector('meta[name="optimizer-worker-url"]').content, doc.URL).pathname.slice(1);
      const extra = staticPaths(manifest.js, worker, base).filter(path => !expected.includes(path) && path !== base + worker);
      const hints = doc.querySelectorAll('meta[name="optimizer-worker-dependency"]');
      assert.deepEqual([...hints].map(hint => new URL(hint.content, doc.URL).pathname).sort(), extra);
    }
    const startup = manifest === buff ? ['team-data'] : ['game-data'];
    if (page === 'transformation-score/') {
      const check = doc.querySelector('#loadout-preloads + script').textContent;
      const engine = manifest.js[entry].imports.find(dep => dep.kind === 'dynamic-import' && dep.path.includes('-loadout-'));
      assert.ok(engine, 'scoring uses a separate on-demand loadout module');
      const withDraft = new Set([...expected, ...staticPaths(manifest.js, engine.path, base)]);
      assert.ok(withDraft.size > expected.length);
      dom.window.localStorage.setItem('dab-baseline-v1', '{}');
      dom.window.eval(check);
      assert.deepEqual(paths('link[rel="preload"][as="fetch"]'), [], 'a baseline alone does not require game data');
      assert.deepEqual(paths('link[rel="modulepreload"]'), expected);
      dom.window.localStorage.setItem('dab-loadout-v1', '{}');
      dom.window.localStorage.setItem(draftJournalKey, '{}');
      dom.window.eval(check);
      assert.deepEqual(paths('link[rel="preload"][as="fetch"]'), [], '切換配置途中不預載遊戲資料');
      assert.deepEqual(paths('link[rel="modulepreload"]'), expected);
      dom.window.localStorage.removeItem(draftJournalKey);
      dom.window.eval(check);
      assert.deepEqual(paths('link[rel="modulepreload"]'), [...withDraft].sort(), 'preload all engine dependencies exactly once');
    }
    assert.deepEqual(paths('link[rel="preload"][as="fetch"][crossorigin]'),
      startup.map(name => base + manifest.data['data/' + name + '.json']).sort(), page);
    if (manifest === buff) {
      const template = doc.getElementById('beneficiary-preloads');
      const calculator = new URL(doc.querySelector('meta[name="beneficiary-defense-url"]').content, doc.baseURI);
      const required = staticPaths(main.js, calculator.pathname.slice(1), '/');
      doc.head.append(template.content);
      assert.deepEqual(paths('link[rel="modulepreload"]'), [...expected, ...required].sort());
      assert.equal(doc.querySelector('meta[name="loadout-transfer-url"]').content, '../' + main.transfer);
      doc.head.append(doc.getElementById('beneficiary-validation-preloads').content);
      const validation = staticPaths(main.js, main.transfer, '/');
      assert.deepEqual(paths('link[rel="modulepreload"]'), [...new Set([...expected, ...required, ...validation])].sort());
      assert.deepEqual(paths('link[rel="preload"][as="fetch"][crossorigin]'),
        [base + teamPath, '/' + main.data['data/game-data.json']].sort());
    }
    if (!page) {
      const script = doc.getElementById('sample-preload');
      const preloads = () => paths('link[rel="preload"][as="fetch"][crossorigin]');
      const ordinary = preloads();
      for (const query of ['', '?sample=unknown', '?sample=../game-data']) {
        dom.reconfigure({ url: 'https://example.test/' + query });
        dom.window.eval(script.textContent);
        assert.deepEqual(preloads(), ordinary);
      }
      const sample = 'public-example-2026-09-28';
      dom.reconfigure({ url: 'https://example.test/?sample=' + sample });
      dom.window.eval(script.textContent);
      assert.deepEqual(preloads(), [...ordinary, base + manifest.data['data/examples/' + sample + '.json']].sort());
    }
    dom.window.close();
  }
  for (const [prefix, manifest] of [['', main], ['buff-simulator/', buff]]) {
    validateAssets(all, manifest, prefix);
    for (const [path, info] of Object.entries(manifest.js)) {
      const text = all.get(prefix + path).toString();
      for (const dep of info.imports) {
        const relativeImport = text.matchAll(/(?:from\s*|import\s*\(|import\s*)["']([^"']+\.js)["']/g);
        const urls = [...relativeImport].map(match => new URL(match[1], `https://example.test/damage-calculator/${prefix}${path}`).pathname);
        assert.ok(urls.includes(`/damage-calculator/${prefix}${dep.path}`), `${path} resolves ${dep.path} in subpath`);
      }
    }
  }
  const expected = [...Object.keys(main.files), 'asset-manifest.json', ...Object.keys(buff.files).map(name => 'buff-simulator/' + name), 'buff-simulator/asset-manifest.json'].sort();
  assert.deepEqual([...all.keys()].sort(), expected, 'no unreferenced legacy modules or stale versions');
  const workflow = await readFile(join(root, '.github/workflows/pages.yml'), 'utf8');
  assert.match(workflow, /path: site-dist/); assert.match(workflow, /pnpm run test:production/);
  const preview = await readFile(join(root, 'scripts/preview.mjs'), 'utf8');
  assert.match(preview, /\.\.\/site-dist/);
  const { loadGameData } = await import('../dist/frontend/data.js');
  assert.equal(typeof loadGameData, 'function', 'Node test ESM contract remains available');
});

// Exercise all preference and cross-tab cases even when those themes are not installed.
async function integratedFixture(seasonal) {
  const main = await productionAssets(options);
  main.catalog = ['original','seasonal','harbor','forest','ember'].filter(id => seasonal || id !== 'seasonal')
    .map(id => ({ id, name: id, group: ['original','seasonal'].includes(id) ? 'basic' : 'palette',
      css: '', card: Buffer.from('<svg></svg>'), effects: id === 'seasonal' ? ':root{--accent:red}' : '' }));
  const buffRoot = join(root, 'features/buff-simulator');
  const buffHtml = await readSitePage('features/buff-simulator/index.html');
  const cssOverrides = { 'site-shell.css': await readFile(join(root, 'frontend/site-shell.css'), 'utf8') };
  const buff = await productionAssets({ root: buffRoot, compiled: join(buffRoot, 'dist'), buff: true, html: buffHtml, cssOverrides });
  for (const [name, bytes] of buff.files) main.files.set('buff-simulator/' + name, bytes);
  const path = main.manifest.css.find(item => item.source === 'site-shell.css').path;
  const ice = Buffer.from('<head><link data-build-test="preserved" href="../' + path + '" rel="stylesheet" /></head><body><header class="site-header"></header></body>');
  main.files.set('transformation-score/index.html', ice);
  main.files.set('ice-optimizer/index.html', ice);
  main.manifest.files['ice-optimizer/index.html'] = { bytes: ice.length, hash: contentHash(ice) };
  return main;
}

test('only the selected effect starts before base CSS and a later tab change wins when styles attach', async () => {
  const site = await integratedFixture(true);
  const key = 'damage-calculator-preview-theme';
  shareSimulatorCss(site);
  await integrateThemes(root, site, site.catalog);
  for (const page of ['index.html', 'ice-optimizer/index.html', 'transformation-score/index.html', 'buff-simulator/index.html']) {
    const html = site.files.get(page).toString();
    const bootstrap = html.match(/<!-- theme-bootstrap:start --><script>([\s\S]*?)<\/script>/);
    assert.ok(bootstrap.index < html.indexOf('rel="stylesheet"'));
    for (const selected of ['original', 'seasonal']) {
      const { window } = new JSDOM(html, { url: 'https://example.test/damage-calculator/' + page, runScripts: 'outside-only' });
      try {
        const doc = window.document;
        const effect = doc.querySelector('link[data-theme-sheet]');
        const next = effect.nextElementSibling;
        assert.equal(doc.querySelector('script[blocking=render]'), null);
        effect.remove(); // The parser has not reached this link yet.
        window.localStorage.setItem(key, selected);
        window.eval(bootstrap[1]);
        assert.equal(doc.documentElement.hasAttribute('data-wait-theme'), selected === 'seasonal');
        const urls = [...doc.querySelectorAll('link[rel=preload][as=style]')].map(link => link.href);
        assert.deepEqual(urls, selected === 'seasonal' ? [effect.href] : []);
        assert.ok(effect.href.startsWith('https://example.test/damage-calculator/assets/'));
        if (selected === 'original') {
          window.dispatchEvent(new window.StorageEvent('storage', { key, newValue: 'seasonal', storageArea: window.localStorage }));
        }
        next.before(effect);
        doc.dispatchEvent(new window.Event('readystatechange'));
        assert.equal(effect.media, 'all');
        assert.equal(effect.getAttribute('blocking'), 'render');
        assert.ok(!effect.hasAttribute('disabled'));
        effect.dispatchEvent(new window.Event('error'));
        assert.equal(doc.documentElement.hasAttribute('data-wait-theme'), false);
        assert.equal(window.localStorage.getItem(key), selected);
      } finally { window.close(); }
    }
  }
});

test('integrated themes survive optional seasonal resources and preserve shared URLs', async t => {
  for (const seasonal of [true, false]) await t.test(seasonal ? 'five themes' : 'four themes without seasonal CSS', async () => {
    const integrated = await integratedFixture(seasonal);
    shareSimulatorCss(integrated);
    await integrateThemes(root, integrated, integrated.catalog);
    const buff = JSON.parse(integrated.files.get('buff-simulator/asset-manifest.json'));
    validateAssets(integrated.files, integrated.manifest);
    validateAssets(integrated.files, buff, 'buff-simulator/');
    for (const source of ['site-shell.css']) {
      const path = integrated.manifest.css.find(item => item.source === source).path;
      assert.equal(buff.css.find(item => item.source === source).path, '../' + path);
      assert.ok(!integrated.files.has('buff-simulator/' + path));
      const missing = new Map(integrated.files); missing.delete(path);
      assert.throws(() => validateAssets(missing, buff, 'buff-simulator/'), /Unresolved/);
    }
    assert.equal([...integrated.files.keys()].filter(name => /theme-card-.*\.svg$/.test(name)).length, integrated.catalog.length);
    const themeScript = integrated.files.get([...integrated.files.keys()].find(name => /assets\/themes-.*\.js$/.test(name))).toString();
    for (const page of ['index.html', 'ice-optimizer/index.html', 'buff-simulator/index.html', 'transformation-score/index.html']) {
      const html = integrated.files.get(page).toString();
      assert.equal((html.match(/data-theme-sheet/g) ?? []).length, seasonal ? 2 : 1, 'one link when available plus bootstrap lookup');
      assert.equal((html.match(/theme-control:start/g) ?? []).length, 1);
      const dom = new JSDOM(html, { url: 'https://example.test/damage-calculator/' + page, runScripts: 'outside-only' });
      try {
        dom.window.sessionStorage.setItem('damage-calculator-preview-theme', 'seasonal');
        const bootstrap = html.match(/<!-- theme-bootstrap:start --><script>([\s\S]*?)<\/script>/)[1];
        dom.window.eval(bootstrap);
        dom.window.eval(themeScript);
        const { document } = dom.window;
        assert.equal(document.querySelectorAll('.theme-trigger').length, 1);
        assert.equal(document.querySelectorAll('.theme-card').length, 0);
        toggleThemeMenu(dom.window, 'open');
        assert.equal(document.querySelectorAll('.theme-card').length, seasonal ? 5 : 4);
        assert.equal(document.querySelector('.theme-trigger').dataset.theme, seasonal ? 'seasonal' : 'original');
        const changes = new dom.window.MutationObserver(() => {});
        changes.observe(document.documentElement, { attributes: true, subtree: true, childList: true });
        for (const id of ['harbor', 'forest', 'ember', 'original', ...(seasonal ? ['seasonal'] : [])]) {
          const previous = document.querySelector('.theme-card[aria-pressed="true"]');
          const next = document.querySelector(`.theme-card[data-theme="${id}"]`);
          next.click();
          const cards = changes.takeRecords().map(m => m.target).filter(node => node.classList.contains('theme-card'));
          assert.deepEqual(new Set(cards), new Set([previous, next]));
          assert.equal(previous.getAttribute('aria-pressed'), 'false');
          assert.equal(next.getAttribute('aria-pressed'), 'true');
          assert.match(next.getAttribute('aria-label'), /目前使用中/);
          next.click();
          assert.equal(changes.takeRecords().length, 0, '重選同一主題不改動畫面');
          assert.equal(dom.window.localStorage.getItem('damage-calculator-preview-theme'), id);
          assert.equal(document.documentElement.dataset.previewTheme, ['original', 'seasonal'].includes(id) ? undefined : id);
          if (seasonal) assert.equal(document.querySelector('link[data-theme-sheet]').media, id === 'seasonal' ? 'all' : 'not all');
        }
        changes.disconnect();
        toggleThemeMenu(dom.window, 'closed');
        assert.equal(document.querySelector('#theme-popover').childElementCount, 0);
        toggleThemeMenu(dom.window, 'open');
        assert.equal(document.querySelectorAll('.theme-card').length, seasonal ? 5 : 4);
        assert.equal(document.querySelector('.theme-card[aria-pressed="true"]').dataset.theme, seasonal ? 'seasonal' : 'original');
        if (!seasonal) assert.ok(!/seasonal-effects/.test(html));
      } finally { dom.window.close(); }
    }
  });
});

test('主題樣式未到時預設頁可用，自訂配色在成功或失敗後都會顯示', async t => {
  const html = await readFile(join(root, 'site-dist/index.html'), 'utf8');
  const script = html.match(/<script defer src="\.\/(assets\/themes-[^"]+\.js)"/)?.[1];
  if (!script) return t.skip('未啟用主題');
  const controller = await readFile(join(root, 'site-dist', script), 'utf8');
  const catalog = await loadThemes(root);
  for (const { id, group, effects } of catalog) {
    for (const order of ['cached', 'late', 'failed']) {
      const { window } = new JSDOM(html, { url: 'https://example.test/?preview-theme=' + id, runScripts: 'outside-only' });
      try {
        const doc = window.document;
        const waiting = () => doc.documentElement.hasAttribute('data-wait-theme');
        const sheet = doc.querySelector('link[rel=stylesheet][data-theme-style]');
        const hints = () => [...doc.querySelectorAll('link[rel=preload][as=style]')].filter(link => link.href === sheet.href);
        assert.equal(hints().length, 0, '讀取主題偏好前不搶先下載選單樣式');
        assert.equal(sheet.media, 'not all');
        window.eval(html.match(/<!-- theme-bootstrap:start --><script>([\s\S]*?)<\/script>/)[1]);
        assert.equal(hints().length, group === 'palette' ? 1 : 0);
        for (const hint of hints()) {
          assert.equal(hint.media, '');
          hint.dispatchEvent(new window.Event('load'));
        }
        assert.equal(sheet.media, 'not all');
        if (order === 'cached') sheet.dispatchEvent(new window.Event('load'));
        doc.dispatchEvent(new window.Event('readystatechange'));
        if (effects) doc.querySelector(`link[data-theme-sheet="${id}"]`).dispatchEvent(new window.Event('load'));
        window.eval(controller);
        if (order !== 'cached') {
          assert.equal(waiting(), group === 'palette');
          assert.equal(doc.querySelector('.theme-trigger'), null);
          sheet.dispatchEvent(new window.Event(order === 'failed' ? 'error' : 'load'));
        }
        assert.equal(waiting(), false);
        assert.equal(doc.querySelectorAll('.theme-trigger').length, order === 'failed' ? 0 : 1);
        assert.equal(doc.siteThemePreferences, undefined);
        if (order !== 'failed') assert.equal(sheet.media, 'all');
      } finally { window.close(); }
    }
  }
});

test('production pages load the installed themes only and keep base styling without scripts', async () => {
  const catalog = await loadThemes(root);
  const manifest = JSON.parse(await readFile(join(root, 'site-dist/asset-manifest.json')));
  const assets = Object.keys(manifest.files);
  assert.equal(assets.filter(name => /theme-card-.*\.svg$/.test(name)).length, catalog.length);
  const script = assets.find(name => /assets\/themes-.*\.js$/.test(name));
  assert.equal(!!script, !!catalog.length);
  for (const page of ['index.html', 'ice-optimizer/index.html', 'transformation-score/index.html', 'buff-simulator/index.html']) {
    const html = await readFile(join(root, 'site-dist', page), 'utf8');
    const dom = new JSDOM(html, { url: 'https://example.test/damage-calculator/' + page, runScripts: 'outside-only' });
    try {
      const { document } = dom.window;
      const sheets = [...document.querySelectorAll('link[data-theme-sheet]')];
      assert.deepEqual(sheets.map(a => a.dataset.themeSheet), catalog.filter(t => t.effects).map(t => t.id));
      assert.ok(sheets.every(sheet => sheet.media === 'not all' && sheet.hasAttribute('disabled')));
      assert.equal(document.documentElement.dataset.previewTheme, undefined);
      assert.equal(document.querySelector('.theme-trigger'), null);
      if (!catalog.length) { assert.doesNotMatch(html, /theme-bootstrap|theme-control/); continue; }
      Object.defineProperty(dom.window, 'sessionStorage', { get() { throw new Error('Storage unavailable'); } });
      dom.window.eval(html.match(/<!-- theme-bootstrap:start --><script>([\s\S]*?)<\/script>/)[1]);
      assert.equal(document.documentElement.dataset.siteTheme, catalog[0].id);
      assert.ok(sheets.every(sheet => sheet.media === (sheet.dataset.themeSheet === catalog[0].id ? 'all' : 'not all')));
      document.querySelector('link[rel=stylesheet][data-theme-style]').dispatchEvent(new dom.window.Event('load'));
      dom.window.eval(await readFile(join(root, 'site-dist', script), 'utf8'));
      toggleThemeMenu(dom.window, 'open');
      assert.deepEqual([...document.querySelectorAll('.theme-card-name')].map(a => a.textContent), ['basic', 'palette'].flatMap(group => catalog.filter(t => t.group === group).map(t => t.name)));
    } finally { dom.window.close(); }
  }
});

test('all pages resolve URL, session preference and native default consistently before and after the controller', async () => {
  const integrated = await integratedFixture(true);
  shareSimulatorCss(integrated);
  await integrateThemes(root, integrated, integrated.catalog);
  const themeScript = integrated.files.get([...integrated.files.keys()].find(name => /assets\/themes-.*\.js$/.test(name))).toString();
  const cases = [
    [null, null, 'original'], ['invalid', null, 'original'],
    ...['original', 'seasonal', 'harbor', 'forest', 'ember'].map(value => [value, null, value]),
    ...['original', 'seasonal', 'harbor', 'forest', 'ember'].map(value => ['forest', value, value]),
    ['harbor', 'invalid', 'harbor'], [null, 'invalid', 'original'], ['invalid', 'invalid', 'original'],
  ];
  for (const page of ['index.html', 'ice-optimizer/index.html', 'buff-simulator/index.html', 'transformation-score/index.html']) {
    const html = integrated.files.get(page).toString();
    const bootstrap = html.match(/<!-- theme-bootstrap:start --><script>([\s\S]*?)<\/script>/)[1];
    for (const [stored, requested, expected] of cases) {
      const url = new URL('https://example.test/damage-calculator/' + page);
      if (requested !== null) url.searchParams.set('preview-theme', requested);
      const dom = new JSDOM(html, { url: url.href, runScripts: 'outside-only' });
      const label = page + ' stored=' + stored + ' requested=' + requested;
      try {
        const { document } = dom.window;
        if (stored !== null) dom.window.sessionStorage.setItem('damage-calculator-preview-theme', stored);
        const verify = () => {
          assert.equal(document.querySelector('link[data-theme-sheet]').media, expected === 'seasonal' ? 'all' : 'not all', label);
          assert.equal(document.querySelector('link[data-theme-sheet]').hasAttribute('disabled'), expected !== 'seasonal', label);
          assert.equal(document.documentElement.dataset.previewTheme, ['original', 'seasonal'].includes(expected) ? undefined : expected, label);
          assert.equal(document.querySelectorAll('link[data-theme-sheet]').length, 1, label);
        };
        dom.window.eval(bootstrap);
        verify();
        assert.equal(document.querySelector('link[data-theme-sheet]').getAttribute('blocking'), expected === 'seasonal' ? 'render' : null, label + ' render blocking only for restored seasonal preference');
        assert.equal(dom.window.sessionStorage.getItem('damage-calculator-preview-theme'), stored, 'migration preserves legacy drafts');
        assert.equal(dom.window.localStorage.getItem('damage-calculator-preview-theme'), expected);
        dom.window.eval(themeScript);
        verify();
        assert.equal(document.querySelector('.theme-trigger').dataset.theme, expected, label);
        assert.equal(dom.window.localStorage.getItem('damage-calculator-preview-theme'), expected, label);
      } finally { dom.window.close(); }
    }
  }
});

test('theme integration recognizes reordered attributes and rejects active seasonal defaults', async () => {
  const integrated = await integratedFixture(true);
  shareSimulatorCss(integrated);
  const page = 'ice-optimizer/index.html';
  const original = integrated.files.get(page).toString();
  await integrateThemes(root, integrated, integrated.catalog);
  assert.ok(integrated.files.get(page).toString().includes(original.match(/<link[^>]+>/)[0]));
  const active = await integratedFixture(true);
  shareSimulatorCss(active);
  active.files.set(page, Buffer.from(original.replace('</head>', '<link rel="stylesheet" data-theme-sheet="x" media="all"></head>')));
  await assert.rejects(integrateThemes(root, active, active.catalog), /重複連結/);
});

test('shared CSS integration rejects differing content rather than silently changing visuals', async () => {
  const integrated = await integratedFixture(true);
  const manifest = JSON.parse(integrated.files.get('buff-simulator/asset-manifest.json'));
  const path = manifest.css.find(item => item.source === 'site-shell.css').path;
  integrated.files.set('buff-simulator/' + path, Buffer.from('different CSS'));
  assert.throws(() => shareSimulatorCss(integrated), /content differs/);
});


test('persistent theme precedence and legacy migration agree in bootstrap and controller on all four pages', async () => {
  const integrated = await integratedFixture(true);
  shareSimulatorCss(integrated);
  await integrateThemes(root, integrated, integrated.catalog);
  const controller = integrated.files.get([...integrated.files.keys()].find(name => /assets\/themes-.*\.js$/.test(name))).toString();
  const key = 'damage-calculator-preview-theme';
  const cases = [
    [null, null, null, 'original'],
    ...['original','seasonal','harbor','forest','ember'].map(value => [value, 'ember', null, value]),
    [null,'forest',null,'forest'], ['forest','ember',null,'forest'],
    ['invalid','harbor',null,'harbor'], ['invalid','invalid',null,'original'],
    ['ember','forest','harbor','harbor'], ['forest','ember','invalid','forest'],
  ];
  for (const page of ['index.html','ice-optimizer/index.html','transformation-score/index.html','buff-simulator/index.html']) {
    const html = integrated.files.get(page).toString();
    const bootstrap = html.match(/<!-- theme-bootstrap:start --><script>([\s\S]*?)<\/script>/)[1];
    for (const [local, session, requested, expected] of cases) {
      const dom = new JSDOM(html, {url:'https://example.test/damage-calculator/' + page + (requested ? '?preview-theme=' + requested : ''), runScripts:'outside-only'});
      try {
        const {window} = dom;
        window.localStorage.setItem('unrelated-loadout', 'preserve');
        if (local !== null) window.localStorage.setItem(key,local);
        if (session !== null) window.sessionStorage.setItem(key,session);
        const legacy = window.sessionStorage;
        let legacyAccesses = 0;
        Object.defineProperty(window, 'sessionStorage', { get() { legacyAccesses++; return legacy; } });
        window.eval(bootstrap);
        assert.equal(window.localStorage.getItem(key),expected);
        assert.equal(window.document.querySelector('link[data-theme-sheet]').media,expected === 'seasonal' ? 'all' : 'not all');
        assert.equal(window.document.documentElement.dataset.previewTheme,['original','seasonal'].includes(expected) ? undefined : expected);
        window.eval(controller);
        assert.equal(window.document.querySelector('.theme-trigger').dataset.theme,expected);
        if (local === expected) assert.equal(legacyAccesses, 0, 'no legacy reads on a repeat visit');
        assert.equal(window.localStorage.getItem(key),expected);
        assert.equal(window.localStorage.getItem('unrelated-loadout'),'preserve');
        assert.equal(window.sessionStorage.getItem(key),session);
      } finally { dom.window.close(); }
    }
  }
});

test('theme storage failures degrade safely and cross-tab updates preserve focus without write loops', async () => {
  const integrated = await integratedFixture(true);
  shareSimulatorCss(integrated);
  await integrateThemes(root, integrated, integrated.catalog);
  const html = integrated.files.get('index.html').toString();
  const bootstrap = html.match(/<!-- theme-bootstrap:start --><script>([\s\S]*?)<\/script>/)[1];
  const controller = integrated.files.get([...integrated.files.keys()].find(name => /assets\/themes-.*\.js$/.test(name))).toString();
  const key = 'damage-calculator-preview-theme';
  for (const failure of ['local','both','write']) {
    const dom = new JSDOM(html,{url:'https://example.test/damage-calculator/',runScripts:'outside-only'});
    try {
      const {window} = dom;
      if (failure === 'write') Object.defineProperty(window,'localStorage',{value:{getItem(){return null;},setItem(){throw Error('Read only');}}});
      else Object.defineProperty(window,'localStorage',{get(){throw Error('Blocked');}});
      if (failure === 'both') Object.defineProperty(window,'sessionStorage',{get(){throw Error('Blocked');}});
      else window.sessionStorage.setItem(key,'forest');
      assert.doesNotThrow(() => {window.eval(bootstrap);window.eval(controller);});
      toggleThemeMenu(window, 'open');
      window.document.querySelector('.theme-card[data-theme="harbor"]').click();
      const trigger = window.document.querySelector('.theme-trigger');
      assert.equal(trigger.dataset.theme,'harbor');
      assert.equal(trigger.dataset.preferenceStorage,failure === 'both' ? 'page' : 'session');
      if (failure !== 'both') assert.equal(window.sessionStorage.getItem(key),'harbor');
    } finally {dom.window.close();}
  }
  for (const requested of ['', '?preview-theme=forest']) {
    const dom = new JSDOM(html,{url:'https://example.test/damage-calculator/' + requested,runScripts:'outside-only'});
    try {
      const {window} = dom;
      const read = window.Storage.prototype.getItem;
      let reads = 0;
      window.Storage.prototype.getItem = function (name) {
        if (name === key && this === window.localStorage) reads++;
        return read.call(this, name);
      };
      window.eval(bootstrap);
      window.dispatchEvent(new window.StorageEvent('storage',{key,newValue:'harbor',storageArea:window.localStorage}));
      window.eval(controller);
      const trigger = window.document.querySelector('.theme-trigger');
      assert.equal(reads, 1);
      assert.equal(trigger.dataset.theme, requested ? 'forest' : 'harbor');
      const main = window.document.querySelector('main');
      trigger.focus();
      let writes = 0;
      window.Storage.prototype.setItem = () => { writes++; };
      window.dispatchEvent(new window.StorageEvent('storage',{key,newValue:'ember',storageArea:window.localStorage}));
      assert.equal(trigger.dataset.theme,requested ? 'forest' : 'ember');
      assert.equal(window.document.activeElement,trigger);
      assert.equal(window.document.querySelector('main'),main);
      assert.equal(writes,0);
      window.dispatchEvent(new window.StorageEvent('storage',{key,newValue:'invalid',storageArea:window.localStorage}));
      assert.equal(trigger.dataset.theme,requested ? 'forest' : 'ember');
    } finally {dom.window.close();}
  }
});
