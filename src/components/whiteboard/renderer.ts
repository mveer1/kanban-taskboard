import type {
  Point,
  PresenceEntry,
  Viewport,
  WhiteboardObject,
} from '@/types/whiteboard';
import {
  GRID_SIZE,
  getObjectBounds,
  getResizeHandles,
  getSelectionBounds,
  isInViewport,
  resolveConnectorEndpoints,
  type Rect,
} from './geometry';

export interface RenderContext {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  viewport: Viewport;
  objects: WhiteboardObject[];
  objectMap: Map<string, WhiteboardObject>;
  selectedIds: Set<string>;
  editingId: string | null;
  draftObject: WhiteboardObject | null;
  marquee: Rect | null;
  remotePresence: PresenceEntry[];
  showGrid: boolean;
  isDark: boolean;
  imageCache: Map<string, HTMLImageElement>;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    const words = para.split(' ');
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  size: number,
) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(
    to.x - size * Math.cos(angle - Math.PI / 6),
    to.y - size * Math.sin(angle - Math.PI / 6),
  );
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(
    to.x - size * Math.cos(angle + Math.PI / 6),
    to.y - size * Math.sin(angle + Math.PI / 6),
  );
  ctx.stroke();
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  vp: Viewport,
  isDark: boolean,
) {
  let step = GRID_SIZE;
  while (step * vp.zoom < 14) step *= 2;
  while (step * vp.zoom > 56) step /= 2;

  const startX = Math.floor(-vp.x / vp.zoom / step) * step;
  const endX = Math.ceil((width - vp.x) / vp.zoom / step) * step;
  const startY = Math.floor(-vp.y / vp.zoom / step) * step;
  const endY = Math.ceil((height - vp.y) / vp.zoom / step) * step;

  ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(20, 24, 38, 0.11)';
  const r = Math.max(1, Math.min(1.6, 1.2 * Math.sqrt(vp.zoom)));

  for (let x = startX; x <= endX; x += step) {
    const sx = x * vp.zoom + vp.x;
    for (let y = startY; y <= endY; y += step) {
      const sy = y * vp.zoom + vp.y;
      ctx.fillRect(sx - r / 2, sy - r / 2, r, r);
    }
  }
}

