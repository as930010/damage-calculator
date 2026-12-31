import { rightIceCooldown, type CooldownSource } from './right-ice-cooldown.ts';
import { catalogIdentity, catalogLabel } from './catalog-identity.ts';
import { renderFinalDamageNumber, updateDamageNumber } from './damage-summary-view.ts';
import type { GameData } from './data.ts';
import { escapeHtml as h, formatNumber as fmt } from './data.ts';
import type { LoadoutState } from './state.ts';
import { DEFAULT_BOSS_HEALTH_CONDITION } from './state.ts';
import type { evaluateLoadout, projectDamage } from './projection.ts';
import { capLowerwearTotals } from '../calculation/attribute-aggregation.ts';
import { getClassEffects } from '../calculation/class-effects.ts';
import { applyClassSkillVersions } from '../calculation/class-skill-versions.ts';
import { capOverflowPercentage } from './cap-warnings.ts';
import { snapToBoundary } from '../calculation/precision.ts';
import { sourceLabel as resolveSourceLabel, renderSourceRows } from './source-labels.ts';

type Evaluation = ReturnType<typeof evaluateLoadout>;
export interface StatCardContent {
  key: string;
  classes: string;
  summary: string;
  body: () => string;
}

/** Scope static metadata to the already loaded game data; read selections per render. */
export function createResultCardsView(data: GameData, visibleNumberFormatter: Intl.NumberFormat, classById: (id: string) => GameData['classes']['classes'][number] | undefined, calculationIssue: (error: unknown) => string) {
  const innerwearOrder = new Map(data.innerwear.slots.map((slot, index) => [`innerwear:${slot.id}`, index]));
  const metadata = new Map(data.attributes.attributes.map(entry => [entry.key, entry]));
  // 只保留上次標題使用的數字與文字。總值相同時來源仍可能不同，明細永遠讀本次結果。
  const summaries = new Map<string, {
    total: number; delta: number | null; cap?: number; rawA?: number; rawB?: number;
    deltaText: string; summary: string;
  }>();
  return (state: Readonly<LoadoutState>, baseline: Readonly<LoadoutState> | null, currentEvaluation: Evaluation, baselineEvaluation: Evaluation | null, contents?: Map<string, StatCardContent>, update?: { only: 'combat:critRate' } | { layout: string[] }): string => {
    const card = (key: string, summary: string, body: () => string, classes = 'stat') => {
      const content = { key, classes, summary, body };
      contents?.set(key, content);
      return content;
    };
    const cardHtml = ({ key, classes, summary, body }: StatCardContent) =>
      `<details class="${classes}" data-disclosure-key="${h(key)}"><summary>${summary}</summary><div class="stat-details">${contents ? '' : body()}</div></details>`;
    const current = currentEvaluation.attributes!;
    const before = baselineEvaluation?.attributes ?? null;
    const currentDamage = currentEvaluation.damage;
    const baselineDamage = baselineEvaluation?.damage ?? null;
    const currentCombatRates = currentEvaluation.combatRates;
    const damageCalculationError = currentEvaluation.damageError;
    const sourceLabel = (id: string) => resolveSourceLabel(id, data, state);
    const sourceRows = (sources: readonly { sourceId: string; valuePct: number }[], percent: boolean) => renderSourceRows(sources, percent, sourceLabel);
    const bossHealthCondition = () => state.bossHealthCondition ?? DEFAULT_BOSS_HEALTH_CONDITION;
    const isLowerwearAveraging = () => state.lowerwearAlternativeEnabled && !bossHealthCondition().enabled;
    const currentClass = classById(state.Job);
    const baselineClass = baseline ? classById(baseline.Job) : undefined;
    const critDamageSupplement = (damage: ReturnType<typeof projectDamage> | null) => damage
      ? damage.result.classCritDamagePassivePct + damage.result.multiplicativeCritDamage.value * 100
      : 0;
    const attackKey = currentClass?.attackType === 'physical' ? 'physicalAttack' : 'magicalAttack';
    const baselineAttackKey = baselineClass?.attackType === 'physical' ? 'physicalAttack' : 'magicalAttack';
    const percentFormat = (value: number) => visibleNumberFormatter.format(value);
    const signedDelta = (value: number, format: (value: number) => string, suffix = '') => {
      if (value === 0) return '';
      const magnitude = format(Math.abs(value));
      return magnitude === format(0) ? '' : (value > 0 ? '+' : '−') + magnitude + suffix;
    };
    const overflowAmount = (raw: number, cap: number, unit: string) => {
      const overflow = capOverflowPercentage(raw, cap);
      if (overflow === null) return '';
      const amount = fmt(overflow);
      return amount === fmt(0) ? '' : amount + unit;
    };
    const capWarning = (raw: number, cap: number, unit = '%') => {
      const amount = overflowAmount(raw, cap, unit);
      return amount ? `<small class="cap-overflow" role="status">超出上限 ${amount}</small>` : '';
    };
    const summaryIndicators = (warning: string, deltaBadge: string) => warning && deltaBadge
      ? `<span class="stat-summary-indicators">${warning}${deltaBadge}</span>` : warning + deltaBadge;
    const combatRateCard = (label: string, attribute: 'critRate' | 'extremization', statKey: 'critRatePct' | 'extremizationPct') => {
      if (!currentCombatRates) return card(`combat:${attribute}`,
        `<span>${h(label)}</span><strong>待補輸入</strong>`,
        () => `<p class="input-hint">${h(calculationIssue(damageCalculationError))}</p>`);
      const rate = currentCombatRates[attribute];
      return card(`combat:${attribute}`,
        `<span>${h(label)}</span><strong>${fmt(rate.finalRate * 100)}%</strong>${capWarning(rate.valueBeforeUpperCap * 100, 100)}`,
        () => {
          const stat = current.stats[statKey];
          const classDiminishing = getClassEffects(applyClassSkillVersions(data.classCombatEffects, state.Job, state.classSkillVersions), currentCombatRates.classId, attribute)
            .filter(effect => effect.method === 'diminishing');
          const classRows = classDiminishing.map(effect =>
            `<p class="stat-source-row"><span>${h(sourceLabel(effect.sourceId))}（${h(effect.id)}）</span><strong>+${fmt(effect.valuePct)}%</strong></p>`,
          ).join('');
          const multiplierRows = rate.multipliers.map(effect =>
            `<p class="stat-source-row"><span>${h(sourceLabel(effect.sourceId))}</span><strong>+${fmt(effect.valuePct)}%（×${fmt(effect.factor)}）</strong></p>`,
          ).join('');
          const nonDiminishingRows = rate.nonDiminishingSources.map(effect =>
            `<p class="stat-source-row"><span>${h(sourceLabel(effect.sourceId))}</span><strong>+${fmt(effect.valuePct)}%</strong></p>`,
          ).join('');
          const baseRows = stat ? `${sourceRows(stat.sharedSources, true)}${sourceRows(stat.lowerwearASources, true)}${isLowerwearAveraging()
            ? `<p class="stat-detail-heading">強/排褲來源</p>${sourceRows(stat.lowerwearBSources, true)}<p class="stat-average">下衣與強/排褲平均 ${fmt(stat.lowerwearAverage)}%</p>` : ''}` : '';
          const finalAdjustment = rate.finalAdjustmentPct
            ? `<p class="stat-source-row"><span>${attribute === 'critRate' ? '關卡扣致命' : '最終調整'}</span><strong>${fmt(rate.finalAdjustmentPct)}%</strong></p>` : '';
          return `<p class="stat-detail-heading">角色屬性來源</p>${baseRows || '<p class="stat-source-empty">目前沒有額外屬性來源</p>'}<p class="stat-average">角色屬性合計 ${fmt(rate.baseRawStatPct)}%</p>${classRows ? `<p class="stat-detail-heading">遞減來源</p>${classRows}` : ''}<p class="stat-average">遞減前 ${fmt(rate.rawStatPct)}% → 遞減後 ${fmt(rate.tierRate * 100)}%</p>${multiplierRows ? `<p class="stat-detail-heading">乘算來源</p>${multiplierRows}<p class="stat-average">乘算合計 ×${fmt(rate.multiplierProduct)}</p>` : ''}${nonDiminishingRows ? `<p class="stat-detail-heading">非遞減來源</p>${nonDiminishingRows}` : ''}${finalAdjustment}<p class="stat-average">上限前 ${fmt(rate.valueBeforeUpperCap * 100)}% → 實戰 ${fmt(rate.finalRate * 100)}%</p>`;
        });
    };
    const critRateCard = combatRateCard('實戰致命一擊機率', 'critRate', 'critRatePct');
    if (update && 'only' in update) return contents ? '' : cardHtml(critRateCard);
    const conditionalDamageCard = (label: string, valuePct: number, sources: readonly { sourceId: string; valuePct: number }[], previousValuePct: number | undefined) => {
      const delta = previousValuePct === undefined ? null : valuePct - previousValuePct;
      const deltaText = delta === null ? '' : signedDelta(delta, percentFormat, '%');
      const deltaClass = delta === null || delta === 0 ? '' : delta > 0 ? 'positive' : 'negative';
      const deltaBadge = deltaText ? '<small class="' + deltaClass + '">' + deltaText + '</small>' : '';
      return card('conditional:' + label,
        `<span>${h(label)}</span><strong>${fmt(valuePct)}%</strong>${deltaBadge}`,
        () => `<p class="stat-detail-heading">來源</p>${sourceRows(sources, true) || '<p class="stat-source-empty">目前沒有此條件的額外來源</p>'}<p class="stat-average">來源合計 ${fmt(valuePct)}%</p>`,
        'stat conditional-stat');
    };
    const baselineConditionalDamage = baselineDamage?.result.attributes.conditionalDamage;
    const multiplicativeDeltaValue = currentDamage && baselineDamage
      ? currentDamage.result.generalMultiplicativeDamage.value - baselineDamage.result.generalMultiplicativeDamage.value
      : null;
    const multiplicativeDeltaText = multiplicativeDeltaValue === null ? '' : signedDelta(multiplicativeDeltaValue, fmt, '×');
    const multiplicativeDeltaBadge = multiplicativeDeltaText
      ? '<small class="' + (multiplicativeDeltaValue! > 0 ? 'positive' : 'negative') + '">' + multiplicativeDeltaText + '</small>'
      : '';
    const productSourceRows = (kind: 'generalMultiplicativeDamage' | 'multiplicativeCritDamage', excludeBase = false) => {
      if (!currentDamage) return '';
      const result = currentDamage.result;
      const rows = (effects: typeof result.generalMultiplicativeDamage.factors) => effects
        .filter(effect => !excludeBase || effect.sourceId !== 'character-base:crit-damage-product')
        .map(effect => `<p class="stat-source-row"><span>${h(sourceLabel(effect.sourceId))}</span><strong>${effect.sourceId === 'class-passive:RM:multiplicative-crit-damage:1' ? signedDelta(effect.valuePct, fmt, '%') || '0%' : '×' + fmt(effect.factor)}</strong></p>`).join('');
      const commonIds = new Set(result[kind].factors.map(effect => effect.sourceId));
      return rows(result[kind].factors) + (result.lowerwearConfigurations ?? []).map(({ configuration, result: variant }) => {
        const effects = variant[kind].factors.filter(effect => !commonIds.has(effect.sourceId));
        return `<p class="stat-detail-heading">${configuration === 'lowerwearA' ? '下衣配置' : '強/排褲配置'}</p>`
          + (rows(effects) || '<p class="stat-source-empty">勳章在此配置沒有額外加成</p>');
      }).join('');
    };
    const productAverageLabel = currentDamage?.result.lowerwearConfigurations ? '（兩套配置平均）' : '';
    const multiplicativeEffectCard = currentDamage
      ? card('multiplicative-effect',
        `<span>乘算效果</span><strong>×${fmt(currentDamage.result.generalMultiplicativeDamage.value)}</strong>${multiplicativeDeltaBadge}`,
        () => `${currentDamage.result.generalMultiplicativeDamage.factors.length || currentDamage.result.lowerwearConfigurations
        ? productSourceRows('generalMultiplicativeDamage')
        : '<p class="stat-source-empty">目前沒有額外乘算來源</p>'}<p class="stat-average">乘算效果總倍率${productAverageLabel} ×${fmt(currentDamage.result.generalMultiplicativeDamage.value)}</p>`)
      : `<div class="stat"><p>乘算效果</p><strong>待補輸入</strong><small class="input-hint">${h(calculationIssue(damageCalculationError))}</small></div>`;
    type Stat = typeof current.stats[string];
    const renderStatCard = (key: string, stat: Stat, previousStat?: Stat) => {
      const meta = metadata.get(key);
      const isPercent = meta?.unit === 'percent';
      const isCritDamage = key === 'critDamagePct';
      const currentSupplement = isCritDamage ? critDamageSupplement(currentDamage) : 0;
      const previousSupplement = isCritDamage ? critDamageSupplement(baselineDamage) : 0;
      const displayTotal = stat.finalTotal + currentSupplement;
      const previous = (previousStat?.finalTotal ?? 0) + previousSupplement;
      const delta = before && (!isCritDamage || (currentDamage && baselineDamage)) ? displayTotal - previous : null;
      const capDetails = stat.cap !== undefined && isLowerwearAveraging() ? capLowerwearTotals(stat, stat.cap) : null;
      const unit = isPercent ? '%' : '';
      const rawA = capDetails?.rawA ?? (stat.cap === undefined ? undefined : stat.totalBeforeCap);
      const rawB = capDetails?.rawB;
      let cached = summaries.get(key);
      if (!cached || !Object.is(cached.total, displayTotal) || cached.delta !== delta
          || cached.cap !== stat.cap || cached.rawA !== rawA || cached.rawB !== rawB) {
        const deltaText = delta === null ? '' : signedDelta(delta, isPercent ? percentFormat : fmt, unit);
        const deltaBadge = deltaText ? '<small class="' + (delta !== null && delta > 0 ? 'positive' : 'negative') + '">' + deltaText + '</small>' : '';
        const shownName = key === 'attackPower' ? '攻擊力' : meta?.name ?? key;
        let attributeCapWarning = '';
        if (capDetails) {
          const overflowA = overflowAmount(capDetails.rawA, capDetails.effectiveA, unit);
          const overflowB = overflowAmount(capDetails.rawB, capDetails.effectiveB, unit);
          if (overflowA || overflowB) {
            const message = overflowA && overflowB ? '兩件皆超出上限'
              : overflowA ? '下衣超出上限' : '強/排褲超出上限';
            const amounts = [overflowA, overflowB].filter(Boolean);
            attributeCapWarning = `<small class="cap-overflow" role="status">${message} ${[...new Set(amounts)].join('／')}</small>`;
          }
        } else if (stat.cap !== undefined) {
          attributeCapWarning = capWarning(stat.totalBeforeCap, stat.cap, unit);
        }
        const summary = `<span>${h(shownName)}</span><strong>${fmt(displayTotal)}${unit}</strong>${summaryIndicators(attributeCapWarning, deltaBadge)}`;
        cached = { total: displayTotal, delta, cap: stat.cap, rawA, rawB, deltaText, summary };
        summaries.set(key, cached);
      }
      const { summary, deltaText } = cached;
      return card(`stat:${key}`, summary,
        () => {
          const relativeDeltaText = delta === null || previous === 0 ? '' : signedDelta(delta / previous * 100, percentFormat, '%');
          const comparison = delta === null ? '' : !deltaText ? '<p>與基準配置相同。</p>' : '<p>基準 ' + fmt(previous) + (isPercent ? '%' : '') + ' → 目前 ' + fmt(displayTotal) + (isPercent ? '%' : '') + '；差異 ' + deltaText + (relativeDeltaText ? '；相對變化 ' + relativeDeltaText : '') + '</p>';
          const capLine = (label: string, raw: number, effective: number) => {
            const amount = overflowAmount(raw, effective, unit);
            const excess = amount ? `（超出${amount}）` : '';
            return `<p class="stat-source-row"><span>${label}</span><strong>${fmt(raw)}${unit} → ${fmt(effective)}${unit}${excess}</strong></p>`;
          };
          const capBreakdown = capDetails
            ? `<div class="stat-cap-breakdown"><p class="stat-detail-heading">各配置上限結算</p>${capLine('下衣', capDetails.rawA, capDetails.effectiveA)}${capLine('強／排褲', capDetails.rawB, capDetails.effectiveB)}<p class="stat-average">有效平均 ${fmt(stat.finalTotal)}${unit}</p></div>`
            : '';
          const lowerwearAverageLabel = bossHealthCondition().enabled
            ? bossHealthCondition().lowerwear === 'lowerwearB' ? '強/排褲配置' : '下衣配置'
            : capDetails ? '下衣來源小計平均' : state.lowerwearAlternativeEnabled ? '下衣+強/排褲平均' : '下衣配置';
          const lowerwearAverage = stat.lowerwearAverage + currentSupplement;
          const allCommonSources = [...stat.sharedSources, ...stat.lowerwearASources];
          const firstInnerwearIndex = allCommonSources.findIndex(source => innerwearOrder.has(source.sourceId));
          const innerwearSources = allCommonSources
            .filter(source => innerwearOrder.has(source.sourceId))
            .sort((left, right) => innerwearOrder.get(left.sourceId)! - innerwearOrder.get(right.sourceId)!);
          const commonSources = allCommonSources.filter(source => !innerwearOrder.has(source.sourceId));
          if (firstInnerwearIndex >= 0) commonSources.splice(Math.min(firstInnerwearIndex, commonSources.length), 0, ...innerwearSources);
          else commonSources.push(...innerwearSources);
          const passiveLabel = state.Job === 'CU' ? '精神集中' : state.Job === 'DN' ? 'DN 全新升級!' : ['DB', 'MP'].includes(state.Job) ? state.Job + ' 解放意志' : (currentClass?.id ?? state.Job) + '自身技能';
          const passiveSourceRow = isCritDamage && currentDamage && currentDamage.result.classCritDamagePassivePct > 0
            ? `<p class="stat-source-row"><span>${h(passiveLabel)}</span><strong>+${fmt(currentDamage.result.classCritDamagePassivePct)}%</strong></p>`
            : '';
          const sharedDetails = commonSources.length || passiveSourceRow
            ? `<p class="stat-detail-heading">${capDetails ? '共同與下衣來源' : '共同來源'}</p>${sourceRows(commonSources, isPercent)}${passiveSourceRow}`
            : '';
          const critDamageBaseFactor = currentDamage?.result.multiplicativeCritDamage.factors.find(effect => effect.sourceId === 'character-base:crit-damage-product')?.factor ?? 1.5;
          const critDamageBaselinePct = currentDamage?.result.multiplicativeCritDamage.baselinePct ?? 150;
          const critDamageDetails = isCritDamage && currentDamage
            ? `<p class="stat-detail-heading">乘算來源</p><p class="stat-source-row"><span>乘算暴傷增幅${productAverageLabel}（角色基底 ${fmt(critDamageBaseFactor * 100)}% 扣除 ${fmt(critDamageBaselinePct)}% 基準後）</span><strong>+${fmt(currentDamage.result.multiplicativeCritDamage.value * 100)}%</strong></p>${productSourceRows('multiplicativeCritDamage', true)}`
            : '';
          const lowerwearBDetails = isLowerwearAveraging() && stat.lowerwearBSources.length ? `<p class="stat-detail-heading">強/排褲來源</p>${sourceRows(stat.lowerwearBSources, isPercent)}` : '';
          const lowerwearSubtotal = key === 'cooldownResetPct'
            ? (commonSources.length ? '' : '<p class="stat-source-empty">目前沒有額外屬性來源</p>')
            : `<p class="stat-average">${lowerwearAverageLabel} ${fmt(lowerwearAverage)}${isPercent ? '%' : ''}</p>`;
          const attack = key === 'attackPower' && currentDamage?.result.attack;
          const range = attack
            ? `<div class="attack-range"><p>最小攻擊力 <strong>${fmt(attack.lowerDamage)}</strong></p><p>最大攻擊力 <strong>${fmt(attack.upperDamage)}</strong></p></div>`
            : '';
          return `${range}${sharedDetails}${critDamageDetails}${lowerwearBDetails}${lowerwearSubtotal}${capBreakdown}${comparison}`;
        });
    };
    const sources: CooldownSource[] = [];
    const supplemental = (evaluation: Evaluation) => evaluation.attributes ? evaluation.cooldownSources ?? [] : [];
    const cooldownCap = 35;
    const totalCooldown = (loadout: Readonly<LoadoutState>, evaluation: Evaluation, iceSources?: CooldownSource[]) => snapToBoundary(
      rightIceCooldown(data, loadout.values, undefined, iceSources)
      + supplemental(evaluation).reduce((sum, source) => sum + source.valuePct, 0), cooldownCap);
    const rawReduction = totalCooldown(state, currentEvaluation, sources);
    const reduction = Math.min(rawReduction, cooldownCap);
    const previous = baseline && before && baselineEvaluation
      ? Math.min(totalCooldown(baseline, baselineEvaluation), cooldownCap) : null;
    const delta = previous === null ? 0 : reduction - previous;
    const deltaText = signedDelta(delta, percentFormat, '%');
    const badge = deltaText ? `<small class="${delta > 0 ? 'positive' : 'negative'}">${deltaText}</small>` : '';
    const reductionCard = card('stat:cooldownReductionPct',
        `<span>冷卻減少%</span><strong>${fmt(reduction)}%</strong>${summaryIndicators(capWarning(rawReduction, cooldownCap), badge)}`,
        () => {
          const comparison = previous === null ? '' : deltaText
            ? `<p>基準 ${fmt(previous)}% → 目前 ${fmt(reduction)}%，差異 ${deltaText}</p>`
            : '<p>與基準配置相同。</p>';
          const capBreakdown = overflowAmount(rawReduction, cooldownCap, '%')
            ? `<p class="stat-average">來源合計 ${fmt(rawReduction)}%，適用上限後為 ${cooldownCap}%</p>` : '';
          const cooldownRow = (label: string, valuePct: number) =>
            `<p class="stat-source-row"><span>${h(label)}</span><strong>+${fmt(valuePct)}%</strong></p>`;
          const rows = sources.map(({ field, sourceId, effect, valuePct }) => {
            const label = effect
              ? `${catalogIdentity(data).series.get(effect.seriesId)!.name}（${effect.requiredPieces.count}set）`
              : `${catalogLabel(data, field, sourceId)}（${data.layout.slots.find(slot => slot.selectionField === field)?.label}）`;
            return cooldownRow(label, valuePct);
          }).join('') + supplemental(currentEvaluation).map(({ sourceId, valuePct }) =>
            cooldownRow(sourceLabel(sourceId), valuePct)).join('');
          return `
      <p class="input-hint">右冰裝備、生效套效、共鳴、聖獸頭飾及賦靈錄的冷卻減少詞條加總，上限 ${cooldownCap}%，不計入傷害。</p>
      ${rows || '<p class="stat-source-empty">目前沒有額外屬性來源</p>'}${capBreakdown}${comparison}`;
        });
    const stat = (key: string, source = key, previous = key) =>
      current.stats[source] ? renderStatCard(key, current.stats[source], before?.stats[previous]) : '';
    const ordered = [
      stat('attackPower', attackKey, baselineAttackKey), stat('attackLevel'), stat('doubleAttackPct'),
      stat('strongSkillDamagePct'), stat('transcendenceSkillDamagePct'), stat('allSkillDamagePct'),
      stat('critDamagePct'), stat('bossDamagePct'), stat('defenseIgnorePct'),
      stat('polarizationPct'), stat('bleedDamagePct'), stat('skillTypeAttackPct'),
      '<div class="conditional-damage-pair">',
      conditionalDamageCard('強者（Boss 體力 > 50%）', current.conditionalDamage.strongerPct, current.conditionalDamage.strongerSources, baselineConditionalDamage?.strongerPct),
      conditionalDamageCard('排熱（Boss 體力 ≤ 50%）', current.conditionalDamage.heatPct, current.conditionalDamage.heatSources, baselineConditionalDamage?.heatPct),
      '</div>', stat('fullHealthKillDamagePct'),
      stat('adaptabilityPct'), stat('superAdaptabilityPct'), multiplicativeEffectCard,
      stat('cooldownResetPct'), reductionCard,
      '<div class="combat-rate-pair">', critRateCard, combatRateCard('實戰極大化', 'extremization', 'extremizationPct'), '</div>',
    ];
    // 卡片順序與待補輸入訊息都相同時，沿用原節點，省去整份清單的 HTML。
    if (update) {
      const { layout } = update;
      const parts = ordered.map(item => typeof item === 'string' ? item : item.key);
      if (layout.length === parts.length && parts.every((part, i) => part === layout[i])) return '';
      update.layout = parts;
    }
    return `<div class="stat-list">${ordered.map(item => typeof item === 'string' ? item : cardHtml(item)).join('')}</div>`;
  };
}

