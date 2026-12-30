import { loadThemes, themeScripts } from './theme-resources.mjs';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { JSDOM } from 'jsdom';
import { transformSync } from 'esbuild';
import { contentHash, minifyCss, needsPreload } from './production-assets.mjs';
import { pagePaths } from './site-shell.mjs';

// Sent to the browser. Warm the HTTP cache without executing another page or
// creating a second app. Navigation never waits for this optional work.
function prefetchTabs(tabs, shouldLoad) {
  let queued;
  // 只記住本分頁近期載入成功的公開路徑。正式導覽和啟動時的預載仍由瀏覽器處理。
  const key = 'damage-calculator.tab-prefetch.v1';
  let since, ready, pendingLinks = 0;
  function startBatch() {
    since = Date.now();
    ready = new Set();
    try {
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (Number.isFinite(saved?.time) && since >= saved.time && since - saved.time < 120000 && Array.isArray(saved.paths)) {
        since = saved.time;
        ready = new Set(saved.paths);
      }
    } catch { /* 停用儲存時只在本頁去重。 */ }
    queued = new Set([...document.querySelectorAll('link[rel="modulepreload"],link[rel="preload"]')].map(link => link.href));
  }
  function releaseHint(event) {
    this.remove();
    if (event.type === 'load') ready.add(new URL(this.href).pathname);
    if (--pendingLinks) return;
    // 當前頁的必要資源也會出現在其他頁的預取清單中。只採用已完成的成功回應。
    if (location.pathname.endsWith('/') && !location.search) ready.add(location.pathname);
    for (const entry of performance.getEntriesByType?.('resource') ?? []) {
      if (entry.responseStatus === 200 && queued.has(entry.name)) ready.add(new URL(entry.name).pathname);
    }
    try { sessionStorage.setItem(key, JSON.stringify({ time: since, paths: [...ready] })); } catch {}
  }
  function missing(url) {
    return !queued.has(url.href) && !ready.has(url.pathname);
  }
  let entryReady = document.readyState === 'complete';
  let waitingForEntry = false;
  const targeted = new Set();
  function canPrefetch() {
    const connection = navigator.connection;
    return document.visibilityState === 'visible' && !connection?.saveData && !/2g|3g/.test(connection?.effectiveType);
  }
  function prefetch(paths) {
    for (const href of paths) {
      const url = new URL(href, document.baseURI);
      if (!missing(url)) continue;
      queued.add(url.href);
      pendingLinks++;
      const link = document.createElement('link');
      link.rel = 'prefetch';
      link.href = href;
      link.onload = link.onerror = releaseHint;
      document.head.append(link);
    }
  }
  function warm(routes, documentsOnly = false) {
    if (!canPrefetch()) return;
    if (!queued) startBatch();
    prefetch(routes);
    if (documentsOnly) return;
    for (const route of routes) {
      targeted.add(route);
      const { assets, optional } = tabs[route];
      prefetch(assets);
      for (const { key, flag, files } of optional) {
        if (shouldLoad(key, flag)) prefetch(files);
      }
    }
  }
  // 已預取網頁時，滑鼠指向或鍵盤聚焦仍要補齊該頁的樣式、程式和資料。
  function intent(event) {
    const tab = event.target.closest?.('.site-tabs a:not([aria-current])');
    if (!tab) return;
    const route = tab.getAttribute('href');
    if (!targeted.has(route) && Object.hasOwn(tabs, route)) warm([route]);
  }
  function finish() {
    if (document.visibilityState !== 'visible') {
      document.addEventListener('visibilitychange', schedule, { once: true });
      return;
    }
    // 主要程式尚未載入時，只取其他頁的 HTML。
    if (!entryReady) {
      warm(Object.keys(tabs), true);
      waitingForEntry = true;
      return;
    }
    document.removeEventListener('pointerover', intent);
    document.removeEventListener('focusin', intent);
    warm(Object.keys(tabs));
    if (!queued) return;
    // 首次配裝可能在預取結束後才存入。只在仍缺檔案的分頁上重新確認。
    for (const tab of document.querySelectorAll('.site-tabs a:not([aria-current])')) {
      const route = tab.getAttribute('href');
      if (!Object.hasOwn(tabs, route)) continue;
      let pending = tabs[route].optional.filter(group =>
        group.files.some(path => missing(new URL(path, document.baseURI))));
      if (!pending.length) continue;
      function retry() {
        if (!canPrefetch()) return;
        pending = pending.filter(({ key, flag, files }) => {
          if (!shouldLoad(key, flag)) return true;
          prefetch(files);
          return false;
        });
        if (!pending.length) {
          tab.removeEventListener('pointerenter', retry);
          tab.removeEventListener('focus', retry);
        }
      }
      tab.addEventListener('pointerenter', retry);
      tab.addEventListener('focus', retry);
    }
  }
  function schedule() {
    if (window.requestIdleCallback) requestIdleCallback(finish);
    else setTimeout(finish, 200);
  }
  // 不必等待主題選單和圖片。若錯過入口腳本的載入事件，整頁載入時仍可接手。
  function onLoad(event) {
    if (event.currentTarget === document && !event.target.matches?.('script[type="module"][src]')) return;
    document.removeEventListener('load', onLoad, true);
    removeEventListener('load', onLoad);
    entryReady = true;
    if (waitingForEntry) schedule();
  }
  if (!entryReady) {
    document.addEventListener('load', onLoad, true);
    addEventListener('load', onLoad);
  }
  document.addEventListener('pointerover', intent);
  document.addEventListener('focusin', intent);
  schedule();
}

