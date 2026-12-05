import type { WhiteboardObject } from '@/types/whiteboard';

/**
 * Operation-based Undo/Redo stack for collaborative editing.
 *
 * Each entry records only the objects touched by the local user's action
 * (their `before` and `after` states). Undoing or redoing replays only those
 * object deltas — never overwriting unrelated objects edited by collaborators!
 */

export interface HistoryEntry {
  /** Objects that existed before this action (null = did not exist). */
  before: Array<{ id: string; obj: WhiteboardObject | null }>;
  /** Objects after this action (null = deleted). */
  after: Array<{ id: string; obj: WhiteboardObject | null }>;
}

export interface HistoryState {
  past: HistoryEntry[];
  future: HistoryEntry[];
}

const MAX_HISTORY = 80;

export function createHistoryState(): HistoryState {
  return { past: [], future: [] };
}

export function pushHistory(state: HistoryState, entry: HistoryEntry): HistoryState {
  const past = [...state.past, entry];
  if (past.length > MAX_HISTORY) past.shift();
  return { past, future: [] };
}

export function popUndo(state: HistoryState): {
  nextState: HistoryState;
  entry: HistoryEntry | null;
} {
  if (state.past.length === 0) return { nextState: state, entry: null };
  const entry = state.past[state.past.length - 1];
  return {
    nextState: {
      past: state.past.slice(0, -1),
      future: [entry, ...state.future],
    },
    entry,
  };
}

export function popRedo(state: HistoryState): {
  nextState: HistoryState;
  entry: HistoryEntry | null;
} {
  if (state.future.length === 0) return { nextState: state, entry: null };
  const entry = state.future[0];
  return {
    nextState: {
      past: [...state.past, entry],
      future: state.future.slice(1),
    },
    entry,
  };
}

/** Convert a history entry direction into concrete upsert and delete lists. */
export function resolveHistoryAction(
  entry: HistoryEntry,
  direction: 'undo' | 'redo',
  uid: string,
): { upserts: WhiteboardObject[]; deletes: string[] } {
  const items = direction === 'undo' ? entry.before : entry.after;
  const upserts: WhiteboardObject[] = [];
  const deletes: string[] = [];
  const now = Date.now();

  for (const item of items) {
    if (item.obj) {
      upserts.push({
        ...item.obj,
        rev: (item.obj.rev ?? 0) + 1,
        updatedAt: now,
        updatedBy: uid,
      });
    } else {
      deletes.push(item.id);
    }
  }

  return { upserts, deletes };
}
