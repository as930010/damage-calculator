// Build the engine's lookup tables once from the editable roster.
export function buildClassData({ classes: roster, attack, spiritRecord }) {
  const { schemaVersion, dataUpdatedAt, methods, classes } = roster;
  const byId = select => Object.fromEntries(classes.map(row => [row.id, select(row)]));
  const selectors = classes.map(({ id, spiritRecord: { branch, traits } }) => ({ classCode: id, branch, traits }));
  return {
    classes: {
      schemaVersion, dataUpdatedAt,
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
