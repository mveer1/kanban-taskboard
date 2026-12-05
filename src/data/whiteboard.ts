import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { getDb } from '@/lib/firebase';
import { isoFrom, toDataError } from './firebase';
import { DataError, type MemberRole } from './types';
import type {
  ObjectDelta,
  PresenceEntry,
  WhiteboardMeta,
  WhiteboardObject,
  WhiteboardStore,
} from '@/types/whiteboard';

/**
 * Whiteboard persistence & real-time synchronization layer.
 *
 * Firebase layout (all scoped strictly inside workspaces/{wid}):
 *   workspaces/{wid}/whiteboards/{wbId}                    metadata (name, createdAt, updatedAt)
 *   workspaces/{wid}/whiteboards/{wbId}/objects/{objId}    individual canvas object
 *   workspaces/{wid}/whiteboards/{wbId}/presence/{sid}     ephemeral live cursor & selection
 *
 * Local mode uses localStorage + BroadcastChannel so multi-tab collaboration
 * works seamlessly in local dev mode too.
 */

export const wbPaths = {
  boards: (wid: string) => `workspaces/${wid}/whiteboards`,
  board: (wid: string, wbId: string) => `workspaces/${wid}/whiteboards/${wbId}`,
  objects: (wid: string, wbId: string) => `workspaces/${wid}/whiteboards/${wbId}/objects`,
  object: (wid: string, wbId: string, objId: string) =>
    `workspaces/${wid}/whiteboards/${wbId}/objects/${objId}`,
  presence: (wid: string, wbId: string) => `workspaces/${wid}/whiteboards/${wbId}/presence`,
  presenceDoc: (wid: string, wbId: string, sid: string) =>
    `workspaces/${wid}/whiteboards/${wbId}/presence/${sid}`,
};

const DEFAULT_BOARD_ID = 'main';
const MAX_BATCH_WRITES = 400;

/** Strip undefined values before writing to Firestore (Firestore rejects undefined). */
function sanitizeForFirestore(obj: WhiteboardObject): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Firestore implementation
 * ------------------------------------------------------------------ */

export interface FirestoreWhiteboardOptions {
  workspaceId: string;
  uid: string;
  role: MemberRole;
}

