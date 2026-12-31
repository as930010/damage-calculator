import { escapeHtml as h } from './data.ts';
import { relativeGain, snapToInteger } from '../calculation/precision.ts';
import { equivalentLoadoutScore } from '../calculation/equivalent-score.ts';
import type { LoadoutCalculationResult } from '../calculation/loadout-engine.ts';
import type { ColorSetEffectDocument } from '../calculation/equipment-effects.ts';

function formattedChange(change: number | undefined, formatter: Intl.NumberFormat) {
  if (change === undefined) return { text: '—', className: '' };
  return { text: formatter.format(change) + '%', className: change === 0 ? '' : change > 0 ? 'gain-positive' : 'gain-negative' };
}

function comparisonGain(current: number | undefined, baseline: number | undefined, formatter: Intl.NumberFormat) {
  const gain = current === undefined || baseline === undefined || baseline === 0 ? undefined : relativeGain(current, baseline) * 100;
  return formattedChange(gain, formatter);
}

type Score = ReturnType<typeof equivalentLoadoutScore>;

function conversionNotes(entry: Score | undefined, number: Intl.NumberFormat) {
  if (!entry || entry.score === undefined) return [];
  const notes: string[] = [];
  if (entry.bluePct !== undefined && entry.redPct !== undefined) {
    notes.push('藍套和紅套的配裝評分相同。');
  }
  if (entry.upperResetPct) {
    const amount = number.format(entry.upperResetPct);
    notes.push(`上衣電路板的 ${amount}% 重置機率，評分時視為 ${amount}% 流血。`);
  }
  return notes;
}

function renderConversionNotes(current: Score | undefined, baseline: Score | undefined, number: Intl.NumberFormat) {
  const before = conversionNotes(baseline, number);
  const after = conversionNotes(current, number);
  const group = (label: string, notes: string[]) => notes.length
    ? `<strong>${label}已套用 ${notes.length} 項換算</strong><ul>${notes.map(note => `<li>${h(note)}</li>`).join('')}</ul>` : '';
  let notes = before.length === after.length && before.every((note, index) => note === after[index])
    ? group('兩套配置均', after)
    : group('新配置', after) + group('基準配置', before);
  if (!current) notes += '<strong>請先完成新配置的傷害計算。</strong>';
  else if (current.score === undefined) notes += '<strong>新配置無法換算評分。</strong>';
  else if (!notes) notes = '<strong>未套用換算，評分等於理論傷害。</strong>';
  const rule = before.length || after.length
    ? '評分會補償選擇 重置機率 時的機會成本，讓評分相同，但不代表重置機率的實戰效益。<br>計算結果驗算、傷害屬性等效比較、屬性效益排行等功能照原本的傷害值計算，不受影響。'
    : '只有百億／內布隆藍套和上衣電路板的重置會換算。理論傷害不計冷卻與動作速度。';
  return notes + `<p>${rule}</p>`;
}

