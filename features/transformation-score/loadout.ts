import { DefenseRateError } from '../../calculation/battle-defense.ts';
import { resolveNephronArmorSources } from '../../calculation/nephron-armor.ts';
import { attributeLabel } from '../../frontend/attribute-label.ts';
import { calculateLoadout, calculateLoadoutCombatRates, finalDamageInputs, type LoadoutCalculationInput, type LoadoutCalculationResult } from '../../calculation/loadout-engine.ts';
import { calculateFinalDamage } from '../../calculation/final-damage.ts';
import { calculateAttack, calculateWeaponBaseAttack } from '../../calculation/attack.ts';
import { aggregateStat } from '../../calculation/attribute-aggregation.ts';
import type { AggregatedAttributeDetail, AttributeRule, ResolvedAttackParameters, StatContribution } from '../../calculation/types.ts';
import { resolveWeaponTransformation } from '../../calculation/weapon-transformations.ts';
import { catalogLabel } from '../../frontend/catalog-identity.ts';
import { upgradeCatalogState } from '../../frontend/legacy-catalog.ts';
import { weaponTypeField, abyssWeapon, selectedWeapon } from '../../calculation/weapon-types.ts';
import type { GameData } from '../../frontend/data.ts';
import { battleDefenseSettings, projectEquipmentDefenseRates, evaluateLoadout } from '../../frontend/projection.ts';
import { parseState, type LoadoutState } from '../../frontend/state.ts';
import { compareRolls, ratingRule, type RatingRule, type Selection } from './scoring.ts';
import { normalizeTransformationSelections, normalizeTransformationValues, UNRELATED_TRANSFORMATION } from '../../calculation/transformation-selections.ts';

// Keep the scoring dependencies behind the same on-demand entry as the damage engine.
export { normalizeTransformationSelections, UNRELATED_TRANSFORMATION };
export { scoreConfiguration } from './scoring.ts';

/** Read the equipped defense once, independently of rating mode and simulated rolls. */
export function readScoreDraft(data: GameData, raw: string) {
  const state = parseState(raw);
  if (!state) return;
  return { state, rates: projectEquipmentDefenseRates(data, state) };
}

type WearSet = 'shared' | 'lowerwearA' | 'lowerwearB';
type ResolveLines = (lines: readonly Selection[]) => readonly StatContribution[];
type Defense = ReturnType<typeof battleDefenseSettings>;
type SourceLists = Pick<AggregatedAttributeDetail, 'sharedSources' | 'lowerwearASources' | 'lowerwearBSources'>;

// The engine appends rolls after each group's existing sources. Their raw sum
// is sufficient, provided we keep both pants separate and apply caps last.
function trialSources(detail: AggregatedAttributeDetail, replaceWeapon: boolean): SourceLists {
  const prefix = (valuePct: number) => valuePct === 0 ? [] : [{ sourceId: 'score:subtotal', valuePct }];
  // Sum the prefix directly: subtracting a rounded weapon from the total can
  // lose precision at an attack rounding boundary.
  const shared = replaceWeapon ? detail.sharedSources.slice(0, -1).reduce((sum, entry) => sum + entry.valuePct, 0)
    : detail.sharedTotal;
  return { sharedSources: prefix(shared), lowerwearASources: prefix(detail.lowerwearA), lowerwearBSources: prefix(detail.lowerwearB) };
}

