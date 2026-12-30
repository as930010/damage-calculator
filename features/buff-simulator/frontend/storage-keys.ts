// Shared by both builds. These published localStorage keys must stay stable.
// Keep this module free of parsers so observing another page's edits stays cheap.
export const stateKey = 'dab-loadout-v1';
export const baselineKey = 'dab-baseline-v1';
export const draftJournalKey = 'damage-calculator.profile-switch.v1';
export const profilesKey = 'damage-calculator.profiles.v1';
export const TEAM_STATE_KEY = 'buff-team-simulator.state.v1';

/** undefined means a profile switch is in progress. null means there is no saved draft. */
export function readCommittedDraft(storage: Pick<Storage, 'getItem'>) {
  return storage.getItem(draftJournalKey) === null ? storage.getItem(stateKey) : undefined;
}
