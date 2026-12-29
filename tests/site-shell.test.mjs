import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { pagePaths, releaseHistory, renderSitePage } from '../scripts/site-shell.mjs';

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
const shell = '<!-- site-header --><main>內容</main><!-- site-footer -->';
const row = '<li><time datetime="2026-02-28">2026-02-28</time><strong>v9.01.02</strong><p>測試</p></li>';
const home = '<ol class="site-release-list">' + row + row.replace('01.02', '01.01') + '</ol><!-- site-support -->' + shell;

test('共用模板使用首頁首筆紀錄同步四頁，保留原有紀錄及文字', () => {
  const [latest, previous] = releaseHistory(home);
  assert.equal(latest.html, row);
  assert.equal(previous.version, 'v9.01.01');
  assert.equal(pagePaths.length, 4);
  for (const path of pagePaths) {
    const html = renderSitePage(path, path === 'index.html' ? home : shell, latest);
    assert.ok(html.includes('<main>內容</main>'));
    assert.match(html, /<bdi>v9\.01\.02<\/bdi>/);
    assert.ok(html.endsWith('<time datetime="2026-02-28">2026-02-28</time></span></footer>'));
    assert.doesNotMatch(html, /<!-- site-/);
    if (path === 'index.html') assert.deepEqual(releaseHistory(html).map(item => item.html), [row, previous.html]);
  }
});

test('共用模板拒絕缺漏或重複的插入點', () => {
  const latest = releaseHistory(home)[0];
  for (const marker of ['<!-- site-header -->', '<!-- site-footer -->', '<!-- site-support -->']) {
    for (const replacement of ['', marker + marker]) {
      assert.throws(() => renderSitePage('index.html', home.replace(marker, replacement), latest), /唯一/);
    }
  }
});

test('四頁保留三位數版本尾碼，拒絕不合規的位數', () => {
  const latest = releaseHistory(home)[0];
  for (const path of pagePaths) {
    const source = path === 'index.html' ? home : shell;
    const page = renderSitePage(path, source, { ...latest, version: 'v6.05.102' });
    assert.ok(page.includes('<bdi>v6.05.102</bdi>'));
  }
  for (const version of ['v6.5.102', 'v6.05.1', 'v6.05.1000', 'v6.05.10a']) {
    assert.throws(() => renderSitePage(pagePaths[1], shell, { ...latest, version }), /版本/);
  }
});

test('無紀錄、版本格式錯誤、日期無效或不一致時停止建置', () => {
  assert.throws(() => releaseHistory(shell), /更新紀錄/);
  const latest = releaseHistory(home)[0];
  for (const change of [{ version: 'v9.1' }, { text: '2026-02-27' }, { date: '2026-02-30', text: '2026-02-30' }]) {
    assert.throws(() => renderSitePage(pagePaths[1], shell, { ...latest, ...change }), /版本|日期/);
  }
});

test('Pages 先完成所有正式測試，再上傳獨立網站目錄', async () => {
  const workflow = await read('.github/workflows/pages.yml');
  const scripts = JSON.parse(await read('package.json')).scripts;
  const [beforeUpload, afterUpload] = workflow.split('uses: actions/upload-pages-artifact@');
  const steps = Array.from(beforeUpload.matchAll(/- run: pnpm run (test:[\w-]+)/g), m => m[1]);
  assert.deepEqual(steps.sort(), Object.keys(scripts).filter(key => key.startsWith('test:')).sort());
  assert.match(afterUpload, /path: site-dist\s+deploy:\s+needs: build/);
  const files = await readdir('site-dist', { recursive: true });
  for (const file of files) assert.doesNotMatch(file, /(^|[\\/])(?:scripts|tests|\.git)(?:[\\/]|$)|\.(?:cmd|ps1|bat)$/i);
});

test('四頁及遊戲資料的實際位元組符合建置清單，CI 保留提交識別', async () => {
  const main = JSON.parse(await read('site-dist/asset-manifest.json'));
  const buff = JSON.parse(await read('site-dist/buff-simulator/asset-manifest.json'));
  if (process.env.GITHUB_ACTIONS === 'true') assert.equal(main.commit, process.env.GITHUB_SHA);
  for (const path of [...pagePaths.map(p => p.replace(/^features\//, '')), main.data['data/game-data.json']]) {
    const entry = path === 'buff-simulator/index.html' ? buff.files['index.html'] : main.files[path];
    const bytes = await readFile('site-dist/' + path);
    assert.equal(entry.bytes, bytes.length, path);
    assert.equal(entry.hash, createHash('sha256').update(bytes).digest('hex').slice(0, 16), path);
  }
});