// Compile only the channels that a roll can change. Keep the original source
// order for repeated stats (e.g. ordinary and enhancement-scaled attack).
function prepareTrial(data: GameData, input: LoadoutCalculationInput, result: LoadoutCalculationResult,
  resolved: ResolvedAttackParameters, wearSet: WearSet, rules: readonly RatingRule[], resolve: ResolveLines) {
  const dual = input.sources.lowerwearAlternativeEnabled !== false;
  const variants = result.lowerwearConfigurations;
  const first = finalDamageInputs(input, variants?.[0].result ?? result);
  const second = variants?.[1] && finalDamageInputs(input, variants[1].result);
  const stats = result.attributes.stats;
  const keys = new Set(rules.map(rule => rule.statKey));
  const ordinary = data.attributes.attributes.filter(item => item.calculationScope === 'characterTotal');
  for (const key of keys) {
    if (!stats[key] || !ordinary.some(item => item.key === key) ||
        !(Object.hasOwn(first, key) || ['attackLevel', 'doubleAttackPct', 'skillTypeAttackPct', 'critRatePct', 'extremizationPct'].includes(key))) {
      return undefined;
    }
  }
  const attacks = ['physicalAttack', 'magicalAttack'] as const;
  if (keys.has('attackLevel')) {
    for (const key of attacks) {
      if (stats[key]?.sharedSources.at(-1)?.sourceId !== 'weapon-base-attack') return undefined;
      keys.add(key);
    }
  }
  const channels = new Map<string, { rule: AttributeRule; detail: SourceLists }>();
  for (const rule of input.attributeRules) {
    if (keys.has(rule.key)) channels.set(rule.key, {
      rule, detail: trialSources(stats[rule.key], rule.key === 'physicalAttack' || rule.key === 'magicalAttack'),
    });
  }
  if (channels.size !== keys.size) return undefined;
  const baseAttack = {
    ...resolved, attackType: input.attackType, physicalAttack: stats.physicalAttack.finalTotal,
    magicalAttack: stats.magicalAttack.finalTotal, doubleAttackPct: stats.doubleAttackPct.finalTotal,
    skillTypeAttackPct: stats.skillTypeAttackPct.finalTotal, attackLevel: stats.attackLevel.finalTotal,
  };
  const rates = {
    classId: input.classId, classCombatEffects: input.classCombatEffects, targetCritPenaltyPct: input.targetCritPenaltyPct,
    combatRateSourceRules: input.combatRateSourceRules, combatRateSourceValues: input.combatRateSourceValues,
    additionalCritRateEffects: input.additionalCritRateEffects, additionalExtremizationEffects: input.additionalExtremizationEffects,
    baseCritRatePct: stats.critRatePct.finalTotal, baseExtremizationPct: stats.extremizationPct.finalTotal,
  };

  const changesFor = (sources: readonly StatContribution[]) => {
    const changes: Record<string, AggregatedAttributeDetail> = {};
    const overrides: Record<string, number> = {};
    for (const source of sources) {
      for (const [key, valuePct] of Object.entries(source.stats)) {
        const { rule, detail } = channels.get(key)!;
        const { sharedSources, lowerwearASources, lowerwearBSources } = changes[key] ?? detail;
        const extra = { sourceId: source.sourceId, valuePct };
        changes[key] = aggregateStat(rule, dual,
          wearSet === 'shared' ? [...sharedSources, extra] : sharedSources,
          wearSet === 'lowerwearA' ? [...lowerwearASources, extra] : lowerwearASources,
          wearSet === 'lowerwearB' && dual ? [...lowerwearBSources, extra] : lowerwearBSources);
        if (Object.hasOwn(first, key)) overrides[key] = changes[key].finalTotal;
      }
    }
    if (changes.attackLevel || changes.doubleAttackPct || changes.skillTypeAttackPct) {
      const attack = { ...baseAttack };
      if (changes.attackLevel) {
        attack.attackLevel = changes.attackLevel.finalTotal;
        const weapon = calculateWeaponBaseAttack({ ...resolved, attackLevel: attack.attackLevel });
        for (const key of attacks) {
          const { rule, detail: { sharedSources, lowerwearASources, lowerwearBSources } } = channels.get(key)!;
          attack[key] = aggregateStat(rule, dual,
            [...sharedSources, { sourceId: 'weapon-base-attack', valuePct: weapon[key] }],
            lowerwearASources, lowerwearBSources).finalTotal;
        }
      }
      if (changes.doubleAttackPct) attack.doubleAttackPct = changes.doubleAttackPct.finalTotal;
      if (changes.skillTypeAttackPct) attack.skillTypeAttackPct = changes.skillTypeAttackPct.finalTotal;
      const bounds = calculateAttack(attack);
      overrides.lowerDamage = bounds.lowerDamage;
      overrides.upperDamage = bounds.upperDamage;
    }
    if (changes.critRatePct || changes.extremizationPct) {
      const combat = calculateLoadoutCombatRates({ ...rates,
        baseCritRatePct: changes.critRatePct?.finalTotal ?? rates.baseCritRatePct,
        baseExtremizationPct: changes.extremizationPct?.finalTotal ?? rates.baseExtremizationPct });
      overrides.critRate = combat.critRate.finalRate;
      overrides.extremizationRate = combat.extremization.finalRate;
    }
    return overrides;
  };

  // 只保留目前部位各檔位改變的屬性。手動試算的任意組合不進入快取。
  const tiers = new Map<string, Map<number, Record<string, number>>>();
  return (defense: Defense, baseline?: number) => {
    const a = { ...first, ...defense };
    const b = second && { ...second, ...defense };
    const damage = (changes: Record<string, number>) => {
      const value = calculateFinalDamage({ ...a, ...changes }).finalDamage;
      return b ? (value + calculateFinalDamage({ ...b, ...changes }).finalDamage) / 2 : value;
    };
    const baselineDamage = baseline ?? damage({});
    const trial = (lines: readonly Selection[], catalog: boolean) => {
      if (catalog && lines.length === 1 && lines[0].roll !== null) {
        const { choice, roll } = lines[0];
        let rolls = tiers.get(choice);
        if (!rolls) tiers.set(choice, rolls = new Map());
        let changes = rolls.get(roll);
        if (!changes) {
          changes = changesFor(resolve(lines));
          rolls.set(roll, changes);
        }
        return damage(changes);
      }
      const sources = resolve(lines);
      return sources.length ? damage(changesFor(sources)) : baselineDamage;
    };
    return { baselineDamage, trial };
  };
}

