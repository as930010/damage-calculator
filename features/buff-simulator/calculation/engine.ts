import { calculateDamageBuff } from './damage-buff.ts';
import { applySupportMagazines, bindSupportMagazineSources } from './support-magazines.ts';
import {
  cappedMultiplicativeBonus,
  combineDefenseBreak,
  combineShield,
  multiplyBonuses,
  rankSupport,
  sumEffects,
} from "./aggregation.ts";
import { calculateDefenseDamageMultiplier } from "./defense.ts";
import { applyUniquenessScope } from "./team-uniqueness.ts";
import type {
  ChallengeCalculationInput,
  ChallengeCalculationResult,
  DefenseContribution,
  EffectBreakdown,
  EffectValues,
  SelectedOption,
  SupportMagazineDetail,
  TeamCalculationInput,
  TeamCalculationResult,
} from "./types.ts";

function defenseContributions(id: string, label: string, category: "class" | "loadout", effects: EffectValues): DefenseContribution[] {
  const contributions: DefenseContribution[] = [];
  const { defenseBreak = 0, defenseIgnoreAdditive = 0 } = effects;
  if (defenseBreak > 0) contributions.push({ id, label, category, rate: defenseBreak });
  if (defenseIgnoreAdditive > 0) contributions.push({ id, label, category: "defense-ignore", rate: defenseIgnoreAdditive });
  return contributions;
}

/** Keep one arena-wide copy of each option ID and retain its strongest configured value. */
function mergeArenaOptionsBySource(options: SelectedOption[]): SelectedOption[] {
  const bySource = new Map<string, SelectedOption>();
  for (const option of options) {
    const existing = bySource.get(option.id);
    if (!existing) {
      bySource.set(option.id, { ...option, effects: { ...option.effects } });
      continue;
    }
    for (const key of Object.keys(option.effects) as Array<keyof EffectValues>) {
      existing.effects[key] = Math.max(existing.effects[key] ?? 0, option.effects[key] ?? 0);
    }
  }
  return [...bySource.values()];
}

type TeamSources = Pick<TeamCalculationInput, 'members' | 'options' | 'uniqueClassCodes'>;

export function sharedArenaSources(input: Pick<ChallengeCalculationInput, 'firstTeam' | 'secondTeam' | 'uniqueClassCodes' | 'sharedOptions'>) {
  return {
    members: [
      ...bindSupportMagazineSources(input.firstTeam.members, input.firstTeam.options ?? [], input.uniqueClassCodes ?? []),
      ...bindSupportMagazineSources(input.secondTeam.members, input.secondTeam.options ?? [], input.uniqueClassCodes ?? []),
    ],
    options: mergeArenaOptionsBySource([
      ...(input.firstTeam.options ?? []),
      ...(input.secondTeam.options ?? []),
      ...(input.sharedOptions ?? []),
    ].filter(option => !option.supportMagazine)),
  };
}

// Keep source order, exclusions and defense identical for the simulator and imported snapshots.
function prepareTeam({ members, options = [], uniqueClassCodes = [] }: TeamSources) {
  const { activeMembers, ignoredClassIds } = applyUniquenessScope(members, uniqueClassCodes);
  const magazineDetails: SupportMagazineDetail[] = [];
  const sources = activeMembers.map(member => {
    const { effects, details } = applySupportMagazines(member, options, uniqueClassCodes);
    if (!details.length) return member;
    magazineDetails.push(...details);
    return { ...member, effects };
  });
  const activeOptions = options.filter(option => !option.supportMagazine);
  const effects = [...sources, ...activeOptions].map(source => source.effects);
  const values = (key: keyof EffectValues) => effects.map(effect => effect[key] ?? 0);
  const breaks = values('defenseBreak');
  const ignores = values('defenseIgnoreAdditive');
  return {
    sources, activeOptions, ignoredClassIds, magazineDetails, values, breaks, ignores,
    defenseBreak: combineDefenseBreak(breaks),
    defenseIgnoreAdditive: sumEffects(ignores),
  };
}

function contributions({ sources, activeOptions }: ReturnType<typeof prepareTeam>) {
  return [
    ...sources.flatMap(member => defenseContributions("class:" + member.classId, member.classCode, "class", member.effects)),
    ...activeOptions.flatMap(option => defenseContributions("loadout:" + option.id, option.id, "loadout", option.effects)),
  ];
}

export function calculateTeamDefense(input: TeamSources) {
  const team = prepareTeam(input);
  return {
    defenseBreak: team.defenseBreak,
    defenseIgnoreAdditive: team.defenseIgnoreAdditive || undefined,
    defenseContributions: contributions(team),
  };
}

