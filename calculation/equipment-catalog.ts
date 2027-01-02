import type { StatContribution } from "./types.ts";

export type EquipmentApplication = "armor" | "weapon";

export interface EquipmentAppraisalMetadata {
  /** null means the source data has not confirmed whether this item can be appraised. */
  canAppraise: boolean | null;
  /** null means the number of appraisal effects is not yet confirmed. */
  effectCount: number | null;
}

export interface EquipmentCatalogItem {
  id: string;
  name?: string;
  slotId: string;
  seriesId?: string;
  atmaPiece?: boolean;
  active: boolean;
  /** Player-facing explanation shown when this item is selected. */
  description?: string;
  /** Supplemental player-facing text shown on this item’s picker option. */
  pickerDescription?: string;
  cooldownReductionPct?: number;
  /** Maintainer-only formula notes; never shown in the UI. */
  developerNote?: string;
  stats?: Readonly<Record<string, number>>;
  effects?: readonly unknown[];
  appraisal?: EquipmentAppraisalMetadata;
  targetApplications?: Readonly<Record<EquipmentApplication, {
    sourceName: string;
    stats: Readonly<Record<string, number>>;
  }>>;
}

export interface EquipmentCatalogDocument {
  schemaVersion: 1;
  items: readonly EquipmentCatalogItem[];
}

export interface SimulatorEquipmentSelectionMapping {
  selectionField: string;
  catalogFile: string;
  slotId: string;
  application?: EquipmentApplication;
  enabledBy?: string;
  configuration?: "shared" | "lowerwearA" | "lowerwearB";
}

export interface SimulatorMagicStoneSelectionMapping {
  selectionField: string;
  application: EquipmentApplication;
  enabledBy?: string;
  configuration?: "shared" | "lowerwearA" | "lowerwearB";
}

export interface SimulatorEquipmentMappingDocument {
  schemaVersion: 2;
  selections: readonly SimulatorEquipmentSelectionMapping[];
  magicStoneSelections: {
    catalogFile: string;
    slotId: string;
    inputGroups: readonly SimulatorMagicStoneSelectionMapping[];
  };
}

export interface SimulatorEquipmentSelectionInput {
  /** Read only mapped selection fields. The same loadout can also contain numeric inputs. */
  selectedItems: Readonly<Record<string, string | number | null | undefined>>;
  /** Named boolean switches such as Lowerwear.Alternative.Enabled. */
  enabledValues?: Readonly<Record<string, boolean | undefined>>;
  /** 指定 Boss 體力時，未穿的下衣與魔法石不參與驗證。 */
  excludedLowerwear?: "lowerwearA" | "lowerwearB";
}

export interface SimulatorEquipmentContributionGroups {
  shared: readonly StatContribution[];
  lowerwearA: readonly StatContribution[];
  lowerwearB: readonly StatContribution[];
  lowerwearAlternativeEnabled?: boolean;
}

/**
 * Resolve an item from a static JSON catalog. Magic stones require an explicit
 * application scope because armor and weapon stones have different effects.
 */
export function resolveEquipmentItemContribution(
  document: EquipmentCatalogDocument,
  itemId: string,
  expectedSlotId: string,
  sourceId: string,
  application?: EquipmentApplication,
  indexedItem?: EquipmentCatalogItem,
): StatContribution {
  if (!itemId.trim() || !expectedSlotId.trim() || !sourceId.trim()) {
    throw new TypeError("itemId, expectedSlotId, and sourceId must not be empty.");
  }
  // Keep the full lookup on a miss so invalid slots and inactive items retain their diagnostics.
  const item = indexedItem?.id === itemId ? indexedItem : document.items.find(candidate => candidate.id === itemId);
  if (!item) throw new RangeError("Unknown equipment item id: " + itemId);
  if (!item.active) throw new RangeError("Equipment item is inactive: " + item.name);
  if (item.slotId !== expectedSlotId) {
    throw new RangeError(item.name + " belongs to slot " + item.slotId + ", not " + expectedSlotId + ".");
  }

  let stats = item.stats ?? {};
  if (item.targetApplications) {
    if (!application) throw new RangeError("An application scope is required for " + item.name + ".");
    const target = item.targetApplications[application];
    if (!target) throw new RangeError(item.name + " has no " + application + " application.");
    stats = target.stats;
  }
  if (item.effects && item.effects.length > 0) {
    throw new RangeError(item.name + " contains effect rules that need an effect-specific resolver.");
  }
  if (!stats) throw new TypeError(item.name + " has no stats.");
  for (const key in stats) {
    if (!Object.hasOwn(stats, key)) continue;
    if (!key.trim()) throw new TypeError(item.name + " has an empty stat key.");
    if (!Number.isFinite(stats[key])) throw new TypeError(item.name + "." + key + " must be finite.");
  }
  return { sourceId, stats };
}

