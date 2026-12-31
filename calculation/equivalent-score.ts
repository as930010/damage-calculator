import type { ColorSetEffectDocument } from './equipment-effects.ts';
import type { LoadoutCalculationResult } from './loadout-engine.ts';

/** 配裝評分只換算互斥選項。套效與上衣為兩套下衣共用，取平均後仍可直接替換倍率。 */
export function equivalentLoadoutScore(result: LoadoutCalculationResult, sets: ColorSetEffectDocument) {
  const damage = result.finalDamage.finalDamage;
  const blue = result.generalMultiplicativeDamage.factors.find(source => source.sourceId === 'color-set:藍');
  const redPct = blue && sets.options.find(option => option.name === '紅')?.stats?.multiplicativeDamagePct;
  const reset = result.attributes.stats.cooldownResetPct;

  // 單列與多列電路的來源編號不同。排除套效和其他部位提供的重置。
  let upperResetPct = 0;
  for (const source of reset?.sharedSources ?? []) {
    if (source.sourceId === 'circuit-board:upper' || source.sourceId.startsWith('circuit-board:upper:')) {
      upperResetPct += source.valuePct;
    }
  }
  const bleed = result.finalDamage.damageFactors.bleedDamage;
  const details = { damage, resetPct: reset?.finalTotal ?? 0, bluePct: blue?.valuePct, redPct, upperResetPct };
  let score = damage;
  if (blue) {
    if (redPct === undefined || blue.factor === 0) return { ...details, score: undefined };
    score *= (1 + redPct / 100) / blue.factor;
  }
  if (upperResetPct) {
    if (bleed === 0) return { ...details, score: undefined };
    score *= (bleed + upperResetPct / 100) / bleed;
  }
  return { ...details, score: Number.isFinite(score) ? score : undefined };
}
