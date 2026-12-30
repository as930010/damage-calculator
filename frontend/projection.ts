import { catalogIdentity, catalogLabel } from './catalog-identity.ts';
import { upgradeCatalogState } from './legacy-catalog.ts';
import { beastFields, beastMirrorFields, beastRingOptions } from './beast-accessory-fields.ts';
import { resolveSimulatorEquipmentContributions } from "../calculation/equipment-catalog.ts";
import { resolveInnerwearSources } from "../calculation/innerwear.ts";
import { resolveNephronArmorSources, resolveGrettMedalMagazineBonuses, type NephronArmorInput } from "../calculation/nephron-armor.ts";
import { resolveWeaponTransformationsFromFields } from "../calculation/weapon-transformations.ts";
import { beastArmorSkillFields, beastRingSkills, readBeastSkillSelection } from "../calculation/beast-armor-skill.ts";
import { resolveWeaponEngravingSources } from "../calculation/weapon-engravings.ts";
import { abyssWeapon, resolveWeaponEnhancementMilestones, selectedWeapon, selectedWeaponGrowth } from "../calculation/weapon-types.ts";
import { type CooldownContribution, damageContributions, circuitRowContribution, resolveAccessoryEffectOptions, resolveArmorAppraisals, resolveAtmaSetEffects, tunedChipContribution, resolveColorSetEffects, resolveMasterBeastEffects, resolveNamedStatOption, resolveRaidSetEffects, resolveResonanceEffects, resolveRightIceSetEffects, resolveSpiritRecordEffects, resolveSpiritRecordSelections, resolveWeaponGrowth } from "../calculation/equipment-effects.ts";
import type { AttributeRule, CharacterAttributeResult, StatContribution } from "../calculation/types.ts";
import { calculateLoadoutCombatRates, loadoutDefensePercent, prepareLoadoutAttributes, evaluatePreparedLoadout, updateBattleDamage, type LoadoutCalculationInput, type LoadoutCalculationResult } from "../calculation/loadout-engine.ts";
import { resolveClassDamagePassiveContributions } from "../calculation/class-damage-passives.ts";
import { applyClassSkillVersions, resolveClassSkillVersionContributions } from '../calculation/class-skill-versions.ts';
import type { GameData, RequiredSelection } from "./data.ts";
import { DEFAULT_TRANSCENDENCE_SKILL_DAMAGE_SHARE_PCT, normalizePortraitAwakeningSplit, type LoadoutState } from "./state.ts";
import { circuitBoardView, validateCircuitBoardRows, type CircuitBoardRow } from "./circuit-board-rows.ts";

/** A transient rules view excludes unused pants before any validation or source resolution. */
function singleLowerwearData(data: GameData, selected: 'lowerwearA' | 'lowerwearB'): GameData {
  const excluded = selected === 'lowerwearA' ? 'lowerwearB' : 'lowerwearA';
  const slots = <T extends { wearSet: string }>(entries: readonly T[]) => entries.filter(entry => entry.wearSet !== excluded);
  return { ...data,
    mapping: { ...data.mapping, selections: data.mapping.selections.filter(entry => entry.configuration !== excluded),
      magicStoneSelections: { ...data.mapping.magicStoneSelections,
        inputGroups: data.mapping.magicStoneSelections.inputGroups.filter(entry => entry.configuration !== excluded) } },
    innerwear: { ...data.innerwear, slots: slots(data.innerwear.slots) },
    nephronArmor: { ...data.nephronArmor, fields: slots(data.nephronArmor.fields) },
    appraisals: { ...data.appraisals, slots: slots(data.appraisals.slots) },
    chipSlots: { ...data.chipSlots, slots: slots(data.chipSlots.slots) },
    circuits: { ...data.circuits, inputs: slots(data.circuits.inputs) },
  };
}

/** A manual boss-health choice excludes the opposite phase even for trial equipment. */
export function activePhaseSource(source: StatContribution, comparison?: 'above' | 'below'): StatContribution {
  if (!comparison) return source;
  const inactive = comparison === 'above' ? 'heatPct' : 'strongerPct';
  if (source.stats[inactive] === undefined) return source;
  const stats = { ...source.stats }; delete stats[inactive];
  return { ...source, stats };
}