// Future non-additive transformation rules still use the full engine.
function fullTrial(input: LoadoutCalculationInput, wearSet: WearSet) {
  return (sources: readonly StatContribution[]) =>
    calculateLoadout({ ...input, sources: { ...input.sources, [wearSet]: [...input.sources[wearSet], ...sources] } }).finalDamage.finalDamage;
}

function rateTrials(rules: RatingRule[], lineCount: number, baselineDamage: number,
  trial: (lines: readonly Selection[], catalog: boolean) => number) {
  if (!(baselineDamage > 0) || !Number.isFinite(baselineDamage)) throw new Error('目前配裝的基準傷害必須大於零。');
  const simulate = (lines: readonly Selection[], catalog: boolean) => {
    try {
      const damage = trial(lines, catalog);
      return Number.isFinite(damage) && damage > 0 ? damage : null;
    } catch (error) {
      if (error instanceof DefenseRateError || (error instanceof RangeError && error.message === 'Defense factor denominator is zero.')) return null;
      throw error;
    }
  };
  // Each comparison already contains distinct rules. Only user-supplied lines
  // need duplicate and unrelated choices cleared before resolving the sources.
  const ratings = compareRolls(baselineDamage, rules, lines => simulate(lines, true), lineCount);
  const simulatedDamage = (lines: readonly Selection[]) => simulate(normalizeTransformationSelections(lines), false);
  return { baselineDamage, simulatedDamage, ...ratings };
}

