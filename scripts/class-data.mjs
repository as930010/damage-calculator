import { readFileSync } from 'node:fs';

// Only these converted skill effects are shared. Normal effects, team attack,
// shields and independent calculator passives are deliberately not copied.
export const sharedConvertedStats = [
  { code: 'DN', skill: 'DN.FieldPowerConverted', teamKey: 'critDamageAdditive', stat: 'critDamagePct' },
];

export function buildConvertedStats(teamClasses) {
  const result = {};
  for (const { code, skill, teamKey, stat } of sharedConvertedStats) {
    const row = teamClasses.find(entry => entry.code === code);
    const ratio = row?.skillVersions?.[skill]?.converted?.effects?.[teamKey];
    if (!Number.isFinite(ratio) || ratio < 0 || !Number.isFinite(ratio * 100)) {
      throw new Error(`隊伍增益 ${code} 的 ${skill}.converted.effects.${teamKey} 與個人試算共用，請填非負數字。取消加成請填 0。`);
    }
    (result[skill] ??= {})[stat] = ratio * 100;
  }
  return result;
}

// Preserve the published catalog and field IDs. All spirit slots use the same roster.
export function spiritClassCatalog({ inputs, catalogs }, spiritRecord) {
  const keys = spiritRecord.classSelectors.settingKeys;
  const input = inputs.find(entry => entry.fieldIds.includes(keys[0]));
  const catalog = catalogs.find(entry => entry.id === input?.catalogId);
  if (!input || !catalog || input.fieldIds.length !== keys.length || !keys.every(key => input.fieldIds.includes(key))
    || inputs.some(other => other !== input && other.catalogId === catalog.id)) {
    throw new Error('請核對賦靈錄職業選單與欄位的對應。');
  }
  if (!Array.isArray(catalog.options) || catalog.options.length) {
    throw new Error('賦靈錄職業清單會自動產生。請將選單的 options 留空，只在 data/classes.json 編輯職業。');
  }
  return catalog;
}

// Build the engine's lookup tables once from the editable rosters.
export function buildClassData({ classes: roster, attack, spiritRecord, simulatorInputs }) {
  const teamClasses = JSON.parse(readFileSync(new URL('../features/buff-simulator/data/classes.json', import.meta.url), 'utf8'));
  const { schemaVersion, dataUpdatedAt, methods, classes } = roster;
  const byId = select => Object.fromEntries(classes.map(row => [row.id, select(row)]));
  const selectors = classes.map(({ id, spiritRecord: { branch, traits } }) => ({ classCode: id, branch, traits }));
  const spiritCatalog = spiritClassCatalog(simulatorInputs, spiritRecord);
  return {
    simulatorInputs: {
      ...simulatorInputs,
      catalogs: simulatorInputs.catalogs.map(catalog => catalog === spiritCatalog
        ? { ...catalog, options: classes.map(({ id }) => ({ value: id })) } : catalog),
    },
    classes: {
      schemaVersion, dataUpdatedAt,
      convertedSkillStats: buildConvertedStats(teamClasses),
      classes: classes.map(({ id, attackType, active }) => ({
        id, name: id, attackType, active,
      })),
    },
    attack: { ...attack, classes: byId(row => row.attackCoefficients) },
    classCombatEffects: {
      schemaVersion, methods,
      classes: byId(({ critRate, extremization }) => ({ critRate, extremization })),
    },
    classDamagePassives: {
      schemaVersion,
      critDamagePctByClass: byId(row => row.critDamagePassivePct),
      bossDamagePctByClass: byId(row => row.bossDamagePct),
      multiplicativeCritDamagePctByClass: byId(row => row.multiplicativeCritDamagePct),
    },
    spiritRecord: {
      ...spiritRecord,
      classSelectors: { ...spiritRecord.classSelectors, classes: selectors },
      branchBonuses: spiritRecord.branchBonuses.map(bonus => ({
        ...bonus,
        eligibleClasses: selectors.filter(row => row.branch === bonus.name).map(row => row.classCode),
      })),
    },
  };
}