export function drawObject(
  ctx: CanvasRenderingContext2D,
  obj: WhiteboardObject,
  objectMap: Map<string, WhiteboardObject>,
  imageCache: Map<string, HTMLImageElement>,
  hideText = false,
) {
  ctx.save();
  ctx.globalAlpha = obj.opacity ?? 1;

  if (obj.type === 'stroke') {
    const pts = obj.points ?? [];
    if (pts.length > 0) {
      ctx.strokeStyle = obj.color;
      ctx.lineWidth = obj.strokeWidth ?? 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      if (pts.length === 1) {
        ctx.arc(pts[0].x, pts[0].y, (obj.strokeWidth ?? 3) / 2, 0, Math.PI * 2);
        ctx.fillStyle = obj.color;
        ctx.fill();
      } else {
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length - 1; i++) {
          const midX = (pts[i].x + pts[i + 1].x) / 2;
          const midY = (pts[i].y + pts[i + 1].y) / 2;
          ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
      }
    }
    ctx.restore();
    return;
  }

  if (obj.type === 'line' || obj.type === 'arrow') {
    const [start, end] = resolveConnectorEndpoints(obj, objectMap);
    ctx.strokeStyle = obj.color;
    ctx.lineWidth = obj.strokeWidth ?? 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    if (obj.type === 'arrow') {
      drawArrowHead(ctx, start, end, Math.max(10, (obj.strokeWidth ?? 2.5) * 4.5));
    }
    ctx.restore();
    return;
  }

  const b = getObjectBounds(obj);

  if (obj.type === 'sticky') {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 6;
    drawRoundedRect(ctx, b.x, b.y, b.w, b.h, 10);
    ctx.fillStyle = obj.fill || '#fef08a';
    ctx.fill();
    ctx.shadowColor = 'transparent';

    // Subtle folded corner accent
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.09)';
    ctx.lineWidth = 1;
    ctx.stroke();

    if (!hideText && obj.text) {
      const fontSize = obj.fontSize ?? 14;
      ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
      ctx.fillStyle = obj.color || '#18181b';
      ctx.textBaseline = 'top';
      const pad = 14;
      const lines = wrapTextLines(ctx, obj.text, Math.max(20, b.w - pad * 2));
      const lineH = fontSize * 1.4;
      ctx.save();
      ctx.beginPath();
      ctx.rect(b.x + pad, b.y + pad, b.w - pad * 2, b.h - pad * 2);
      ctx.clip();
      lines.forEach((line, idx) => {
        ctx.fillText(line, b.x + pad, b.y + pad + idx * lineH);
      });
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  if (obj.type === 'rect') {
    drawRoundedRect(ctx, b.x, b.y, b.w, b.h, 10);
    if (obj.fill && obj.fill !== 'transparent') {
      ctx.fillStyle = obj.fill;
      ctx.fill();
    }
    ctx.strokeStyle = obj.color;
    ctx.lineWidth = obj.strokeWidth ?? 2;
    ctx.stroke();

    if (!hideText && obj.text) {
      const fontSize = obj.fontSize ?? 14;
      ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
      ctx.fillStyle = '#e9e9ec';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = wrapTextLines(ctx, obj.text, Math.max(20, b.w - 20));
      const lineH = fontSize * 1.35;
      const totalH = lines.length * lineH;
      const startY = b.y + b.h / 2 - totalH / 2 + lineH / 2;
      lines.forEach((line, idx) => {
        ctx.fillText(line, b.x + b.w / 2, startY + idx * lineH);
      });
    }
    ctx.restore();
    return;
  }

  if (obj.type === 'ellipse') {
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(1, b.w / 2), Math.max(1, b.h / 2), 0, 0, Math.PI * 2);
    if (obj.fill && obj.fill !== 'transparent') {
      ctx.fillStyle = obj.fill;
      ctx.fill();
    }
    ctx.strokeStyle = obj.color;
    ctx.lineWidth = obj.strokeWidth ?? 2;
    ctx.stroke();

    if (!hideText && obj.text) {
      const fontSize = obj.fontSize ?? 14;
      ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
      ctx.fillStyle = '#e9e9ec';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = wrapTextLines(ctx, obj.text, Math.max(20, b.w * 0.72));
      const lineH = fontSize * 1.35;
      const totalH = lines.length * lineH;
      const startY = cy - totalH / 2 + lineH / 2;
      lines.forEach((line, idx) => {
        ctx.fillText(line, cx, startY + idx * lineH);
      });
    }
    ctx.restore();
    return;
  }

  if (obj.type === 'text') {
    if (!hideText) {
      const fontSize = obj.fontSize ?? 18;
      ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
      ctx.fillStyle = obj.color;
      ctx.textBaseline = 'top';
      const content = obj.text || 'Text';
      const lines = wrapTextLines(ctx, content, Math.max(40, b.w - 8));
      const lineH = fontSize * 1.35;
      lines.forEach((line, idx) => {
        ctx.fillText(line, b.x + 4, b.y + 4 + idx * lineH);
      });
    }
    ctx.restore();
    return;
  }

  if (obj.type === 'image') {
    drawRoundedRect(ctx, b.x, b.y, b.w, b.h, 8);
    ctx.save();
    ctx.clip();
    const img = obj.attachmentId ? imageCache.get(obj.attachmentId) : undefined;
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, b.x, b.y, b.w, b.h);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.fillStyle = '#9c9ca5';
      ctx.font = '500 12px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(obj.attachmentName || 'Loading image…', b.x + b.w / 2, b.y + b.h / 2);
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, b.x, b.y, b.w, b.h, 8);
    ctx.stroke();
    ctx.restore();
  }
}

