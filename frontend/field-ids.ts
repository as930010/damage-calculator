import { fieldIdsByCode } from './field-lookup.ts';

// 保留維護工具與歷史契約使用的雙向對照表。
export { FIELD_ID_TO_CODE } from './field-transfer-codes.ts';
export { isFieldId, codeForFieldId, fieldIdForCode } from './field-lookup.ts';
export const CODE_TO_FIELD_ID = fieldIdsByCode();
