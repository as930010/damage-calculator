import { loadThemes, themeScripts } from './theme-resources.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contentHash, minifyCss } from './production-assets.mjs';
import { pagePaths } from './site-shell.mjs';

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

// Only enabled themes contribute assets. Decorations stay dormant until selected.
export async function integrateThemes(root, optimized, catalog) {
  const themes = catalog ?? await loadThemes(root);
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
    const scripts = await themeScripts(await source('themes.js'), themes);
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
      const lastStyle = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].at(-1);
      if (!lastStyle) throw Error('Missing base stylesheet: ' + page);
      const offset = lastStyle.index + lastStyle[0].length;
      html = html.slice(0, offset) + links + bootstrap + html.slice(offset);
      const priority = page === 'buff-simulator/index.html' ? ' fetchpriority="high"' : '';
      html = html.replace('</head>', `<!-- theme-control:start --><link rel="stylesheet" href="${prefix}${styles}"><script defer${priority} src="${prefix}${script}"></script><!-- theme-control:end -->\n</head>`);
    }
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
