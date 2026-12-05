/**
 * Collaborative Whiteboard data model.
 *
 * Designed for object-level incremental synchronization: each canvas object is
 * stored as its own Firestore document under:
 *   workspaces/{wid}/whiteboards/{wbId}/objects/{objId}
 *
 * This allows multiple collaborators to edit, move, or draw different objects
 * simultaneously without overwriting each other's changes.
 */

export type WhiteboardTool =
  | 'select'
  | 'hand'
  | 'pen'
  | 'marker'
  | 'eraser'
  | 'sticky'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'text';

export type WhiteboardObjectType =
  | 'stroke'
  | 'sticky'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'text'
  | 'image';

export type AnchorSide = 'top' | 'right' | 'bottom' | 'left' | 'center';

export interface Point {
  x: number;
  y: number;
}

export interface ConnectorBinding {
  objectId: string;
  anchor: AnchorSide;
}

export interface WhiteboardObject {
  id: string;
  type: WhiteboardObjectType;
  /** World-space top-left origin (or bounding box origin for strokes/lines). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Rendering order (higher = in front). */
  zIndex: number;
  /** Optional group identifier for grouped objects. */
  groupId?: string | null;

  /** Stroke/border/text color (hex). */
  color: string;
  /** Fill color (hex or 'transparent'). */
  fill?: string;
  /** Stroke width in world pixels. */
  strokeWidth?: number;
  /** 0..1 opacity (e.g., 0.42 for highlighter/marker). */
  opacity?: number;

  /** Freehand stroke tool variant. */
  strokeKind?: 'pen' | 'marker';
  /** World-space points for stroke, line, and arrow objects. */
  points?: Point[];

  /** Text content for sticky notes, text boxes, and labeled shapes. */
  text?: string;
  fontSize?: number;

  /** Image reference stored via the workspace's existing attachment backend. */
  attachmentId?: string;
  attachmentName?: string;
  attachmentMimeType?: string;

  /** Optional smart connector bindings for line/arrow objects. */
  startBinding?: ConnectorBinding | null;
  endBinding?: ConnectorBinding | null;

  /** Concurrency & audit fields. */
  rev: number;
  updatedAt: number;
  updatedBy: string;
  updatedByName?: string;
}

export interface WhiteboardMeta {
  id: string;
  name: string;
  createdAt: string | null;
  updatedAt: string | null;
  createdBy: string;
}

export interface PresenceEntry {
  sessionId: string;
  uid: string;
  displayName: string;
  color: string;
  cursorX: number;
  cursorY: number;
  tool: WhiteboardTool;
  selectedIds: string[];
  /** Client epoch ms for stale-session filtering. */
  lastSeenMs: number;
}

export interface Viewport {
  /** World-space offset of screen (0,0) in screen pixels: screen = world * zoom + offset */
  x: number;
  y: number;
  zoom: number;
}

export interface ObjectDelta {
  added: WhiteboardObject[];
  modified: WhiteboardObject[];
  removed: string[];
  /** True when the snapshot is the initial full load. */
  isInitial: boolean;
}

export type SyncStatus = 'connecting' | 'synced' | 'syncing' | 'offline' | 'error';

export interface WhiteboardStore {
  /** Subscribe to the list of whiteboards in this workspace. */
  subscribeBoards(
    onBoards: (boards: WhiteboardMeta[]) => void,
    onError?: (err: Error) => void,
  ): () => void;

  /** Ensure at least one whiteboard exists and return its id. */
  ensureDefaultBoard(): Promise<string>;

  createBoard(name: string): Promise<string>;
  renameBoard(boardId: string, name: string): Promise<void>;
  deleteBoard(boardId: string): Promise<void>;

  /** Subscribe to incremental object deltas for a specific whiteboard. */
  subscribeObjects(
    boardId: string,
    onDelta: (delta: ObjectDelta) => void,
    onStatus?: (status: SyncStatus) => void,
  ): () => void;

  /** Batch upsert one or more canvas objects atomically. */
  upsertObjects(boardId: string, objects: WhiteboardObject[]): Promise<void>;

  /** Batch delete one or more canvas objects by id. */
  deleteObjects(boardId: string, ids: string[]): Promise<void>;

  /** Subscribe to live collaborator presence on a specific whiteboard. */
  subscribePresence(
    boardId: string,
    onPresence: (entries: PresenceEntry[]) => void,
  ): () => void;

  /** Publish this session's live cursor/selection presence. */
  updatePresence(boardId: string, entry: PresenceEntry): Promise<void>;

  /** Clean up this session's presence record on leave/unmount. */
  removePresence(boardId: string, sessionId: string): Promise<void>;
}
