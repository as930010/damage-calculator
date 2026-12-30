import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const navigation = [
  ['', '傷害計算機', '裝備試算'],
  ['ice-optimizer/', '冰裝最佳化<wbr>試算', '冰裝模擬'],
  ['transformation-score/', '屬性變換<wbr>評分', '屬性變換'],
  ['buff-simulator/', '隊伍增益<wbr>模擬', '隊伍增益'],
];
export const pagePaths = navigation.map(([route]) => route ? 'features/' + route + 'index.html' : 'index.html');

const developer = '開發者：八雲雲OuO';
const discord = 'Discord：yakumo_1231';
export const supportLinks = {
  payment: 'https://p.opay.tw/OMne8',
  qr: 'https://qr.opay.tw/e53MQ',
  qrImage: 'https://payment.opay.tw/Upload/TWQRSticker/20261213/1/2521711.png',
};

const check = (ok, reason) => { if (!ok) throw new Error(reason); };

function parseHome(html, compact = false) {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  try {
    const rows = dom.window.document.querySelectorAll('ol.site-release-list > li');
    check(rows.length, '找不到首頁更新紀錄。');
    const history = Array.from(rows, row => {
      const date = row.querySelector('time');
      const version = row.querySelector('strong')?.textContent.trim();
      const note = row.querySelector('p')?.textContent.trim();
      check(date && version && note, '首頁更新紀錄需包含時間、版本和更新內容。');
      const { startOffset, endOffset } = dom.nodeLocation(row);
      return { version, note, date: date.dateTime, text: date.textContent.trim(),
        html: html.slice(startOffset, endOffset), startOffset, endOffset };
    });
    // The release editor needs the original markup and offsets. Strip only
    // indentation between blocks in the built page, preserving inline text.
    if (compact) {
      const list = rows[0].parentElement;
      const template = dom.window.document.getElementById('workbench-template');
      const blocks = [list, ...rows];
      if (template) blocks.push(template.content, ...template.content.querySelectorAll('section, header, div, details'));
      for (const parent of blocks) {
        for (const node of [...parent.childNodes]) {
          if (node.nodeType === 3 && /^[\t\n\r ]*\n[\t\n\r ]*$/.test(node.data)) node.remove();
        }
      }
      const parts = [list, template].filter(Boolean).map(node => ({ ...dom.nodeLocation(node), markup: node.outerHTML }));
      for (const { startOffset, endOffset, markup } of parts.sort((a, b) => b.startOffset - a.startOffset)) {
        html = html.slice(0, startOffset) + markup + html.slice(endOffset);
      }
    }
    return { history, html };
  } finally { dom.window.close(); }
}

export function releaseHistory(html) {
  return parseHome(html).history;
}

function header(current) {
  const links = navigation.map(([route, label, mobile], i) => {
    const href = i === current ? './' : (current === 0 ? './' : '../') + route;
    return `<a href="${href}"${i === current ? ' aria-current="page"' : ''}><span class="nav-label">${label}</span><span class="nav-mobile">${mobile}</span></a>`;
  }).join('');
  const liveDot = current === 0 ? '<span class="live-dot" aria-label="計算工具已就緒"></span>' : '';
  return `<header class="site-header">
        <div class="site-developer" aria-label="開發者資訊"><span class="developer-desktop">${developer}</span><span class="developer-desktop">${discord}</span><span class="developer-desktop">E-Mail：as930010@gmail.com</span><span class="developer-support">有任何問題回報或建議歡迎透過Discord訊息，也歡迎各類贊助支持</span><span class="developer-mobile"><span>${developer}</span><span>${discord}</span></span>
        </div>
        <div class="site-header-support" role="group" aria-label="支持開發">
          <div class="site-header-support-copy">
            <span><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/></svg>支持開發</span>
            <a class="site-header-support-payment" href="${supportLinks.payment}" target="_blank" rel="noopener noreferrer">透過歐付寶贊助<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg></a>
          </div>
          <a class="site-header-support-qr" href="${supportLinks.qr}" target="_blank" rel="noopener noreferrer" aria-label="手機掃碼贊助（另開分頁）">
            <img src="${supportLinks.qrImage}" alt="手機掃碼贊助" width="72" height="72" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
          </a>
        </div>
        <div class="site-nav-wrap"><nav class="site-tabs" aria-label="功能頁面">${links}</nav>${liveDot}</div>
      </header>`;
}

const creditSupport = `<section class="site-support" aria-labelledby="site-support-heading">
              <div class="site-support-copy">
                <h3 id="site-support-heading"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/></svg>支持開發</h3>
                <p class="site-support-description">如果計算機有幫助，歡迎贊助支持，讓工具持續維護更新。</p>
                <a class="site-support-button" href="${supportLinks.payment}" target="_blank" rel="noopener noreferrer">透過歐付寶贊助<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg></a>
                <p class="site-support-service">由歐付寶 O'Pay 提供付款服務・另開分頁</p>
              </div>
              <figure class="site-support-qr">
                <a href="${supportLinks.qr}" target="_blank" rel="noopener noreferrer" aria-label="手機掃碼贊助，或開啟歐付寶 QR 付款頁面（另開分頁）">
                  <span class="site-support-qr-image"><img src="${supportLinks.qrImage}" alt="歐付寶贊助付款 QR Code" width="181" height="181" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>
                  <span class="site-support-qr-label">手機掃碼贊助 ↗</span>
                </a>
                <figcaption>圖片未顯示？點上方文字</figcaption>
              </figure>
            </section>`;

export function checkReleaseVersion(version) {
  check(/^v\d+\.\d{2}\.\d{2,3}$/.test(version),
    '版本號請以 v 開頭，中段用兩位數，尾碼用兩或三位數，例如 v6.05.09 或 v6.05.102。');
}

export function renderSitePage(path, source, { version, date, text }) {
  const current = pagePaths.indexOf(path);
  check(current >= 0, '未知的功能頁面 ' + path);
  checkReleaseVersion(version);
  check(date === text && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date, '首頁最新紀錄日期無效或不一致。');
  const footer = `<footer class="site-footer"><span class="footer-product">裝備傷害計算機</span><span class="footer-version">版本 <bdi>${version}</bdi></span><span class="footer-updated">更新日期：<time datetime="${date}">${date}</time></span></footer>`;
  function insert(name, html) {
    const marker = '<!-- site-' + name + ' -->';
    check(source.split(marker).length === 2, path + ' 需有唯一的 ' + marker);
    source = source.replace(marker, () => html);
  }
  insert('header', header(current));
  insert('footer', footer);
  if (current === 0) insert('support', creditSupport);
  return source;
}

// Each build reads multiple pages. Reuse only the last unchanged homepage,
// without retaining its JSDOM document or masking edits between calls.
let cachedHome;
export async function readSitePage(path = 'index.html') {
  const home = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  if (cachedHome?.source !== home) {
    const { history, html } = parseHome(home, true);
    cachedHome = { source: home, html, latest: history[0] };
  }
  const { html, latest } = cachedHome;
  const source = path === 'index.html' ? html : await readFile(new URL('../' + path, import.meta.url), 'utf8');
  return renderSitePage(path, source, latest);
}
