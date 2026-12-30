import { escapeHtml as h } from './data.ts';
import { relativeGain, snapToBoundary } from '../calculation/precision.ts';

export function renderEquipmentDamageSummary(currentFinalDamage: number | undefined, baselineFinalDamage: number | undefined, numberFormatter: Intl.NumberFormat, percentFormatter: Intl.NumberFormat): string {
  const summaryDamageNumber = (value: number) => renderFinalDamageNumber(value, numberFormatter);
  const summaryPercent = (value: number) => percentFormatter.format(value);
  const damageGainRatio = baselineFinalDamage !== undefined && currentFinalDamage !== undefined && baselineFinalDamage !== 0
    ? relativeGain(currentFinalDamage, baselineFinalDamage)
    : undefined;
  const damageGain = damageGainRatio === undefined ? '—' : summaryPercent(damageGainRatio * 100) + '%';
  const damageGainClass = damageGainRatio === undefined || damageGainRatio === 0 ? '' : damageGainRatio > 0 ? 'gain-positive' : 'gain-negative';
  return '<div class="equipment-damage-card"><span>基準配置</span><strong>' + (baselineFinalDamage === undefined ? '—' : summaryDamageNumber(baselineFinalDamage)) + '</strong></div><div class="equipment-damage-card"><span>新配置</span><strong>' + (currentFinalDamage === undefined ? '—' : summaryDamageNumber(currentFinalDamage)) + '</strong></div><div class="equipment-damage-card equipment-damage-gain"><span>增幅</span><strong class="' + damageGainClass + '">' + damageGain + '</strong></div>';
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

export function renderDamageRatio(currentFinalDamage: number, previousFinalDamage: number | undefined, formatter: Intl.NumberFormat): string {
  const damageRatio = previousFinalDamage === undefined || previousFinalDamage === 0
    ? null
    : snapToBoundary(currentFinalDamage / previousFinalDamage * 100, 100);
  const damageDifference = damageRatio === null ? null : damageRatio - 100;
  const damageDifferenceClass = damageDifference === null || damageDifference === 0 ? '' : damageDifference > 0 ? 'positive' : 'negative';
  const damageRatioClass = damageDifference === null || damageDifference === 0 ? '' : damageDifference > 0 ? 'damage-ratio-positive' : 'damage-ratio-negative';
  const damageDifferenceLabel = damageDifference === null ? '—' : (damageDifference > 0 ? '+' : '') + formatter.format(damageDifference) + '%';
  return '<div class="damage-ratio ' + damageRatioClass + '"><div class="damage-ratio-group"><span>新配置是舊配置的</span><strong>' + (damageRatio === null ? '無法計算' : formatter.format(damageRatio) + '%') + '</strong></div><div class="damage-ratio-group"><span>與基準差異</span><strong class="' + damageDifferenceClass + '">' + damageDifferenceLabel + '</strong></div></div>';
}
