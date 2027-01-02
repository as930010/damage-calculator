import { parseDamageBasis } from './damage-basis-state.ts';
import { classSkillSourcePrefix, normalizeSkillSelections } from '../calculation/class-skill-definitions.ts';
import { damageAdditiveSources } from '../calculation/damage-buff.ts';
import { combineDefenseBreak, multiplyBonuses } from '../calculation/aggregation.ts';
import { normalizeSupportMagazineLevel, supportMagazineLevelKey } from '../calculation/support-magazines.ts';
import type { CoreCatalog } from './data-loader.ts';
import type { ClassRecord, DamageBase, EffectValues, SelectedMember, SelectedOption, TeamKey, TeamMode } from '../calculation/types.ts';
import { resolveLoadoutOption } from '../calculation/options.ts';

export { TEAM_STATE_KEY } from './storage-keys.ts';
export type { TeamKey };
type MemberSkillVersions = Record<string, boolean>;
export type TeamSkillVersions = Partial<Record<TeamKey, Record<number, MemberSkillVersions>>>;
export interface SavedSimulatorState {
  version: 1; mode: TeamMode;
  membersByTeam: Partial<Record<TeamKey, string[]>>;
  classSkillVersionsByTeam?: TeamSkillVersions;
  classSkillVersionPreferences?: MemberSkillVersions;
  damageBasis?: DamageBase;
  optionsByTeam: Partial<Record<TeamKey, Record<string, boolean | number>>>;
  bossReductions: Partial<Record<TeamMode, number>>;
  optionDisclosureOpen: Partial<Record<TeamKey, boolean>>;
}

/** 隊伍頁還原全部設定。引用破防時只整理指定的隊伍，active 代表存檔最後使用的模式。 */
export function parseSavedSimulatorState(raw: string | null, catalog: CoreCatalog,
  defenseMode?: TeamMode | 'active'): SavedSimulatorState | null {
  if (!raw) return null;
  const saved = JSON.parse(raw) as Partial<SavedSimulatorState> | null;
  if (!saved || saved.version !== 1 || (saved.mode !== 'single' && saved.mode !== 'challenge')) return null;
  const mode = !defenseMode || defenseMode === 'active' ? saved.mode : defenseMode;
  const result: SavedSimulatorState = { version: 1, mode, membersByTeam: {}, optionsByTeam: {}, bossReductions: {}, optionDisclosureOpen: {} };
  const teams: readonly TeamKey[] = !defenseMode ? ['single', 'first', 'second']
    : mode === 'single' ? ['single'] : ['first', 'second'];
  for (const team of teams) {
    const stored = saved.membersByTeam?.[team];
    const members = Array.isArray(stored) ? stored : [];
    const slots = Array<string>(team === 'single' ? 6 : 4).fill('');
    result.membersByTeam[team] = slots;
    const selections = saved.classSkillVersionsByTeam?.[team];
    const count = Math.min(slots.length, members.length);
    for (let index = 0; index < count; index++) {
      const name = members[index];
      if (typeof name !== 'string' || !name) continue;
      slots[index] = name.slice(0, 120);
      const selection = selections?.[index];
      if (!selection) continue;
      const versions = normalizeMemberSkillVersions(catalog, resolveTeamClass(catalog, slots[index]), selection);
      if (!versions) continue;
      result.classSkillVersionsByTeam ??= {};
      (result.classSkillVersionsByTeam[team] ??= {})[index] = versions;
    }
    const options: Record<string, boolean | number> = {};
    const previous = saved.optionsByTeam?.[team];
    for (const option of catalog.loadoutOptions) {
      const value = previous?.[option.id];
      if (option.userInput?.kind === 'support-magazine') {
        const levelKey = supportMagazineLevelKey(option.id);
        if (previous && (Object.hasOwn(previous, option.id) || Object.hasOwn(previous, levelKey))) {
          options[option.id] = typeof value === 'boolean' ? value : false;
          options[levelKey] = normalizeSupportMagazineLevel(previous[levelKey]);
        }
      } else if (option.userInput?.kind === 'percentage') {
        const defaultValue = catalog.parameters[option.userInput.parameter] * 100;
        options[option.id] = typeof value === 'number' && Number.isFinite(value) && value >= 0
          ? Math.abs(value - defaultValue) < 1e-7 ? Number(defaultValue.toFixed(6)) : value : defaultValue;
      } else if (option.presentation !== 'background') options[option.id] = typeof value === 'boolean' ? value : option.defaultSelected;
    }
    result.optionsByTeam[team] = options;
    if (!defenseMode && typeof saved.optionDisclosureOpen?.[team] === 'boolean') result.optionDisclosureOpen[team] = saved.optionDisclosureOpen[team];
  }
  if (defenseMode) return result;
  for (const mode of ['single', 'challenge'] as const) {
    const value = saved.bossReductions?.[mode];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1) {
      result.bossReductions[mode] = value;
    }
  }
  if (saved.classSkillVersionPreferences) {
    const preferences = normalizeSkillSelections(saved.classSkillVersionPreferences, [...catalog.classSkillVersions.values()].flat());
    if (preferences) result.classSkillVersionPreferences = preferences;
  }
  const damageBasis = parseDamageBasis(saved.damageBasis, catalog.damageBase);
  if (damageBasis) result.damageBasis = damageBasis;
  return result;
}

