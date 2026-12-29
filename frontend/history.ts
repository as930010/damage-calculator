import type { LoadoutState } from './state.ts';

export const DEFAULT_HISTORY_LIMIT = 50;

const baselineSnapshots = new WeakMap<LoadoutState, string>();

export function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}

/** Only seal an owned baseline after startup repairs. Editable states always take the regular path. */
export function sealBaseline(state: LoadoutState): LoadoutState {
  if (!baselineSnapshots.has(state)) {
    freezeSnapshot(state);
    baselineSnapshots.set(state, serializeConfigurationSnapshot(state));
  }
  return state;
}

export function isSealedBaseline(state: LoadoutState): boolean {
  return baselineSnapshots.has(state);
}

/**
 * The state is deliberately limited to the editable, serializable configuration.
 * The first timeline entry is the configuration restored at page startup, so the
 * history is session-only and never participates in persistence.
 */
export function serializeConfigurationSnapshot(state: LoadoutState): string {
  const saved = baselineSnapshots.get(state);
  if (saved !== undefined) return saved;
  const values: LoadoutState['values'] = Object.create(null);
  for (const key of Object.keys(state.values).sort()) {
    values[key] = state.values[key];
  }
  return JSON.stringify({ ...state, values });
}

export function configurationStatesEqual(left: LoadoutState, right: LoadoutState): boolean {
  return serializeConfigurationSnapshot(left) === serializeConfigurationSnapshot(right);
}

export type HistoryShortcutInput = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'isComposing'>;

/** Resolve supported shortcuts only when the user is outside an editable control. */
export function historyShortcutAction(event: HistoryShortcutInput, editableTarget: boolean): 'undo' | 'redo' | null {
  if (editableTarget || event.isComposing || event.altKey || !event.ctrlKey && !event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !event.shiftKey) return 'redo';
  return null;
}

// Each step stores only the text needed to reach the other side of the edit.
// Prefix/suffix lengths are shared in both directions, even for insertions and deletions.
type Edit = { prefix: number; suffix: number; text: string };

function middle(snapshot: string, prefix: number, suffix: number): string {
  // A substring may otherwise keep the entire old snapshot alive.
  return structuredClone(snapshot.slice(prefix, snapshot.length - suffix));
}

function previousEdit(before: string, after: string): Edit {
  const limit = Math.min(before.length, after.length);
  let prefix = 0, suffix = 0;
  while (prefix < limit && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
  while (suffix < limit - prefix &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)) suffix++;
  return { prefix, suffix, text: middle(before, prefix, suffix) };
}

/** Bounded, in-memory timeline. Only the current configuration is kept in full. */
export class LoadoutHistory {
  private current: string;
  private edits: Edit[] = [];
  private cursor = 0;
  readonly maxSteps: number;

  constructor(initialState: LoadoutState, maxSteps = DEFAULT_HISTORY_LIMIT) {
    if (!Number.isInteger(maxSteps) || maxSteps < 0) throw new RangeError('History limit must be a non-negative integer.');
    this.maxSteps = maxSteps;
    this.current = serializeConfigurationSnapshot(initialState);
  }

  /** A profile switch starts a new editing session; it is not an undoable edit. */
  reset(initialState: LoadoutState): void {
    this.current = serializeConfigurationSnapshot(initialState);
    this.edits.length = 0;
    this.cursor = 0;
  }

  get canUndo(): boolean { return this.cursor > 0; }
  get canRedo(): boolean { return this.cursor < this.edits.length; }
  get undoSteps(): number { return this.cursor; }
  get redoSteps(): number { return this.edits.length - this.cursor; }
  get retainedSnapshots(): number { return this.edits.length + 1; }
  /** Approximate retained UTF-16 string payload; engine object overhead is not included. */
  get approximateBytes(): number { return this.edits.reduce((total, edit) => total + edit.text.length, this.current.length) * 2; }

  /** Record one complete operation. Identical states are ignored; redo branches are discarded. */
  record(state: LoadoutState): boolean {
    const snapshot = serializeConfigurationSnapshot(state);
    if (snapshot === this.current) return false;
    const edit = previousEdit(this.current, snapshot);
    this.edits.length = this.cursor;
    this.edits.push(edit);
    if (this.edits.length > this.maxSteps) this.edits.shift();
    this.cursor = this.edits.length;
    this.current = snapshot;
    return true;
  }

  private move(index: number, cursor: number): LoadoutState {
    const edit = this.edits[index];
    const { prefix, suffix, text } = edit;
    const next = this.current.slice(0, prefix) + text + this.current.slice(this.current.length - suffix);
    const state = JSON.parse(next) as LoadoutState;
    // The step now points back to where we came from.
    edit.text = middle(this.current, prefix, suffix);
    this.current = next;
    this.cursor = cursor;
    return state;
  }

  undo(): LoadoutState | null {
    if (!this.canUndo) return null;
    return this.move(this.cursor - 1, this.cursor - 1);
  }

  redo(): LoadoutState | null {
    if (!this.canRedo) return null;
    return this.move(this.cursor, this.cursor + 1);
  }

  matches(state: LoadoutState): boolean {
    return serializeConfigurationSnapshot(state) === this.current;
  }
}