type DamageResult = ReturnType<typeof projectDamage>['result'];

/** 明細收合時只保留標題。原有計算結果供再次展開使用，不另做一次試算。 */
export function createDamageFormula(target: HTMLElement, sourceLabel: (id: string) => string, formatter: Intl.NumberFormat,
  initiallyOpen: boolean, inspectionVisible: () => boolean) {
  const details = document.createElement('details');
  details.className = details.dataset.disclosureKey = 'formula-detail';
  details.open = initiallyOpen;
  const summary = document.createElement('summary');
  summary.textContent = '展開傷害計算明細';
  details.append(summary);
  let latest: DamageResult | undefined;
  let lastHtml: string | undefined;
  function clearBody() {
    while (details.lastElementChild !== summary) details.lastElementChild!.remove();
    lastHtml = undefined;
  }
  function render(changed: boolean, previous?: DamageResult) {
    if (!latest || !details.open || !inspectionVisible()) {
      if (details.childElementCount > 1) clearBody();
      return;
    }
    if (details.childElementCount > 1) {
      if (!changed) return;
      if (previous && updateBattleFormula(details, latest, previous, formatter)) {
        lastHtml = undefined;
        return;
      }
    }
    const html = renderDamageFormula(latest, sourceLabel, formatter);
    if (lastHtml === html) return;
    clearBody();
    details.insertAdjacentHTML('beforeend', html);
    lastHtml = html;
  }
  const syncVisibility = () => render(false);
  details.addEventListener('toggle', syncVisibility);
  function update(result?: DamageResult, battleOnly = false) {
    const previous = battleOnly ? latest : undefined;
    latest = result;
    if (!result) details.remove();
    else if (!details.parentNode) target.append(details);
    render(true, previous);
  }
  return { update, syncVisibility };
}

