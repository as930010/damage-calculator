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
  const sheets = document.querySelectorAll('link[data-theme-sheet]');
  function apply(value, initial = false) {
    const data = document.documentElement.dataset;
    data.siteTheme = value;
    if (themes.find(theme => theme.id === value).group === 'palette') data.previewTheme = value;
    else delete data.previewTheme;
    for (const sheet of sheets) {
      const active = sheet.dataset.themeSheet === value;
      if (initial && active) sheet.setAttribute('blocking', 'render');
      const media = active ? 'all' : 'not all';
      if (sheet.media !== media) sheet.media = media;
      if (active) sheet.removeAttribute('disabled');
    }
  }
  // Listen immediately so a change in another tab during page load is preserved.
  const state = { themes, selected, persistence: save(selected, local), select };
  function select(value, persist = true) {
    apply(value);
    state.selected = value;
    state.persistence = persist ? save(value) : 'local';
    state.onChange?.();
  }
  apply(selected, true);
  if (!valid(requested)) addEventListener('storage', event => {
    if (event.key !== key || !valid(event.newValue)) return;
    try { if (event.storageArea !== window.localStorage) return; } catch { return; }
    select(event.newValue, false);
  });
  return state;
}

export async function themeScripts(source, themes) {
  const catalog = JSON.stringify(themes.map(({ id, name, group }) => ({ id, name, group }))).replaceAll('<', '\\u003c');
  const init = `document.siteThemePreferences = (${createThemePreferences.toString()})(${catalog});`;
  const options = { target: 'es2022', minify: true, charset: 'utf8' };
  const [bootstrap, controller] = await Promise.all([transform(init, options), transform(source, options)]);
  return {
    bootstrap: `<!-- theme-bootstrap:start --><script>${bootstrap.code}</script><!-- theme-bootstrap:end -->`,
    controller: controller.code,
  };
}