/** UI state to supported stat sources; game arithmetic remains in calculation/. */
export function resolveLoadoutSources(data: GameData, state: LoadoutState, cooldown?: CooldownContribution[]) {
  state = upgradeCatalogState(state);
  const identity = catalogIdentity(data);
  const condition = state.bossHealthCondition?.enabled ? state.bossHealthCondition : undefined;
  if (condition) {
    data = singleLowerwearData(data, condition.lowerwear);
    state = { ...state, lowerwearAlternativeEnabled: condition.lowerwear === 'lowerwearB' };
  }
  const values = state.values;
  const weapon = selectedWeapon(values);
  const isAbyssWeapon = weapon === abyssWeapon;
  const weaponEnhancement = String(values["Weapon.ENHC"] ?? "");
  const weaponEnhancementLevel = weaponEnhancement ? Number(weaponEnhancement.match(/\d+/)?.[0]) : undefined;
  const characterBaseStats = { ...data.parameters.characterBase, ...data.parameters.characterBaseByClass?.[state.Job] };
  const text = (key: string) => String(values[key] ?? "");
  const number = (key: string) => values[key] === undefined || values[key] === "" ? undefined : Number(values[key]);
  // 第五顆魔法石、內布隆變換與百億鑑定共用同一份穿戴判斷。
  const enabledValues: Record<string, boolean> = { "Lowerwear.Alternative.Enabled": state.lowerwearAlternativeEnabled };
  const nephronSlots = new Map<string, typeof data.nephronArmor.fields[number]['wearSet']>();
  const nephronSelections: NephronArmorInput[] = [];
  const filled = (id: string) => values[id] !== undefined && values[id] !== '';
  for (const field of data.nephronArmor.fields) {
    if (field.enabledBy && !state.lowerwearAlternativeEnabled) continue;
    const slot = data.innerwear.slots.find(entry => entry.id === field.slotId);
    if (!slot || values[slot.typeField] !== '內布隆') continue;
    nephronSlots.set(slot.id, field.wearSet);
    enabledValues['Nephron.Innerwear.' + field.part] = true;
    if (!filled(slot.enhancementField) && !filled(slot.forgingField) && !filled(field.magazineField) && !filled(field.magazineLevelField)
      && !field.transformFields.some(row => filled(row.attributeField) || filled(row.valueField))) continue;
    nephronSelections.push({
      slotId: field.slotId, enhancement: values[slot.enhancementField],
      transformations: field.transformFields.map(({ attributeField, valueField }) => ({
        attribute: text(attributeField), value: number(valueField),
      })),
      magazine: text(field.magazineField), magazineLevel: values[field.magazineLevelField],
    });
  }
  const equipment = resolveSimulatorEquipmentContributions(data.mapping, data.catalogs,
    { selectedItems: values, enabledValues }, identity.itemForField);
  const inner = resolveInnerwearSources(data.innerwear, data.attack, state.Job, values, state.lowerwearAlternativeEnabled);
  const selectionMatches = (rule?: RequiredSelection) => !rule || (typeof rule.value === 'string'
    ? text(rule.settingKey) === rule.value : rule.value.includes(text(rule.settingKey)));
  const shared = [
    ...resolveClassDamagePassiveContributions(data.classDamagePassives, state.Job),
    ...resolveClassSkillVersionContributions(state.Job, data.classes.convertedSkillStats, state.classSkillVersions),
  ];
  for (const { sourceId, stats, requiredSelection } of data.parameters.fixedEffects) {
    if (selectionMatches(requiredSelection)) shared.push({ sourceId, stats });
  }
  for (const { sourceId, stats, stateKey, defaultEnabled, requiredSelection } of data.parameters.optionalEffects) {
    if ((state[stateKey] ?? defaultEnabled) && selectionMatches(requiredSelection)) shared.push({ sourceId, stats });
  }
  for (const { sourceId, stats, settingKey, selectorValue } of data.parameters.conditionalEffects) {
    if (text(settingKey) === selectorValue) shared.push({ sourceId, stats });
  }
  shared.push(...equipment.shared, ...inner.shared);
  const groups: Record<"shared" | "lowerwearA" | "lowerwearB", StatContribution[]> = {
    shared,
    lowerwearA: [...equipment.lowerwearA, ...inner.lowerwearA], lowerwearB: [...equipment.lowerwearB, ...inner.lowerwearB],
  };
  for (const contribution of resolveNephronArmorSources(data.nephronArmor, nephronSelections)) {
    const slotId = contribution.sourceId.split(":")[1];
    const wearSet = nephronSlots.get(slotId);
    if (wearSet) groups[wearSet].push(contribution);
  }
  let lowerwearBonusSources: LoadoutCalculationInput['lowerwearBonusSources'];
  if (text('Accessory.Earring') === 'accessories-grett-medal') {
    const bonusesFor = (wearSet: 'lowerwearA' | 'lowerwearB') => resolveGrettMedalMagazineBonuses(nephronSelections
      .filter(({ slotId }) => {
        const group = nephronSlots.get(slotId);
        return group === 'shared' || group === wearSet;
      })
      .map(selection => data.nephronArmor.magazines.find(entry => entry.id === selection.magazine)?.medalGroup));
    const lowerwearA = bonusesFor(condition?.lowerwear ?? 'lowerwearA');
    const lowerwearB = !condition && state.lowerwearAlternativeEnabled ? bonusesFor('lowerwearB') : lowerwearA;
    if (lowerwearA === lowerwearB || JSON.stringify(lowerwearA) === JSON.stringify(lowerwearB)) groups.shared.push(...lowerwearA);
    else lowerwearBonusSources = { lowerwearA, lowerwearB };
  }
  for (const entry of resolveArmorAppraisals(data.appraisals, {
    optionsBySlot: Object.fromEntries(data.appraisals.slots.map((slot) => [
      slot.id, nephronSlots.has(slot.id) ? [] : slot.inputFields.map(text),
    ])),
    enabledInputs: { "Lowerwear.Alternative.Enabled": state.lowerwearAlternativeEnabled },
  })) groups[entry.wearSet].push(...entry.contributions);
  for (const slot of data.chipSlots.slots) {
    if (slot.enabledBy && !state.lowerwearAlternativeEnabled) continue;
    const chipName = text(slot.attributeField), tuning = text(slot.tuningField);
    if (!chipName && !tuning) continue;
    const chip = data.chips.chips.find((entry) => entry.id === chipName);
    if (!chip || !tuning) throw new RangeError("請填完整系統芯片與芯片調校等級。");
    groups[slot.wearSet].push(tunedChipContribution(chip, tuning, `chip:${slot.id}`));
  }
  if (state.lowerwearAlternativeEnabled && !condition) {
    const lowerwearChip = data.chipSlots.slots.find(slot => slot.id === "lowerwear")!;
    const alternativeChip = data.chipSlots.slots.find(slot => slot.id === "lowerwearAlternative")!;
    const lowerwearAttribute = text(lowerwearChip.attributeField);
    const alternativeAttribute = text(alternativeChip.attributeField);
    const conditionalAttributes = new Set(["chip-strongerPct", "chip-heatPct"]);
    if (lowerwearAttribute && lowerwearAttribute === alternativeAttribute && conditionalAttributes.has(lowerwearAttribute)
      && text(lowerwearChip.tuningField) && text(alternativeChip.tuningField)) {
      throw new RangeError("下衣與強/排褲不可同時使用「" + catalogLabel(data, lowerwearChip.attributeField, lowerwearAttribute) + "」芯片。請讓兩套配置分別使用「強者%」與「排熱%」，以符合 Boss 體力切換條件。");
    }
  }
  const selectedColor = text(data.colorSetEffects.settingKey);
  const colorSetOption = data.colorSetEffects.options.find(option => option.name === selectedColor);
  const requiredCircuitAttribute = colorSetOption?.calculatedStat?.requiredAttribute ?? "";
  let requiredCircuitValue = 0;
  let lowerwearRows: readonly CircuitBoardRow[] = [], alternativeRows: readonly CircuitBoardRow[] = [];
  for (const slot of data.circuits.inputs) {
    if (!state.lowerwearAlternativeEnabled && slot.wearSet === "lowerwearB") continue;
    const rows = circuitBoardView(values, slot);
    validateCircuitBoardRows(rows, slot.attributeOptions, slot.slot + "電路板");
    if (slot.slot === "lowerwear") lowerwearRows = rows;
    if (slot.slot === "lowerwearAlternative") alternativeRows = rows;
    const numbered = slot.slot === "gloves" || rows.length > 1;
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      const source = circuitRowContribution(data.circuits, slot, row, numbered ? index + 1 : undefined);
      if (source) groups[slot.wearSet].push(source);
      else if (row.attribute && row.percentageValue !== null && row.attribute !== "無關傷害") {
        throw new RangeError("電路板「" + row.attribute + "」尚未有屬性對應，請使用已定義的屬性名稱。");
      }
      if (slot.slot === "gloves" && row.attribute === requiredCircuitAttribute) requiredCircuitValue += row.percentageValue ?? 0;
    }
  }
  if (state.lowerwearAlternativeEnabled && !condition) {
    const conflict = lowerwearRows.find(row => (row.attribute === '強者%' || row.attribute === '排熱%') && (row.percentageValue ?? 0) > 0
      && alternativeRows.some(peer => peer.attribute === row.attribute && (peer.percentageValue ?? 0) > 0));
    if (conflict) {
      throw new RangeError("下衣與強/排褲不可同時使用「" + conflict.attribute + "」。請讓兩套配置分別使用「強者%」與「排熱%」，以符合 Boss 體力切換條件。");
    }
  }
  groups.shared.push(...resolveColorSetEffects(data.colorSetEffects, selectedColor, requiredCircuitAttribute, requiredCircuitValue));
  if (isAbyssWeapon) groups.shared.push(...resolveWeaponEnhancementMilestones(data.growth, weaponEnhancementLevel));
  else groups.shared.push(...resolveWeaponTransformationsFromFields(data.transformations, values));
  groups.shared.push(...resolveWeaponEngravingSources(values, data.attack.weaponEnhancementFactors));
  const growthOptions = selectedWeaponGrowth(data.growth, values);
  const growth = resolveWeaponGrowth(growthOptions, text(growthOptions.settingKey));
  if (growth) groups.shared.push(growth);
  for (const group of Object.values(data.weaponAppraisals.groups)) {
    const source = resolveNamedStatOption(group.options, text(group.settingKey), `weapon-appraisal:${group.settingKey}`, 'id');
    if (source) groups.shared.push(source);
  }
  for (const fieldId of data.giantStones.settingKeys) {
    const source = resolveNamedStatOption(data.giantStones.options, text(fieldId), `giant-stone:${fieldId}`, 'id');
    if (source) groups.shared.push(source);
  }
  const grade = text(data.weaponGrades.settingKey);
  for (const { id, settingKeys, presetByGrade, options } of data.weaponGrades.colorGroups) {
    const saved = settingKeys.some(field => values[field] !== undefined);
    const preset = saved ? undefined : options.find(option => option.id === presetByGrade[grade]);
    // Adjacent slots usually use the same stone. Resolve once per run, keeping each slot's source.
    let previous = '';
    let stats: StatContribution['stats'] | undefined;
    for (let index = 0; index < settingKeys.length; index++) {
      const selection = saved ? text(settingKeys[index]) : preset?.id ?? '';
      if (!selection) continue;
      const sourceId = `weapon-magic-stone:${id}:${index + 1}`;
      if (selection !== previous) {
        stats = resolveNamedStatOption(options, selection, sourceId, 'id')?.stats;
        previous = selection;
      }
      if (stats) groups.shared.push({ sourceId, stats });
    }
  }
  const accessoryAppraisalSelections: Record<string, string> = {};
  const accessoryAppraisalEquipment: Record<string, string> = {};
  for (const group of data.accessoryEffects.groups) {
    const itemId = text(group.selectionField);
    if (!itemId) continue;
    const item = identity.itemForField(group.selectionField, itemId);
    const appraisal = item?.slotId === group.slotId ? item.appraisal : undefined;
    if (!appraisal || appraisal.canAppraise === null || appraisal.effectCount === null) continue;
    if (appraisal.canAppraise) {
      if (!Number.isInteger(appraisal.effectCount) || appraisal.effectCount < 1 || appraisal.effectCount > group.inputFields.length) {
        throw new RangeError(`${itemId} 的鑑定條數必須介於 1 與 ${group.inputFields.length} 之間。`);
      }
      for (const fieldId of group.inputFields.slice(0, appraisal.effectCount)) accessoryAppraisalSelections[fieldId] = text(fieldId);
      accessoryAppraisalEquipment[group.selectionField] = itemId;
    } else if (appraisal.effectCount !== 0) {
      throw new RangeError(`${itemId} 不可鑑定時，鑑定條數必須設為 0。`);
    }
  }
  groups.shared.push(...resolveAccessoryEffectOptions(data.accessoryEffects, accessoryAppraisalSelections, accessoryAppraisalEquipment));
  const { accessoryFields, rightIceSelections, itemForField } = identity;
  const series = rightIceSelections.map(({ selectionField }) => itemForField(selectionField, text(selectionField))?.seriesId);
  groups.shared.push(
    ...resolveRightIceSetEffects(data.rightIceSets, series, data.rightIceSets.selectionFields.map(text)),
    ...damageContributions(resolveResonanceEffects(data.resonance, values), cooldown),
    ...resolveRaidSetEffects(data.raidSets, accessoryFields.map(text), weapon),
  );
  const atmaPieces = accessoryFields.filter(field => itemForField(field, text(field))?.atmaPiece).length;
  groups.shared.push(...resolveAtmaSetEffects(data.atma, atmaPieces, text("Atma.Element"), text("Atma.Color")));
  const manual = ([attribute, value]: readonly [string, string]) => ({ attribute: text(attribute), value: number(value) });
  groups.shared.push(...damageContributions(resolveMasterBeastEffects(data.masterBeast, {
    armorSkill: readBeastSkillSelection(beastArmorSkillFields, values),
    ringSkills: beastRingSkills.map(skill => readBeastSkillSelection(skill, values)),
    overallOption: text("MasterBeast.OverallPotential"), headOptions: beastFields.head.fixedFields!.map(text),
    ringOptions: beastRingOptions.map(text),
    headManual: manual(beastFields.head.stoneFields!),
    necklaceManual: manual(beastFields.necklace.stoneFields!),
    ringManual: [manual(beastFields.ring1.stoneFields!), manual(beastFields.ring2.stoneFields!)],
    mirrorManual: beastMirrorFields.map(manual),
  }), cooldown));
  const selectedSpiritClasses = data.spiritRecord.classSelectors.settingKeys.map(text);
  const selectedSpiritRecords = resolveSpiritRecordSelections(data.spiritRecord, selectedSpiritClasses);
  groups.shared.push(...damageContributions(resolveSpiritRecordEffects(data.spiritRecord, state.Job, data.classes.classes.find(entry => entry.id === state.Job)!.attackType, selectedSpiritRecords), cooldown));
  const addNamedOption = (catalog: readonly import("../calculation/equipment-effects.ts").NamedStatOption[], fieldId: string,
    source: string, key: 'id' | 'name' = 'id') => {
    const contribution = resolveNamedStatOption(catalog, text(fieldId), `${source}:${fieldId}`, key);
    if (contribution) groups.shared.push(contribution);
  };
  addNamedOption(data.otherEffects.titles, "Effect.Title", "title");
  addNamedOption(data.otherEffects.consumables, "Effect.Consumable", "consumable");
  addNamedOption(data.otherEffects.environments, "Effect.Environment", "environment");
  addNamedOption(data.otherEffects.peakOptions, "Peak.Option", "peak-option");
  addNamedOption(data.pets.options, "Pet.Passive", "pet");
  for (const effect of data.otherEffects.binaryEffects) addNamedOption(effect.options, effect.settingKey, effect.name);
  const portraitAwakening = data.otherEffects.portraitAwakening;
  const rawStrong = values[portraitAwakening.strongSettingKey];
  const rawTranscendence = values[portraitAwakening.transcendenceSettingKey];
  const hasStrong = rawStrong !== undefined && rawStrong !== '';
  const hasTranscendence = rawTranscendence !== undefined && rawTranscendence !== '';
  if (hasStrong || hasTranscendence) {
    const readPortraitValue = (raw: string | number | undefined, label: string): number | undefined => {
      if (raw === undefined || raw === '') return undefined;
      const value = typeof raw === 'number' ? raw : /^\d+$/.test(raw.trim()) ? Number(raw) : Number.NaN;
      if (!Number.isInteger(value) || value < 0 || value > portraitAwakening.maxPct) {
        throw new RangeError(`立繪、覺醒的${label}必須是 ${portraitAwakening.minPct}–${portraitAwakening.maxPct} 的正整數；0% 僅作為自動補足結果。`);
      }
      return value;
    };
    const strongValue = readPortraitValue(rawStrong, "強烈技傷");
    const transcendenceValue = readPortraitValue(rawTranscendence, "超越技傷");
    if (strongValue !== undefined && transcendenceValue !== undefined
      && strongValue + transcendenceValue !== portraitAwakening.maxTotalPct) {
      throw new RangeError(`立繪、覺醒的強烈技傷與超越技傷合計必須為 ${portraitAwakening.maxTotalPct}%。`);
    }
    const split = normalizePortraitAwakeningSplit(strongValue, transcendenceValue, portraitAwakening.maxTotalPct);
    const portraitSkillValues = [
      { statKey: portraitAwakening.strongStatKey, value: split.strongSkillDamagePct },
      { statKey: portraitAwakening.transcendenceStatKey, value: split.transcendenceSkillDamagePct },
    ];
    groups.shared.push({
      sourceId: `立繪、覺醒:${portraitAwakening.legacySettingKey}`,
      stats: Object.fromEntries(portraitSkillValues.filter(entry => entry.value > 0).map(entry => [entry.statKey, entry.value])),
    });
  }
  for (const stage of data.otherEffects.guildFountain) addNamedOption(stage.options, stage.settingKey, `guild-fountain-${stage.stage}`, 'name');
  if (!state.lowerwearAlternativeEnabled) groups.lowerwearB = [];
  if (condition) {
    groups.lowerwearA = condition.lowerwear === 'lowerwearB' ? groups.lowerwearB : groups.lowerwearA;
    groups.lowerwearB = [];
    for (const group of ['shared', 'lowerwearA', 'lowerwearB'] as const) {
      groups[group] = groups[group].map(source => activePhaseSource(source, condition.comparison));
    }
  }
  const rules: AttributeRule[] = data.attributes.attributes.filter((entry) => entry.active && entry.aggregation === "sum")
    .map((entry) => ({ key: entry.key, aggregation: "sum", cap: entry.cap }));
  const calculationSources = {
    shared: groups.shared.filter(source => source.sourceId !== "character-base" && source.sourceId !== "weapon-base-attack"),
    lowerwearA: groups.lowerwearA, lowerwearB: groups.lowerwearB,
    lowerwearAlternativeEnabled: condition ? false : state.lowerwearAlternativeEnabled,
  };
  return { attributeRules: rules, characterBaseStats, sources: calculationSources,
    ...(lowerwearBonusSources ? { lowerwearBonusSources } : {}),
    ...(condition ? { bossHealthCondition: condition.comparison } : {}),
    attackParameters: data.attack, classId: state.Job,
    weaponEnhancementLevel,
    ...(isAbyssWeapon ? { weaponAttackLevelOffset: data.growth.abyss.attackLevelOffset } : {}) };

}