function renderDamageFormula(result: DamageResult, sourceLabel: (id: string) => string, formatter: Intl.NumberFormat): string {
  const productAverageLabel = result.lowerwearConfigurations ? '（兩套配置平均）' : '';
  const finalDamageFormat = (value: number) => renderFinalDamageNumber(value, formatter);
  const rateSources = (effects: typeof result.combatRates.critRate.multipliers) => effects.map(effect => `${sourceLabel(effect.sourceId)} ×${fmt(effect.factor)}`).join(' · ') || '無';
  const critDamageText = (value: typeof result, calculation: boolean) => {
    const product = value.multiplicativeCritDamage;
    const baseFactor = product.factors.find(effect => effect.sourceId === 'character-base:crit-damage-product')?.factor ?? 1.5;
    const effects = product.factors.filter(effect => effect.sourceId !== 'character-base:crit-damage-product');
    return calculation
      ? `角色基底 ${fmt(baseFactor * 100)}%（×${fmt(baseFactor)}）${effects.map(effect => ` ×${fmt(effect.factor)}`).join('')} − ${fmt(product.baselinePct)}% 基準 = +${fmt(product.value * 100)}%`
      : effects.map(effect => `×${fmt(effect.factor)}（${sourceLabel(effect.sourceId)}）`).join('、') || '無額外來源';
  };
  const configuredCritText = (calculation: boolean) => result.lowerwearConfigurations
    ? result.lowerwearConfigurations.map(({ configuration, result: variant }) => `${configuration === 'lowerwearA' ? '下衣配置' : '強/排褲配置'}：${critDamageText(variant, calculation)}`).join('；')
    : critDamageText(result, calculation);
  const critDamageMultiplier = configuredCritText(false);
  const critDamageCalculation = configuredCritText(true);
  const configurationDetails = result.lowerwearConfigurations
    ? result.lowerwearConfigurations.map(({ configuration, result: variant }) => `<p>${configuration === 'lowerwearA' ? '下衣配置' : '強/排褲配置'}：乘算傷害 ×${fmt(variant.generalMultiplicativeDamage.value)}，最終傷害 ${finalDamageFormat(variant.finalDamage.finalDamage)}</p>`).join('')
      + '<p>兩套配置分別套用勳章加成後，最終傷害取平均。</p>' : '';
  const skillWeightingText = weightingText(result);
  return `<p>強烈／超越技傷加權：${h(skillWeightingText)}</p><p>致命傷害被動：${fmt(result.classCritDamagePassivePct)}%　乘算暴傷增幅${productAverageLabel}：+${fmt(result.multiplicativeCritDamage.value * 100)}%</p><p>乘算暴傷計算：${h(critDamageCalculation)}</p><p>乘算暴傷來源：${h(critDamageMultiplier)}</p><p>爆擊乘算來源：${h(rateSources(result.combatRates.critRate.multipliers))}</p><p>極大乘算來源：${h(rateSources(result.combatRates.extremization.multipliers))}</p><p>乘算傷害${productAverageLabel}：${fmt(result.generalMultiplicativeDamage.value)} 倍　強者／排熱因子：${fmt(result.finalDamage.conditionalFactor)}</p>${configurationDetails}${defenseLines(result).map(line => `<p>${line}</p>`).join('')}`;
}

