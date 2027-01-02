import { loadThemes, themeScripts } from './theme-resources.mjs';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { JSDOM } from 'jsdom';
import { transformSync } from 'esbuild';
import { contentHash, minifyCss, needsPreload } from './production-assets.mjs';
import { pagePaths } from './site-shell.mjs';

// Sent to the browser. Warm the HTTP cache without executing another page or
// creating a second app. Navigation never waits for this optional work.
function prefetchTabs(tabs, prefix, shouldLoad) {
  let rootPath, origin;
  const queued = new Set();
  const routes = Object.keys(tabs);
  const unconfirmed = new Set();
  // 建置時三個目的頁和所有資源都使用相同的網站相對路徑。
  const pathFor = href => rootPath + href.slice(prefix.length);
  // 只記住本分頁近期載入成功的公開路徑。正式導覽和啟動時的預載仍由瀏覽器處理。
  const key = 'damage-calculator.tab-prefetch.v1';
  let since, ready, savedSize, pendingLinks = 0;
  function readReady() {
    since = Date.now();
    ready = undefined;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (Number.isFinite(saved?.time) && since >= saved.time && since - saved.time < 120000 && Array.isArray(saved.paths)) {
        since = saved.time;
        ready = new Set(saved.paths);
      }
    } catch { /* 停用儲存時只在本頁去重。 */ }
    ready ??= new Set();
    savedSize = ready.size;
  }
  function startBatch() {
    const root = new URL(prefix, document.baseURI);
    rootPath = root.pathname;
    origin = root.origin;
    readReady();
    collectPreloads();
    addEventListener('pagehide', saveReady);
    // 非同步腳本和預取可能早於導覽列。解析完成後再同步尚未出現的連結。
    if (!bindTabs()) document.addEventListener('readystatechange', bindTabs, { once: true });
  }
  function trackPreload(link) {
    const href = link.getAttribute('href');
    if (href?.startsWith(prefix)) {
      const path = pathFor(href);
      if (!ready.has(path)) unconfirmed.add(origin + path);
      return;
    }
    const url = link.href;
    if (url.startsWith(origin + rootPath) && !ready.has(url.slice(origin.length))) unconfirmed.add(url);
  }
  // 破防與手動引用可能分兩次啟動。範本移出後才登記已使用的預載連結。
  let nextBridge = 'beneficiary-preloads';
  function trackBridge() {
    if (!nextBridge) return;
    const template = document.getElementById(nextBridge);
    if (!template) {
      if (document.readyState !== 'loading') nextBridge = '';
      return;
    }
    if (template.content.childElementCount) return;
    for (let link = template.nextElementSibling; link; link = link.nextElementSibling) {
      if (link.rel === 'modulepreload' || link.rel === 'preload') trackPreload(link);
    }
    const validation = document.getElementById('beneficiary-validation-preloads');
    nextBridge = validation?.content.childElementCount ? validation.id : '';
  }
  function bindTabs() {
    const nav = intentRoot === document ? document.getElementsByClassName('site-tabs')[0] : intentRoot;
    let bound = 0;
    for (const link of nav?.getElementsByTagName('a') ?? []) {
      if (link.hasAttribute('aria-current')) continue;
      const route = link.getAttribute('href');
      if (!Object.hasOwn(tabs, route)) continue;
      bound++;
      const tab = tabs[route];
      tab.link = link;
      if (ready) link.toggleAttribute('data-tab-prefetch', !!tab.pending || ready.has(pathFor(route)));
    }
    return document.readyState !== 'loading' || bound === routes.length;
  }
  function releaseHint(event) {
    this.remove();
    const success = event.type === 'load';
    const href = this.getAttribute('href');
    if (success) {
      ready.add(pathFor(href));
      queued.delete(href);
    }
    if (href.endsWith('/')) {
      const tab = tabs[href];
      tab.pending = false;
      tab.link?.toggleAttribute('data-tab-prefetch', success || ready.has(pathFor(href)));
    }
    if (--pendingLinks) return;
    saveReady();
  }
  function confirmPreloads(entries) {
    for (const entry of entries) {
      if (entry.responseStatus !== 200 || !unconfirmed.delete(entry.name)) continue;
      ready.add(entry.name.slice(origin.length));
      if (!unconfirmed.size) break;
    }
  }
  function resumeBatch() {
    // 其他頁可能已載入選用模組。沿用同一分頁的最新紀錄與原本期限。
    readReady();
    for (const url of unconfirmed) {
      if (ready.has(url.slice(origin.length))) unconfirmed.delete(url);
    }
    bindTabs();
  }
  function saveReady(event) {
    // 背景預取結束後仍可能引用首頁配裝，離頁前再登記這批共用檔案。
    if (event?.type === 'pagehide') trackBridge();
    // 當前頁的必要資源也會出現在其他頁的預取清單中。只採用已完成的成功回應。
    if (location.pathname.endsWith('/') && !location.search) ready.add(location.pathname);
    if (unconfirmed.size === 1 && performance.getEntriesByName) {
      const [url] = unconfirmed;
      confirmPreloads(performance.getEntriesByName(url, 'resource'));
    } else if (unconfirmed.size) {
      confirmPreloads(performance.getEntriesByType?.('resource') ?? []);
    }
    // 背景預取可能比本頁的預載先完成，切頁時再確認尚未收到成功回應的檔案。
    if (!nextBridge && !pendingStartup && !pendingLinks && !unconfirmed.size
      && !routes.some(route => tabs[route].assets || tabs[route].optional.length)) {
      removeEventListener('pagehide', saveReady);
    } else if (event?.persisted) {
      addEventListener('pageshow', resumeBatch, { once: true });
    }
    if (savedSize === ready.size) return;
    try {
      sessionStorage.setItem(key, JSON.stringify({ time: since, paths: [...ready] }));
      savedSize = ready.size;
    } catch {}
  }
  let pendingStartup = document.readyState === 'complete' ? 0 : 1;
  let waitingForStartup = false;
  function canPrefetch() {
    const connection = navigator.connection;
    return document.visibilityState === 'visible' && !connection?.saveData && !/2g|3g/.test(connection?.effectiveType);
  }
  // 已經備妥時不查畫面，也不再讀取配裝或技能面板的儲存設定。
  function prefetch(paths, condition) {
    for (const href of paths) {
      if (queued.has(href)) continue;
      const path = pathFor(href);
      if (ready.has(path) || unconfirmed.has(origin + path)) continue;
      if (condition) {
        if (!shouldLoad(condition.key, condition.flag, condition.pendingKey)) return false;
        condition = undefined;
      }
      queued.add(href);
      // 快速切頁時只留下已成功的項目，不等整批下載完，也不逐筆寫入。
      if (++pendingLinks === 1) addEventListener('pagehide', saveReady);
      const link = document.createElement('link');
      link.rel = 'prefetch';
      link.href = href;
      // 下載期間只讓一種預取機制工作。失敗時恢復瀏覽器的滑鼠停留預取。
      if (href.endsWith('/') && link.relList.supports?.('prefetch')) {
        tabs[href].pending = true;
        tabs[href].link?.setAttribute('data-tab-prefetch', '');
      }
      link.onload = link.onerror = releaseHint;
      document.head.append(link);
    }
    return true;
  }
  function stillPending(group) {
    return !prefetch(group.files, group);
  }
  function warm(routes, background = false) {
    if (!canPrefetch()) return;
    if (!ready) startBatch();
    prefetch(routes);
    // 首次預取時才知道哪些必要資料還在下載。使用者指定的分頁仍可優先載入。
    if (background && pendingStartup) return;
    trackBridge();
    for (const route of routes) {
      const tab = tabs[route];
      if (tab.assets) {
        prefetch(tab.assets);
        tab.assets = null;
      }
      tab.optional = tab.optional.filter(stillPending);
    }
  }
  // 第一次指向分頁時可能還在切換配裝。再次進入時只補缺少的選用檔案。
  function warmTarget(route) {
    const tab = tabs[route];
    if (tab.assets) warm([route]);
    else if (tab.optional.length && canPrefetch()) {
      trackBridge();
      tab.optional = tab.optional.filter(stillPending);
    }
  }
  function intent(event) {
    const tab = event.target.closest?.('.site-tabs a:not([aria-current])');
    if (!tab || (event.relatedTarget?.nodeType && tab.contains(event.relatedTarget))) return;
    const route = tab.getAttribute('href');
    if (Object.hasOwn(tabs, route)) warmTarget(route);
  }
  // 只在導覽列尚未出現時暫用整頁事件，避免工具區的移動與焦點切換反覆查找分頁。
  let intentRoot;
  function listenForTabs() {
    if (intentRoot) stopListening();
    intentRoot = document.getElementsByClassName('site-tabs')[0] ?? document;
    intentRoot.addEventListener('pointerover', intent);
    intentRoot.addEventListener('focusin', intent);
    if (intentRoot === document && document.readyState === 'loading') {
      document.addEventListener('readystatechange', listenForTabs, { once: true });
    }
  }
  function stopListening() {
    intentRoot.removeEventListener('pointerover', intent);
    intentRoot.removeEventListener('focusin', intent);
  }
  function finish() {
    if (document.visibilityState !== 'visible') {
      document.addEventListener('visibilitychange', schedule, { once: true });
      return;
    }
    warm(routes, true);
    if (pendingStartup) {
      waitingForStartup = true;
      return;
    }
    document.removeEventListener('readystatechange', listenForTabs);
    stopListening();
    // 其他頁都備妥時沒有預取完成事件，本頁剛載入的檔案仍要留給下一頁使用。
    if (ready && !pendingLinks) saveReady();
    // 慢速連線可能尚未執行 startBatch。恢復後只在使用者指定分頁時重試。
    if (!ready) {
      stopTrackingData();
      bindTabs();
    }
    for (const route of routes) {
      const target = tabs[route];
      const tab = target.link;
      if (!tab || (!target.assets && !target.optional.length)) continue;
      function retry() {
        warmTarget(route);
        if (!target.assets && !target.optional.length) {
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
  function startupFinished() {
    if (--pendingStartup === 0 && waitingForStartup) schedule();
  }
  function dataFinished() {
    this.onload = this.onerror = null;
    startupFinished();
  }
  // 不必等待主題選單和圖片。若錯過入口腳本的載入事件，整頁載入時仍可接手。
  function onLoad(event) {
    if (event.currentTarget === document && (event.target.type !== 'module' || event.target.tagName !== 'SCRIPT' || !event.target.hasAttribute('src'))) return;
    document.removeEventListener('load', onLoad, true);
    removeEventListener('load', onLoad);
    startupFinished();
  }
  if (pendingStartup) {
    document.addEventListener('load', onLoad, true);
    addEventListener('load', onLoad);
  }
  // 閒置前先記住已結束的預載，包含沒有下載紀錄的失敗請求。等確實需要預取才讀取連結。
  let finishedData = new WeakSet();
  function markFinished(event) {
    if (event.target.rel === 'preload') finishedData.add(event.target);
  }
  function stopTrackingData() {
    document.head.removeEventListener('load', markFinished, true);
    document.head.removeEventListener('error', markFinished, true);
    finishedData = null;
  }
  function collectPreloads() {
    // 建置把必要連結放在此腳本前面。稍後才加入的配裝引用由 trackBridge 處理。
    const script = document.getElementById('tab-prefetch');
    for (let link = script.previousElementSibling; link; link = link.previousElementSibling) {
      if (link.rel !== 'modulepreload' && link.rel !== 'preload') continue;
      trackPreload(link);
      // window.load 可能早於 JSON 完成。省流量模式結束後的手動預取不必等待。
      if (!finishedData || finishedData.has(link) || link.getAttribute('as') !== 'fetch' || link.getAttribute('fetchpriority') === 'low') continue;
      if (!performance.getEntriesByName || !link.relList.supports?.('preload')) continue;
      const entries = performance.getEntriesByName(link.href, 'resource');
      if (entries.length) {
        // 判斷啟動資料是否下載完畢時，一併記住已確認成功的網址。
        confirmPreloads(entries);
        continue;
      }
      pendingStartup++;
      link.onload = link.onerror = dataFinished;
    }
    stopTrackingData();
  }
  document.head.addEventListener('load', markFinished, true);
  document.head.addEventListener('error', markFinished, true);
  listenForTabs();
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
      key: template.dataset.storageKey, flag: template.dataset.openFlag, pendingKey: template.dataset.pendingKey,
      files: paths(template.content),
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
    const { code } = transformSync(`(${prefetchTabs})(${args}, "${prefix}", ${needsPreload})`, { target: 'es2022', minify: true });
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
    // 基本主題只需在背景載入選單。自訂配色由頁首的偏好程式提前載入同一份樣式。
    if (tag.includes(' data-theme-style ')) {
      styles.push(tag.replace('<link ', '<link media="not all" '));
      return '';
    }
    styles.push(tag);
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
    const scripts = await themeScripts(await source('themes.js'), themes, sheets, styles);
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
      html = html.replace('</head>', `<!-- theme-control:start -->${links}<link rel="stylesheet" id="site-theme-style" data-theme-style href="${prefix}${styles}"><script defer src="${prefix}${script}"></script><!-- theme-control:end -->\n</head>`);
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
