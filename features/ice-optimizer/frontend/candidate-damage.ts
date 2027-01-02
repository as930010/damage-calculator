import { resolveEquipmentItemContribution } from '../../../calculation/equipment-catalog.ts';
import { aggregateConditionalSources, prepareSharedStatTrial } from '../../../calculation/attribute-aggregation.ts';
import { applyAttackBonuses } from '../../../calculation/attack.ts';
import { calculateFinalDamage } from '../../../calculation/final-damage.ts';
import { calculateLoadout, calculateLoadoutCombatRates, evaluatePreparedLoadout, finalDamageInputs,
  prepareLoadoutAttributes, type LoadoutCalculationInput, type LoadoutCalculationResult } from '../../../calculation/loadout-engine.ts';
import type { EffectValueDetail, StatContribution } from '../../../calculation/types.ts';
import type { GameData } from '../../../frontend/data.ts';
import { activePhaseSource } from '../../../frontend/projection.ts';
import { catalogIdentity } from '../../../frontend/catalog-identity.ts';

type Preparation = ReturnType<typeof prepareLoadoutAttributes>;

/** 僅供同一次右冰搜尋使用。職業、武器基礎值與乘算來源固定，雙褲保留各自的倍率。 */
function prepareIceScoring(input: LoadoutCalculationInput, fixed?: LoadoutCalculationResult) {
  const rates = new Map<string, LoadoutCalculationResult['combatRates']>();
  const attackKey = input.attackType === 'physical' ? 'physicalAttack' : 'magicalAttack';
  let attackBase: LoadoutCalculationResult['attack'] | undefined;
  let attack: LoadoutCalculationResult['attack'] | undefined;
  let lastDouble: number, lastSkill: number;
  let first: LoadoutCalculationResult | undefined;
  let second: LoadoutCalculationResult | undefined;
  function ratesFor(baseCritRatePct: number, baseExtremizationPct: number) {
    const key = baseCritRatePct + '|' + baseExtremizationPct;
    const cached = rates.get(key);
    if (cached) return cached;
    const result = calculateLoadoutCombatRates({ ...input, baseCritRatePct, baseExtremizationPct });
    // 避免擴充裝備後，整場搜尋累積大量機率明細。
    if (rates.size >= 32) rates.clear();
    rates.set(key, result);
    return result;
  }
  return (preparation: Preparation) => {
    if (!fixed) {
      const evaluation = evaluatePreparedLoadout(input, preparation);
      if (!evaluation.result) throw evaluation.error;
      fixed = evaluation.result;
      return fixed.finalDamage.finalDamage;
    }
    const { attributes } = preparation;
    const { stats } = attributes;
    const combatRates = ratesFor(stats.critRatePct?.finalTotal ?? 0, stats.extremizationPct?.finalTotal ?? 0);
    const selectedAttack = stats[attackKey]?.finalTotal ?? 0;
    const double = stats.doubleAttackPct?.finalTotal ?? 0;
    const skill = stats.skillTypeAttackPct?.finalTotal ?? 0;
    attackBase ??= { ...fixed.attack };
    if (!attack || attackBase.selectedAttack !== selectedAttack || lastDouble !== double || lastSkill !== skill) {
      attackBase.selectedAttack = selectedAttack;
      attack = applyAttackBonuses(attackBase, double, skill);
      lastDouble = double;
      lastSkill = skill;
    }
    // 固定倍率只複製一次。兩套下衣各用自己的試算資料，不修改原始結果。
    const variants = fixed.lowerwearConfigurations;
    first ??= { ...(variants ? variants[0].result : fixed) };
    first.attributes = attributes;
    first.attack = attack;
    first.combatRates = combatRates;
    const damage = calculateFinalDamage(finalDamageInputs(input, first), 'value');
    if (!variants) return damage;
    second ??= { ...variants[1].result };
    second.attributes = attributes;
    second.attack = attack;
    second.combatRates = combatRates;
    return (damage + calculateFinalDamage(finalDamageInputs(input, second), 'value')) / 2;
  };
}

/** 依原始順序留下固定詞條，右冰部位與套效則在原位置讀取當次數值。
 * 不能先把固定值加總再補差額，否則浮點數的加法順序會改變。 */
