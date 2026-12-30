import { benefitAttributes, rankAttributeBenefits, type BenefitMode } from '../calculation/attribute-benefit.ts';
import type { LoadoutCalculationInput, LoadoutCalculationResult } from '../calculation/loadout-engine.ts';
import { bindDecimalInput } from './attribute-equivalence-ui.ts';
import type { AttributeMetadata } from './data.ts';

const preferenceKey = 'damage-calculator.attribute-benefit.v1';
const panelWidth = 240;
const panelHeight = 687;
const wideScreen = `(min-width: 1200px) and (min-height: ${panelHeight}px) and (hover: hover) and (pointer: fine)`;
type Position = { x: number; y: number };
type View = 'closed' | 'collapsed' | 'open';
type Preferences = { bounds: Position; mode: BenefitMode; value: string };
const defaults: Position = { x: 16, y: 116 };

function readPreferences(): Preferences {
  const initial: Preferences = { bounds: defaults, mode: 'added', value: '1' };
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? '{}');
    if (saved.mode === 'current') initial.mode = saved.mode;
    if (typeof saved.value === 'string' && readPoints(saved.value)) initial.value = saved.value;
    const position = saved.bounds;
    if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) {
      initial.bounds = { x: position.x, y: position.y };
    }
  } catch { /* Storage is optional. */ }
  return initial;
}

function readPoints(text: string) {
  if (!/^(?:\d+|\d*\.\d{1,3})$/.test(text)) return 0;
  const value = Number(text);
  return value > 0 && value <= 1_000 ? value : 0;
}

function fit(position: Position, viewportWidth: number, height: number): Position {
  const marginY = Math.min(12, (window.innerHeight - height) / 2);
  return {
    x: Math.max(12, Math.min(position.x, viewportWidth - panelWidth - 12)),
    y: Math.max(marginY, Math.min(position.y, window.innerHeight - height - marginY)),
  };
}