/** 展開時才產生明細，切換顯示不重新評估配裝。 */
export function createScoreSummary(toolbar: Element, sets: ColorSetEffectDocument, number: Intl.NumberFormat, percent: Intl.NumberFormat,
  writeHtml: (target: Element, html: string) => void) {
  const toggle = toolbar.querySelector<HTMLButtonElement>('#score-toggle')!;
  const panel = document.getElementById('score-details')!;
  const summary = toolbar.querySelector('#equipment-damage-summary')!;
  let current: Score | undefined, baseline: Score | undefined;
  let lastBaseline: LoadoutCalculationResult | undefined;
  let table: HTMLTableElement, notes: HTMLElement;
  const updateCell = (cell: Element, text: string) => {
    if (cell.textContent !== text) cell.textContent = text;
  };
  const updateChange = (cell: Element, change: ReturnType<typeof formattedChange>) => {
    updateCell(cell, change.text);
    if (cell.className !== change.className) cell.className = change.className;
  };
  const refresh = () => {
    if (panel.hidden) return;
    if (!table) {
      panel.innerHTML = `<table aria-label="原配置數值">
        <thead><tr><th scope="col">項目</th><th scope="col">基準配置</th><th scope="col">新配置</th><th scope="col">增幅</th></tr></thead>
        <tbody><tr><th scope="row">理論傷害</th><td></td><td></td><td></td></tr>
        <tr><th scope="row">技能重置機率</th><td></td><td></td><td title="新配置減去基準配置，顯示相差的百分點"></td></tr></tbody>
      </table><div class="score-notes"></div>`;
      table = panel.querySelector('table')!;
      notes = panel.querySelector('.score-notes')!;
    }
    const [, damage, reset] = table.rows;
    const solo = !baseline;
    if (table.rows[0].cells[1].hidden !== solo) {
      for (const row of table.rows) row.cells[1].hidden = row.cells[3].hidden = solo;
    }
    if (baseline) {
      writeHtml(damage.cells[1], renderFinalDamageNumber(baseline.damage, number));
      updateCell(reset.cells[1], percent.format(baseline.resetPct) + '%');
    }
    writeHtml(damage.cells[2], current ? renderFinalDamageNumber(current.damage, number) : '—');
    updateCell(reset.cells[2], current ? percent.format(current.resetPct) + '%' : '—');
    updateChange(damage.cells[3], comparisonGain(current?.damage, baseline?.damage, percent));
    const resetDifference = current && baseline ? snapToInteger(current.resetPct - baseline.resetPct) : undefined;
    updateChange(reset.cells[3], formattedChange(resetDifference, number));
    writeHtml(notes, renderConversionNotes(current, baseline, number));
  };
  // 工具列按鈕會隨可用寬度換行。只在展開時跟隨增幅欄的實際位置。
  const divider = window.ResizeObserver && new window.ResizeObserver(() => {
    const gain = summary.querySelector('.equipment-damage-gain')!;
    const left = gain.getBoundingClientRect().left - panel.getBoundingClientRect().left - panel.clientLeft;
    panel.style.setProperty('--score-divider', `${left}px`);
  });
  function setOpen(open: boolean) {
    const bar = toolbar.getBoundingClientRect();
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (!open) {
      divider?.disconnect();
      // 收合時瀏覽器可能以裝備區為捲動錨點，需讓評分列留在原位。
      const shift = toolbar.getBoundingClientRect().top - bar.top;
      if (shift > 0) window.scrollBy({ top: Math.ceil(shift), behavior: 'instant' });
      return;
    }
    refresh();
    divider?.observe(summary);
    // 已捲過裝備區頂端時，明細的自然位置會在固定評分列上方。
    const overlap = bar.bottom - panel.getBoundingClientRect().top;
    if (overlap > 0) window.scrollBy({ top: -overlap - 8, behavior: 'instant' });
  }
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || panel.hidden) return;
    setOpen(false);
    toggle.focus({ preventScroll: true });
  };
  toggle.addEventListener('click', () => setOpen(!!panel.hidden));
  toggle.addEventListener('keydown', escape);
  panel.addEventListener('keydown', escape);
  return (result?: LoadoutCalculationResult, reference?: LoadoutCalculationResult) => {
    if (reference !== lastBaseline) {
      lastBaseline = reference;
      baseline = reference && equivalentLoadoutScore(reference, sets);
    }
    current = result && equivalentLoadoutScore(result, sets);
    refresh();
    return { score: current?.score, baselineScore: baseline?.score };
  };
}

export function renderEquipmentDamageSummary(score: number | undefined, baselineScore: number | undefined, numberFormatter: Intl.NumberFormat, percentFormatter: Intl.NumberFormat): string {
  const summaryDamageNumber = (value: number) => renderFinalDamageNumber(value, numberFormatter);
  const { text, className } = comparisonGain(score, baselineScore, percentFormatter);
  return '<div class="equipment-damage-card"><span>基準配置</span><strong>' + (baselineScore === undefined ? '—' : summaryDamageNumber(baselineScore)) + '</strong></div><div class="equipment-damage-card"><span>新配置</span><strong>' + (score === undefined ? '—' : summaryDamageNumber(score)) + '</strong></div><div class="equipment-damage-card equipment-damage-gain"><span>增幅</span><strong class="' + className + '">' + text + '</strong></div>';
}

function damageParts(value: number, formatter: Intl.NumberFormat) {
  let integer = '', decimal = '';
  for (const part of formatter.formatToParts(value)) {
    if (part.type === 'decimal' || part.type === 'fraction') decimal += part.value;
    else integer += part.value;
  }
  return { integer, decimal };
}

export function renderFinalDamageNumber(value: number, formatter: Intl.NumberFormat): string {
  const { integer, decimal } = damageParts(value, formatter);
  return `<span class="damage-integer">${h(integer)}</span>${decimal ? `<span class="damage-decimal">${h(decimal)}</span>` : ''}`;
}

export function updateDamageNumber(value: number, formatter: Intl.NumberFormat, ...nodes: Element[]) {
  const { integer, decimal } = damageParts(value, formatter);
  for (const node of nodes) {
    if (node.textContent !== integer) node.textContent = integer;
    const fraction = node.nextElementSibling;
    if (!decimal) fraction?.remove();
    else if (!fraction) {
      const part = document.createElement('span');
      part.className = 'damage-decimal';
      part.textContent = decimal;
      node.after(part);
    } else if (fraction.textContent !== decimal) fraction.textContent = decimal;
  }
}