export function calculateTeam(input: TeamCalculationInput): TeamCalculationResult {
  const team = prepareTeam(input);
  const { values, defenseBreak, defenseIgnoreAdditive, magazineDetails } = team;
  const buffs = values("buff");
  const attackFactor = multiplyBonuses(buffs);
  const damageBuff = calculateDamageBuff(input, team.sources, team.activeOptions, attackFactor);
  const buffMultiplier = attackFactor * multiplyBonuses(values("legacyCompositeBuff"))
    * (damageBuff ? damageBuff.critFactor * damageBuff.bossFactor : 1);
  const debuffs = values("debuff");
  const debuffMultiplier = multiplyBonuses(debuffs);
  const defenseDamageMultiplier = calculateDefenseDamageMultiplier(
    input.mode,
    defenseBreak,
    input.defense.bossDamageReduction,
    input.defense.challengeBreakCoefficient,
  );
  const defenseBreakDamageIncrease = defenseDamageMultiplier - 1;
  const breakdown: EffectBreakdown[] = [
    { key: "buff", values: buffs, aggregation: "multiply", result: buffMultiplier },
    { key: "debuff", values: debuffs, aggregation: "multiply", result: debuffMultiplier },
    { key: "defenseBreak", values: team.breaks, aggregation: "remaining-product", result: defenseBreak },
  ];
  // Record exactly the values used for the total, in display order.
  function aggregate<T extends EffectBreakdown['result']>(
    key: EffectBreakdown['key'], aggregation: EffectBreakdown['aggregation'], combine: (parts: number[]) => T,
  ) {
    const parts = values(key);
    const result = combine(parts);
    breakdown.push({ key, values: parts, aggregation, result });
    return result;
  }
  const increase = (parts: number[]) => multiplyBonuses(parts) - 1;
  const result: TeamCalculationResult = {
    ...(damageBuff ? { damageBuff } : {}),
    mode: input.mode,
    ...(input.includeDefenseContributions ? { defenseContributions: contributions(team) } : {}),
    buffMultiplier,
    debuffMultiplier,
    buffIncrease: buffMultiplier - 1,
    debuffIncrease: debuffMultiplier - 1,
    defenseBreak,
    defenseBreakDamageIncrease,
    defenseDamageMultiplier,
    totalDamageMultiplier: buffMultiplier * debuffMultiplier * defenseDamageMultiplier,
    ...(defenseIgnoreAdditive === 0 ? {} : { defenseIgnoreAdditive }),
    shield: aggregate("shield", "remaining-product", combineShield),
    attackReduction: aggregate("attackReduction", "multiply", increase),
    cooldownAcceleration: aggregate("cooldownAcceleration", "multiply", increase),
    cooldownReductionSeconds: aggregate("cooldownReductionSeconds", "sum", sumEffects),
    resistanceReduction: aggregate("resistanceReduction", "sum", sumEffects),
    mpRecoveryPerSecond: aggregate("mpRecoveryPerSecond", "multiply", increase),
    actionSpeedMultiplicative: aggregate("actionSpeedMultiplicative", "capped-multiply",
      parts => cappedMultiplicativeBonus(parts, input.actionSpeedCap ?? 0.4)),
    actionSpeedDiminishing: aggregate("actionSpeedDiminishing", "multiply", increase),
    roarBlock: aggregate("roarBlock", "rank", rankSupport),
    debuffCleanse: aggregate("debuffCleanse", "rank", rankSupport),
    superArmor: aggregate("superArmor", "rank", rankSupport),
    breakdown,
    ignoredClassIds: team.ignoredClassIds,
    ...(magazineDetails.length ? { supportMagazineDetails: magazineDetails } : {}),
  };
  if (defenseIgnoreAdditive) breakdown.push({
    key: "defenseIgnoreAdditive", values: team.ignores, aggregation: "sum", result: defenseIgnoreAdditive,
  });
  const magic = values("magicalAttackReduction");
  if (magic.some(Boolean)) breakdown.push({
    key: "magicalAttackReduction", values: magic, aggregation: "multiply", result: increase(magic),
  });
  return result;
}

/** Produces both per-route results and a fresh 8-person same-arena result. */
export type RouteCalculator = (team: TeamCalculationInput, route: 'first' | 'second') => TeamCalculationResult;

export function calculateChallenge(
  input: ChallengeCalculationInput,
  calculateRoute: RouteCalculator = calculateTeam,
): ChallengeCalculationResult {
  const sharedSettings = { defense: input.defense, uniqueClassCodes: input.uniqueClassCodes,
    actionSpeedCap: input.actionSpeedCap, includeDefenseContributions: input.includeDefenseContributions,
    damageBase: input.damageBase };
  const team1: TeamCalculationInput = {
    ...input.firstTeam,
    mode: "challenge",
    ...sharedSettings,
  };
  const team2: TeamCalculationInput = {
    ...input.secondTeam,
    mode: "challenge",
    ...sharedSettings,
  };
  const sharedArena: TeamCalculationInput = {
    mode: "challenge",
    ...sharedArenaSources(input),
    ...sharedSettings,
  };

  return {
    firstTeam: calculateRoute(team1, 'first'),
    secondTeam: calculateRoute(team2, 'second'),
    sharedArena: calculateTeam(sharedArena),
  };
}
