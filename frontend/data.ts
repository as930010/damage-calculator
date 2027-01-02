import { takeStartupCatalog } from "../features/buff-simulator/frontend/catalog-files.ts";
import type { AttributeRule, AttackParametersDocument, StatContribution } from "../calculation/types.ts";
import type { EquipmentCatalogDocument, SimulatorEquipmentMappingDocument } from "../calculation/equipment-catalog.ts";
import type { InnerwearRulesDocument } from "../calculation/innerwear.ts";
import type { NephronArmorRulesDocument } from "../calculation/nephron-armor.ts";
import type { ChipSlotsDocument } from "../calculation/simulator-sources.ts";
import type { WeaponTransformationDocument } from "../calculation/weapon-transformations.ts";
import type { ClassCombatEffectsDocument, ClassDamagePassivesDocument } from "../calculation/types.ts";
import type { CombatRateSourceRulesDocument } from "../calculation/combat-rate-sources.ts";
import type { AccessoryEffectDocument, ArmorAppraisalDocument, AtmaEffectDocument, ChipCatalogDocument, CircuitBoardRulesDocument, ColorSetEffectDocument, MasterBeastEffectDocument, NamedStatOption, RaidSetEffectDocument, ResonanceEffectDocument, RightIceSetEffectDocument, SpiritRecordEffectDocument } from "../calculation/equipment-effects.ts";
import type { WeaponGrowthOptions } from "../calculation/weapon-types.ts";

export interface LayoutSlot {
  id: string; label: string; group: string; x: number; y: number; icon: string;
  selectionField?: string; stoneFields?: string[]; innerwearId?: string;
  sharedSelection?: boolean; enabledBy?: string; weapon?: boolean;
}
export interface LayoutDocument {
  schemaVersion: 1;
  groups: { id: string; name: string; color: string }[];
  slots: LayoutSlot[];
}
export interface AttributeMetadata {
  key: string; name: string; unit: "flat" | "percent"; active: boolean;
  aggregation: "sum" | "product"; calculationScope: string; cap?: AttributeRule["cap"];
}
export interface RequiredSelection {
  settingKey: string;
  value: string | readonly string[];
}
export interface GameData {
  layout: LayoutDocument;
  classes: {
    classes: { id: string; name: string; active: boolean; attackType: "physical" | "magical" }[];
    convertedSkillStats: Readonly<Record<string, StatContribution['stats']>>;
  };
  attributes: { attributes: AttributeMetadata[] };
  parameters: {
    characterBase: Record<string, number>;
    characterBaseByClass?: Readonly<Record<string, Readonly<Record<string, number>>>>;
    fixedEffects: (StatContribution & { requiredSelection?: RequiredSelection })[];
    conditionalEffects: { sourceId: string; settingKey: string; selectorValue: string; stats: Readonly<Record<string, number>> }[];
    optionalEffects: {
      sourceId: string;
      stateKey: "petSkillAttackEnabled" | "nutProtectionPotionEnabled" | "nephronRaidEnabled" | "suppressionTitleEnabled";
      defaultEnabled: boolean;
      requiredSelection?: RequiredSelection;
      stats: Readonly<Record<string, number>>;
    }[];
    critDamageProductBasePct: number;
    critDamageProductBaselinePctToSubtract: number;
    yellowBeastSpiritStoneRatePct: number;
  };
  mapping: SimulatorEquipmentMappingDocument;
  catalogs: Record<string, EquipmentCatalogDocument>;
  attack: AttackParametersDocument;
  innerwear: InnerwearRulesDocument;
  nephronArmor: NephronArmorRulesDocument;
  appraisals: Omit<ArmorAppraisalDocument, "slots"> & { slots: (ArmorAppraisalDocument["slots"][number] & { inputFields: string[] })[] };
  chips: ChipCatalogDocument;
  chipSlots: ChipSlotsDocument;
  circuits: CircuitBoardRulesDocument;
  transformations: WeaponTransformationDocument & { options: string[] };
  growth: WeaponGrowthOptions;
  weaponAppraisals: { groups: Record<string, { settingKey: string; options: NamedStatOption[] }> };
  weaponGrades: {
    settingKey: string;
    options: Pick<NamedStatOption, 'id' | 'name'>[];
    colorGroups: {
      id: string; name: string; settingKeys: string[]; options: NamedStatOption[];
      presetByGrade: Record<string, string>;
    }[];
  };
  giantStones: { settingKeys: string[]; options: NamedStatOption[] };
  accessoryEffects: AccessoryEffectDocument;
  colorSetEffects: ColorSetEffectDocument;
  classCombatEffects: ClassCombatEffectsDocument;
  classDamagePassives: ClassDamagePassivesDocument;
  combatRateSources: CombatRateSourceRulesDocument;
  rightIceSets: RightIceSetEffectDocument;
  resonance: ResonanceEffectDocument;
  raidSets: RaidSetEffectDocument;
  atma: AtmaEffectDocument;
  masterBeast: MasterBeastEffectDocument;
  spiritRecord: SpiritRecordEffectDocument;
  otherEffects: {
    consumables: NamedStatOption[]; environments: NamedStatOption[]; titles: NamedStatOption[];
    guildFountain: { stage: number; settingKey: string; options: NamedStatOption[] }[];
    peakOptions: NamedStatOption[];
    binaryEffects: { settingKey: string; name: string; options: NamedStatOption[] }[];
    portraitAwakening: {
      legacySettingKey: string; strongSettingKey: string; transcendenceSettingKey: string;
      strongStatKey: string; transcendenceStatKey: string; minPct: number; maxPct: number; maxTotalPct: number;
    };
  };
  pets: { options: NamedStatOption[] };
  simulatorInputs: { schemaVersion: 2; catalogs: { id: string; options: { value: string | number }[] }[]; inputs: { fieldIds: string[]; inputType: string; catalogId: string }[] };
}

