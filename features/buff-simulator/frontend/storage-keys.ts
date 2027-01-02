// Shared by both builds. These published localStorage keys must stay stable.
// Keep this module free of parsers so observing another page's edits stays cheap.
export const stateKey = 'dab-loadout-v1';
export const baselineKey = 'dab-baseline-v1';
export const draftJournalKey = 'damage-calculator.profile-switch.v1';
export const profilesKey = 'damage-calculator.profiles.v1';
export const TEAM_STATE_KEY = 'buff-team-simulator.state.v1';
export const DISCLOSURE_STORAGE_KEY = 'buff-team-simulator.disclosures.v1';

/** undefined means a profile switch is in progress. null means there is no saved draft. */
export function readCommittedDraft(storage: Pick<Storage, 'getItem'>) {
  return storage.getItem(draftJournalKey) === null ? storage.getItem(stateKey) : undefined;
}

/** A write can emit journal start, draft change and journal removal in succession.
 * Only removal confirms the switch. Direct edits and storage.clear() still matter. */
export function shouldReadDraft(event: StorageEvent, lastRaw: string | null | undefined) {
  if (event.key === draftJournalKey) return event.newValue === null;
  if (event.key === stateKey) return event.newValue === null || event.newValue !== lastRaw;
  return event.key === null;
}

/** 背景分頁只排一次更新。切回時重讀最新存檔，不保留事件中的整份配裝。 */
export function refreshWhenVisible(refresh: () => void) {
  let waiting = false;
  function request() {
    if (document.visibilityState === 'hidden') {
      if (waiting) return;
      document.addEventListener('visibilitychange', request);
      waiting = true;
      return;
    }
    if (waiting) {
      document.removeEventListener('visibilitychange', request);
      waiting = false;
    }
    refresh();
  }
  return request;
}
