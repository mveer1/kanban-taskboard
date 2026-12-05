import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspaces } from '@/store/WorkspaceContext';
import { useBoardStore } from '@/store/BoardContext';
import { useAuth } from '@/auth/AuthContext';
import { isFirebaseBackend } from '@/data/backend';
import {
  createFirestoreWhiteboardStore,
  createLocalWhiteboardStore,
} from '@/data/whiteboard';
import { useToast } from '@/components/ui/Toast';
import { useConfirm } from '@/components/ui/Confirm';
import type {
  Point,
  PresenceEntry,
  SyncStatus,
  Viewport,
  WhiteboardMeta,
  WhiteboardObject,
  WhiteboardStore,
  WhiteboardTool,
} from '@/types/whiteboard';
import {
  clampZoom,
  findNearestAnchor,
  getObjectBounds,
  getSelectionBounds,
  hitTestObject,
  hitTestResizeHandle,
  rectsIntersect,
  resizeObjectToBounds,
  screenToWorld,
  simplifyPoints,
  snapValue,
  translateObject,
  worldToScreen,
  type Rect,
  type ResizeHandle,
} from './geometry';
import { exportWhiteboardToPng, renderWhiteboard } from './renderer';
import {
  buildTemplateObjects,
  WHITEBOARD_TEMPLATES,
  type TemplateId,
} from './templates';
import {
  createHistoryState,
  popRedo,
  popUndo,
  pushHistory,
  resolveHistoryAction,
  type HistoryState,
} from './history';
import {
  IconArrow,
  IconCursor,
  IconDownload,
  IconDuplicate,
  IconEllipse,
  IconEraser,
  IconGrid,
  IconGroup,
  IconHand,
  IconImage,
  IconLayers,
  IconLine,
  IconMarker,
  IconPen,
  IconPlus,
  IconRect,
  IconRedo,
  IconSticky,
  IconTemplate,
  IconText,
  IconTrash,
  IconUndo,
} from '@/components/ui/Icons';
import './WhiteboardView.css';