// Only small, self-contained page styles can travel with the HTML. Shared
// styles keep their independent URL and relative resources keep their base.
function inlinePageStyles({ files, manifest }, current) {
  manifest.css = manifest.css.filter(({ path }) => {
    const bytes = files.get(path);
    if (!bytes || bytes.length > 8192 || manifest.css.filter(item => item.path === path).length !== 1) return true;
    const users = [...current].filter(([, paths]) => paths.has(path));
    if (users.length !== 1) return true;
    const [[page, paths]] = users;
    const css = bytes.toString();
    if (/<\/style|@(?:import|charset|namespace)|(?:url|image-set)\s*\(/i.test(css)) return true;
    const html = files.get(page).toString();
    const href = (page === 'index.html' ? './' : '../') + path;
    const link = `<link rel="stylesheet" href="${href}" />`;
    if (!html.includes(link) || html.split(href).length !== 2) return true;
    // Discover linked CSS first, then the entry and data before parsing the
    // inline sheet. Never move a rule across another style in the cascade.
    const tail = html.slice(html.indexOf(link) + link.length).split('</head>')[0];
    const style = `<style data-page-style>${css}</style>`;
    const result = /<style\b|<link\b[^>]*rel="stylesheet"/i.test(tail)
      ? html.replace(link, () => style)
      : html.replace(link, '').replace('</head>', () => style + '</head>');
    files.set(page, Buffer.from(result));
    paths.delete(path);
    files.delete(path);
    delete manifest.files[path];
    return false;
  });
}

// Read the actual startup links after URL sharing, before optional themes.
// Template contents (workers, optional references, etc.) stay out by default.
export function preparePageResources(optimized) {
  const { files } = optimized;
  const pages = pagePaths.map(source => source.replace(/^features\//, ''));
  const optional = new Map();
  const current = new Map();
  for (const page of pages) {
    const doc = JSDOM.fragment(files.get(page).toString());
    const paths = node => [...node.querySelectorAll('link[rel="stylesheet"]:not([disabled]),link[rel="modulepreload"],link[rel="preload"][as="fetch"]')]
      .map(link => posix.join(posix.dirname(page), link.getAttribute('href')));
    const required = new Set(paths(doc));
    current.set(page, required);
    optional.set(page, [...doc.querySelectorAll('template[data-storage-key]')].map(template => ({
      key: template.dataset.storageKey, flag: template.dataset.openFlag, files: paths(template.content),
    })));
  }
  inlinePageStyles(optimized, current);
  for (const page of pages) {
    const paths = [...current.get(page), ...optional.get(page).flatMap(group => group.files)];
    for (const path of paths) if (!files.has(path)) throw new Error('Missing tab asset: ' + path);
  }
  for (const page of pages) {
    const prefix = page === 'index.html' ? './' : '../';
    const tabs = {};
    const missing = paths => [...paths].filter(path => !current.get(page).has(path)).map(path => prefix + path);
    for (const other of pages) {
      if (other === page) continue;
      const route = prefix + other.slice(0, -'index.html'.length);
      tabs[route] = {
        assets: missing(current.get(other)),
        optional: optional.get(other).map(group => ({ ...group, files: missing(group.files) })).filter(group => group.files.length),
      };
    }
    const args = JSON.stringify(tabs).replaceAll('<', '\\u003c');
    const { code } = transformSync(`(${prefetchTabs})(${args}, ${needsPreload})`, { target: 'es2022', minify: true });
    // 這段程式只依賴前面的預載連結。讓瀏覽器能在樣式下載期間利用空檔。
    const script = `<script type="module" id="tab-prefetch" async>${code}</script>`;
    const html = files.get(page).toString().replace(/<script type="module" src=|<\/head>/, anchor => script + '\n' + anchor);
    files.set(page, Buffer.from(html));
  }
}

// Only the integrated deployment shares URLs. The standalone Buff output is untouched.
export function shareSimulatorCss(optimized) {
  const prefix = 'buff-simulator/';
  const manifestPath = prefix + 'asset-manifest.json';
  const manifest = JSON.parse(optimized.files.get(manifestPath));
  let html = optimized.files.get(prefix + 'index.html').toString();
  const source = 'site-shell.css';
  const shared = optimized.manifest.css.find(item => item.source === source);
  const local = manifest.css.find(item => item.source === source);
  if (!shared || !local) throw new Error(`Inconsistent shared stylesheet: ${source}`);
  const css = optimized.files.get(prefix + local.path);
  if (!css || !Buffer.from(css).equals(Buffer.from(optimized.files.get(shared.path)))) {
    throw new Error(`Shared stylesheet content differs: ${source}`);
  }
  const reference = `href="./${local.path}"`;
  if (html.split(reference).length !== 2) throw new Error(`Unexpected Buff stylesheet reference: ${source}`);
  html = html.replace(reference, `href="../${shared.path}"`);
  optimized.files.delete(prefix + local.path);
  delete manifest.files[local.path];
  local.path = '../' + shared.path;
  const bytes = Buffer.from(html);
  optimized.files.set(prefix + 'index.html', bytes);
  manifest.files['index.html'] = { bytes: bytes.length, hash: contentHash(bytes) };
  optimized.files.set(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
}

// 頁首先顯示，工具樣式仍從 head 開始下載，套用時保留原有順序。
function showHeaderFirst(html, headerCss) {
  const boundary = '</header>';
  const end = html.indexOf('</head>');
  const styles = [];
  const head = html.slice(0, end).replace(/<link (?:disabled )?rel="stylesheet"[^>]*>|<style data-page-style>[\s\S]*?<\/style>/g, tag => {
    // 主題選單的樣式仍從 head 預載，但不讓它中斷工具區 HTML 的解析。
    styles.push(tag.includes(' data-theme-style ') ? tag.replace('<link ', '<link media="not all" ') : tag);
    return tag.startsWith('<link rel=') ? tag.replace('rel="stylesheet"', 'rel="preload" as="style"') : '';
  });
  if (!styles.length || !html.includes('<header class="site-header">')) throw Error('找不到頁首或工具樣式');
  return head + '<style data-header-style>' + headerCss + '</style>'
    + html.slice(end).replace(boundary, () => boundary + styles.join(''));
}

// Only enabled themes contribute assets. Decorations stay dormant until selected.
export async function integrateThemes(root, optimized, catalog) {
  const themes = catalog ?? await loadThemes(root);
  const shell = await readFile(join(root, 'frontend/site-shell.css'), 'utf8');
  const header = shell.match(/\/\* header:start \*\/([\s\S]*?)\/\* header:end \*\//)?.[1];
  const headerCss = header && minifyCss(header);
  if (!headerCss || /<\/style|@import|url\s*\(/i.test(headerCss)) throw Error('請檢查共用頁首的樣式區段');
  const sheets = [];
  const emit = (name, ext, bytes) => {
    const path = `assets/${name}-${contentHash(bytes)}.${ext}`;
    optimized.files.set(path, bytes);
    optimized.manifest.files[path] = { bytes: bytes.length, hash: contentHash(bytes) };
    return path;
  };
  let styles, script, bootstrap;
  if (themes.length) {
    const source = name => readFile(join(root, 'theme-preview', name), 'utf8');
    let css = await source('themes.css');
    for (const theme of themes) {
      const card = emit('theme-card-' + theme.id, 'svg', theme.card);
      css += '\n' + theme.css.replaceAll('__ID__', theme.id);
      css += `\n.theme-card-${theme.id} .theme-card-art{background-image:url('./${card.slice('assets/'.length)}')}`;
      if (theme.effects) {
        const path = emit(theme.id + '-effects', 'css', Buffer.from(minifyCss(theme.effects)));
        sheets.push({ id: theme.id, path });
      }
    }
    styles = emit('themes', 'css', Buffer.from(minifyCss(css)));
    const scripts = await themeScripts(await source('themes.js'), themes, sheets);
    bootstrap = scripts.bootstrap;
    script = emit('themes', 'js', Buffer.from(scripts.controller));
  }
  for (const source of pagePaths) {
    const page = source.replace(/^features\//, '');
    const prefix = page === 'index.html' ? './' : '../';
    let html = optimized.files.get(page).toString();
    if (/data-theme-sheet|theme-control:start/.test(html)) throw Error('主題樣式由建置自動加入，請移除重複連結 ' + page);
    if (themes.length) {
      const links = sheets.map(({ id, path }) =>
        `<link disabled rel="stylesheet" href="${prefix}${path}" media="not all" data-theme-sheet="${id}" />`).join('');
      const firstStyle = html.search(/<link\b[^>]*rel="stylesheet"|<style data-page-style>/);
      if (firstStyle < 0) throw Error('Missing base stylesheet: ' + page);
      html = html.slice(0, firstStyle) + bootstrap[prefix] + html.slice(firstStyle);
      html = html.replace('</head>', `<!-- theme-control:start -->${links}<link rel="stylesheet" data-theme-style href="${prefix}${styles}"><script defer src="${prefix}${script}"></script><!-- theme-control:end -->\n</head>`);
    }
    if (html.includes('id="tab-prefetch"')) html = showHeaderFirst(html, headerCss);
    const bytes = Buffer.from(html);
    optimized.files.set(page, bytes);
    if (page === 'buff-simulator/index.html') {
      const manifestPath = 'buff-simulator/asset-manifest.json';
      const manifest = JSON.parse(optimized.files.get(manifestPath));
      manifest.files['index.html'] = { bytes: bytes.length, hash: contentHash(bytes) };
      optimized.files.set(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
    } else {
      optimized.manifest.files[page] = { bytes: bytes.length, hash: contentHash(bytes) };
    }
  }
}