/** Attribute-only callers keep their existing result and incomplete-loadout contract. */
export function projectAttributes(data: GameData, state: LoadoutState) {
  const sources = resolveLoadoutSources(data, state);
  return { ...prepareLoadoutAttributes(sources).attributes, calculationSources: sources.sources };
}

function stagePercentage(state: LoadoutState, fieldId: string) {
  const value = state.values[fieldId];
  if (value == null || value === "") return 0;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new RangeError(`${fieldId} 必須是數值。`);
  return parsed;
}

function finalBattleSettings(state: LoadoutState) {
  return {
    stageAdaptabilityPenaltyPct: stagePercentage(state, "Stage.Adapt"),
    enemyDefensePct: stagePercentage(state, "Stage.BossDEF"),
    transcendenceSkillDamageSharePct: state.transcendenceSkillDamageSharePct ?? DEFAULT_TRANSCENDENCE_SKILL_DAMAGE_SHARE_PCT,
  };
}

function combatRateInputs(data: GameData, state: LoadoutState, attributes: CharacterAttributeResult) {
  const job = data.classes.classes.find(entry => entry.id === state.Job);
  if (!job) throw new RangeError(`找不到職業設定：${state.Job}`);
  const combatRateSourceValues = {
    parameters: { yellowBeastSpiritStoneRatePct: data.parameters.yellowBeastSpiritStoneRatePct },
    selections: {
      "Left.Armor.Bottom.ENHC": state.values[state.bossHealthCondition?.enabled && state.bossHealthCondition.lowerwear === 'lowerwearB'
        ? data.innerwear.slots.find(slot => slot.id === 'lowerwearAlternative')!.enhancementField : 'Left.Armor.Bottom.ENHC'],
      "Left.Armor.Shoes.ENHC": state.values["Left.Armor.Shoes.ENHC"],
      masterBeastSpiritStoneColor: state.masterBeastSpiritStoneColor ?? data.masterBeast.spiritStoneColorSelector.defaultColor,
    },
  };
  return {
    classId: job.id,
    classCombatEffects: applyClassSkillVersions(data.classCombatEffects, job.id, state.classSkillVersions),
    baseCritRatePct: attributes.stats.critRatePct?.finalTotal ?? 0,
    baseExtremizationPct: attributes.stats.extremizationPct?.finalTotal ?? 0,
    combatRateSourceRules: data.combatRateSources,
    combatRateSourceValues,
    targetCritPenaltyPct: stagePercentage(state, "Stage.CritRatePenalty"),
  };
}

