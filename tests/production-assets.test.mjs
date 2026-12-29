import { readSitePage } from '../scripts/site-shell.mjs';
import { loadThemes } from '../scripts/theme-resources.mjs';
import { JSDOM } from 'jsdom';
import { shareSimulatorCss, integrateThemes } from '../scripts/site-resources.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, rmdir } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { bundleStylesheets, productionAssets, validateAssets, contentHash, writeProduction, cleanOutput } from '../scripts/production-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = { root, compiled: resolve(root, 'dist'), html: await readSitePage() };
let built;
const baseline = () => built ??= productionAssets(options);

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
  assert.deepEqual([...staticScripts(first.manifest.js, transfer)].filter(path => !eagerlyLoaded.has(path)),
    [transfer], 'a failed transfer download can be retried by changing just its own URL');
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
  const profiles = scriptsFor('loadout-profiles');
  assert.ok(profiles.length);
  for (const [name, entry] of Object.entries(entries)) {
    const scripts = staticScripts(manifest.js, entry);
    assert.equal(scripts.has(engine[0]), name !== 'transformation-score' && name !== 'ice-optimizer', name);
    assert.equal(scripts.has(search[0]), name === 'ice-worker', name);
    if (name === 'ice-worker' || name === 'ice-optimizer' || name === 'ice-loadout') {
      for (const path of profiles) assert.ok(!scripts.has(path), name);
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
        for (const id of ['harbor', 'forest', 'ember', 'original', ...(seasonal ? ['seasonal'] : [])]) {
          document.querySelector(`.theme-card[data-theme="${id}"]`).click();
          assert.equal(dom.window.localStorage.getItem('damage-calculator-preview-theme'), id);
          assert.equal(document.documentElement.dataset.previewTheme, ['original', 'seasonal'].includes(id) ? undefined : id);
          if (seasonal) assert.equal(document.querySelector('link[data-theme-sheet]').media, id === 'seasonal' ? 'all' : 'not all');
        }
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