/** Resolve a selected equipment name to its unique item ID and contribution. */
export function resolveEquipmentItemContributionByName(
  document: EquipmentCatalogDocument,
  itemName: string,
  expectedSlotId: string,
  sourceId: string,
  application?: EquipmentApplication,
): StatContribution {
  if (!itemName.trim()) throw new TypeError("itemName must not be empty.");
  const matches = document.items.filter(
    (candidate) => {
      if (candidate.slotId !== expectedSlotId) return false;
      if (application && candidate.targetApplications) {
        return candidate.targetApplications[application]?.sourceName === itemName;
      }
      return candidate.name === itemName;
    },
  );
  if (matches.length === 0) {
    throw new RangeError("No equipment named " + itemName + " exists in slot " + expectedSlotId + ".");
  }
  if (matches.length > 1) {
    throw new RangeError("Equipment name " + itemName + " is ambiguous in slot " + expectedSlotId + ".");
  }
  return resolveEquipmentItemContribution(document, matches[0].id, expectedSlotId, sourceId, application, matches[0]);
}

/** Return the application-specific display name for an application-specific option such as a magic stone. */
export function getEquipmentOptionName(
  item: EquipmentCatalogItem,
  application?: EquipmentApplication,
): string {
  if (item.targetApplications) {
    if (!application) throw new RangeError("An application scope is required for " + item.name + ".");
    const target = item.targetApplications[application];
    if (!target) throw new RangeError(item.name + " has no " + application + " application.");
    return target.sourceName;
  }
  if (!item.name) throw new RangeError("Missing standalone name for " + item.id);
  return item.name;
}

/** Convert the searchable equipment selections into engine contributions. */
export function resolveSimulatorEquipmentContributions(
  mapping: SimulatorEquipmentMappingDocument,
  catalogs: Readonly<Record<string, EquipmentCatalogDocument>>,
  input: SimulatorEquipmentSelectionInput,
  itemForField?: (field: string, id: string) => EquipmentCatalogItem | undefined,
): SimulatorEquipmentContributionGroups {
  const contributions: Record<"shared" | "lowerwearA" | "lowerwearB", StatContribution[]> = {
    shared: [],
    lowerwearA: [],
    lowerwearB: [],
  };
  const magicStone = mapping.magicStoneSelections;
  const resolveOne = (
    selection: SimulatorEquipmentSelectionMapping | SimulatorMagicStoneSelectionMapping,
    checkedStones?: Map<EquipmentCatalogItem, StatContribution["stats"]>,
  ): void => {
    const { selectionField, application, enabledBy, configuration = "shared" } = selection;
    if (configuration === input.excludedLowerwear || (enabledBy && input.enabledValues?.[enabledBy] !== true)) return;
    const itemId = String(input.selectedItems[selectionField] ?? "");
    if (!itemId.trim()) return;
    const { catalogFile, slotId } = "catalogFile" in selection ? selection : magicStone;
    const catalog = catalogs[catalogFile];
    if (!catalog) throw new RangeError("Missing equipment catalog: " + catalogFile);
    const sourceId = "simulator:" + selectionField;
    const item = itemForField?.(selectionField, itemId);
    const checked = checkedStones && item?.id === itemId && checkedStones.get(item);
    if (checked) {
      contributions[configuration].push({ sourceId, stats: checked });
      return;
    }
    const source = resolveEquipmentItemContribution(catalog, itemId, slotId, sourceId, application, item);
    if (checkedStones && item?.id === itemId) checkedStones.set(item, source.stats);
    contributions[configuration].push(source);
  };

  for (const selection of mapping.selections) resolveOne(selection);
  // 同次計算內只驗證一次相同魔法石，武器與防具各自計算，保留每個孔位的來源。
  const stones: Record<EquipmentApplication, Map<EquipmentCatalogItem, StatContribution["stats"]>> = {
    armor: new Map(), weapon: new Map(),
  };
  for (const selection of magicStone.inputGroups) {
    resolveOne(selection, stones[selection.application]);
  }
  return contributions;
}
