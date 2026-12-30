// 迷鏡的來源編號依序為頭飾 1–3、盔甲 4–6、項鍊 7–9、指環 10–15。
// 畫面與計算共用已發布的欄位名稱，順序不可隨顯示位置更動。
function part(name: string, fixed: boolean, stoneCategory?: 'head' | 'necklace' | 'ring') {
  const prefix = 'MasterBeast.' + name;
  return {
    fixedFields: fixed ? [prefix + '.Option1', prefix + '.Option2'] as const : undefined,
    stoneCategory,
    stoneFields: stoneCategory ? [prefix + '.CustomAttribute', prefix + '.CustomValue'] as const : undefined,
    mirrorFields: [1, 2, 3].map(row => [
      `${prefix}.Mirror.${row}.Attribute`, `${prefix}.Mirror.${row}.Value`,
    ] as const),
  };
}

export const beastFields = {
  head: part('Head', true, 'head'),
  armor: part('Armor', false),
  necklace: part('Necklace', false, 'necklace'),
  ring1: part('Ring1', true, 'ring'),
  ring2: part('Ring2', true, 'ring'),
};

export const beastMirrorFields = Object.values(beastFields).flatMap(slot => slot.mirrorFields);
export const beastRingOptions = [...beastFields.ring1.fixedFields!, ...beastFields.ring2.fixedFields!];