function rateTransformations(data: GameData, evaluation: ReturnType<typeof evaluateLoadout>,
  wearSet: WearSet, rules: RatingRule[], lineCount: number, resolve: ResolveLines) {
  if (!evaluation.damage || !evaluation.comparisonInput || !evaluation.comparisonPreparation) {
    throw evaluation.damageError ?? new Error('目前配裝無法計算。');
  }
  const { comparisonInput: input, comparisonPreparation: { resolvedAttack } } = evaluation;
  const { result } = evaluation.damage;
  const baseline = result.finalDamage.finalDamage;
  const fixed = { attackLevel: result.attributes.stats.attackLevel?.finalTotal ?? 0,
    weighting: result.finalDamage.skillDamageWeighting, bossDefense: input.enemyDefensePct };
  const prepared = resolvedAttack && prepareTrial(data, input, result, resolvedAttack, wearSet, rules, resolve);
  if (prepared) {
    const withDefense = (rate: number | null, additive: number | null) => {
      const { baselineDamage, trial } = prepared(battleDefenseSettings(rate, additive));
      return rateTrials(rules, lineCount, baselineDamage, trial);
    };
    const { trial } = prepared(battleDefenseSettings(input.externalDefenseBreakRate, input.defenseIgnoreAdditive), baseline);
    return { ...fixed, withDefense, ...rateTrials(rules, lineCount, baseline, trial) };
  }
  const damageFor = fullTrial(input, wearSet);
  return { ...fixed, withDefense: undefined, ...rateTrials(rules, lineCount, baseline, lines => {
    const sources = resolve(lines);
    return sources.length ? damageFor(sources) : baseline;
  }) };
}

function weaponResolver(transforms: GameData['transformations'], enhancementText: string) {
  const sourceIds = transforms.slots.map(slot => 'weapon-transform:' + slot.choiceField);
  return (lines: readonly Selection[]) => {
    const sources: StatContribution[] = [];
    for (let i = 0; i < lines.length; i++) {
      const { choice, roll } = lines[i];
      if (!choice || choice === UNRELATED_TRANSFORMATION || roll === null) continue;
      const rule = transforms.rules.find(item => item.choice === choice);
      if (!rule) throw new Error('無法辨識變換屬性。');
      const source = resolveWeaponTransformation(transforms, {
        sourceId: sourceIds[i], choice, value: roll / rule.valueMultiplier, enhancementText,
      });
      if (source) sources.push(source);
    }
    return sources;
  };
}

export function readRatingLoadout(data: GameData, state: LoadoutState, externalDefenseBreakRate: number | null = 0, defenseIgnoreAdditive: number | null = 0) {
  state = upgradeCatalogState(state);
  const job = data.classes.classes.find(entry => entry.id === state.Job);
  if (!job) throw new Error('目前配裝的職業無法辨識。');
  if (selectedWeapon(state.values) === abyssWeapon) throw new Error(catalogLabel(data, weaponTypeField, abyssWeapon) + '沒有武器變換，可切換至防具評分。');
  const transforms = data.transformations;
  const enhancementText = String(state.values[transforms.enhancementField] ?? '');
  const enhancement = Number(enhancementText.match(/\d+/)?.[0]);
  if (![10, 11, 12, 13].includes(enhancement)) throw new Error('請在傷害計算機選擇 +10 至 +13 的武器，再重新讀取配裝。');
  const rules = transforms.rules.map(ratingRule);
  const values = { ...state.values };
  const warnings = normalizeTransformationValues(transforms, values).messages;
  const rawActual = transforms.slots.map(({ choiceField, valueField }) => {
    const choice = String(values[choiceField] ?? '');
    const value = values[valueField];
    delete values[choiceField];
    delete values[valueField];
    const rule = rules.find(item => item.choice === choice);
    const raw = rule && value != null && value !== '' ? Number(value) * rule.valueMultiplier : null;
    const roll = raw === null ? null : rule?.rolls.find(tier => Math.abs(tier - raw) < 1e-8) ?? raw;
    return { choice, roll };
  });
  const actual = normalizeTransformationSelections(rawActual);
  if (actual.some((line, i) => line.choice !== rawActual[i].choice)) warnings.push('重複的有效傷害詞條已在本頁模擬中清空，保留第一條。');
  const evaluation = evaluateLoadout(data, { ...state, values }, false, true, externalDefenseBreakRate, defenseIgnoreAdditive);
  const resolve = weaponResolver(transforms, enhancementText);
  return { job, enhancement, actual, rules, warnings,
    ...rateTransformations(data, evaluation, 'shared', rules, transforms.slots.length, resolve) };
}