/** Calculate final in-combat probability without requiring weapon level. */
export function projectCombatRates(data: GameData, state: LoadoutState) {
  const attributes = projectAttributes(data, state);
  return calculateLoadoutCombatRates(combatRateInputs(data, state, attributes));
}

/** Full formula path from the computed attack range through final damage. */
function damageInputs(data: GameData, state: LoadoutState, attributes: CharacterAttributeResult,
  sources: ReturnType<typeof resolveLoadoutSources>) {
  const job = data.classes.classes.find(entry => entry.id === state.Job);
  if (!job) throw new RangeError(`找不到職業設定：${state.Job}`);
  const weaponText = String(state.values["Weapon.ENHC"] ?? "");
  const weaponLevel = Number(weaponText.match(/[0-9]+/)?.[0]);
  if (!Number.isSafeInteger(weaponLevel)) throw new RangeError("請先選擇武器強化等級。");
  const rateInputs = combatRateInputs(data, state, attributes);
  return {
    classId: job.id, attackType: job.attackType,
    attributeRules: sources.attributeRules,
    characterBaseStats: sources.characterBaseStats,
    sources: sources.sources,
    ...(sources.lowerwearBonusSources ? { lowerwearBonusSources: sources.lowerwearBonusSources } : {}),
    ...(sources.bossHealthCondition ? { bossHealthCondition: sources.bossHealthCondition } : {}),
    attackParameters: data.attack,
    weaponEnhancementLevel: weaponLevel,
    ...(sources.weaponAttackLevelOffset === undefined ? {} : { weaponAttackLevelOffset: sources.weaponAttackLevelOffset }),
    classCombatEffects: rateInputs.classCombatEffects,
    classDamagePassives: data.classDamagePassives,
    combatRateSourceRules: data.combatRateSources,
    combatRateSourceValues: rateInputs.combatRateSourceValues,
    targetCritPenaltyPct: rateInputs.targetCritPenaltyPct,
    ...finalBattleSettings(state),
    critDamageProductBasePct: data.parameters.characterBaseByClass?.[job.id]?.critDamagePct === undefined ? data.parameters.critDamageProductBasePct : data.parameters.characterBaseByClass[job.id].critDamagePct - 100,
    critDamageProductBaselinePctToSubtract: data.parameters.characterBaseByClass?.[job.id]?.critDamagePct ?? data.parameters.critDamageProductBaselinePctToSubtract,
  };
}

