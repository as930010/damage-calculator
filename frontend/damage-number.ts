import { escapeHtml as h } from './data.ts';

export function damageParts(value: number, formatter: Intl.NumberFormat) {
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