function armorResolver(armor: GameData['nephronArmor'], slotId: string, enhancement: number, lineCount: number) {
  const empty = { attribute: '', value: undefined };
  return (lines: readonly Selection[]) => {
    const transformations = lines.map(({ choice, roll }) => ({
      attribute: choice, value: roll === null ? undefined : roll / 100,
    }));
    while (transformations.length < lineCount) transformations.push(empty);
    return resolveNephronArmorSources(armor, [{ slotId, enhancement, transformations, magazine: '', magazineLevel: undefined }]);
  };
}

/** Armor field identifiers and tier units are supplied by the same rules as the homepage. */
export function readArmorRatingLoadout(data: GameData, state: LoadoutState, slotId: string, externalDefenseBreakRate: number | null = 0, defenseIgnoreAdditive: number | null = 0) {
  const slot = data.innerwear.slots.find(item => item.id === slotId);
  const field = data.nephronArmor.fields.find(item => item.slotId === slotId);
  if (!slot || !field) throw new Error('無法辨識防具部位。');
  if (state.values[slot.typeField] !== '內布隆') throw new Error(`目前配裝的${slot.name}不是內布隆防具，請先至傷害計算機設定對應裝備。`);
  const condition = state.bossHealthCondition?.enabled ? state.bossHealthCondition : undefined;
  if (field.wearSet !== 'shared' && (condition ? condition.lowerwear !== field.wearSet
      : field.wearSet === 'lowerwearB' && !state.lowerwearAlternativeEnabled)) {
    throw new Error(`${slot.name}未參與首頁目前的下衣計算條件，請調整首頁條件或選擇其他部位。`);
  }
  state = upgradeCatalogState(state);
  const job = data.classes.classes.find(item => item.id === state.Job);
  if (!job) throw new Error('目前配裝的職業無法辨識。');
  const enhancement = Number(String(state.values[slot.enhancementField] ?? '').match(/\d+/)?.[0]);
  if (!Number.isSafeInteger(enhancement)) throw new Error(`請先設定${slot.name}的強化等級。`);
  const rules = data.nephronArmor.transformations.filter(item => item.statKey && item.tierValuesPct.length).map(item => ({
    choice: item.name, label: attributeLabel(item.name), statKey: item.statKey!, valueMultiplier: 100,
    minRoll: item.tierValuesPct[0], maxRoll: item.tierValuesPct.at(-1)!,
    step: Number((item.tierValuesPct[1] - item.tierValuesPct[0]).toFixed(8)), rolls: [...item.tierValuesPct],
    scaleByEnhancement: item.multipliesByEnhancementLevel,
  }));
  const values = { ...state.values };
  const warnings: string[] = [];
  const actual = normalizeTransformationSelections(field.transformFields.map(({ attributeField, valueField }, i) => {
    const choice = String(values[attributeField] ?? '');
    const rule = rules.find(item => item.choice === choice);
    const raw = values[valueField];
    const roll = rule && raw !== undefined && raw !== '' ? rule.rolls.find(tier => Math.abs(tier - Number(raw) * 100) < 1e-8) ?? null : null;
    if (choice && choice !== UNRELATED_TRANSFORMATION && (!rule || roll === null)) warnings.push(`${slot.name}第 ${i + 1} 條變換未有有效數值，請重新選擇。`);
    delete values[attributeField]; delete values[valueField];
    return { choice: rule || choice === UNRELATED_TRANSFORMATION ? choice : '', roll };
  }));
  const baseline = evaluateLoadout(data, { ...state, values }, false, true, externalDefenseBreakRate, defenseIgnoreAdditive);
  const wearSet = condition && field.wearSet !== 'shared' ? 'lowerwearA' : field.wearSet;
  const resolve = armorResolver(data.nephronArmor, slotId, enhancement, field.transformFields.length);
  return { job, enhancement, actual, rules, warnings, lineCount: field.transformFields.length, targetLabel: slot.name,
    ...rateTransformations(data, baseline, wearSet, rules, field.transformFields.length, resolve) };
}