function prepareIceTotals(input: LoadoutCalculationInput, positions: Map<string, number>,
  indices: number[], initial?: Preparation) {
  const { shared, lowerwearA, lowerwearB, lowerwearAlternativeEnabled } = input.sources;
  const previous = [...shared];
  const moving = new Set(indices);
  if (moving.size !== indices.length || positions.has('character-base') || positions.has('weapon-base-attack')) return null;
  positions.set('character-base', -1);
  if ([...lowerwearA, ...lowerwearB].some(source => positions.has(source.sourceId))) return null;
  const base = initial ?? prepareLoadoutAttributes(input, true);
  const stats = { ...base.attributes.stats };
  const conditional = { ...base.attributes.conditionalDamage };
  const trial = { ...base, attributes: { stats, conditionalDamage: conditional } };
  // 每輪只改少量詞條，沿用同一份清單，按首次出現順序各更新一次。
  const changed: string[] = [];
  function markChanged(key: string) {
    if (!changed.includes(key)) changed.push(key);
  }
  type SourceEntry = EffectValueDetail | { index: number; detail: EffectValueDetail };
  const plans = new Map<string, {
    entries: SourceEntry[]; sources: EffectValueDetail[]; update?: ReturnType<typeof prepareSharedStatTrial>;
  }>();
  indices.sort((a, b) => a - b);

  function collect(key: string, original: readonly EffectValueDetail[]) {
    let plan = plans.get(key);
    if (!plan) {
      const entries: SourceEntry[] = [];
      let next = 0;
      const addSlot = () => entries.push({ index: indices[next++], detail: { sourceId: '', valuePct: 0 } });
      for (const detail of original) {
        // 武器基礎攻擊力、下衣條件效果都在共用裝備之後。
        const position = positions.get(detail.sourceId) ?? Infinity;
        while (next < indices.length && indices[next] < position) addSlot();
        if (!moving.has(position)) entries.push(detail);
      }
      while (next < indices.length) addSlot();
      plan = { entries, sources: [] };
      plans.set(key, plan);
    }
    // 試算只回傳傷害數字。各詞條重用自己的明細，原始配裝的來源保持唯讀。
    const { entries, sources } = plan;
    let count = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if ('sourceId' in entry) { sources[count++] = entry; continue; }
      const source = shared[entry.index];
      const valuePct = source.stats[key];
      if (valuePct === undefined) continue;
      entry.detail.sourceId = source.sourceId;
      entry.detail.valuePct = valuePct;
      sources[count++] = entry.detail;
    }
    sources.length = count;
    return plan;
  }

  return () => {
    changed.length = 0;
    for (let i = 0; i < indices.length; i++) {
      const index = indices[i];
      const before = previous[index], after = shared[index];
      if (before === after) continue;
      // 移除的詞條也要更新，避免沿用上一套的加成。
      if (!after.sourceId.trim()) return null;
      for (const key in before.stats) {
        if (Object.hasOwn(before.stats, key) && !Object.hasOwn(after.stats, key)) markChanged(key);
      }
      for (const key in after.stats) {
        if (!Object.hasOwn(after.stats, key)) continue;
        if (!Number.isFinite(after.stats[key])) return null;
        // 同部位換裝後，數值與來源都相同的詞條可以直接沿用。
        if (before.sourceId !== after.sourceId || before.stats[key] !== after.stats[key]) markChanged(key);
      }
      previous[index] = after;
    }
    for (let i = 0; i < changed.length; i++) {
      const key = changed[i];
      if (key === 'strongerPct' || key === 'heatPct') {
        const field = key === 'strongerPct' ? 'strongerSources' : 'heatSources';
        const { sources } = collect(key, base.attributes.conditionalDamage[field]);
        const result = aggregateConditionalSources(sources, 'conditionalDamage.' + key);
        conditional[key] = result.totalPct;
        conditional[field] = result.sources;
        continue;
      }
      // 攻擊等級會改變武器基礎值。乘算、未知詞條也交回完整引擎處理。
      const detail = base.attributes.stats[key];
      if (!Object.hasOwn(base.attributes.stats, key) || key === 'attackLevel' || key === 'multiplicativeDamagePct' || key === 'multiplicativeCritDamagePct') return null;
      const plan = collect(key, detail.sharedSources);
      plan.update ??= prepareSharedStatTrial(detail, lowerwearAlternativeEnabled !== false);
      stats[key] = plan.update(plan.sources);
    }
    return trial;
  };
}

/**
 * One search fixes everything except right-ice slots and their active sets. Take
 * positions from a fully resolved candidate so even floating-point addition order
 * stays identical. Unusual mappings keep the full per-candidate projection.
 */
export function prepareIceDamage(data: GameData, input: LoadoutCalculationInput, effects: readonly StatContribution[],
  initial?: Preparation, initialResult?: LoadoutCalculationResult) {
  const { rightIceSelections: slots, itemForField } = catalogIdentity(data);
  const changing = new Set([...slots.map(row => row.selectionField), ...data.rightIceSets.selectionFields]);
  const { fixedEffects, optionalEffects, conditionalEffects } = data.parameters;
  if (slots.some(row => row.enabledBy || (row.configuration && row.configuration !== 'shared'))
    || [...fixedEffects, ...optionalEffects].some(row => row.requiredSelection && changing.has(row.requiredSelection.settingKey))
    || conditionalEffects.some(row => changing.has(row.settingKey))
    || data.accessoryEffects.groups.some(group => changing.has(group.selectionField))) return null;

  const shared = [...input.sources.shared];
  const positions = new Map(shared.map((source, index) => [source.sourceId, index]));
  if (positions.size !== shared.length) return null;
  const fields = slots.map(slot => {
    const sourceId = 'simulator:' + slot.selectionField;
    return { slot, sourceId, index: positions.get(sourceId), cache: new Map<string, StatContribution>() };
  });
  const setIndices = effects.map(effect => positions.get(effect.sourceId));
  if (fields.some(field => field.index === undefined) || setIndices.some(index => index === undefined)) return null;
  const trial = { ...input, sources: { ...input.sources, shared } };
  const indices = [...fields.map(field => field.index!), ...setIndices.map(index => index!)];
  let totals = prepareIceTotals(trial, positions, indices, initial);
  const score = prepareIceScoring(trial, initialResult);

  return (items: Record<string, string>, activeSets: readonly StatContribution[]) => {
    if (activeSets.length !== setIndices.length) throw new Error('套效數量與搜尋條件不符。');
    for (let i = 0; i < fields.length; i++) {
      const { slot, sourceId, index, cache } = fields[i];
      const id = items[slot.selectionField];
      let source = cache.get(id);
      if (!source) {
        source = activePhaseSource(resolveEquipmentItemContribution(
          data.catalogs[slot.catalogFile], id, slot.slotId, sourceId, slot.application, itemForField(slot.selectionField, id),
        ), input.bossHealthCondition);
        cache.set(id, source);
      }
      shared[index!] = source;
    }
    for (let i = 0; i < activeSets.length; i++) {
      shared[setIndices[i]!] = activePhaseSource(activeSets[i], input.bossHealthCondition);
    }
    if (totals) {
      const preparation = totals();
      if (preparation) return score(preparation);
      totals = null;
    }
    return calculateLoadout(trial).finalDamage.finalDamage;
  };
}