function teamClassEntry(catalog: CoreCatalog, value: string) {
  const query = value.trim().toLocaleLowerCase();
  return query ? catalog.classesByInput.get(query) : undefined;
}

export function resolveTeamClass(catalog: CoreCatalog, value: string): ClassRecord | undefined {
  return teamClassEntry(catalog, value)?.record;
}

export function normalizeMemberSkillVersions(catalog: CoreCatalog, record: ClassRecord | undefined, value: unknown): MemberSkillVersions | undefined {
  return record ? normalizeSkillSelections(value, catalog.classSkillVersions.get(record.code) ?? []) : undefined;
}

export function resolveSavedMembers(catalog: CoreCatalog, names: readonly string[], mode: TeamMode,
  skillsByPosition?: Record<number, MemberSkillVersions>, unknownClassError?: string): SelectedMember[] {
  const members: SelectedMember[] = [];
  for (let index = 0; index < names.length; index++) {
    if (!names[index]) continue;
    const entry = teamClassEntry(catalog, names[index]);
    if (!entry) {
      if (unknownClassError && names[index].trim()) throw new Error(unknownClassError);
      continue;
    }
    const { record } = entry;
    const skills = catalog.classSkillVersions.get(record.code);
    const effects: EffectValues = skills?.length ? { ...entry[mode] } : entry[mode];
    const additiveSources = damageAdditiveSources(effects, 'class:' + record.id, record.code);
    for (const skill of skills ?? []) {
      const variant = skillsByPosition?.[index]?.[skill.id] === true ? skill.converted : skill.normal;
      additiveSources.push(...damageAdditiveSources(variant, classSkillSourcePrefix + skill.id, skill.sourceLabel ?? skill.label));
      for (const { key, aggregation } of skill.effectTypes) {
        const bonus = variant[key];
        if (bonus === undefined) continue;
        const base = effects[key];
        if (base === undefined) effects[key] = bonus;
        else if (aggregation === 'remaining-product') effects[key] = combineDefenseBreak([base, bonus]);
        else if (aggregation === 'multiply' || aggregation === 'capped-multiply') effects[key] = multiplyBonuses([base, bonus]) - 1;
        else effects[key] = base + bonus;
      }
    }
    const member: SelectedMember = { classId: record.id, classCode: record.code, effects, uniquenessGroup: record.uniquenessGroup };
    if (additiveSources.length) member.additiveSources = additiveSources;
    members.push(member);
  }
  return members;
}

export function resolveSavedOptions(catalog: CoreCatalog, values: Record<string, boolean | number>): SelectedOption[] {
  return catalog.loadoutOptions.map(option => {
    if (option.userInput?.kind === 'support-magazine') return resolveLoadoutOption(option, catalog.parameters, values[option.id] === true, values[supportMagazineLevelKey(option.id)]);
    if (option.userInput?.kind === 'percentage') {
      const parameter = option.userInput.parameter;
      return resolveLoadoutOption(option, { ...catalog.parameters, [parameter]: Number(values[option.id] ?? catalog.parameters[parameter] * 100) / 100 }, true);
    }
    return resolveLoadoutOption(option, catalog.parameters, option.presentation === 'background' || Boolean(values[option.id] ?? option.defaultSelected));
  });
}