export function createFirestoreWhiteboardStore(
  options: FirestoreWhiteboardOptions,
): WhiteboardStore {
  const db: Firestore = getDb();
  const { workspaceId, uid, role } = options;
  const canEdit = role === 'owner' || role === 'editor';

  return {
    subscribeBoards(onBoards, onError) {
      const q = query(collection(db, wbPaths.boards(workspaceId)), orderBy('createdAt', 'asc'));
      return onSnapshot(
        q,
        (snap) => {
          const boards: WhiteboardMeta[] = snap.docs.map((d) => {
            const raw = d.data() as {
              name?: string;
              createdAt?: unknown;
              updatedAt?: unknown;
              createdBy?: string;
            };
            return {
              id: d.id,
              name: raw.name || 'Untitled whiteboard',
              createdAt: isoFrom(raw.createdAt),
              updatedAt: isoFrom(raw.updatedAt),
              createdBy: raw.createdBy ?? '',
            };
          });
          onBoards(boards);
        },
        (err) => {
          console.warn('[whiteboard] boards listener error:', err);
          onError?.(toDataError(err, 'Could not load whiteboards'));
        },
      );
    },

    async ensureDefaultBoard(): Promise<string> {
      try {
        const snaps = await getDocs(collection(db, wbPaths.boards(workspaceId)));
        if (!snaps.empty) {
          const main = snaps.docs.find((d) => d.id === DEFAULT_BOARD_ID);
          return main ? main.id : snaps.docs[0].id;
        }
        if (!canEdit) return DEFAULT_BOARD_ID;

        await setDoc(doc(db, wbPaths.board(workspaceId, DEFAULT_BOARD_ID)), {
          name: 'Main Whiteboard',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          createdBy: uid,
          updatedBy: uid,
        });
        return DEFAULT_BOARD_ID;
      } catch (err) {
        throw toDataError(err, 'Could not initialize whiteboard');
      }
    },

    async createBoard(name: string): Promise<string> {
      if (!canEdit) {
        throw new DataError('You have read-only access to this workspace.', 'permission');
      }
      try {
        const ref = doc(collection(db, wbPaths.boards(workspaceId)));
        await setDoc(ref, {
          name: name.trim() || 'Untitled whiteboard',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          createdBy: uid,
          updatedBy: uid,
        });
        return ref.id;
      } catch (err) {
        throw toDataError(err, 'Could not create whiteboard');
      }
    },

    async renameBoard(boardId: string, name: string): Promise<void> {
      if (!canEdit) {
        throw new DataError('You have read-only access to this workspace.', 'permission');
      }
      try {
        await updateDoc(doc(db, wbPaths.board(workspaceId, boardId)), {
          name: name.trim() || 'Untitled whiteboard',
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      } catch (err) {
        throw toDataError(err, 'Could not rename whiteboard');
      }
    },

    async deleteBoard(boardId: string): Promise<void> {
      if (!canEdit) {
        throw new DataError('You have read-only access to this workspace.', 'permission');
      }
      try {
        for (const sub of ['objects', 'presence'] as const) {
          const snaps = await getDocs(
            collection(db, `${wbPaths.board(workspaceId, boardId)}/${sub}`),
          );
          for (let i = 0; i < snaps.docs.length; i += MAX_BATCH_WRITES) {
            const batch = writeBatch(db);
            for (const d of snaps.docs.slice(i, i + MAX_BATCH_WRITES)) batch.delete(d.ref);
            await batch.commit();
          }
        }
        await deleteDoc(doc(db, wbPaths.board(workspaceId, boardId)));
      } catch (err) {
        throw toDataError(err, 'Could not delete whiteboard');
      }
    },

    subscribeObjects(boardId, onDelta, onStatus) {
      let initial = true;
      onStatus?.('connecting');
      const colRef = collection(db, wbPaths.objects(workspaceId, boardId));
      return onSnapshot(
        colRef,
        { includeMetadataChanges: true },
        (snap) => {
          const added: WhiteboardObject[] = [];
          const modified: WhiteboardObject[] = [];
          const removed: string[] = [];

          for (const change of snap.docChanges()) {
            if (change.type === 'removed') {
              removed.push(change.doc.id);
            } else {
              const data = change.doc.data() as WhiteboardObject;
              const obj: WhiteboardObject = { ...data, id: change.doc.id };
              if (change.type === 'added') added.push(obj);
              else modified.push(obj);
            }
          }

          if (initial || added.length > 0 || modified.length > 0 || removed.length > 0) {
            onDelta({ added, modified, removed, isInitial: initial });
            initial = false;
          }

          if (snap.metadata.fromCache && snap.metadata.hasPendingWrites) {
            onStatus?.('offline');
          } else if (snap.metadata.hasPendingWrites) {
            onStatus?.('syncing');
          } else {
            onStatus?.('synced');
          }
        },
        (err) => {
          console.warn('[whiteboard] objects listener error:', err);
          onStatus?.('error');
        },
      );
    },

    async upsertObjects(boardId, objects) {
      if (!canEdit || objects.length === 0) return;
      try {
        for (let i = 0; i < objects.length; i += MAX_BATCH_WRITES) {
          const batch = writeBatch(db);
          const chunk = objects.slice(i, i + MAX_BATCH_WRITES);
          for (const obj of chunk) {
            const ref = doc(db, wbPaths.object(workspaceId, boardId, obj.id));
            batch.set(ref, {
              ...sanitizeForFirestore(obj),
              serverUpdatedAt: serverTimestamp(),
            });
          }
          await batch.commit();
        }
      } catch (err) {
        throw toDataError(err, 'Could not save whiteboard changes');
      }
    },

    async deleteObjects(boardId, ids) {
      if (!canEdit || ids.length === 0) return;
      try {
        for (let i = 0; i < ids.length; i += MAX_BATCH_WRITES) {
          const batch = writeBatch(db);
          for (const id of ids.slice(i, i + MAX_BATCH_WRITES)) {
            batch.delete(doc(db, wbPaths.object(workspaceId, boardId, id)));
          }
          await batch.commit();
        }
      } catch (err) {
        throw toDataError(err, 'Could not delete whiteboard objects');
      }
    },

    subscribePresence(boardId, onPresence) {
      const colRef = collection(db, wbPaths.presence(workspaceId, boardId));
      return onSnapshot(
        colRef,
        (snap) => {
          const entries: PresenceEntry[] = snap.docs.map((d) => {
            const raw = d.data() as PresenceEntry;
            return { ...raw, sessionId: d.id };
          });
          onPresence(entries);
        },
        (err) => {
          console.warn('[whiteboard] presence listener error:', err);
        },
      );
    },

    async updatePresence(boardId, entry) {
      try {
        await setDoc(doc(db, wbPaths.presenceDoc(workspaceId, boardId, entry.sessionId)), {
          ...entry,
          activeAt: serverTimestamp(),
        });
      } catch {
        // Presence is best-effort; never interrupt drawing on transient errors.
      }
    },

    async removePresence(boardId, sessionId) {
      try {
        await deleteDoc(doc(db, wbPaths.presenceDoc(workspaceId, boardId, sessionId)));
      } catch {
        // Best-effort cleanup.
      }
    },
  };
}

/* ------------------------------------------------------------------ *
 * Local implementation (localStorage + BroadcastChannel for multi-tab)
 * ------------------------------------------------------------------ */

interface LocalWbData {
  boards: WhiteboardMeta[];
  objectsByBoard: Record<string, Record<string, WhiteboardObject>>;
}

function localKey(workspaceId: string): string {
  return `taskboard.whiteboards.${workspaceId}`;
}

function readLocalData(workspaceId: string): LocalWbData {
  try {
    const raw = window.localStorage.getItem(localKey(workspaceId));
    if (raw) {
      const parsed = JSON.parse(raw) as LocalWbData;
      if (Array.isArray(parsed.boards) && parsed.objectsByBoard) return parsed;
    }
  } catch {
    /* ignore corrupt local storage */
  }
  const now = new Date().toISOString();
  const initial: LocalWbData = {
    boards: [
      {
        id: DEFAULT_BOARD_ID,
        name: 'Main Whiteboard',
        createdAt: now,
        updatedAt: now,
        createdBy: 'local',
      },
    ],
    objectsByBoard: { [DEFAULT_BOARD_ID]: {} },
  };
  writeLocalData(workspaceId, initial);
  return initial;
}

function writeLocalData(workspaceId: string, data: LocalWbData): void {
  try {
    window.localStorage.setItem(localKey(workspaceId), JSON.stringify(data));
  } catch {
    /* quota or private mode */
  }
}

export function createLocalWhiteboardStore(workspaceId: string): WhiteboardStore {
  const channelName = `taskboard-wb-${workspaceId}`;
  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(channelName) : null;

  const boardListeners = new Set<(boards: WhiteboardMeta[]) => void>();
  const objectListeners = new Map<string, Set<(delta: ObjectDelta) => void>>();
  const presenceMap = new Map<string, Map<string, PresenceEntry>>();
  const presenceListeners = new Map<string, Set<(entries: PresenceEntry[]) => void>>();

  const notifyBoards = () => {
    const data = readLocalData(workspaceId);
    for (const fn of boardListeners) fn(data.boards);
  };

  const notifyObjectDelta = (boardId: string, delta: ObjectDelta) => {
    const set = objectListeners.get(boardId);
    if (!set) return;
    for (const fn of set) fn(delta);
  };

  const notifyPresence = (boardId: string) => {
    const set = presenceListeners.get(boardId);
    if (!set) return;
    const entries = Array.from(presenceMap.get(boardId)?.values() ?? []);
    for (const fn of set) fn(entries);
  };

  if (bc) {
    bc.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as
        | { kind: 'boards' }
        | { kind: 'objects'; boardId: string; delta: ObjectDelta }
        | { kind: 'presence'; boardId: string; entry: PresenceEntry }
        | { kind: 'presence-remove'; boardId: string; sessionId: string };

      if (msg.kind === 'boards') {
        notifyBoards();
      } else if (msg.kind === 'objects') {
        notifyObjectDelta(msg.boardId, msg.delta);
      } else if (msg.kind === 'presence') {
        let map = presenceMap.get(msg.boardId);
        if (!map) {
          map = new Map();
          presenceMap.set(msg.boardId, map);
        }
        map.set(msg.entry.sessionId, msg.entry);
        notifyPresence(msg.boardId);
      } else if (msg.kind === 'presence-remove') {
        presenceMap.get(msg.boardId)?.delete(msg.sessionId);
        notifyPresence(msg.boardId);
      }
    };
  }

  return {
    subscribeBoards(onBoards) {
      boardListeners.add(onBoards);
      onBoards(readLocalData(workspaceId).boards);
      return () => {
        boardListeners.delete(onBoards);
      };
    },

    async ensureDefaultBoard() {
      const data = readLocalData(workspaceId);
      if (data.boards.length === 0) {
        const now = new Date().toISOString();
        data.boards.push({
          id: DEFAULT_BOARD_ID,
          name: 'Main Whiteboard',
          createdAt: now,
          updatedAt: now,
          createdBy: 'local',
        });
        data.objectsByBoard[DEFAULT_BOARD_ID] = {};
        writeLocalData(workspaceId, data);
        notifyBoards();
        bc?.postMessage({ kind: 'boards' });
      }
      return data.boards[0].id;
    },

    async createBoard(name) {
      const data = readLocalData(workspaceId);
      const id = `wb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const now = new Date().toISOString();
      data.boards.push({
        id,
        name: name.trim() || 'Untitled whiteboard',
        createdAt: now,
        updatedAt: now,
        createdBy: 'local',
      });
      data.objectsByBoard[id] = {};
      writeLocalData(workspaceId, data);
      notifyBoards();
      bc?.postMessage({ kind: 'boards' });
      return id;
    },

    async renameBoard(boardId, name) {
      const data = readLocalData(workspaceId);
      const board = data.boards.find((b) => b.id === boardId);
      if (board) {
        board.name = name.trim() || 'Untitled whiteboard';
        board.updatedAt = new Date().toISOString();
        writeLocalData(workspaceId, data);
        notifyBoards();
        bc?.postMessage({ kind: 'boards' });
      }
    },

    async deleteBoard(boardId) {
      const data = readLocalData(workspaceId);
      data.boards = data.boards.filter((b) => b.id !== boardId);
      delete data.objectsByBoard[boardId];
      writeLocalData(workspaceId, data);
      notifyBoards();
      bc?.postMessage({ kind: 'boards' });
    },

    subscribeObjects(boardId, onDelta, onStatus) {
      let set = objectListeners.get(boardId);
      if (!set) {
        set = new Set();
        objectListeners.set(boardId, set);
      }
      set.add(onDelta);
      const data = readLocalData(workspaceId);
      const existing = Object.values(data.objectsByBoard[boardId] ?? {});
      onDelta({ added: existing, modified: [], removed: [], isInitial: true });
      onStatus?.('synced');
      return () => {
        set?.delete(onDelta);
      };
    },

    async upsertObjects(boardId, objects) {
      if (objects.length === 0) return;
      const data = readLocalData(workspaceId);
      data.objectsByBoard[boardId] ??= {};
      const added: WhiteboardObject[] = [];
      const modified: WhiteboardObject[] = [];
      for (const obj of objects) {
        if (data.objectsByBoard[boardId][obj.id]) modified.push(obj);
        else added.push(obj);
        data.objectsByBoard[boardId][obj.id] = obj;
      }
      writeLocalData(workspaceId, data);
      const delta: ObjectDelta = { added, modified, removed: [], isInitial: false };
      notifyObjectDelta(boardId, delta);
      bc?.postMessage({ kind: 'objects', boardId, delta });
    },

    async deleteObjects(boardId, ids) {
      if (ids.length === 0) return;
      const data = readLocalData(workspaceId);
      if (!data.objectsByBoard[boardId]) return;
      for (const id of ids) delete data.objectsByBoard[boardId][id];
      writeLocalData(workspaceId, data);
      const delta: ObjectDelta = { added: [], modified: [], removed: ids, isInitial: false };
      notifyObjectDelta(boardId, delta);
      bc?.postMessage({ kind: 'objects', boardId, delta });
    },

    subscribePresence(boardId, onPresence) {
      let set = presenceListeners.get(boardId);
      if (!set) {
        set = new Set();
        presenceListeners.set(boardId, set);
      }
      set.add(onPresence);
      onPresence(Array.from(presenceMap.get(boardId)?.values() ?? []));
      return () => {
        set?.delete(onPresence);
      };
    },

    async updatePresence(boardId, entry) {
      let map = presenceMap.get(boardId);
      if (!map) {
        map = new Map();
        presenceMap.set(boardId, map);
      }
      map.set(entry.sessionId, entry);
      bc?.postMessage({ kind: 'presence', boardId, entry });
    },

    async removePresence(boardId, sessionId) {
      presenceMap.get(boardId)?.delete(sessionId);
      bc?.postMessage({ kind: 'presence-remove', boardId, sessionId });
    },
  };
}
