import { damageBase, invalidOptions, parseDamageDraft } from './beneficiary-bridge.ts';
import type { GameData } from './data.ts';
import { validDraftOptions } from './loadout-field-transfer.ts';
import { projectDamage } from './projection.ts';

export { readBeneficiaryDefense, readBeneficiaryDamage } from './beneficiary-bridge.ts';

/** 同步呼叫者已備妥資料，沿用與隊伍頁相同的草稿檢查和傷害公式。 */
export function projectBeneficiaryDamage(data: GameData, raw: string) {
  const state = parseDamageDraft(raw);
  if (!validDraftOptions(data, state)) throw new Error(invalidOptions);
  return damageBase(state, projectDamage(data, state).result);
}