function weightingText({ finalDamage: { skillDamageWeighting: share } }: DamageResult) {
  return `超越 ${fmt(share.transcendenceSharePct)}% ×${fmt(share.transcendenceFactor)} + 強烈 ${fmt(share.strongSharePct)}% ×${fmt(share.strongFactor)} = ×${fmt(share.combinedFactor)}`;
}

function defenseLines({ finalDamage }: DamageResult) {
  const context = finalDamage.defenseContext;
  const lines = [];
  if (context) {
    const additive = context.defenseIgnoreAdditive
      ? `　隊伍無視防禦加算：${fmt(context.defenseIgnoreAdditive * 100)}%　加算後：${fmt(context.adjustedEquipmentRate! * 100)}%` : '';
    lines.push(`裝備無視防禦：${fmt(context.equipmentRate * 100)}%${additive}　外部綜合破防：${fmt(context.externalRate * 100)}%　最終有效破防：${fmt(context.effectiveRate * 100)}%　Boss 防禦：${fmt(context.bossDefenseRate * 100)}%`);
  }
  lines.push(`適應力因子：${fmt(finalDamage.adaptationFactor)}　防禦因子：${fmt(finalDamage.defenseFactor)}`);
  return lines;
}

/** Keep the open formula and all equipment source descriptions intact. */
function updateBattleFormula(details: HTMLDetailsElement, result: DamageResult, previous: DamageResult, formatter: Intl.NumberFormat) {
  const hadContext = !!previous.finalDamage.defenseContext;
  const shareChanged = result.finalDamage.skillDamageWeighting.transcendenceSharePct
    !== previous.finalDamage.skillDamageWeighting.transcendenceSharePct;
  if (shareChanged) details.querySelector('p')!.textContent = '強烈／超越技傷加權：' + weightingText(result);
  const variants = result.lowerwearConfigurations;
  if (variants) {
    const numbers = details.querySelectorAll('.damage-integer');
    if (numbers.length !== variants.length) return false;
    variants.forEach(({ result }, i) => updateDamageNumber(result.finalDamage.finalDamage, formatter, numbers[i]));
  }
  const lines = defenseLines(result);
  const factors = details.lastElementChild!;
  if (!hadContext && lines.length === 2) factors.before(document.createElement('p'));
  if (hadContext && lines.length === 1) factors.previousElementSibling!.remove();
  for (let i = 0; i < lines.length; i++) {
    const row = details.children[details.children.length - lines.length + i];
    if (row.textContent !== lines[i]) row.textContent = lines[i];
  }
  return true;
}