interface EquippedBattleSource {
  comparisonInput?: ReturnType<typeof damageInputs> & { externalDefenseBreakRate: number; defenseIgnoreAdditive: number };
  damage: { result: LoadoutCalculationResult } | null;
  cooldownSources?: CooldownContribution[];
}

export function battleDefenseSettings(externalDefenseBreakRate: number | null, defenseIgnoreAdditive: number | null) {
  if (externalDefenseBreakRate === null || defenseIgnoreAdditive === null) throw new Error('戰鬥破防設定尚未完成或包含非法數值。');
  return { externalDefenseBreakRate, defenseIgnoreAdditive };
}

function preparedDamage(data: GameData, state: LoadoutState, sources: ReturnType<typeof resolveLoadoutSources>,
  preparation: ReturnType<typeof prepareLoadoutAttributes>, defense = battleDefenseSettings(0, 0)) {
  const input = { ...damageInputs(data, state, preparation.attributes, sources), ...defense };
  return { input, evaluation: evaluatePreparedLoadout(input, preparation) };
}

/** Only a stage or skill share edit may supply the previous equipment result. */
export function evaluateLoadout(data: GameData, state: LoadoutState, includeFallbackRates = true, includeComparisonInput = false,
  externalDefenseBreakRate: number | null = 0, defenseIgnoreAdditive: number | null = 0, equipped?: EquippedBattleSource) {
  if (equipped?.comparisonInput && equipped.damage && includeComparisonInput
    && externalDefenseBreakRate !== null && defenseIgnoreAdditive !== null) {
    try {
      const { comparisonInput, result } = updateBattleDamage(equipped.comparisonInput, equipped.damage.result, {
        targetCritPenaltyPct: stagePercentage(state, "Stage.CritRatePenalty"),
        ...finalBattleSettings(state), externalDefenseBreakRate, defenseIgnoreAdditive,
      });
      return { comparisonInput, comparisonPreparation: undefined, attributes: result.attributes, damage: { attributes: result.attributes, result },
        combatRates: result.combatRates, cooldownSources: equipped.cooldownSources, damageError: undefined, attributeError: undefined };
    } catch {
      // Recover the standard partial results and validation messages on invalid input.
    }
  }
  const cooldownSources: CooldownContribution[] = [];
  let sources: ReturnType<typeof resolveLoadoutSources>;
  let preparation: ReturnType<typeof prepareLoadoutAttributes>;
  try {
    sources = resolveLoadoutSources(data, state, cooldownSources);
    preparation = prepareLoadoutAttributes(sources);
  } catch (error) {
    return { attributes: null, damage: null, combatRates: null, damageError: error, attributeError: error };
  }
  const supplemental = cooldownSources.length ? { cooldownSources } : {};
  let damageError: unknown;
  let combatRates: ReturnType<typeof calculateLoadoutCombatRates> | null = null;
  try {
    const defense = battleDefenseSettings(externalDefenseBreakRate, defenseIgnoreAdditive);
    const { input, evaluation } = preparedDamage(data, state, sources, preparation, defense);
    if (evaluation.result) {
      const result = evaluation.result;
      return { ...supplemental, attributes: result.attributes, damage: { attributes: result.attributes, result },
        combatRates: result.combatRates, damageError: undefined, attributeError: undefined,
        ...(includeComparisonInput ? { comparisonInput: input, comparisonPreparation: preparation } : {}) };
    }
    damageError = evaluation.error;
    combatRates = evaluation.combatRates;
  } catch (error) { damageError = error; }
  if (!combatRates && includeFallbackRates) {
    try { combatRates = calculateLoadoutCombatRates(combatRateInputs(data, state, preparation.attributes)); }
    catch { /* Preserve attribute display when independent rate inputs are incomplete. */ }
  }
  return { ...supplemental, attributes: { ...preparation.attributes, calculationSources: sources.sources },
    damage: null, combatRates, damageError, attributeError: undefined };
}