const STROKE_COLORS = ['#e9e9ec', '#60a5fa', '#818cf8', '#34d399', '#fbbf24', '#f87171', '#f472b6'];
const STICKY_COLORS = ['#fef08a', '#bfdbfe', '#bbf7d0', '#fed7aa', '#e9d5ff', '#fbcfe8'];
const PEER_COLORS = ['#60a5fa', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#fb923c'];
const STALE_PRESENCE_MS = 45_000;

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function hashColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return PEER_COLORS[Math.abs(h) % PEER_COLORS.length];
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function WhiteboardView() {
  const ws = useWorkspaces();
  const { source, settings, canEdit } = useBoardStore();
  const { user } = useAuth();
  const notify = useToast();
  const confirm = useConfirm();

  const workspaceId = ws.active?.id ?? 'local';
  const uid = user?.uid ?? 'local';
  const displayName =
    settings?.profile.name || user?.displayName || user?.email?.split('@')[0] || 'Member';
  const sessionId = useMemo(() => makeId('sess'), []);
  const myColor = useMemo(() => hashColor(uid + sessionId), [uid, sessionId]);

  const store = useMemo<WhiteboardStore>(() => {
    if (isFirebaseBackend && ws.active && user) {
      return createFirestoreWhiteboardStore({
        workspaceId: ws.active.id,
        uid: user.uid,
        role: ws.active.role,
      });
    }
    return createLocalWhiteboardStore(workspaceId);
  }, [ws.active, user, workspaceId]);

  /* ---------------- board list & active whiteboard ---------------- */

  const [boards, setBoards] = useState<WhiteboardMeta[]>([]);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameText, setRenameText] = useState('');
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('connecting');

  useEffect(() => {
    let alive = true;
    const unsub = store.subscribeBoards(
      (list) => {
        if (!alive) return;
        setBoards(list);
        setActiveBoardId((prev) =>
          prev && list.some((b) => b.id === prev) ? prev : (list[0]?.id ?? null),
        );
      },
      (err) => notify(err.message, 'error'),
    );

    void store
      .ensureDefaultBoard()
      .then((id) => {
        if (alive) setActiveBoardId((prev) => prev ?? id);
      })
      .catch((err) => {
        if (alive) notify(err instanceof Error ? err.message : String(err), 'error');
      });

    return () => {
      alive = false;
      unsub();
    };
  }, [store, notify]);

  /* ---------------- canvas objects & real-time delta sync ---------------- */

  const [objectMap, setObjectMap] = useState<Map<string, WhiteboardObject>>(() => new Map());
  const objectMapRef = useRef<Map<string, WhiteboardObject>>(objectMap);
  objectMapRef.current = objectMap;

  const objects = useMemo(
    () => Array.from(objectMap.values()).sort((a, b) => a.zIndex - b.zIndex),
    [objectMap],
  );
  const objectsRef = useRef<WhiteboardObject[]>(objects);
  objectsRef.current = objects;

  const activelyMutatingIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!activeBoardId) return;
    setObjectMap(new Map());
    setSelectedIds(new Set());
    setEditingId(null);
    setHistory(createHistoryState());

    const unsub = store.subscribeObjects(
      activeBoardId,
      (delta) => {
        setObjectMap((prev) => {
          const next = delta.isInitial ? new Map<string, WhiteboardObject>() : new Map(prev);
          for (const id of delta.removed) {
            if (!activelyMutatingIdsRef.current.has(id)) next.delete(id);
          }
          for (const obj of [...delta.added, ...delta.modified]) {
            if (!activelyMutatingIdsRef.current.has(obj.id)) {
              next.set(obj.id, obj);
            }
          }
          return next;
        });
      },
      setSyncStatus,
    );

    return unsub;
  }, [store, activeBoardId]);

  /* ---------------- live presence & collaborator cursors ---------------- */

  const [presenceEntries, setPresenceEntries] = useState<PresenceEntry[]>([]);
  const [presenceTick, setPresenceTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setPresenceTick((t) => t + 1), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!activeBoardId) return;
    const unsub = store.subscribePresence(activeBoardId, setPresenceEntries);
    const cleanup = () => {
      void store.removePresence(activeBoardId, sessionId);
    };
    window.addEventListener('beforeunload', cleanup);
    return () => {
      window.removeEventListener('beforeunload', cleanup);
      cleanup();
      unsub();
    };
  }, [store, activeBoardId, sessionId]);

  const remotePresence = useMemo(() => {
    const now = Date.now();
    return presenceEntries.filter(
      (p) => p.sessionId !== sessionId && now - (p.lastSeenMs ?? 0) < STALE_PRESENCE_MS,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presenceEntries, sessionId, presenceTick]);

  /* ---------------- tool, viewport, selection, history ---------------- */

  const [tool, setTool] = useState<WhiteboardTool>('select');
  const [strokeColor, setStrokeColor] = useState('#60a5fa');
  const [stickyFill, setStickyFill] = useState('#fef08a');
  const [strokeWidth, setStrokeWidth] = useState(2.5);
  const [fontSize, setFontSize] = useState(15);
  const [showGrid, setShowGrid] = useState(true);
  const [snapToGrid, setSnapToGrid] = useState(false);

  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [draftObject, setDraftObject] = useState<WhiteboardObject | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [history, setHistory] = useState<HistoryState>(() => createHistoryState());
  const clipboardRef = useRef<WhiteboardObject[]>([]);
  const spaceHeldRef = useRef(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1200, height: 800 });

  /* ---------------- image attachment cache ---------------- */

  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const loadingImagesRef = useRef<Set<string>>(new Set());
  const [imageTick, setImageTick] = useState(0);

  useEffect(() => {
    if (!source) return;
    for (const obj of objects) {
      if (obj.type !== 'image' || !obj.attachmentId) continue;
      const attId = obj.attachmentId;
      if (imageCacheRef.current.has(attId) || loadingImagesRef.current.has(attId)) continue;
      loadingImagesRef.current.add(attId);
      void source
        .downloadAttachment({
          id: attId,
          name: obj.attachmentName || 'image',
          mimeType: obj.attachmentMimeType || 'image/png',
          size: 0,
          addedAt: '',
        })
        .then((blob) => {
          const url = URL.createObjectURL(blob);
          const img = new Image();
          img.onload = () => {
            imageCacheRef.current.set(attId, img);
            setImageTick((t) => t + 1);
          };
          img.src = url;
        })
        .catch(() => {
          loadingImagesRef.current.delete(attId);
        });
    }
  }, [objects, source]);

  /* ---------------- publish throttled presence ---------------- */

  const lastPresenceSentRef = useRef(0);
  const lastCursorRef = useRef<Point>({ x: 0, y: 0 });

  const publishPresence = useCallback(
    (worldPt: Point, force = false) => {
      if (!activeBoardId) return;
      lastCursorRef.current = worldPt;
      const now = Date.now();
      if (!force && now - lastPresenceSentRef.current < 100) return;
      lastPresenceSentRef.current = now;
      void store.updatePresence(activeBoardId, {
        sessionId,
        uid,
        displayName,
        color: myColor,
        cursorX: Math.round(worldPt.x),
        cursorY: Math.round(worldPt.y),
        tool,
        selectedIds: Array.from(selectedIds),
        lastSeenMs: now,
      });
    },
    [activeBoardId, store, sessionId, uid, displayName, myColor, tool, selectedIds],
  );

  // Heartbeat every 20s so presence stays alive while idle on the canvas
  useEffect(() => {
    if (!activeBoardId) return;
    publishPresence(lastCursorRef.current, true);
    const id = window.setInterval(() => publishPresence(lastCursorRef.current, true), 20_000);
    return () => window.clearInterval(id);
  }, [activeBoardId, publishPresence]);

  /* ---------------- mutations with optimistic update + history ---------------- */

  const nextZIndex = useCallback(() => {
    let max = 0;
    for (const o of objectsRef.current) if (o.zIndex > max) max = o.zIndex;
    return max + 1;
  }, []);

  const commitUpsert = useCallback(
    async (nextObjs: WhiteboardObject[], recordUndo = true) => {
      if (!activeBoardId || !canEdit || nextObjs.length === 0) return;

      if (recordUndo) {
        const before = nextObjs.map((o) => ({
          id: o.id,
          obj: objectMapRef.current.get(o.id) ?? null,
        }));
        const after = nextObjs.map((o) => ({ id: o.id, obj: o }));
        setHistory((h) => pushHistory(h, { before, after }));
      }

      setObjectMap((prev) => {
        const next = new Map(prev);
        for (const o of nextObjs) next.set(o.id, o);
        return next;
      });

      try {
        await store.upsertObjects(activeBoardId, nextObjs);
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), 'error');
      }
    },
    [activeBoardId, canEdit, store, notify],
  );

  const commitDelete = useCallback(
    async (ids: string[], recordUndo = true) => {
      if (!activeBoardId || !canEdit || ids.length === 0) return;

      if (recordUndo) {
        const before = ids.map((id) => ({
          id,
          obj: objectMapRef.current.get(id) ?? null,
        }));
        const after = ids.map((id) => ({ id, obj: null }));
        setHistory((h) => pushHistory(h, { before, after }));
      }

      setObjectMap((prev) => {
        const next = new Map(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });

      try {
        await store.deleteObjects(activeBoardId, ids);
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), 'error');
      }
    },
    [activeBoardId, canEdit, store, notify],
  );

  const handleUndo = useCallback(async () => {
    if (!activeBoardId || !canEdit) return;
    const { nextState, entry } = popUndo(history);
    if (!entry) return;
    setHistory(nextState);
    const { upserts, deletes } = resolveHistoryAction(entry, 'undo', uid);
    if (upserts.length > 0) await commitUpsert(upserts, false);
    if (deletes.length > 0) await commitDelete(deletes, false);
  }, [activeBoardId, canEdit, history, uid, commitUpsert, commitDelete]);

  const handleRedo = useCallback(async () => {
    if (!activeBoardId || !canEdit) return;
    const { nextState, entry } = popRedo(history);
    if (!entry) return;
    setHistory(nextState);
    const { upserts, deletes } = resolveHistoryAction(entry, 'redo', uid);
    if (upserts.length > 0) await commitUpsert(upserts, false);
    if (deletes.length > 0) await commitDelete(deletes, false);
  }, [activeBoardId, canEdit, history, uid, commitUpsert, commitDelete]);

  /* ---------------- selection & object operations ---------------- */

  const selectedObjects = useMemo(
    () => objects.filter((o) => selectedIds.has(o.id)),
    [objects, selectedIds],
  );

  const expandSelectionWithGroups = useCallback((ids: Set<string>): Set<string> => {
    const groupIds = new Set<string>();
    for (const id of ids) {
      const obj = objectMapRef.current.get(id);
      if (obj?.groupId) groupIds.add(obj.groupId);
    }
    if (groupIds.size === 0) return ids;
    const expanded = new Set(ids);
    for (const obj of objectsRef.current) {
      if (obj.groupId && groupIds.has(obj.groupId)) expanded.add(obj.id);
    }
    return expanded;
  }, []);

  const duplicateSelection = useCallback(() => {
    if (!canEdit || selectedObjects.length === 0) return;
    const now = Date.now();
    let z = nextZIndex();
    const idMap = new Map<string, string>();
    const clones = selectedObjects.map((o) => {
      const newId = makeId(o.type.slice(0, 3));
      idMap.set(o.id, newId);
      return translateObject(
        {
          ...o,
          id: newId,
          zIndex: z++,
          rev: 1,
          updatedAt: now,
          updatedBy: uid,
          updatedByName: displayName,
        },
        24,
        24,
      );
    });
    // Rebind connectors if both endpoints were duplicated together
    for (const c of clones) {
      if (c.startBinding && idMap.has(c.startBinding.objectId)) {
        c.startBinding = { ...c.startBinding, objectId: idMap.get(c.startBinding.objectId)! };
      }
      if (c.endBinding && idMap.has(c.endBinding.objectId)) {
        c.endBinding = { ...c.endBinding, objectId: idMap.get(c.endBinding.objectId)! };
      }
    }
    void commitUpsert(clones);
    setSelectedIds(new Set(clones.map((c) => c.id)));
  }, [canEdit, selectedObjects, nextZIndex, uid, displayName, commitUpsert]);

  const copySelection = useCallback(() => {
    if (selectedObjects.length === 0) return;
    clipboardRef.current = selectedObjects.map((o) => ({ ...o }));
    notify(`Copied ${selectedObjects.length} item${selectedObjects.length === 1 ? '' : 's'}`);
  }, [selectedObjects, notify]);

  const pasteClipboard = useCallback(() => {
    if (!canEdit || clipboardRef.current.length === 0) return;
    const now = Date.now();
    let z = nextZIndex();
    const pasted = clipboardRef.current.map((o) =>
      translateObject(
        {
          ...o,
          id: makeId(o.type.slice(0, 3)),
          zIndex: z++,
          rev: 1,
          updatedAt: now,
          updatedBy: uid,
          updatedByName: displayName,
        },
        28,
        28,
      ),
    );
    clipboardRef.current = pasted;
    void commitUpsert(pasted);
    setSelectedIds(new Set(pasted.map((p) => p.id)));
  }, [canEdit, nextZIndex, uid, displayName, commitUpsert]);

  const arrangeSelection = useCallback(
    (dir: 'front' | 'back') => {
      if (!canEdit || selectedObjects.length === 0) return;
      const now = Date.now();
      let z = dir === 'front' ? nextZIndex() : Math.min(0, ...objectsRef.current.map((o) => o.zIndex)) - selectedObjects.length;
      const updated = selectedObjects.map((o) => ({
        ...o,
        zIndex: z++,
        rev: (o.rev ?? 0) + 1,
        updatedAt: now,
        updatedBy: uid,
      }));
      void commitUpsert(updated);
    },
    [canEdit, selectedObjects, nextZIndex, uid, commitUpsert],
  );

  const toggleGroupSelection = useCallback(() => {
    if (!canEdit || selectedObjects.length < 2) return;
    const now = Date.now();
    const allSameGroup =
      selectedObjects[0].groupId &&
      selectedObjects.every((o) => o.groupId === selectedObjects[0].groupId);
    const groupId = allSameGroup ? null : makeId('grp');
    const updated = selectedObjects.map((o) => ({
      ...o,
      groupId,
      rev: (o.rev ?? 0) + 1,
      updatedAt: now,
      updatedBy: uid,
    }));
    void commitUpsert(updated);
    notify(groupId ? 'Grouped selection' : 'Ungrouped selection');
  }, [canEdit, selectedObjects, uid, commitUpsert, notify]);

  const applyColorToSelection = useCallback(
    (hex: string) => {
      if (!canEdit) return;
      const isStickyTool = tool === 'sticky';
      if (isStickyTool) setStickyFill(hex);
      else setStrokeColor(hex);

      if (selectedObjects.length === 0) return;
      const now = Date.now();
      const updated = selectedObjects.map((o) => ({
        ...o,
        ...(o.type === 'sticky' ? { fill: hex } : { color: hex }),
        rev: (o.rev ?? 0) + 1,
        updatedAt: now,
        updatedBy: uid,
      }));
      void commitUpsert(updated);
    },
    [canEdit, tool, selectedObjects, uid, commitUpsert],
  );

  const applyStrokeWidthToSelection = useCallback(
    (width: number) => {
      setStrokeWidth(width);
      if (!canEdit || selectedObjects.length === 0) return;
      const now = Date.now();
      const updated = selectedObjects.map((o) => ({
        ...o,
        strokeWidth: width,
        rev: (o.rev ?? 0) + 1,
        updatedAt: now,
        updatedBy: uid,
      }));
      void commitUpsert(updated);
    },
    [canEdit, selectedObjects, uid, commitUpsert],
  );

  /* ---------------- canvas resize & render loop ---------------- */

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setCanvasSize({ width: Math.max(1, rect.width), height: Math.max(1, rect.height) });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isDark =
    typeof document !== 'undefined'
      ? document.documentElement.getAttribute('data-theme') !== 'light'
      : true;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(canvasSize.width * dpr);
    canvas.height = Math.round(canvasSize.height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const raf = window.requestAnimationFrame(() => {
      ctx.save();
      ctx.scale(dpr, dpr);
      renderWhiteboard({
        ctx,
        width: canvasSize.width,
        height: canvasSize.height,
        viewport,
        objects,
        objectMap,
        selectedIds,
        editingId,
        draftObject,
        marquee,
        remotePresence,
        showGrid,
        isDark,
        imageCache: imageCacheRef.current,
      });
      ctx.restore();
    });

    return () => window.cancelAnimationFrame(raf);
  }, [
    canvasSize,
    viewport,
    objects,
    objectMap,
    selectedIds,
    editingId,
    draftObject,
    marquee,
    remotePresence,
    showGrid,
    isDark,
    imageTick,
  ]);

  /* ---------------- pointer interaction state machine ---------------- */

  const interactionRef = useRef<
    | { kind: 'idle' }
    | { kind: 'pan'; startX: number; startY: number; origVp: Viewport }
    | {
        kind: 'drag';
        startWorld: Point;
        originals: Map<string, WhiteboardObject>;
        moved: boolean;
      }
    | {
        kind: 'resize';
        handle: ResizeHandle;
        startWorld: Point;
        origObj: WhiteboardObject;
        origBounds: Rect;
      }
    | { kind: 'marquee'; startWorld: Point }
    | { kind: 'draw'; obj: WhiteboardObject }
    | { kind: 'erase'; erasedIds: Set<string> }
  >({ kind: 'idle' });

  const getLocalPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const commitInlineEdit = useCallback(() => {
    if (!editingId) return;
    const existing = objectMapRef.current.get(editingId);
    setEditingId(null);
    if (!existing || !canEdit) return;
    if (existing.text === editingText) return;
    void commitUpsert([
      {
        ...existing,
        text: editingText,
        rev: (existing.rev ?? 0) + 1,
        updatedAt: Date.now(),
        updatedBy: uid,
      },
    ]);
  }, [editingId, editingText, canEdit, uid, commitUpsert]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (editingId) commitInlineEdit();
    setTemplatesOpen(false);

    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);

    const screenPt = getLocalPoint(e);
    const worldPt = screenToWorld(screenPt.x, screenPt.y, viewportRef.current);

    // Pan via Hand tool, Spacebar, or middle mouse button
    if (tool === 'hand' || spaceHeldRef.current || e.button === 1) {
      interactionRef.current = {
        kind: 'pan',
        startX: screenPt.x,
        startY: screenPt.y,
        origVp: { ...viewportRef.current },
      };
      return;
    }

    if (!canEdit && tool !== 'select') {
      interactionRef.current = {
        kind: 'pan',
        startX: screenPt.x,
        startY: screenPt.y,
        origVp: { ...viewportRef.current },
      };
      return;
    }

    // Eraser tool
    if (tool === 'eraser') {
      const erasedIds = new Set<string>();
      for (let i = objectsRef.current.length - 1; i >= 0; i--) {
        const obj = objectsRef.current[i];
        if (hitTestObject(obj, worldPt, 10 / viewportRef.current.zoom, objectMapRef.current)) {
          erasedIds.add(obj.id);
          break;
        }
      }
      interactionRef.current = { kind: 'erase', erasedIds };
      if (erasedIds.size > 0) void commitDelete(Array.from(erasedIds));
      return;
    }

    // Sticky note or Text placement on single click
    if (tool === 'sticky' || tool === 'text') {
      const x = snapValue(worldPt.x, snapToGrid);
      const y = snapValue(worldPt.y, snapToGrid);
      const id = makeId(tool === 'sticky' ? 'stk' : 'txt');
      const obj: WhiteboardObject =
        tool === 'sticky'
          ? {
              id,
              type: 'sticky',
              x: x - 95,
              y: y - 85,
              w: 190,
              h: 170,
              zIndex: nextZIndex(),
              color: '#18181b',
              fill: stickyFill,
              text: '',
              fontSize,
              rev: 1,
              updatedAt: Date.now(),
              updatedBy: uid,
              updatedByName: displayName,
            }
          : {
              id,
              type: 'text',
              x,
              y,
              w: 220,
              h: 44,
              zIndex: nextZIndex(),
              color: strokeColor,
              text: '',
              fontSize: Math.max(16, fontSize + 2),
              rev: 1,
              updatedAt: Date.now(),
              updatedBy: uid,
              updatedByName: displayName,
            };
      void commitUpsert([obj]);
      setSelectedIds(new Set([id]));
      setEditingId(id);
      setEditingText('');
      setTool('select');
      return;
    }

    // Freehand Pen / Marker / Shapes / Line / Arrow
    if (
      tool === 'pen' ||
      tool === 'marker' ||
      tool === 'rect' ||
      tool === 'ellipse' ||
      tool === 'line' ||
      tool === 'arrow'
    ) {
      const x = snapValue(worldPt.x, snapToGrid);
      const y = snapValue(worldPt.y, snapToGrid);
      const now = Date.now();
      let obj: WhiteboardObject;

      if (tool === 'pen' || tool === 'marker') {
        obj = {
          id: makeId('str'),
          type: 'stroke',
          strokeKind: tool,
          x,
          y,
          w: 1,
          h: 1,
          zIndex: nextZIndex(),
          color: strokeColor,
          strokeWidth: tool === 'marker' ? Math.max(12, strokeWidth * 4) : strokeWidth,
          opacity: tool === 'marker' ? 0.42 : 1,
          points: [{ x, y }],
          rev: 1,
          updatedAt: now,
          updatedBy: uid,
          updatedByName: displayName,
        };
      } else if (tool === 'line' || tool === 'arrow') {
        const snapStart = findNearestAnchor(objectsRef.current, worldPt, 24 / viewportRef.current.zoom);
        const startPt = snapStart ? snapStart.point : { x, y };
        obj = {
          id: makeId(tool === 'arrow' ? 'arr' : 'lin'),
          type: tool,
          x: startPt.x,
          y: startPt.y,
          w: 1,
          h: 1,
          zIndex: nextZIndex(),
          color: strokeColor,
          strokeWidth,
          points: [startPt, startPt],
          startBinding: snapStart?.binding ?? null,
          endBinding: null,
          rev: 1,
          updatedAt: now,
          updatedBy: uid,
          updatedByName: displayName,
        };
      } else {
        obj = {
          id: makeId(tool === 'rect' ? 'rct' : 'ell'),
          type: tool,
          x,
          y,
          w: 1,
          h: 1,
          zIndex: nextZIndex(),
          color: strokeColor,
          fill: 'rgba(255,255,255,0.03)',
          strokeWidth,
          text: '',
          fontSize,
          rev: 1,
          updatedAt: now,
          updatedBy: uid,
          updatedByName: displayName,
        };
      }

      interactionRef.current = { kind: 'draw', obj };
      setDraftObject(obj);
      return;
    }

    // Select tool
    if (canEdit && selectedIds.size === 1) {
      const onlyId = Array.from(selectedIds)[0];
      const onlyObj = objectMapRef.current.get(onlyId);
      if (onlyObj && onlyObj.type !== 'line' && onlyObj.type !== 'arrow') {
        const b = getObjectBounds(onlyObj);
        const handle = hitTestResizeHandle(b, worldPt, viewportRef.current.zoom);
        if (handle) {
          activelyMutatingIdsRef.current.add(onlyObj.id);
          interactionRef.current = {
            kind: 'resize',
            handle,
            startWorld: worldPt,
            origObj: onlyObj,
            origBounds: b,
          };
          return;
        }
      }
    }

    // Hit-test topmost object
    let hit: WhiteboardObject | null = null;
    for (let i = objectsRef.current.length - 1; i >= 0; i--) {
      const obj = objectsRef.current[i];
      if (hitTestObject(obj, worldPt, 8 / viewportRef.current.zoom, objectMapRef.current)) {
        hit = obj;
        break;
      }
    }

    if (hit) {
      let nextSel: Set<string>;
      if (e.shiftKey) {
        nextSel = new Set(selectedIds);
        if (nextSel.has(hit.id)) nextSel.delete(hit.id);
        else nextSel.add(hit.id);
      } else if (selectedIds.has(hit.id)) {
        nextSel = new Set(selectedIds);
      } else {
        nextSel = new Set([hit.id]);
      }
      nextSel = expandSelectionWithGroups(nextSel);
      setSelectedIds(nextSel);

      if (canEdit) {
        const originals = new Map<string, WhiteboardObject>();
        for (const id of nextSel) {
          const o = objectMapRef.current.get(id);
          if (o) {
            originals.set(id, o);
            activelyMutatingIdsRef.current.add(id);
          }
        }
        interactionRef.current = {
          kind: 'drag',
          startWorld: worldPt,
          originals,
          moved: false,
        };
      }
      return;
    }

    // Clicked empty canvas: start marquee selection
    if (!e.shiftKey) setSelectedIds(new Set());
    interactionRef.current = { kind: 'marquee', startWorld: worldPt };
    setMarquee({ x: worldPt.x, y: worldPt.y, w: 0, h: 0 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const screenPt = getLocalPoint(e);
    const worldPt = screenToWorld(screenPt.x, screenPt.y, viewportRef.current);
    publishPresence(worldPt);

    const state = interactionRef.current;
    if (state.kind === 'idle') return;

    if (state.kind === 'pan') {
      setViewport({
        ...state.origVp,
        x: state.origVp.x + (screenPt.x - state.startX),
        y: state.origVp.y + (screenPt.y - state.startY),
      });
      return;
    }

    if (state.kind === 'erase') {
      for (let i = objectsRef.current.length - 1; i >= 0; i--) {
        const obj = objectsRef.current[i];
        if (
          !state.erasedIds.has(obj.id) &&
          hitTestObject(obj, worldPt, 12 / viewportRef.current.zoom, objectMapRef.current)
        ) {
          state.erasedIds.add(obj.id);
          void commitDelete([obj.id]);
        }
      }
      return;
    }

    if (state.kind === 'marquee') {
      const x = Math.min(state.startWorld.x, worldPt.x);
      const y = Math.min(state.startWorld.y, worldPt.y);
      const w = Math.abs(worldPt.x - state.startWorld.x);
      const h = Math.abs(worldPt.y - state.startWorld.y);
      setMarquee({ x, y, w, h });
      return;
    }

    if (state.kind === 'drag') {
      const rawDx = worldPt.x - state.startWorld.x;
      const rawDy = worldPt.y - state.startWorld.y;
      const dx = snapValue(rawDx, snapToGrid);
      const dy = snapValue(rawDy, snapToGrid);
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) state.moved = true;

      setObjectMap((prev) => {
        const next = new Map(prev);
        for (const [id, orig] of state.originals) {
          next.set(id, translateObject(orig, dx, dy));
        }
        return next;
      });
      return;
    }

    if (state.kind === 'resize') {
      const dx = worldPt.x - state.startWorld.x;
      const dy = worldPt.y - state.startWorld.y;
      let { x, y, w, h } = state.origBounds;

      if (state.handle.includes('e')) w = Math.max(24, w + dx);
      if (state.handle.includes('s')) h = Math.max(24, h + dy);
      if (state.handle.includes('w')) {
        const nextW = Math.max(24, w - dx);
        x = x + (w - nextW);
        w = nextW;
      }
      if (state.handle.includes('n')) {
        const nextH = Math.max(24, h - dy);
        y = y + (h - nextH);
        h = nextH;
      }

      const resized = resizeObjectToBounds(state.origObj, {
        x: snapValue(x, snapToGrid),
        y: snapValue(y, snapToGrid),
        w: snapValue(w, snapToGrid),
        h: snapValue(h, snapToGrid),
      });

      setObjectMap((prev) => {
        const next = new Map(prev);
        next.set(resized.id, resized);
        return next;
      });
      return;
    }

    if (state.kind === 'draw') {
      const obj = state.obj;
      if (obj.type === 'stroke') {
        const pts = obj.points ?? [];
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(worldPt.x - last.x, worldPt.y - last.y) >= 2) {
          const nextObj: WhiteboardObject = {
            ...obj,
            points: [...pts, { x: worldPt.x, y: worldPt.y }],
          };
          state.obj = nextObj;
          setDraftObject(nextObj);
        }
      } else if (obj.type === 'line' || obj.type === 'arrow') {
        const snapEnd = findNearestAnchor(
          objectsRef.current,
          worldPt,
          24 / viewportRef.current.zoom,
          obj.startBinding?.objectId,
        );
        const endPt = snapEnd
          ? snapEnd.point
          : { x: snapValue(worldPt.x, snapToGrid), y: snapValue(worldPt.y, snapToGrid) };
        const startPt = obj.points?.[0] ?? { x: obj.x, y: obj.y };
        const nextObj: WhiteboardObject = {
          ...obj,
          points: [startPt, endPt],
          endBinding: snapEnd?.binding ?? null,
          w: endPt.x - startPt.x,
          h: endPt.y - startPt.y,
        };
        state.obj = nextObj;
        setDraftObject(nextObj);
      } else {
        const nx = snapValue(worldPt.x, snapToGrid);
        const ny = snapValue(worldPt.y, snapToGrid);
        const nextObj: WhiteboardObject = {
          ...obj,
          w: nx - obj.x,
          h: ny - obj.y,
        };
        state.obj = nextObj;
        setDraftObject(nextObj);
      }
    }
  };

  const handlePointerUp = () => {
    const state = interactionRef.current;
    interactionRef.current = { kind: 'idle' };

    if (state.kind === 'marquee') {
      if (marquee && (marquee.w > 4 || marquee.h > 4)) {
        const matched = new Set<string>();
        for (const obj of objectsRef.current) {
          if (rectsIntersect(getObjectBounds(obj), marquee)) matched.add(obj.id);
        }
        setSelectedIds(expandSelectionWithGroups(matched));
      }
      setMarquee(null);
      return;
    }

    if (state.kind === 'drag') {
      const updated: WhiteboardObject[] = [];
      const before: Array<{ id: string; obj: WhiteboardObject | null }> = [];
      const after: Array<{ id: string; obj: WhiteboardObject | null }> = [];
      const now = Date.now();

      for (const [id, orig] of state.originals) {
        activelyMutatingIdsRef.current.delete(id);
        if (!state.moved) continue;
        const curr = objectMapRef.current.get(id);
        if (curr) {
          const finalObj: WhiteboardObject = {
            ...curr,
            rev: (orig.rev ?? 0) + 1,
            updatedAt: now,
            updatedBy: uid,
          };
          updated.push(finalObj);
          before.push({ id, obj: orig });
          after.push({ id, obj: finalObj });
        }
      }

      if (updated.length > 0) {
        setHistory((h) => pushHistory(h, { before, after }));
        void commitUpsert(updated, false);
      }
      return;
    }

    if (state.kind === 'resize') {
      const id = state.origObj.id;
      activelyMutatingIdsRef.current.delete(id);
      const curr = objectMapRef.current.get(id);
      if (curr) {
        const finalObj: WhiteboardObject = {
          ...curr,
          rev: (state.origObj.rev ?? 0) + 1,
          updatedAt: Date.now(),
          updatedBy: uid,
        };
        setHistory((h) =>
          pushHistory(h, {
            before: [{ id, obj: state.origObj }],
            after: [{ id, obj: finalObj }],
          }),
        );
        void commitUpsert([finalObj], false);
      }
      return;
    }

    if (state.kind === 'draw') {
      const obj = state.obj;
      setDraftObject(null);

      if (obj.type === 'stroke') {
        const pts = simplifyPoints(obj.points ?? [], 1.6);
        const b = getObjectBounds({ ...obj, points: pts });
        const finalStroke: WhiteboardObject = {
          ...obj,
          points: pts,
          x: b.x,
          y: b.y,
          w: b.w,
          h: b.h,
        };
        void commitUpsert([finalStroke]);
      } else if (obj.type === 'line' || obj.type === 'arrow') {
        const [p0, p1] = obj.points ?? [{ x: obj.x, y: obj.y }, { x: obj.x, y: obj.y }];
        if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 4) return;
        void commitUpsert([obj]);
        setSelectedIds(new Set([obj.id]));
        setTool('select');
      } else {
        const b = getObjectBounds(obj);
        if (b.w < 8 && b.h < 8) {
          // Single click creates a default-sized shape
          const defaultShape: WhiteboardObject = { ...obj, w: 160, h: 100 };
          void commitUpsert([defaultShape]);
          setSelectedIds(new Set([defaultShape.id]));
        } else {
          const normalized: WhiteboardObject = { ...obj, x: b.x, y: b.y, w: b.w, h: b.h };
          void commitUpsert([normalized]);
          setSelectedIds(new Set([normalized.id]));
        }
        setTool('select');
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canEdit) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const worldPt = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, viewportRef.current);
    for (let i = objectsRef.current.length - 1; i >= 0; i--) {
      const obj = objectsRef.current[i];
      if (
        (obj.type === 'sticky' || obj.type === 'text' || obj.type === 'rect' || obj.type === 'ellipse') &&
        hitTestObject(obj, worldPt, 8 / viewportRef.current.zoom, objectMapRef.current)
      ) {
        setSelectedIds(new Set([obj.id]));
        setEditingId(obj.id);
        setEditingText(obj.text ?? '');
        return;
      }
    }
  };

  /* ---------------- wheel zoom & pan ---------------- */

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.0025);
        setViewport((vp) => {
          const nextZoom = clampZoom(vp.zoom * factor);
          const wx = (sx - vp.x) / vp.zoom;
          const wy = (sy - vp.y) / vp.zoom;
          return {
            zoom: nextZoom,
            x: sx - wx * nextZoom,
            y: sy - wy * nextZoom,
          };
        });
      } else {
        setViewport((vp) => ({
          ...vp,
          x: vp.x - e.deltaX,
          y: vp.y - e.deltaY,
        }));
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  /* ---------------- keyboard shortcuts (scoped to whiteboard) ---------------- */

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if (e.code === 'Space' && !inInput) {
        spaceHeldRef.current = true;
        return;
      }

      if (inInput) {
        if (e.key === 'Escape' && editingId) commitInlineEdit();
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) void handleRedo();
        else void handleUndo();
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        void handleRedo();
        return;
      }
      if (mod && key === 'c') {
        e.preventDefault();
        copySelection();
        return;
      }
      if (mod && key === 'v') {
        e.preventDefault();
        pasteClipboard();
        return;
      }
      if (mod && key === 'd') {
        e.preventDefault();
        duplicateSelection();
        return;
      }
      if (mod && key === 'a') {
        e.preventDefault();
        setSelectedIds(new Set(objectsRef.current.map((o) => o.id)));
        return;
      }
      if (mod && key === 'g') {
        e.preventDefault();
        toggleGroupSelection();
        return;
      }

      if (mod || e.altKey) return;

      if (key === 'backspace' || key === 'delete') {
        if (selectedIds.size > 0 && canEdit) {
          e.preventDefault();
          void commitDelete(Array.from(selectedIds));
        }
        return;
      }
      if (key === 'escape') {
        setSelectedIds(new Set());
        setTool('select');
        setTemplatesOpen(false);
        return;
      }

      const toolMap: Record<string, WhiteboardTool> = {
        v: 'select',
        h: 'hand',
        p: 'pen',
        m: 'marker',
        e: 'eraser',
        s: 'sticky',
        r: 'rect',
        o: 'ellipse',
        l: 'line',
        a: 'arrow',
        t: 'text',
      };
      if (toolMap[key]) {
        e.preventDefault();
        setTool(toolMap[key]);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceHeldRef.current = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    editingId,
    commitInlineEdit,
    handleUndo,
    handleRedo,
    copySelection,
    pasteClipboard,
    duplicateSelection,
    toggleGroupSelection,
    selectedIds,
    canEdit,
    commitDelete,
  ]);

  /* ---------------- zoom helpers, templates, image upload, export ---------------- */

  const zoomAtCenter = (factor: number) => {
    const sx = canvasSize.width / 2;
    const sy = canvasSize.height / 2;
    setViewport((vp) => {
      const nextZoom = clampZoom(vp.zoom * factor);
      const wx = (sx - vp.x) / vp.zoom;
      const wy = (sy - vp.y) / vp.zoom;
      return { zoom: nextZoom, x: sx - wx * nextZoom, y: sy - wy * nextZoom };
    });
  };

  const fitToContent = () => {
    const b = getSelectionBounds(objectsRef.current);
    if (!b) {
      setViewport({ x: 0, y: 0, zoom: 1 });
      return;
    }
    const pad = 80;
    const scaleX = (canvasSize.width - pad * 2) / Math.max(1, b.w);
    const scaleY = (canvasSize.height - pad * 2) / Math.max(1, b.h);
    const zoom = clampZoom(Math.min(scaleX, scaleY, 1.5));
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    setViewport({
      zoom,
      x: canvasSize.width / 2 - cx * zoom,
      y: canvasSize.height / 2 - cy * zoom,
    });
  };

  const insertTemplate = (templateId: TemplateId) => {
    if (!canEdit) return;
    const center = screenToWorld(canvasSize.width / 2, canvasSize.height / 2, viewportRef.current);
    const items = buildTemplateObjects(
      templateId,
      center.x,
      center.y,
      nextZIndex(),
      uid,
      displayName,
    );
    void commitUpsert(items);
    setSelectedIds(new Set(items.map((i) => i.id)));
    setTemplatesOpen(false);
    notify('Template added to whiteboard');
  };

  const handleImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !source || !canEdit) return;
    if (!file.type.startsWith('image/')) {
      notify('Please choose an image file (PNG, JPG, WebP, SVG).', 'error');
      return;
    }
    try {
      const att = await source.uploadAttachment(file);
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        imageCacheRef.current.set(att.id, img);
        const maxSide = 360;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 300, img.naturalHeight || 200));
        const w = Math.max(80, Math.round((img.naturalWidth || 300) * scale));
        const h = Math.max(60, Math.round((img.naturalHeight || 200) * scale));
        const center = screenToWorld(
          canvasSize.width / 2,
          canvasSize.height / 2,
          viewportRef.current,
        );
        const obj: WhiteboardObject = {
          id: makeId('img'),
          type: 'image',
          x: center.x - w / 2,
          y: center.y - h / 2,
          w,
          h,
          zIndex: nextZIndex(),
          color: '#ffffff',
          attachmentId: att.id,
          attachmentName: att.name,
          attachmentMimeType: att.mimeType,
          rev: 1,
          updatedAt: Date.now(),
          updatedBy: uid,
          updatedByName: displayName,
        };
        void commitUpsert([obj]);
        setSelectedIds(new Set([obj.id]));
        setImageTick((t) => t + 1);
      };
      img.src = url;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleExportPng = () => {
    const dataUrl = exportWhiteboardToPng(objects, objectMap, imageCacheRef.current, isDark);
    if (!dataUrl) return;
    const activeBoard = boards.find((b) => b.id === activeBoardId);
    const slug = (activeBoard?.name || 'whiteboard').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${slug}.png`;
    a.click();
    notify('Exported whiteboard as PNG');
  };

  const handleCreateBoard = async () => {
    if (!canEdit) return;
    const name = `Whiteboard ${boards.length + 1}`;
    try {
      const id = await store.createBoard(name);
      setActiveBoardId(id);
      notify(`Created “${name}”`);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteBoard = async () => {
    if (!canEdit || !activeBoardId || boards.length <= 1) return;
    const activeBoard = boards.find((b) => b.id === activeBoardId);
    const ok = await confirm({
      title: `Delete “${activeBoard?.name ?? 'whiteboard'}”?`,
      message: 'All drawings, sticky notes, and shapes on this whiteboard will be permanently removed.',
      confirmLabel: 'Delete whiteboard',
      danger: true,
    });
    if (!ok) return;
    try {
      const fallback = boards.find((b) => b.id !== activeBoardId)?.id ?? null;
      await store.deleteBoard(activeBoardId);
      setActiveBoardId(fallback);
      notify('Whiteboard deleted');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  /* ---------------- inline editor positioning ---------------- */

  const editingObj = editingId ? objectMap.get(editingId) ?? null : null;
  const editingStyle = useMemo(() => {
    if (!editingObj) return undefined;
    const b = getObjectBounds(editingObj);
    const tl = worldToScreen(b.x, b.y, viewport);
    return {
      left: `${tl.x}px`,
      top: `${tl.y}px`,
      width: `${Math.max(120, b.w * viewport.zoom)}px`,
      height: `${Math.max(48, b.h * viewport.zoom)}px`,
      fontSize: `${Math.max(11, (editingObj.fontSize ?? 14) * viewport.zoom)}px`,
      background:
        editingObj.type === 'sticky'
          ? editingObj.fill || '#fef08a'
          : isDark
            ? '#161822'
            : '#ffffff',
      color:
        editingObj.type === 'sticky'
          ? '#18181b'
          : editingObj.type === 'text'
            ? editingObj.color
            : isDark
              ? '#e9e9ec'
              : '#17171a',
    };
  }, [editingObj, viewport, isDark]);

  const showInspector =
    canEdit &&
    (selectedObjects.length > 0 ||
      tool === 'pen' ||
      tool === 'marker' ||
      tool === 'sticky' ||
      tool === 'rect' ||
      tool === 'ellipse' ||
      tool === 'line' ||
      tool === 'arrow' ||
      tool === 'text');

  const activeSwatches =
    tool === 'sticky' || (selectedObjects.length > 0 && selectedObjects.every((o) => o.type === 'sticky'))
      ? STICKY_COLORS
      : STROKE_COLORS;

  const cursorStyle =
    tool === 'hand' || spaceHeldRef.current
      ? 'grab'
      : tool === 'select'
        ? 'default'
        : tool === 'text'
          ? 'text'
          : 'crosshair';

  return (
    <div className="wb-root">
      {/* Top Floating HUD */}
      <div className="wb-hud-top">
        <div className="wb-pill">
          {renaming && activeBoardId ? (
            <input
              className="wb-rename-input"
              type="text"
              autoFocus
              value={renameText}
              onChange={(e) => setRenameText(e.target.value)}
              onBlur={() => {
                setRenaming(false);
                if (renameText.trim()) void store.renameBoard(activeBoardId, renameText.trim());
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setRenaming(false);
                  if (renameText.trim()) void store.renameBoard(activeBoardId, renameText.trim());
                }
                if (e.key === 'Escape') setRenaming(false);
              }}
            />
          ) : (
            <select
              className="wb-board-select"
              aria-label="Select whiteboard"
              value={activeBoardId ?? ''}
              onChange={(e) => setActiveBoardId(e.target.value)}
              onDoubleClick={() => {
                if (!canEdit || !activeBoardId) return;
                const curr = boards.find((b) => b.id === activeBoardId);
                setRenameText(curr?.name ?? '');
                setRenaming(true);
              }}
            >
              {boards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}

          {canEdit ? (
            <>
              <button
                className="wb-btn"
                title="New whiteboard"
                onClick={() => void handleCreateBoard()}
              >
                <IconPlus size={14} />
              </button>
              <button
                className="wb-btn"
                title="Rename whiteboard"
                onClick={() => {
                  const curr = boards.find((b) => b.id === activeBoardId);
                  setRenameText(curr?.name ?? '');
                  setRenaming(true);
                }}
              >
                Rename
              </button>
              {boards.length > 1 ? (
                <button
                  className="wb-btn"
                  title="Delete whiteboard"
                  onClick={() => void handleDeleteBoard()}
                >
                  <IconTrash size={14} />
                </button>
              ) : null}

              <div className="wb-divider" />

              <div className="wb-dropdown-wrap">
                <button
                  className={`wb-btn${templatesOpen ? ' active' : ''}`}
                  onClick={() => setTemplatesOpen((v) => !v)}
                >
                  <IconTemplate size={14} />
                  <span>Templates</span>
                </button>
                {templatesOpen ? (
                  <div className="wb-dropdown">
                    {WHITEBOARD_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        className="wb-dropdown-item"
                        onClick={() => insertTemplate(tpl.id)}
                      >
                        <span className="wb-dropdown-item-title">{tpl.name}</span>
                        <span className="wb-dropdown-item-desc">{tpl.description}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="wb-divider" />

              <button
                className="wb-btn"
                title="Undo (Ctrl/Cmd+Z)"
                disabled={history.past.length === 0}
                onClick={() => void handleUndo()}
              >
                <IconUndo size={14} />
              </button>
              <button
                className="wb-btn"
                title="Redo (Ctrl/Cmd+Shift+Z)"
                disabled={history.future.length === 0}
                onClick={() => void handleRedo()}
              >
                <IconRedo size={14} />
              </button>
            </>
          ) : null}
        </div>

        {/* Right HUD: Live Presence, Sync Status, Export */}
        <div className="wb-pill">
          <div className="wb-presence-stack" title={`${remotePresence.length + 1} active on this board`}>
            <span
              className="wb-peer-avatar"
              style={{ background: myColor }}
              title={`${displayName} (you)`}
            >
              {initialsOf(displayName)}
            </span>
            {remotePresence.slice(0, 5).map((peer) => (
              <span
                key={peer.sessionId}
                className="wb-peer-avatar"
                style={{ background: peer.color }}
                title={`${peer.displayName} · ${peer.tool}`}
              >
                {initialsOf(peer.displayName)}
              </span>
            ))}
          </div>

          <div className="wb-divider" />

          <span className="wb-sync-pill" title={`Sync state: ${syncStatus}`}>
            <span className={`wb-sync-dot ${syncStatus}`} />
            <span>
              {syncStatus === 'synced'
                ? 'Live'
                : syncStatus === 'syncing'
                  ? 'Syncing…'
                  : syncStatus === 'offline'
                    ? 'Offline'
                    : syncStatus === 'error'
                      ? 'Sync error'
                      : 'Connecting…'}
            </span>
          </span>

          <div className="wb-divider" />

          <button className="wb-btn" title="Export as PNG" onClick={handleExportPng}>
            <IconDownload size={14} />
            <span>Export</span>
          </button>
        </div>
      </div>

      {/* Contextual Style & Object Action Inspector */}
      {showInspector ? (
        <div className="wb-pill wb-inspector">
          <div className="wb-swatches" aria-label="Color palette">
            {activeSwatches.map((hex) => {
              const isSelected =
                (tool === 'sticky' ? stickyFill : strokeColor) === hex ||
                (selectedObjects.length === 1 &&
                  (selectedObjects[0].type === 'sticky'
                    ? selectedObjects[0].fill === hex
                    : selectedObjects[0].color === hex));
              return (
                <button
                  key={hex}
                  className={`wb-swatch${isSelected ? ' on' : ''}`}
                  style={{ background: hex }}
                  title={hex}
                  onClick={() => applyColorToSelection(hex)}
                />
              );
            })}
          </div>

          {tool === 'pen' ||
          tool === 'marker' ||
          tool === 'rect' ||
          tool === 'ellipse' ||
          tool === 'line' ||
          tool === 'arrow' ||
          selectedObjects.some((o) => o.type !== 'sticky' && o.type !== 'text' && o.type !== 'image') ? (
            <>
              <div className="wb-divider" />
              {[2, 4, 7].map((w) => (
                <button
                  key={w}
                  className={`wb-btn${strokeWidth === w ? ' active' : ''}`}
                  title={`Stroke width ${w}px`}
                  onClick={() => applyStrokeWidthToSelection(w)}
                >
                  {w === 2 ? 'S' : w === 4 ? 'M' : 'L'}
                </button>
              ))}
            </>
          ) : null}

          {tool === 'text' ||
          tool === 'sticky' ||
          selectedObjects.some((o) => o.type === 'text' || o.type === 'sticky') ? (
            <>
              <div className="wb-divider" />
              {[13, 16, 22].map((fs) => (
                <button
                  key={fs}
                  className={`wb-btn${fontSize === fs ? ' active' : ''}`}
                  title={`Font size ${fs}px`}
                  onClick={() => {
                    setFontSize(fs);
                    if (selectedObjects.length > 0) {
                      const now = Date.now();
                      void commitUpsert(
                        selectedObjects.map((o) => ({
                          ...o,
                          fontSize: fs,
                          rev: (o.rev ?? 0) + 1,
                          updatedAt: now,
                          updatedBy: uid,
                        })),
                      );
                    }
                  }}
                >
                  {fs === 13 ? 'A-' : fs === 16 ? 'A' : 'A+'}
                </button>
              ))}
            </>
          ) : null}

          {selectedObjects.length > 0 ? (
            <>
              <div className="wb-divider" />
              <button
                className="wb-btn"
                title="Bring to front"
                onClick={() => arrangeSelection('front')}
              >
                <IconLayers size={14} />
                <span>Front</span>
              </button>
              <button
                className="wb-btn"
                title="Send to back"
                onClick={() => arrangeSelection('back')}
              >
                <span>Back</span>
              </button>
              {selectedObjects.length >= 2 ? (
                <button
                  className="wb-btn"
                  title="Group / Ungroup (Ctrl/Cmd+G)"
                  onClick={toggleGroupSelection}
                >
                  <IconGroup size={14} />
                  <span>Group</span>
                </button>
              ) : null}
              <button
                className="wb-btn"
                title="Duplicate (Ctrl/Cmd+D)"
                onClick={duplicateSelection}
              >
                <IconDuplicate size={14} />
              </button>
              <button
                className="wb-btn"
                title="Delete (Backspace)"
                onClick={() => void commitDelete(Array.from(selectedIds))}
              >
                <IconTrash size={14} />
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {/* Main Interactive Canvas */}
      <div className="wb-canvas-wrap" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className="wb-canvas"
          style={{ cursor: cursorStyle }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDoubleClick={handleDoubleClick}
        />

        {objects.length === 0 && !draftObject ? (
          <div className="wb-empty-hint">
            <h3>Shared Workspace Canvas</h3>
            <p>
              Pick a tool below to draw, drop sticky notes, connect shapes, or load a starter
              template. Changes sync live across workspace members.
            </p>
          </div>
        ) : null}

        {/* Inline Text / Sticky Note Editor */}
        {editingId && editingStyle ? (
          <textarea
            className="wb-inline-editor"
            style={editingStyle}
            autoFocus
            value={editingText}
            placeholder="Type here…"
            onChange={(e) => setEditingText(e.target.value)}
            onBlur={commitInlineEdit}
          />
        ) : null}

        {/* Collaborator Cursors Layer */}
        <div className="wb-cursors-layer">
          {remotePresence.map((peer) => {
            const pos = worldToScreen(peer.cursorX, peer.cursorY, viewport);
            return (
              <div
                key={peer.sessionId}
                className="wb-remote-cursor"
                style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill={peer.color}>
                  <path d="M4 2l16 8.5-7 2.2-2.5 7.3L4 2z" stroke="#0c0d12" strokeWidth="1.5" />
                </svg>
                <span className="wb-cursor-label" style={{ background: peer.color }}>
                  {peer.displayName}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Floating Bottom FigJam-Style Toolbar */}
      <div className="wb-pill wb-toolbar" role="toolbar" aria-label="Whiteboard tools">
        {(
          [
            { id: 'select', label: 'Select', kbd: 'V', icon: <IconCursor size={16} />, editOnly: false },
            { id: 'hand', label: 'Pan (Space)', kbd: 'H', icon: <IconHand size={16} />, editOnly: false },
            { id: 'pen', label: 'Pen', kbd: 'P', icon: <IconPen size={16} />, editOnly: true },
            { id: 'marker', label: 'Marker', kbd: 'M', icon: <IconMarker size={16} />, editOnly: true },
            { id: 'eraser', label: 'Eraser', kbd: 'E', icon: <IconEraser size={16} />, editOnly: true },
            { id: 'sticky', label: 'Sticky Note', kbd: 'S', icon: <IconSticky size={16} />, editOnly: true },
            { id: 'rect', label: 'Rectangle', kbd: 'R', icon: <IconRect size={16} />, editOnly: true },
            { id: 'ellipse', label: 'Ellipse', kbd: 'O', icon: <IconEllipse size={16} />, editOnly: true },
            { id: 'line', label: 'Line', kbd: 'L', icon: <IconLine size={16} />, editOnly: true },
            { id: 'arrow', label: 'Arrow / Connector', kbd: 'A', icon: <IconArrow size={16} />, editOnly: true },
            { id: 'text', label: 'Text', kbd: 'T', icon: <IconText size={16} />, editOnly: true },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            className={`wb-tool-btn${tool === item.id ? ' active' : ''}`}
            title={`${item.label} (${item.kbd})`}
            disabled={item.editOnly && !canEdit}
            onClick={() => setTool(item.id)}
          >
            {item.icon}
            <span className="wb-tool-kbd">{item.kbd}</span>
          </button>
        ))}

        {canEdit && source?.capabilities.attachments ? (
          <>
            <div className="wb-divider" />
            <button
              className="wb-tool-btn"
              title="Upload image"
              onClick={() => fileInputRef.current?.click()}
            >
              <IconImage size={16} />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => void handleImageFile(e)}
            />
          </>
        ) : null}
      </div>

      {/* Bottom-Right Zoom & Grid Controls */}
      <div className="wb-pill wb-zoom-bar">
        <button
          className={`wb-btn${showGrid ? ' active' : ''}`}
          title="Toggle dot grid"
          onClick={() => setShowGrid((g) => !g)}
        >
          <IconGrid size={14} />
        </button>
        <button
          className={`wb-btn${snapToGrid ? ' active' : ''}`}
          title="Snap to grid"
          onClick={() => setSnapToGrid((s) => !s)}
        >
          Snap
        </button>
        <div className="wb-divider" />
        <button className="wb-btn" title="Zoom out" onClick={() => zoomAtCenter(0.82)}>
          −
        </button>
        <button
          className="wb-btn wb-zoom-val"
          title="Reset zoom to 100%"
          onClick={() => setViewport((vp) => ({ ...vp, zoom: 1 }))}
        >
          {Math.round(viewport.zoom * 100)}%
        </button>
        <button className="wb-btn" title="Zoom in" onClick={() => zoomAtCenter(1.22)}>
          +
        </button>
        <button className="wb-btn" title="Fit to content" onClick={fitToContent}>
          Fit
        </button>
      </div>
    </div>
  );
}
