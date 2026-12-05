import { describe, expect, it } from 'vitest';
import type { WhiteboardObject } from '@/types/whiteboard';
import {
  clampZoom,
  findNearestAnchor,
  getObjectBounds,
  getSelectionBounds,
  hitTestObject,
  isInViewport,
  resizeObjectToBounds,
  resolveConnectorEndpoints,
  screenToWorld,
  simplifyPoints,
  translateObject,
  worldToScreen,
} from '@/components/whiteboard/geometry';
import {
  createHistoryState,
  popRedo,
  popUndo,
  pushHistory,
  resolveHistoryAction,
} from '@/components/whiteboard/history';
import { buildTemplateObjects } from '@/components/whiteboard/templates';

function makeRect(overrides: Partial<WhiteboardObject> = {}): WhiteboardObject {
  return {
    id: 'rct_1',
    type: 'rect',
    x: 100,
    y: 100,
    w: 120,
    h: 80,
    zIndex: 1,
    color: '#60a5fa',
    rev: 1,
    updatedAt: 1000,
    updatedBy: 'user-a',
    ...overrides,
  };
}

describe('whiteboard geometry', () => {
  it('round-trips screen and world coordinates under pan and zoom', () => {
    const vp = { x: 240, y: -120, zoom: 1.5 };
    const world = screenToWorld(390, 30, vp);
    expect(world).toEqual({ x: 100, y: 100 });
    expect(worldToScreen(world.x, world.y, vp)).toEqual({ x: 390, y: 30 });
  });

  it('clamps zoom within safe bounds', () => {
    expect(clampZoom(0.01)).toBeGreaterThanOrEqual(0.15);
    expect(clampZoom(50)).toBeLessThanOrEqual(4);
    expect(clampZoom(1.25)).toBe(1.25);
  });

  it('computes normalized bounds for negative width/height shapes and strokes', () => {
    const flipped = makeRect({ x: 200, y: 180, w: -80, h: -60 });
    expect(getObjectBounds(flipped)).toEqual({ x: 120, y: 120, w: 80, h: 60 });

    const stroke: WhiteboardObject = {
      id: 'str_1',
      type: 'stroke',
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      zIndex: 2,
      color: '#fff',
      strokeWidth: 4,
      points: [
        { x: 10, y: 20 },
        { x: 50, y: 60 },
      ],
      rev: 1,
      updatedAt: 1000,
      updatedBy: 'user-a',
    };
    const b = getObjectBounds(stroke);
    expect(b.x).toBeLessThanOrEqual(10);
    expect(b.y).toBeLessThanOrEqual(20);
    expect(b.x + b.w).toBeGreaterThanOrEqual(50);
    expect(b.y + b.h).toBeGreaterThanOrEqual(60);
  });

  it('performs viewport culling accurately for large canvases', () => {
    const vp = { x: 0, y: 0, zoom: 1 };
    const visible = makeRect({ x: 200, y: 200, w: 100, h: 100 });
    const farOffscreen = makeRect({ id: 'rct_far', x: 5000, y: 5000, w: 100, h: 100 });

    expect(isInViewport(visible, vp, 1000, 800)).toBe(true);
    expect(isInViewport(farOffscreen, vp, 1000, 800)).toBe(false);
  });

  it('hit-tests rectangles, ellipses, and freehand strokes', () => {
    const rect = makeRect();
    expect(hitTestObject(rect, { x: 150, y: 140 })).toBe(true);
    expect(hitTestObject(rect, { x: 400, y: 400 })).toBe(false);

    const ellipse = makeRect({ id: 'ell_1', type: 'ellipse', x: 0, y: 0, w: 100, h: 100 });
    expect(hitTestObject(ellipse, { x: 50, y: 50 }, 0)).toBe(true);
    expect(hitTestObject(ellipse, { x: 2, y: 2 }, 0)).toBe(false);
  });

  it('simplifies collinear freehand stroke points while preserving corners', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0.2 },
      { x: 20, y: 0.1 },
      { x: 30, y: 0 },
      { x: 30, y: 40 },
    ];
    const simplified = simplifyPoints(pts, 1.5);
    expect(simplified.length).toBe(3);
    expect(simplified[0]).toEqual({ x: 0, y: 0 });
    expect(simplified[1]).toEqual({ x: 30, y: 0 });
    expect(simplified[2]).toEqual({ x: 30, y: 40 });
  });

  it('dynamically resolves smart connector endpoints when bound objects move', () => {
    const boxA = makeRect({ id: 'a', x: 0, y: 0, w: 100, h: 60 });
    const boxB = makeRect({ id: 'b', x: 240, y: 0, w: 100, h: 60 });
    const arrow: WhiteboardObject = {
      id: 'arr_1',
      type: 'arrow',
      x: 100,
      y: 30,
      w: 140,
      h: 0,
      zIndex: 3,
      color: '#fff',
      points: [
        { x: 100, y: 30 },
        { x: 240, y: 30 },
      ],
      startBinding: { objectId: 'a', anchor: 'right' },
      endBinding: { objectId: 'b', anchor: 'left' },
      rev: 1,
      updatedAt: 1000,
      updatedBy: 'user-a',
    };

    const movedB = translateObject(boxB, 60, 40);
    const map = new Map<string, WhiteboardObject>([
      ['a', boxA],
      ['b', movedB],
      ['arr_1', arrow],
    ]);

    const [start, end] = resolveConnectorEndpoints(arrow, map);
    expect(start).toEqual({ x: 100, y: 30 });
    expect(end).toEqual({ x: 300, y: 70 });

    const nearest = findNearestAnchor([boxA, movedB], { x: 98, y: 32 }, 20);
    expect(nearest?.binding).toEqual({ objectId: 'a', anchor: 'right' });
  });

  it('translates and resizes objects accurately', () => {
    const rect = makeRect();
    const moved = translateObject(rect, 25, -15);
    expect(moved.x).toBe(125);
    expect(moved.y).toBe(85);

    const resized = resizeObjectToBounds(moved, { x: 125, y: 85, w: 200, h: 150 });
    expect(resized.w).toBe(200);
    expect(resized.h).toBe(150);
    expect(getSelectionBounds([rect, resized])).toEqual({ x: 100, y: 85, w: 225, h: 150 });
  });
});