/** Use each active lowerwear result, or the prepared attributes of a partial loadout. */
export function equipmentDefenseRates({ damage, attributes }: ReturnType<typeof evaluateLoadout>): number[] {
  return defenseRates(attributes?.stats.defenseIgnorePct?.finalTotal, damage?.result);
}

function defenseRates(percent?: number, result?: LoadoutCalculationResult) {
  const configurations = result?.lowerwearConfigurations;
  if (configurations) return configurations.map(({ result }) => (result.attributes.stats.defenseIgnorePct?.finalTotal ?? 0) / 100);
  return percent === undefined && !result ? [] : [(percent ?? 0) / 100];
}

/** 只讀裝備無視防禦。下衣獎勵不同時仍須確認是否成功產生兩套結果。 */
export function projectEquipmentDefenseRates(data: GameData, state: LoadoutState): number[] {
  let percent: number | undefined;
  try {
    const sources = resolveLoadoutSources(data, state);
    if (!sources.lowerwearBonusSources && sources.attributeRules.some(rule => rule.key === 'defenseIgnorePct')) {
      return defenseRates(loadoutDefensePercent(sources));
    }
    const preparation = prepareLoadoutAttributes(sources);
    percent = preparation.attributes.stats.defenseIgnorePct?.finalTotal;
    const { evaluation } = preparedDamage(data, state, sources, preparation);
    return defenseRates(percent, evaluation.result ?? undefined);
  } catch { /* A partial draft can still supply the equipment rate. */ }
  return defenseRates(percent);
}

/** Full formula path; keep the existing throwing API for external callers. */
export function projectDamage(data: GameData, state: LoadoutState, externalDefenseBreakRate: number | null = 0, defenseIgnoreAdditive: number | null = 0) {
  const evaluation = evaluateLoadout(data, state, false, false, externalDefenseBreakRate, defenseIgnoreAdditive);
  if (!evaluation.damage) throw evaluation.damageError;
  return evaluation.damage;
}
