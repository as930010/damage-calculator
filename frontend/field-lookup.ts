import { FIELD_ID_TO_CODE } from './field-transfer-codes.ts';

export function isFieldId(value: string): boolean {
  return Object.hasOwn(FIELD_ID_TO_CODE, value);
}

export function codeForFieldId(fieldId: string): number | undefined {
  return isFieldId(fieldId) ? FIELD_ID_TO_CODE[fieldId] : undefined;
}

// 舊版對照表在建置與直接執行時都依永久代碼排列，同組欄位共用一份資料。
export function indexLegacyFields<Group extends { fields: readonly string[] }, Value>(
  groups: readonly Group[], valueForGroup: (group: Group, index: number) => Value,
) {
  const byCode: (Value | undefined)[] = [];
  groups.forEach((group, index) => {
    const value = valueForGroup(group, index);
    for (const field of group.fields) {
      const code = codeForFieldId(field);
      if (code === undefined) throw new Error('舊版配裝缺少欄位代碼：' + field);
      if (Object.hasOwn(byCode, code)) throw new Error('舊版配裝欄位代碼重複：' + field);
      byCode[code] = value;
    }
  });
  return byCode;
}

// 畫面和存檔直接使用永久 ID。只有讀取數字代碼時才建立一次反向對照表。
let byCode: Readonly<Record<string, string>> | undefined;
export function fieldIdsByCode() {
  if (byCode) return byCode;
  const fields: Record<string, string> = {};
  for (const id of Object.keys(FIELD_ID_TO_CODE)) fields[FIELD_ID_TO_CODE[id]] = id;
  return byCode = Object.freeze(fields);
}

export function fieldIdForCode(code: string): string | undefined {
  const fields = fieldIdsByCode();
  return Object.hasOwn(fields, code) ? fields[code] : undefined;
}