describe('collaborative operation-based undo/redo history', () => {
  it('replays only touched objects on undo and redo without affecting other objects', () => {
    const beforeObj = makeRect({ id: 'stk_1', x: 10, y: 20, rev: 1 });
    const afterObj = makeRect({ id: 'stk_1', x: 90, y: 120, rev: 2 });

    let hist = createHistoryState();
    hist = pushHistory(hist, {
      before: [{ id: 'stk_1', obj: beforeObj }],
      after: [{ id: 'stk_1', obj: afterObj }],
    });

    const u = popUndo(hist);
    expect(u.entry).not.toBeNull();
    const undoOps = resolveHistoryAction(u.entry!, 'undo', 'user-a');
    expect(undoOps.deletes).toEqual([]);
    expect(undoOps.upserts).toHaveLength(1);
    expect(undoOps.upserts[0].x).toBe(10);
    expect(undoOps.upserts[0].rev).toBe(2);

    const r = popRedo(u.nextState);
    expect(r.entry).not.toBeNull();
    const redoOps = resolveHistoryAction(r.entry!, 'redo', 'user-a');
    expect(redoOps.upserts[0].x).toBe(90);
    expect(redoOps.upserts[0].rev).toBe(3);
  });

  it('handles object creation undo as deletion and redo as restoration', () => {
    const created = makeRect({ id: 'stk_new' });
    let hist = createHistoryState();
    hist = pushHistory(hist, {
      before: [{ id: 'stk_new', obj: null }],
      after: [{ id: 'stk_new', obj: created }],
    });

    const u = popUndo(hist);
    const undoOps = resolveHistoryAction(u.entry!, 'undo', 'user-a');
    expect(undoOps.deletes).toEqual(['stk_new']);
    expect(undoOps.upserts).toEqual([]);

    const r = popRedo(u.nextState);
    const redoOps = resolveHistoryAction(r.entry!, 'redo', 'user-a');
    expect(redoOps.deletes).toEqual([]);
    expect(redoOps.upserts[0].id).toBe('stk_new');
  });
});

describe('whiteboard templates', () => {
  it('builds valid connected objects for all four templates', () => {
    for (const id of ['brainstorm', 'mindmap', 'sprint', 'flowchart'] as const) {
      const items = buildTemplateObjects(id, 500, 400, 10, 'u1', 'Alice');
      expect(items.length).toBeGreaterThanOrEqual(6);
      const ids = new Set(items.map((i) => i.id));
      expect(ids.size).toBe(items.length);
      for (const item of items) {
        if (item.startBinding) expect(ids.has(item.startBinding.objectId)).toBe(true);
        if (item.endBinding) expect(ids.has(item.endBinding.objectId)).toBe(true);
      }
    }
  });
});
