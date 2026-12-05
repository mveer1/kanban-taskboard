import type {
  AnchorSide,
  ConnectorBinding,
  Point,
  Viewport,
  WhiteboardObject,
} from '@/types/whiteboard';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export const MIN_ZOOM = 0.15;
export const MAX_ZOOM = 4;
export const GRID_SIZE = 24;

export function screenToWorld(sx: number, sy: number, vp: Viewport): Point {
  return {
    x: (sx - vp.x) / vp.zoom,
    y: (sy - vp.y) / vp.zoom,
  };
}

export function worldToScreen(wx: number, wy: number, vp: Viewport): Point {
  return {
    x: wx * vp.zoom + vp.x,
    y: wy * vp.zoom + vp.y,
  };
}

export function snapValue(value: number, enabled: boolean, grid = GRID_SIZE): number {
  return enabled ? Math.round(value / grid) * grid : value;
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Compute world-space bounding box for any whiteboard object. */
export function getObjectBounds(obj: WhiteboardObject): Rect {
  if ((obj.type === 'stroke' || obj.type === 'line' || obj.type === 'arrow') && obj.points && obj.points.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of obj.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = Math.max(4, (obj.strokeWidth ?? 3) / 2);
    return {
      x: minX - pad,
      y: minY - pad,
      w: Math.max(8, maxX - minX + pad * 2),
      h: Math.max(8, maxY - minY + pad * 2),
    };
  }

  const x = obj.w < 0 ? obj.x + obj.w : obj.x;
  const y = obj.h < 0 ? obj.y + obj.h : obj.y;
  return { x, y, w: Math.abs(obj.w), h: Math.abs(obj.h) };
}

export function getSelectionBounds(objects: WhiteboardObject[]): Rect | null {
  if (objects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const obj of objects) {
    const b = getObjectBounds(obj);
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.w > maxX) maxX = b.x + b.w;
    if (b.y + b.h > maxY) maxY = b.y + b.h;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

/** Viewport culling check with generous padding to avoid pop-in. */
export function isInViewport(
  obj: WhiteboardObject,
  vp: Viewport,
  canvasWidth: number,
  canvasHeight: number,
  marginPx = 120,
): boolean {
  const topLeft = screenToWorld(-marginPx, -marginPx, vp);
  const bottomRight = screenToWorld(canvasWidth + marginPx, canvasHeight + marginPx, vp);
  const viewRect: Rect = {
    x: topLeft.x,
    y: topLeft.y,
    w: bottomRight.x - topLeft.x,
    h: bottomRight.y - topLeft.y,
  };
  return rectsIntersect(getObjectBounds(obj), viewRect);
}

/** Distance from point P to segment AB. */
export function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Hit-test a single object in world coordinates. */
export function hitTestObject(
  obj: WhiteboardObject,
  worldPoint: Point,
  tolerance = 8,
  objectMap?: Map<string, WhiteboardObject>,
): boolean {
  if (obj.type === 'stroke' && obj.points && obj.points.length > 0) {
    const tol = Math.max(tolerance, (obj.strokeWidth ?? 3) / 2 + 4);
    if (obj.points.length === 1) {
      return Math.hypot(worldPoint.x - obj.points[0].x, worldPoint.y - obj.points[0].y) <= tol;
    }
    for (let i = 0; i < obj.points.length - 1; i++) {
      if (distToSegment(worldPoint, obj.points[i], obj.points[i + 1]) <= tol) {
        return true;
      }
    }
    return false;
  }

  if (obj.type === 'line' || obj.type === 'arrow') {
    const [start, end] = resolveConnectorEndpoints(obj, objectMap);
    const tol = Math.max(tolerance, (obj.strokeWidth ?? 2.5) / 2 + 5);
    return distToSegment(worldPoint, start, end) <= tol;
  }

  const b = getObjectBounds(obj);
  if (obj.type === 'ellipse') {
    const rx = b.w / 2;
    const ry = b.h / 2;
    if (rx <= 0 || ry <= 0) return false;
    const cx = b.x + rx;
    const cy = b.y + ry;
    const norm =
      ((worldPoint.x - cx) * (worldPoint.x - cx)) / ((rx + tolerance) * (rx + tolerance)) +
      ((worldPoint.y - cy) * (worldPoint.y - cy)) / ((ry + tolerance) * (ry + tolerance));
    return norm <= 1;
  }

  return (
    worldPoint.x >= b.x - tolerance / 2 &&
    worldPoint.x <= b.x + b.w + tolerance / 2 &&
    worldPoint.y >= b.y - tolerance / 2 &&
    worldPoint.y <= b.y + b.h + tolerance / 2
  );
}

/** Get the 8 resize handle positions in world coordinates for a bounding box. */
export function getResizeHandles(b: Rect): Array<{ handle: ResizeHandle; x: number; y: number }> {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  return [
    { handle: 'nw', x: b.x, y: b.y },
    { handle: 'n', x: cx, y: b.y },
    { handle: 'ne', x: b.x + b.w, y: b.y },
    { handle: 'e', x: b.x + b.w, y: cy },
    { handle: 'se', x: b.x + b.w, y: b.y + b.h },
    { handle: 's', x: cx, y: b.y + b.h },
    { handle: 'sw', x: b.x, y: b.y + b.h },
    { handle: 'w', x: b.x, y: cy },
  ];
}

export function hitTestResizeHandle(
  b: Rect,
  worldPoint: Point,
  zoom: number,
): ResizeHandle | null {
  const radius = 9 / zoom;
  for (const h of getResizeHandles(b)) {
    if (Math.hypot(worldPoint.x - h.x, worldPoint.y - h.y) <= radius) {
      return h.handle;
    }
  }
  return null;
}

/** Anchor coordinates on a connectable shape (rect, ellipse, sticky, text, image). */
export function getAnchorPoint(obj: WhiteboardObject, side: AnchorSide): Point {
  const b = getObjectBounds(obj);
  switch (side) {
    case 'top':
      return { x: b.x + b.w / 2, y: b.y };
    case 'right':
      return { x: b.x + b.w, y: b.y + b.h / 2 };
    case 'bottom':
      return { x: b.x + b.w / 2, y: b.y + b.h };
    case 'left':
      return { x: b.x, y: b.y + b.h / 2 };
    case 'center':
    default:
      return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  }
}

export function isConnectableObject(obj: WhiteboardObject): boolean {
  return (
    obj.type === 'rect' ||
    obj.type === 'ellipse' ||
    obj.type === 'sticky' ||
    obj.type === 'text' ||
    obj.type === 'image'
  );
}

/** Find the nearest connectable anchor within `maxDist` world pixels. */
export function findNearestAnchor(
  objects: WhiteboardObject[],
  worldPoint: Point,
  maxDist = 24,
  excludeId?: string,
): { binding: ConnectorBinding; point: Point } | null {
  const sides: AnchorSide[] = ['top', 'right', 'bottom', 'left'];
  let best: { binding: ConnectorBinding; point: Point; dist: number } | null = null;

  for (const obj of objects) {
    if (obj.id === excludeId || !isConnectableObject(obj)) continue;
    for (const side of sides) {
      const pt = getAnchorPoint(obj, side);
      const dist = Math.hypot(worldPoint.x - pt.x, worldPoint.y - pt.y);
      if (dist <= maxDist && (!best || dist < best.dist)) {
        best = { binding: { objectId: obj.id, anchor: side }, point: pt, dist };
      }
    }
  }
  return best ? { binding: best.binding, point: best.point } : null;
}

/**
 * Resolve start and end points of a line/arrow, dynamically tracking bound
 * objects if `startBinding` or `endBinding` are present.
 */
export function resolveConnectorEndpoints(
  obj: WhiteboardObject,
  objectMap?: Map<string, WhiteboardObject>,
): [Point, Point] {
  const fallbackStart = obj.points?.[0] ?? { x: obj.x, y: obj.y };
  const fallbackEnd = obj.points?.[1] ?? { x: obj.x + obj.w, y: obj.y + obj.h };

  const startTarget =
    obj.startBinding && objectMap ? objectMap.get(obj.startBinding.objectId) : undefined;
  const endTarget =
    obj.endBinding && objectMap ? objectMap.get(obj.endBinding.objectId) : undefined;

  const start = startTarget
    ? getAnchorPoint(startTarget, obj.startBinding!.anchor)
    : fallbackStart;
  const end = endTarget
    ? getAnchorPoint(endTarget, obj.endBinding!.anchor)
    : fallbackEnd;

  return [start, end];
}

/**
 * Ramer-Douglas-Peucker polyline simplification. Keeps freehand strokes smooth
 * while drastically reducing point counts stored in Firestore.
 */
export function simplifyPoints(points: Point[], epsilon = 1.6): Point[] {
  if (points.length <= 2) return points;

  let maxDist = 0;
  let index = 0;
  const first = points[0];
  const last = points[points.length - 1];

  for (let i = 1; i < points.length - 1; i++) {
    const d = distToSegment(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }

  if (maxDist > epsilon) {
    const left = simplifyPoints(points.slice(0, index + 1), epsilon);
    const right = simplifyPoints(points.slice(index), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

/** Translate an object by (dx, dy) in world space. */
export function translateObject(obj: WhiteboardObject, dx: number, dy: number): WhiteboardObject {
  const next: WhiteboardObject = {
    ...obj,
    x: obj.x + dx,
    y: obj.y + dy,
  };
  if (obj.points) {
    next.points = obj.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
  }
  return next;
}

/** Scale/resize an object from `oldBounds` to `newBounds`. */
export function resizeObjectToBounds(
  obj: WhiteboardObject,
  newBounds: Rect,
): WhiteboardObject {
  const w = Math.max(20, newBounds.w);
  const h = Math.max(20, newBounds.h);

  if (obj.points && obj.points.length > 0) {
    const old = getObjectBounds(obj);
    const sx = old.w > 0 ? w / old.w : 1;
    const sy = old.h > 0 ? h / old.h : 1;
    const points = obj.points.map((p) => ({
      x: newBounds.x + (p.x - old.x) * sx,
      y: newBounds.y + (p.y - old.y) * sy,
    }));
    return { ...obj, x: newBounds.x, y: newBounds.y, w, h, points };
  }

  return { ...obj, x: newBounds.x, y: newBounds.y, w, h };
}