export const GAME_DATA_FILES = {
  layout: "equipment-layout.json",
  classes: "classes.json",
  attributes: "attributes.json",
  parameters: "parameters.json",
  mapping: "simulator-equipment-mapping.json",
  attack: "attack-parameters.json",
  innerwear: "innerwear-rules.json",
  nephronArmor: "nephron-armor-rules.json",
  appraisals: "armor-appraisals.json",
  chips: "equipment/chips.json",
  chipSlots: "chip-slots.json",
  circuits: "circuit-board-rules.json",
  transformations: "weapon-transformations.json",
  growth: "weapon-growth.json",
  weaponAppraisals: "weapon-appraisals.json",
  weaponGrades: "weapon-grade-options.json",
  giantStones: "giant-magic-stones.json",
  accessoryEffects: "accessory-special-effects.json",
  combatRateSources: "combat-rate-source-rules.json",
  simulatorInputs: "simulator-input-options.json",
  rightIceSets: "equipment/right-ice-set-effects.json",
  resonance: "resonance-effects.json",
  raidSets: "raid-set-effects.json",
  atma: "atma-effects.json",
  masterBeast: "master-beast-effects.json",
  spiritRecord: "spirit-record-effects.json",
  otherEffects: "other-effect-options.json",
  pets: "pet-effects.json",
  colorSetEffects: "color-set-effects.json",
} as const satisfies Record<Exclude<keyof GameData, "catalogs" | "classCombatEffects" | "classDamagePassives">, string>;

export async function readJson<T>(path: string, cache: RequestCache = "no-store", onHeaders?: (headers: Headers) => void): Promise<T> {
  const name = path.replace(/\.json$/, '');
  const versioned = document.querySelector<HTMLMetaElement>(`meta[name="${name}-url"]`)?.content;
  let url = versioned;
  if (url === undefined) {
    const revision = document.querySelector<HTMLMetaElement>('meta[name="build-revision"]')?.content ?? "dev";
    url = `./data/${path}?v=${encodeURIComponent(revision)}`;
  }
  const pending = versioned && takeStartupCatalog(versioned);
  const prepared = pending ? await pending : undefined;
  const response = prepared?.response ?? await fetch(url, { cache: versioned ? 'force-cache' : cache });
  if (!response.ok) throw new Error(`無法讀取 ${path}：${response.status}`);
  onHeaders?.(response.headers);
  return prepared ? prepared.data as T : response.json() as Promise<T>;
}
export function loadGameData(onHeaders?: (headers: Headers) => void): Promise<GameData> {
  return readJson<GameData>("game-data.json", "force-cache", onHeaders);
}
const htmlCharacters = /[&<>"']/g;
const htmlEntities: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function escapeHtml(value: unknown): string {
  const text = String(value ?? "");
  return text.search(htmlCharacters) < 0 ? text : text.replace(htmlCharacters, character => htmlEntities[character]);
}
// 共用資料模組也會載入到不顯示這些數值的頁面。
let numberFormatter: Intl.NumberFormat | undefined;
export function formatNumber(value: number): string {
  numberFormatter ??= new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 5 });
  return numberFormatter.format(value);
}