export function renderWhiteboard(rc: RenderContext): void {
  const {
    ctx,
    width,
    height,
    viewport: vp,
    objects,
    objectMap,
    selectedIds,
    editingId,
    draftObject,
    marquee,
    remotePresence,
    showGrid,
    isDark,
    imageCache,
  } = rc;

  ctx.clearRect(0, 0, width, height);

  // Canvas background
  ctx.fillStyle = isDark ? '#0c0d12' : '#f4f5f8';
  ctx.fillRect(0, 0, width, height);

  if (showGrid) {
    drawGrid(ctx, width, height, vp, isDark);
  }

  ctx.save();
  ctx.translate(vp.x, vp.y);
  ctx.scale(vp.zoom, vp.zoom);

  // Draw objects in z-index order with viewport culling
  for (const obj of objects) {
    if (!isInViewport(obj, vp, width, height)) continue;
    drawObject(ctx, obj, objectMap, imageCache, obj.id === editingId);
  }

  // Draw active draft object (in-progress stroke/shape)
  if (draftObject) {
    drawObject(ctx, draftObject, objectMap, imageCache, false);
  }

  // Draw remote collaborators' selection outlines
  for (const peer of remotePresence) {
    if (!peer.selectedIds || peer.selectedIds.length === 0) continue;
    for (const sid of peer.selectedIds) {
      const target = objectMap.get(sid);
      if (!target) continue;
      const b = getObjectBounds(target);
      ctx.save();
      ctx.strokeStyle = peer.color;
      ctx.lineWidth = 1.5 / vp.zoom;
      ctx.setLineDash([5 / vp.zoom, 4 / vp.zoom]);
      ctx.strokeRect(b.x - 3 / vp.zoom, b.y - 3 / vp.zoom, b.w + 6 / vp.zoom, b.h + 6 / vp.zoom);
      ctx.restore();
    }
  }

  // Draw local selection bounding box and resize handles
  if (selectedIds.size > 0) {
    const selectedObjs = objects.filter((o) => selectedIds.has(o.id));
    for (const o of selectedObjs) {
      const b = getObjectBounds(o);
      ctx.save();
      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 1.5 / vp.zoom;
      ctx.strokeRect(b.x - 2 / vp.zoom, b.y - 2 / vp.zoom, b.w + 4 / vp.zoom, b.h + 4 / vp.zoom);
      ctx.restore();
    }

    const combined = getSelectionBounds(selectedObjs);
    if (combined) {
      ctx.save();
      ctx.strokeStyle = '#818cf8';
      ctx.lineWidth = 1.5 / vp.zoom;
      ctx.strokeRect(
        combined.x - 4 / vp.zoom,
        combined.y - 4 / vp.zoom,
        combined.w + 8 / vp.zoom,
        combined.h + 8 / vp.zoom,
      );

      // Show resize handles when a single resizable object is selected
      if (selectedObjs.length === 1 && selectedObjs[0].type !== 'line' && selectedObjs[0].type !== 'arrow') {
        const handleSize = 8 / vp.zoom;
        for (const h of getResizeHandles(combined)) {
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#6366f1';
          ctx.lineWidth = 1.5 / vp.zoom;
          ctx.fillRect(h.x - handleSize / 2, h.y - handleSize / 2, handleSize, handleSize);
          ctx.strokeRect(h.x - handleSize / 2, h.y - handleSize / 2, handleSize, handleSize);
        }
      }
      ctx.restore();
    }
  }

  // Draw marquee selection box
  if (marquee) {
    ctx.save();
    ctx.fillStyle = 'rgba(99, 102, 241, 0.14)';
    ctx.strokeStyle = '#818cf8';
    ctx.lineWidth = 1.25 / vp.zoom;
    ctx.fillRect(marquee.x, marquee.y, marquee.w, marquee.h);
    ctx.strokeRect(marquee.x, marquee.y, marquee.w, marquee.h);
    ctx.restore();
  }

  ctx.restore();
}

/** Export the entire whiteboard content to a crisp PNG data URL. */
export function exportWhiteboardToPng(
  objects: WhiteboardObject[],
  objectMap: Map<string, WhiteboardObject>,
  imageCache: Map<string, HTMLImageElement>,
  isDark: boolean,
): string | null {
  const bounds = getSelectionBounds(objects);
  const pad = 48;
  const w = bounds ? Math.ceil(bounds.w + pad * 2) : 1200;
  const h = bounds ? Math.ceil(bounds.h + pad * 2) : 800;
  const scale = Math.min(2, 4096 / Math.max(w, h, 1));

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.scale(scale, scale);
  ctx.fillStyle = isDark ? '#0c0d12' : '#f4f5f8';
  ctx.fillRect(0, 0, w, h);

  if (bounds) {
    ctx.translate(-bounds.x + pad, -bounds.y + pad);
    for (const obj of objects) {
      drawObject(ctx, obj, objectMap, imageCache, false);
    }
  }

  return canvas.toDataURL('image/png');
}
