import { catalogIdentity, catalogLabel } from './catalog-identity.ts';
import { upgradeCatalogState } from './legacy-catalog.ts';
import { resolveSimulatorEquipmentContributions } from "../calculation/equipment-catalog.ts";
import { resolveInnerwearSources } from "../calculation/innerwear.ts";
import { resolveNephronArmorSources, resolveGrettMedalMagazineBonuses } from "../calculation/nephron-armor.ts";
import { resolveWeaponTransformationsFromFields } from "../calculation/weapon-transformations.ts";
import { beastArmorSkillFields, beastRingSkills, readBeastSkillSelection } from "../calculation/beast-armor-skill.ts";
import { resolveWeaponEngravingSources } from "../calculation/weapon-engravings.ts";
import { abyssWeapon, resolveWeaponEnhancementMilestones, selectedWeapon, selectedWeaponGrowth } from "../calculation/weapon-types.ts";
import { type CooldownContribution, damageContributions, circuitBoardStatKeys, resolveAccessoryEffectOptions, resolveArmorAppraisals, resolveAtmaSetEffects, resolveChipContribution, resolveCircuitBoardEffects, resolveColorSetEffects, resolveMasterBeastEffects, resolveNamedStatOption, resolveRaidSetEffects, resolveResonanceEffects, resolveRightIceSetEffects, resolveSpiritRecordEffects, resolveSpiritRecordSelections, resolveWeaponGrowth } from "../calculation/equipment-effects.ts";
import type { AttributeRule, CharacterAttributeResult, StatContribution } from "../calculation/types.ts";
import { calculateLoadoutCombatRates, prepareLoadoutAttributes, evaluatePreparedLoadout, type LoadoutCalculationInput } from "../calculation/loadout-engine.ts";
import { resolveClassDamagePassiveContributions } from "../calculation/class-damage-passives.ts";
import { applyClassSkillVersions, resolveClassSkillVersionContributions } from '../calculation/class-skill-versions.ts';
import type { GameData, RequiredSelection } from "./data.ts";
import { DEFAULT_TRANSCENDENCE_SKILL_DAMAGE_SHARE_PCT, normalizePortraitAwakeningSplit, type LoadoutState } from "./state.ts";
import { readCircuitBoardRows, validateCircuitBoardRows, type CircuitBoardRow } from "./circuit-board-rows.ts";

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
  const equipment = resolveSimulatorEquipmentContributions(data.mapping, data.catalogs, {
    selectedItems: values,
    enabledValues: {
      "Lowerwear.Alternative.Enabled": state.lowerwearAlternativeEnabled,
      "Nephron.Innerwear.Upper": text("Innerwear.Upper.Type") === "內布隆",
      "Nephron.Innerwear.Lowerwear": text("Innerwear.Lowerwear.Type") === "內布隆",
      "Nephron.Innerwear.LowerwearAlternative": state.lowerwearAlternativeEnabled && text("Innerwear.LowerwearAlternative.Type") === "內布隆",
      "Nephron.Innerwear.Gloves": text("Innerwear.Gloves.Type") === "內布隆",
      "Nephron.Innerwear.Shoes": text("Innerwear.Shoes.Type") === "內布隆",
    },
  }, identity.itemForField);
  const inner = resolveInnerwearSources(data.innerwear, data.attack, state.Job, values, state.lowerwearAlternativeEnabled);
  const selectionMatches = (rule?: RequiredSelection) => !rule || (typeof rule.value === 'string'
    ? text(rule.settingKey) === rule.value : rule.value.includes(text(rule.settingKey)));
  const configuredEffects: StatContribution[] = [
    ...data.parameters.fixedEffects
      .filter(effect => selectionMatches(effect.requiredSelection))
      .map(({ sourceId, stats }) => ({ sourceId, stats })),
    ...data.parameters.optionalEffects
      .filter(effect => (state[effect.stateKey] ?? effect.defaultEnabled) && selectionMatches(effect.requiredSelection))
      .map(({ sourceId, stats }) => ({ sourceId, stats })),
    ...data.parameters.conditionalEffects
      .filter(effect => text(effect.settingKey) === effect.selectorValue)
      .map(({ sourceId, stats }) => ({ sourceId, stats })),
  ];
  const groups: Record<"shared" | "lowerwearA" | "lowerwearB", StatContribution[]> = {
    shared: [
      { sourceId: "character-base", stats: characterBaseStats },
      ...resolveClassDamagePassiveContributions(data.classDamagePassives, state.Job),
      ...resolveClassSkillVersionContributions(state.Job, data.classes.convertedSkillStats, state.classSkillVersions),
      ...configuredEffects, ...equipment.shared, ...inner.shared,
    ],
    lowerwearA: [...equipment.lowerwearA, ...inner.lowerwearA], lowerwearB: [...equipment.lowerwearB, ...inner.lowerwearB],
  };
  const nephronSelections = data.nephronArmor.fields.flatMap((field) => {
    if (field.enabledBy && !state.lowerwearAlternativeEnabled) return [];
    const slot = data.innerwear.slots.find((entry) => entry.id === field.slotId);
    if (!slot || text(slot.typeField) !== "內布隆") return [];
    const active = [slot.enhancementField, slot.forgingField, field.magazineField, field.magazineLevelField,
      ...field.transformFields.flatMap(({ attributeField, valueField }) => [attributeField, valueField])]
      .some((fieldId) => values[fieldId] !== undefined && values[fieldId] !== "");
    if (!active) return [];
    return [{
      field,
      selection: {
        slotId: field.slotId,
        enhancement: values[slot.enhancementField],
        transformations: field.transformFields.map(({ attributeField, valueField }) => ({
          attribute: text(attributeField), value: number(valueField),
        })),
        magazine: text(field.magazineField),
        magazineLevel: values[field.magazineLevelField],
      },
    }];
  });
  const nephronWearSetBySlot = new Map<string, "shared" | "lowerwearA" | "lowerwearB">(nephronSelections.map(({ field }) => [field.slotId, field.wearSet] as const));
  for (const contribution of resolveNephronArmorSources(data.nephronArmor, nephronSelections.map(({ selection }) => selection))) {
    const slotId = contribution.sourceId.split(":")[1];
    const wearSet = nephronWearSetBySlot.get(slotId);
    if (wearSet) groups[wearSet].push(contribution);
  }
  let lowerwearBonusSources: LoadoutCalculationInput['lowerwearBonusSources'];
  if (text('Accessory.Earring') === 'accessories-grett-medal') {
    const bonusesFor = (wearSet: 'lowerwearA' | 'lowerwearB') => resolveGrettMedalMagazineBonuses(nephronSelections
      .filter(({ field }) => field.wearSet === 'shared' || field.wearSet === wearSet)
      .map(({ selection }) => data.nephronArmor.magazines.find(entry => entry.id === selection.magazine)?.medalGroup));
    const lowerwearA = bonusesFor(condition?.lowerwear ?? 'lowerwearA');
    const lowerwearB = !condition && state.lowerwearAlternativeEnabled ? bonusesFor('lowerwearB') : lowerwearA;
    if (JSON.stringify(lowerwearA) === JSON.stringify(lowerwearB)) groups.shared.push(...lowerwearA);
    else lowerwearBonusSources = { lowerwearA, lowerwearB };
  }
  for (const entry of resolveArmorAppraisals(data.appraisals, {
    optionsBySlot: Object.fromEntries(data.appraisals.slots.map((slot) => [
      slot.id, text(`Innerwear.${slot.id === "lowerwearAlternative" ? "LowerwearAlternative" : slot.id === "lowerwear" ? "Lowerwear" : slot.id === "upper" ? "Upper" : slot.id === "gloves" ? "Gloves" : "Shoes"}.Type`) === "內布隆"
        ? [] : slot.inputFields.map(text),
    ])),
    enabledInputs: { "Lowerwear.Alternative.Enabled": state.lowerwearAlternativeEnabled },
  })) groups[entry.wearSet].push(...entry.contributions);
  for (const slot of data.chipSlots.slots) {
    if (slot.enabledBy && !state.lowerwearAlternativeEnabled) continue;
    const chipName = text(slot.attributeField), tuning = text(slot.tuningField);
    if (!chipName && !tuning) continue;
    const chip = data.chips.chips.find((entry) => entry.id === chipName);
    if (!chip || !tuning) throw new RangeError("請填完整系統芯片與芯片調校等級。");
    groups[slot.wearSet].push(resolveChipContribution(data.chips, chip.id, tuning, `chip:${slot.id}`));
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
  const circuitRowsBySlot = new Map<string, CircuitBoardRow[]>();
  const activeCircuitSlots = data.circuits.inputs.filter(slot => state.lowerwearAlternativeEnabled || slot.wearSet !== "lowerwearB");
  for (const slot of activeCircuitSlots) {
    const rows = readCircuitBoardRows(values, slot.attributeField, slot.valueField);
    validateCircuitBoardRows(rows, slot.attributeOptions, slot.slot + "電路板");
    for (const row of rows) {
      if (row.attribute && row.percentageValue !== null && !circuitBoardStatKeys(data.circuits, slot, row.attribute)
        && row.attribute !== "無關傷害") {
        throw new RangeError("電路板「" + row.attribute + "」尚未有屬性對應，請使用已定義的屬性名稱。");
      }
    }
    circuitRowsBySlot.set(slot.slot, rows);
  }
  const circuits = Object.fromEntries(activeCircuitSlots.map(slot => {
    const rows = circuitRowsBySlot.get(slot.slot)!;
    // Gloves already used row-based source IDs; legacy boards keep their scalar source ID
    // until the user adds a second row.
    return [slot.slot, slot.slot === "gloves" || rows.length > 1 ? rows : rows[0]];
  }));
  if (state.lowerwearAlternativeEnabled && !condition) {
    const conditionalAttributes = new Set(["強者%", "排熱%"]);
    const lowerwearRows = circuitRowsBySlot.get("lowerwear") ?? [];
    const alternativeRows = circuitRowsBySlot.get("lowerwearAlternative") ?? [];
    const conflict = lowerwearRows.find(row => conditionalAttributes.has(row.attribute) && (row.percentageValue ?? 0) > 0
      && alternativeRows.some(peer => peer.attribute === row.attribute && (peer.percentageValue ?? 0) > 0));
    if (conflict) {
      throw new RangeError("下衣與強/排褲不可同時使用「" + conflict.attribute + "」。請讓兩套配置分別使用「強者%」與「排熱%」，以符合 Boss 體力切換條件。");
    }
  }
  for (const entry of resolveCircuitBoardEffects(data.circuits, circuits)) if (entry.contribution) groups[entry.wearSet].push(entry.contribution);
  const selectedColor = text(data.colorSetEffects.settingKey);
  const colorSetOption = data.colorSetEffects.options.find(option => option.name === selectedColor);
  const requiredCircuitAttribute = colorSetOption?.calculatedStat?.requiredAttribute ?? "";
  const requiredCircuitValue = (circuitRowsBySlot.get("gloves") ?? [])
    .filter(row => row.attribute === requiredCircuitAttribute)
    .reduce((total, row) => total + (row.percentageValue ?? 0), 0);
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
  groups.shared.push(...damageContributions(resolveMasterBeastEffects(data.masterBeast, {
    armorSkill: readBeastSkillSelection(beastArmorSkillFields, values),
    ringSkills: beastRingSkills.map(skill => readBeastSkillSelection(skill, values)),
    overallOption: text("MasterBeast.OverallPotential"), headOptions: [text("MasterBeast.Head.Option1"), text("MasterBeast.Head.Option2")],
    ringOptions: ["MasterBeast.Ring1.Option1", "MasterBeast.Ring1.Option2", "MasterBeast.Ring2.Option1", "MasterBeast.Ring2.Option2"].map(text),
    headManual: { attribute: text("MasterBeast.Head.CustomAttribute"), value: number("MasterBeast.Head.CustomValue") },
    necklaceManual: { attribute: text("MasterBeast.Necklace.CustomAttribute"), value: number("MasterBeast.Necklace.CustomValue") },
    ringManual: [
      { attribute: text("MasterBeast.Ring1.CustomAttribute"), value: number("MasterBeast.Ring1.CustomValue") },
      { attribute: text("MasterBeast.Ring2.CustomAttribute"), value: number("MasterBeast.Ring2.CustomValue") },
    ],
    mirrorManual: Array.from({ length: 15 }, (_, index) => {
      const row = index + 27;
      const [part, firstRow] = row <= 29 ? ["Head", 27] : row <= 32 ? ["Armor", 30] : row <= 35 ? ["Necklace", 33] : row <= 38 ? ["Ring1", 36] : ["Ring2", 39];
      const slot = row - firstRow + 1;
      return { attribute: text(`MasterBeast.${part}.Mirror.${slot}.Attribute`), value: number(`MasterBeast.${part}.Mirror.${slot}.Value`), fractionToPercentagePoints: true };
    }),
  }), cooldown));
  const selectedSpiritClasses = data.spiritRecord.classSelectors.settingKeys.map(text);
  const selectedSpiritRecords = resolveSpiritRecordSelections(data.spiritRecord, selectedSpiritClasses);
  groups.shared.push(...damageContributions(resolveSpiritRecordEffects(data.spiritRecord, state.Job, data.classes.classes.find(entry => entry.id === state.Job)!.attackType, selectedSpiritRecords), cooldown));
  const addNamedOption = (catalog: readonly import("../calculation/equipment-effects.ts").NamedStatOption[], fieldId: string, source: string) => {
    const contribution = resolveNamedStatOption(catalog, text(fieldId), `${source}:${fieldId}`, identity.fields.has(fieldId) ? "id" : "name");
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
  for (const stage of data.otherEffects.guildFountain) addNamedOption(stage.options, stage.settingKey, `guild-fountain-${stage.stage}`);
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

function combatRateInputs(data: GameData, state: LoadoutState, attributes: CharacterAttributeResult) {
  const job = data.classes.classes.find(entry => entry.id === state.Job);
  if (!job) throw new RangeError(`找不到職業設定：${state.Job}`);
  const percentage = (fieldId: string) => {
    const value = state.values[fieldId];
    if (value == null || value === "") return 0;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new RangeError(`${fieldId} 必須是數值。`);
    return parsed;
  };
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
    targetCritPenaltyPct: percentage("Stage.CritRatePenalty"),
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
  const percentage = (fieldId: string) => {
    const value = state.values[fieldId];
    if (value == null || value === "") return 0;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new RangeError(`${fieldId} 必須是數值。`);
    return parsed;
  };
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
    stageAdaptabilityPenaltyPct: percentage("Stage.Adapt"),
    enemyDefensePct: percentage("Stage.BossDEF"),
    transcendenceSkillDamageSharePct: state.transcendenceSkillDamageSharePct ?? DEFAULT_TRANSCENDENCE_SKILL_DAMAGE_SHARE_PCT,
    critDamageProductBasePct: data.parameters.characterBaseByClass?.[job.id]?.critDamagePct === undefined ? data.parameters.critDamageProductBasePct : data.parameters.characterBaseByClass[job.id].critDamagePct - 100,
    critDamageProductBaselinePctToSubtract: data.parameters.characterBaseByClass?.[job.id]?.critDamagePct ?? data.parameters.critDamageProductBaselinePctToSubtract,
  };
}

/** One source preparation and one ordered attribute evaluation for all result views. */
export function evaluateLoadout(data: GameData, state: LoadoutState, includeFallbackRates = true, includeComparisonInput = false, externalDefenseBreakRate: number | null = 0, defenseIgnoreAdditive: number | null = 0) {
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
    if (externalDefenseBreakRate === null || defenseIgnoreAdditive === null) throw new Error('戰鬥破防設定尚未完成或包含非法數值。');
    const input = { ...damageInputs(data, state, preparation.attributes, sources), externalDefenseBreakRate, defenseIgnoreAdditive };
    const evaluation = evaluatePreparedLoadout(input, preparation);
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
  const configurations = damage?.result.lowerwearConfigurations;
  if (configurations) return configurations.map(({ result }) => (result.attributes.stats.defenseIgnorePct?.finalTotal ?? 0) / 100);
  const percent = attributes?.stats.defenseIgnorePct?.finalTotal;
  return percent === undefined && !damage ? [] : [(percent ?? 0) / 100];
}

/** Full formula path; keep the existing throwing API for external callers. */
export function projectDamage(data: GameData, state: LoadoutState, externalDefenseBreakRate: number | null = 0, defenseIgnoreAdditive: number | null = 0) {
  const evaluation = evaluateLoadout(data, state, false, false, externalDefenseBreakRate, defenseIgnoreAdditive);
  if (!evaluation.damage) throw evaluation.damageError;
  return evaluation.damage;
}