export function mountAttributeBenefit(metadata: readonly AttributeMetadata[],
  shortcut: HTMLButtonElement, configurationKey: () => string) {
  const preferences = readPreferences();
  const save = () => {
    try { localStorage.setItem(preferenceKey, JSON.stringify(preferences)); } catch { /* Session only. */ }
  };
  const media = window.matchMedia(wideScreen);
  const workArea = document.querySelector<HTMLElement>('.workbench .battle-panel')!;
  let view: View = 'closed';
  let automatic = true;
  const panel = document.createElement('section');
  panel.id = 'benefit-panel';
  panel.setAttribute('aria-labelledby', 'benefit-title');
  panel.innerHTML = `
    <div class="benefit-heading">
      <h2 id="benefit-title">屬性效益排行</h2>
      <button type="button" class="benefit-collapse" aria-controls="benefit-body"></button>
      <button type="button" class="benefit-close" title="關閉" aria-label="關閉屬性效益排行">×</button>
    </div>
    <div id="benefit-body">
      <div class="benefit-controls">
        <div class="benefit-mode">
          <select aria-label="效益模式"><option value="current">目前屬性</option><option value="added">新增屬性</option></select>
        </div>
        <label><input type="text" inputmode="decimal" autocomplete="off" aria-label="試算百分點" aria-describedby="benefit-status"><span>%</span></label>
      </div>
      <p id="benefit-status" role="status"></p>
      <div class="benefit-scroll" tabindex="0" aria-label="排行明細"></div>
    </div>`;
  shortcut.parentElement!.after(panel);
  const body = panel.querySelector<HTMLElement>('#benefit-body')!;
  const heading = panel.querySelector<HTMLElement>('.benefit-heading')!;
  const title = panel.querySelector<HTMLElement>('h2')!;
  const collapse = panel.querySelector<HTMLButtonElement>('.benefit-collapse')!;
  const mode = panel.querySelector('select')!;
  const field = panel.querySelector('input')!;
  const status = panel.querySelector<HTMLElement>('#benefit-status')!;
  const scroll = panel.querySelector<HTMLElement>('.benefit-scroll')!;
  // 窄螢幕和未完成配裝的首頁通常不會展開排行。
  function createRankingTable() {
    scroll.innerHTML = '<table><thead><tr><th scope="col">屬性名稱</th><th scope="col">傷害增幅</th></tr></thead><tbody></tbody></table>';
    const table = scroll.querySelector('tbody')!;
    const attributes = benefitAttributes(metadata);
    const rows = new Map(attributes.map(({ key, name }) => {
      const row = document.createElement('tr');
      row.dataset.benefitKey = key;
      const label = document.createElement('th');
      label.scope = 'row';
      label.textContent = name;
      row.append(label);
      return [key, { row, cell: row.insertCell() }];
    }));
    return { table, attributes, rows };
  }
  let rankingTable: ReturnType<typeof createRankingTable> | undefined;
  field.value = preferences.value;
  mode.value = preferences.mode;
  let input: LoadoutCalculationInput | undefined;
  let result: LoadoutCalculationResult | undefined;
  let lastConfiguration: string | undefined;
  let lastMode: BenefitMode | undefined;
  let lastPoints: number | undefined;
  const hasDamage = () => !!result && result.finalDamage.finalDamage > 0 && Number.isFinite(result.finalDamage.finalDamage);

  function render(newEvaluation = false) {
    if (view !== 'open') return;
    const points = readPoints(field.value);
    // 改試算百分點或排行模式時，主配裝沒有改變，不需重新序列化。
    const configuration = newEvaluation || lastConfiguration === undefined ? configurationKey() : lastConfiguration;
    if (configuration === lastConfiguration && preferences.mode === lastMode && points === lastPoints) return;
    lastConfiguration = configuration;
    lastMode = preferences.mode;
    lastPoints = points;
    const valid = hasDamage();
    field.setAttribute('aria-invalid', String(!points));
    status.textContent = !points ? '請輸入 0 至 1,000 的數值'
      : !valid ? '請先完成可計算傷害的配裝。'
      : preferences.mode === 'current' ? '當前數值相對於增加前的增幅' : `當前屬性+${points}%後的增幅`;
    const { table, attributes, rows } = rankingTable ??= createRankingTable();
    const ranking = rankAttributeBenefits(attributes, input, result, preferences.mode, points);
    for (const [index, { key, gainPct }] of ranking.entries()) {
      const { row, cell } = rows.get(key)!;
      const shown = gainPct?.toFixed(4);
      const text = shown === undefined ? '—' : (shown === '-0.0000' ? '0.0000' : shown) + '%';
      if (cell.textContent !== text) cell.textContent = text;
      const tone = !Number(shown) ? '' : Number(shown) > 0 ? 'positive' : 'negative';
      if (cell.className !== tone) cell.className = tone;
      if (!row.parentNode) table.append(row);
      else if (table.rows[index] !== row) table.insertBefore(row, table.rows[index]);
    }
  }

  bindDecimalInput(field, false, () => {
    if (readPoints(field.value)) preferences.value = field.value;
    render();
  }, true);
  field.addEventListener('change', save);
  mode.addEventListener('change', () => {
    preferences.mode = mode.value as BenefitMode;
    render();
    save();
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  });

  // Exclude the scrollbar without reading layout on every pointer move.
  const availableWidth = () => document.documentElement.getBoundingClientRect().width;
  let viewportWidth = window.innerWidth;
  let visibleHeight = panelHeight;
  function place(position: Position) {
    const point = fit(position, viewportWidth, visibleHeight);
    panel.style.left = point.x + 'px';
    panel.style.top = point.y + 'px';
    return point;
  }

  const controls = panel.querySelectorAll<HTMLElement>('button, input, select, .benefit-scroll');
  function layout() {
    const floating = media.matches;
    const expanded = view === 'open';
    panel.hidden = view === 'closed';
    panel.classList.toggle('floating', floating);
    body.hidden = !expanded;
    for (const control of controls) control.tabIndex = floating ? -1 : 0;
    title.title = floating ? '拖曳移動' : '';
    collapse.textContent = expanded ? '−' : '+';
    collapse.title = expanded ? '收合' : '展開';
    collapse.setAttribute('aria-label', collapse.title + '屬性效益排行');
    collapse.setAttribute('aria-expanded', String(expanded));
    shortcut.setAttribute('aria-expanded', String(expanded));
    if (!floating || panel.hidden) {
      panel.removeAttribute('style');
      return;
    }
    panel.style.width = panelWidth + 'px';
    panel.style.height = expanded ? panelHeight + 'px' : 'auto';
    visibleHeight = expanded ? panelHeight : panel.offsetHeight;
    place(preferences.bounds);
  }
  function setView(next: View, auto = false) {
    automatic = auto;
    if (next === 'closed' && view === 'closed') return;
    const wasOpen = view === 'open';
    view = next;
    if (view !== 'open') lastConfiguration = undefined;
    if (view === 'closed' && rankingTable) {
      scroll.replaceChildren();
      rankingTable = undefined;
    }
    layout();
    if (!wasOpen && view === 'open') render();
  }
  shortcut.addEventListener('click', () => {
    if (media.matches) viewportWidth = availableWidth();
    setView('open');
    if (!media.matches) panel.scrollIntoView?.({ block: 'start' });
  });
  collapse.addEventListener('click', () => setView(body.hidden ? 'open' : 'collapsed'));
  panel.querySelector('.benefit-close')!.addEventListener('click', () => {
    setView('closed');
    if (!media.matches) shortcut.focus({ preventScroll: true });
  });

  heading.addEventListener('mousedown', event => {
    if (media.matches) event.preventDefault();
  });
  heading.addEventListener('pointerdown', event => {
    if (!media.matches || !event.isPrimary || event.button !== 0 || (event.target as Element).closest('button')) return;
    const start = fit(preferences.bounds, viewportWidth, visibleHeight);
    heading.setPointerCapture(event.pointerId);
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId || !media.matches) return;
      automatic = false;
      preferences.bounds = place({
        x: start.x + next.clientX - event.clientX,
        y: start.y + next.clientY - event.clientY,
      });
    };
    heading.addEventListener('pointermove', move);
    heading.addEventListener('lostpointercapture', () => {
      heading.removeEventListener('pointermove', move);
      save();
    }, { once: true });
  });
  function fitToWorkspace() {
    if (automatic && (!media.matches || !hasDamage())) {
      setView('closed', true);
      return;
    }
    if (media.matches) viewportWidth = availableWidth();
    if (!automatic) {
      if (media.matches && !panel.hidden) place(preferences.bounds);
      return;
    }
    // Even a collapsed floating title can intercept clicks in the workspace.
    // Keep the inline shortcut available when the saved position would overlap.
    const { left, right } = workArea.getBoundingClientRect();
    const { x } = fit(preferences.bounds, viewportWidth, panelHeight);
    const fits = x + panelWidth + 12 <= left || x >= right + 12;
    setView(fits ? 'open' : 'closed', true);
  }
  media.addEventListener('change', () => {
    automatic = true;
    fitToWorkspace();
  });
  window.addEventListener('resize', fitToWorkspace);
  layout();
  return {
    update(nextInput: typeof input, nextResult: typeof result) {
      const wasValid = hasDamage();
      input = nextInput;
      result = nextResult;
      if (automatic && wasValid !== hasDamage()) fitToWorkspace();
      else render(true);
    },
  };
}
