import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { transform } from 'esbuild';

// Folder IDs remain stable when a displayed name changes.
export async function loadThemes(root) {
  const base = join(root, 'theme-preview', 'themes');
  const entries = await readdir(base, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const themes = [];
  for (const folder of entries) {
    if (!folder.isDirectory() || folder.name.startsWith('.')) continue;
    const id = folder.name;
    if (!/^[a-z][a-z0-9-]*$/.test(id)) throw Error('主題資料夾名稱請使用英文小寫開頭及英文小寫、數字或連字號。請檢查 ' + id);
    const dir = join(base, id);
    const { 名稱: name, 順序: order, 分組, 啟用: enabled } = JSON.parse(await readFile(join(dir, 'theme.json'), 'utf8'));
    if (enabled === false) continue;
    const group = 分組 === '基本' ? 'basic' : 分組 === '配色' ? 'palette' : null;
    if (!group || typeof name !== 'string' || !name.trim() || !Number.isSafeInteger(order) || enabled !== true)
      throw Error('請檢查 ' + id + '/theme.json 的名稱、順序、分組及啟用設定。');
    const css = await readFile(join(dir, 'theme.css'), 'utf8');
    const card = await readFile(join(dir, 'card.svg'));
    const effects = (await readdir(dir)).includes('effects.css') ? await readFile(join(dir, 'effects.css'), 'utf8') : '';
    themes.push({ id, name, group, order, css, card, effects });
  }
  return themes.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id, 'en'));
}

// The first enabled theme is the fallback.
function createThemePreferences(themes) {
  const key = 'damage-calculator-preview-theme';
  const valid = value => themes.some(theme => theme.id === value);
  const requested = new URL(location.href).searchParams.get('preview-theme');
  const read = name => { try { return window[name].getItem(key); } catch { return null; } };
  const save = (value, local = read('localStorage')) => {
    try {
      if (local !== value) window.localStorage.setItem(key, value);
      return 'local';
    } catch {}
    try {
      if (window.sessionStorage.getItem(key) !== value) window.sessionStorage.setItem(key, value);
      return 'session';
    } catch {}
    return 'page';
  };
  const local = read('localStorage');
  const preferred = valid(requested) ? requested : local;
  const fallback = valid(preferred) ? preferred : read('sessionStorage');
  const selected = valid(fallback) ? fallback : themes[0].id;
  function applyPalette(value) {
    const theme = themes.find(theme => theme.id === value);
    const data = document.documentElement.dataset;
    data.siteTheme = value;
    if (theme.group === 'palette') data.previewTheme = value;
    else delete data.previewTheme;
    return theme;
  }
  function applySheets(value, initial = false) {
    const sheets = document.querySelectorAll('link[data-theme-sheet]');
    let selectedSheet;
    for (const sheet of sheets) {
      const active = sheet.dataset.themeSheet === value;
      if (initial && active) {
        selectedSheet = sheet;
        sheet.setAttribute('blocking', 'render');
      }
      const media = active ? 'all' : 'not all';
      if (sheet.media !== media) sheet.media = media;
      if (active) sheet.removeAttribute('disabled');
    }
    return selectedSheet;
  }
  // Listen immediately so a change in another tab during page load is preserved.
  const state = { themes, selected, persistence: save(selected, local), select };
  const reveal = () => document.documentElement.removeAttribute('data-wait-theme');
  // 監聽實際樣式表，略過 head 裡同網址的預載提示。快取命中時也可能先於選單程式完成。
  function themeStyleReady(event) {
    const link = event.target;
    if (!link.matches?.('link[rel="stylesheet"][data-theme-style]')) return;
    document.removeEventListener('load', themeStyleReady, true);
    document.removeEventListener('error', themeStyleReady, true);
    if (event.type === 'load') link.media = 'all';
    else state.styleFailed = true;
    state.onStyleReady?.();
    delete state.onStyleReady;
  }
  function select(value, persist = true) {
    reveal();
    applyPalette(value);
    applySheets(value);
    state.selected = value;
    state.persistence = persist ? save(value) : 'local';
    state.onChange?.();
  }
  // On parser startup the optional sheets follow the base styles. Start only
  // the selected download now, without changing its position in the cascade.
  const href = applyPalette(selected).sheet;
  // 自訂配色與特效等樣式到齊再顯示，避免先閃過預設配色。
  if (document.readyState === 'loading') {
    document.addEventListener('load', themeStyleReady, true);
    document.addEventListener('error', themeStyleReady, true);
    if (href || document.documentElement.dataset.previewTheme) document.documentElement.setAttribute('data-wait-theme', '');
    document.addEventListener('readystatechange', () => {
      const effect = applySheets(state.selected, true);
      function showPage() {
        if (!state.styleFailed && document.documentElement.dataset.previewTheme
          && document.querySelector('link[data-theme-style][media="not all"]')) state.onStyleReady = reveal;
        else reveal();
      }
      if (!effect || effect.sheet) return showPage();
      effect.addEventListener('load', showPage, { once: true });
      effect.addEventListener('error', showPage, { once: true });
    }, { once: true });
  }
  if (href && !applySheets(selected, true)) {
    const link = document.createElement('link');
    link.rel = 'preload';
    link.setAttribute('as', 'style');
    link.href = href;
    document.head.append(link);
  }
  if (!valid(requested)) addEventListener('storage', event => {
    if (event.key !== key || !valid(event.newValue)) return;
    try { if (event.storageArea !== window.localStorage) return; } catch { return; }
    select(event.newValue, false);
  });
  return state;
}

export async function themeScripts(source, themes, sheets) {
  const options = { target: 'es2022', minify: true, charset: 'utf8' };
  const bootstrap = async prefix => {
    const catalog = themes.map(({ id, name, group }) => {
      const effect = sheets.find(sheet => sheet.id === id);
      return { id, name, group, sheet: effect && prefix + effect.path };
    });
    const data = JSON.stringify(catalog).replaceAll('<', '\\u003c');
    const init = `document.siteThemePreferences = (${createThemePreferences.toString()})(${data});`;
    const { code } = await transform(init, options);
    return `<!-- theme-bootstrap:start --><script>${code}</script><!-- theme-bootstrap:end -->`;
  };
  const [home, tool, controller] = await Promise.all([bootstrap('./'), bootstrap('../'), transform(source, options)]);
  return { bootstrap: { './': home, '../': tool }, controller: controller.code };
}
