import type { WhiteboardObject } from '@/types/whiteboard';

export type TemplateId = 'brainstorm' | 'mindmap' | 'sprint' | 'flowchart';

export interface WhiteboardTemplate {
  id: TemplateId;
  name: string;
  description: string;
}

export const WHITEBOARD_TEMPLATES: WhiteboardTemplate[] = [
  {
    id: 'brainstorm',
    name: 'Brainstorming Grid',
    description: 'Cluster ideas with color-coded sticky notes',
  },
  {
    id: 'mindmap',
    name: 'Mind Map',
    description: 'Central concept with connected radial branches',
  },
  {
    id: 'sprint',
    name: 'Sprint Retro',
    description: 'Three columns: What worked, To improve, Action items',
  },
  {
    id: 'flowchart',
    name: 'Process Flow',
    description: 'Connected workflow steps with smart arrows',
  },
];

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function buildTemplateObjects(
  templateId: TemplateId,
  centerX: number,
  centerY: number,
  baseZIndex: number,
  uid: string,
  userName: string,
): WhiteboardObject[] {
  const now = Date.now();
  let z = baseZIndex + 1;
  const meta = () => ({
    zIndex: z++,
    rev: 1,
    updatedAt: now,
    updatedBy: uid,
    updatedByName: userName,
  });

  if (templateId === 'brainstorm') {
    const startX = centerX - 310;
    const startY = centerY - 210;
    const stickies: Array<{ x: number; y: number; fill: string; text: string }> = [
      { x: startX, y: startY + 60, fill: '#fef08a', text: 'Core user problem\n\nWhat slows the team down today?' },
      { x: startX + 215, y: startY + 60, fill: '#bfdbfe', text: 'Quick wins\n\nLow-effort, high-impact ideas' },
      { x: startX + 430, y: startY + 60, fill: '#bbf7d0', text: 'Bold bets\n\nWhat would 10x the experience?' },
      { x: startX, y: startY + 265, fill: '#fed7aa', text: 'Risks & unknowns\n\nDependencies or open questions' },
      { x: startX + 215, y: startY + 265, fill: '#e9d5ff', text: 'Research notes\n\nSignals from users & data' },
      { x: startX + 430, y: startY + 265, fill: '#fbcfe8', text: 'Next steps\n\nTop 3 items to move to Board' },
    ];
    return [
      {
        id: makeId('txt'),
        type: 'text',
        x: startX,
        y: startY,
        w: 360,
        h: 40,
        color: '#e9e9ec',
        text: 'Brainstorming Session',
        fontSize: 24,
        ...meta(),
      },
      ...stickies.map((s) => ({
        id: makeId('stk'),
        type: 'sticky' as const,
        x: s.x,
        y: s.y,
        w: 195,
        h: 185,
        color: '#18181b',
        fill: s.fill,
        text: s.text,
        fontSize: 14,
        ...meta(),
      })),
    ];
  }

  if (templateId === 'mindmap') {
    const rootId = makeId('ell');
    const b1Id = makeId('rct');
    const b2Id = makeId('rct');
    const b3Id = makeId('rct');
    const b4Id = makeId('rct');

    const root: WhiteboardObject = {
      id: rootId,
      type: 'ellipse',
      x: centerX - 95,
      y: centerY - 50,
      w: 190,
      h: 100,
      color: '#818cf8',
      fill: '#1e1b4b',
      strokeWidth: 2.5,
      text: 'Central Topic',
      fontSize: 16,
      ...meta(),
    };

    const branches: WhiteboardObject[] = [
      {
        id: b1Id,
        type: 'rect',
        x: centerX - 340,
        y: centerY - 150,
        w: 170,
        h: 64,
        color: '#60a5fa',
        fill: '#172554',
        strokeWidth: 2,
        text: 'Goals & Scope',
        fontSize: 14,
        ...meta(),
      },
      {
        id: b2Id,
        type: 'rect',
        x: centerX + 170,
        y: centerY - 150,
        w: 170,
        h: 64,
        color: '#34d399',
        fill: '#064e3b',
        strokeWidth: 2,
        text: 'Architecture',
        fontSize: 14,
        ...meta(),
      },
      {
        id: b3Id,
        type: 'rect',
        x: centerX - 340,
        y: centerY + 90,
        w: 170,
        h: 64,
        color: '#fbbf24',
        fill: '#451a03',
        strokeWidth: 2,
        text: 'Milestones',
        fontSize: 14,
        ...meta(),
      },
      {
        id: b4Id,
        type: 'rect',
        x: centerX + 170,
        y: centerY + 90,
        w: 170,
        h: 64,
        color: '#f472b6',
        fill: '#500724',
        strokeWidth: 2,
        text: 'Open Questions',
        fontSize: 14,
        ...meta(),
      },
    ];

    const arrows: WhiteboardObject[] = [
      {
        id: makeId('arr'),
        type: 'arrow',
        x: centerX - 95,
        y: centerY,
        w: 75,
        h: 118,
        color: '#60a5fa',
        strokeWidth: 2,
        points: [
          { x: centerX - 95, y: centerY },
          { x: centerX - 170, y: centerY - 118 },
        ],
        startBinding: { objectId: rootId, anchor: 'left' },
        endBinding: { objectId: b1Id, anchor: 'right' },
        ...meta(),
      },
      {
        id: makeId('arr'),
        type: 'arrow',
        x: centerX + 95,
        y: centerY,
        w: 75,
        h: 118,
        color: '#34d399',
        strokeWidth: 2,
        points: [
          { x: centerX + 95, y: centerY },
          { x: centerX + 170, y: centerY - 118 },
        ],
        startBinding: { objectId: rootId, anchor: 'right' },
        endBinding: { objectId: b2Id, anchor: 'left' },
        ...meta(),
      },
      {
        id: makeId('arr'),
        type: 'arrow',
        x: centerX - 95,
        y: centerY,
        w: 75,
        h: 122,
        color: '#fbbf24',
        strokeWidth: 2,
        points: [
          { x: centerX - 95, y: centerY },
          { x: centerX - 170, y: centerY + 122 },
        ],
        startBinding: { objectId: rootId, anchor: 'left' },
        endBinding: { objectId: b3Id, anchor: 'right' },
        ...meta(),
      },
      {
        id: makeId('arr'),
        type: 'arrow',
        x: centerX + 95,
        y: centerY,
        w: 75,
        h: 122,
        color: '#f472b6',
        strokeWidth: 2,
        points: [
          { x: centerX + 95, y: centerY },
          { x: centerX + 170, y: centerY + 122 },
        ],
        startBinding: { objectId: rootId, anchor: 'right' },
        endBinding: { objectId: b4Id, anchor: 'left' },
        ...meta(),
      },
    ];

    return [root, ...branches, ...arrows];
  }

  if (templateId === 'sprint') {
    const startX = centerX - 360;
    const startY = centerY - 210;
    const cols = [
      { title: 'What went well', color: '#34d399', stickyFill: '#bbf7d0', note: 'Shipped milestone on time' },
      { title: 'What to improve', color: '#fbbf24', stickyFill: '#fef08a', note: 'Clarify story acceptance criteria earlier' },
      { title: 'Action items', color: '#818cf8', stickyFill: '#bfdbfe', note: 'Schedule weekly design sync' },
    ];
    const items: WhiteboardObject[] = [];
    cols.forEach((col, i) => {
      const cx = startX + i * 250;
      items.push({
        id: makeId('rct'),
        type: 'rect',
        x: cx,
        y: startY,
        w: 230,
        h: 400,
        color: col.color,
        fill: 'rgba(255,255,255,0.03)',
        strokeWidth: 1.5,
        ...meta(),
      });
      items.push({
        id: makeId('txt'),
        type: 'text',
        x: cx + 16,
        y: startY + 14,
        w: 200,
        h: 32,
        color: col.color,
        text: col.title,
        fontSize: 16,
        ...meta(),
      });
      items.push({
        id: makeId('stk'),
        type: 'sticky',
        x: cx + 20,
        y: startY + 62,
        w: 190,
        h: 140,
        color: '#18181b',
        fill: col.stickyFill,
        text: col.note,
        fontSize: 14,
        ...meta(),
      });
    });
    return items;
  }

  // flowchart
  const n1 = makeId('rct');
  const n2 = makeId('rct');
  const n3 = makeId('rct');
  const n4 = makeId('ell');
  const y = centerY - 36;
  const x0 = centerX - 380;

  return [
    {
      id: n1,
      type: 'rect',
      x: x0,
      y,
      w: 150,
      h: 72,
      color: '#93c5fd',
      fill: '#172554',
      strokeWidth: 2,
      text: '1. Discover',
      fontSize: 14,
      ...meta(),
    },
    {
      id: n2,
      type: 'rect',
      x: x0 + 210,
      y,
      w: 150,
      h: 72,
      color: '#c4b5fd',
      fill: '#2e1065',
      strokeWidth: 2,
      text: '2. Design',
      fontSize: 14,
      ...meta(),
    },
    {
      id: n3,
      type: 'rect',
      x: x0 + 420,
      y,
      w: 150,
      h: 72,
      color: '#fcd34d',
      fill: '#451a03',
      strokeWidth: 2,
      text: '3. Build & Test',
      fontSize: 14,
      ...meta(),
    },
    {
      id: n4,
      type: 'ellipse',
      x: x0 + 630,
      y,
      w: 130,
      h: 72,
      color: '#6ee7b7',
      fill: '#064e3b',
      strokeWidth: 2,
      text: '4. Ship',
      fontSize: 14,
      ...meta(),
    },
    {
      id: makeId('arr'),
      type: 'arrow',
      x: x0 + 150,
      y: y + 36,
      w: 60,
      h: 0,
      color: '#94a3b8',
      strokeWidth: 2,
      points: [
        { x: x0 + 150, y: y + 36 },
        { x: x0 + 210, y: y + 36 },
      ],
      startBinding: { objectId: n1, anchor: 'right' },
      endBinding: { objectId: n2, anchor: 'left' },
      ...meta(),
    },
    {
      id: makeId('arr'),
      type: 'arrow',
      x: x0 + 360,
      y: y + 36,
      w: 60,
      h: 0,
      color: '#94a3b8',
      strokeWidth: 2,
      points: [
        { x: x0 + 360, y: y + 36 },
        { x: x0 + 420, y: y + 36 },
      ],
      startBinding: { objectId: n2, anchor: 'right' },
      endBinding: { objectId: n3, anchor: 'left' },
      ...meta(),
    },
    {
      id: makeId('arr'),
      type: 'arrow',
      x: x0 + 570,
      y: y + 36,
      w: 60,
      h: 0,
      color: '#94a3b8',
      strokeWidth: 2,
      points: [
        { x: x0 + 570, y: y + 36 },
        { x: x0 + 630, y: y + 36 },
      ],
      startBinding: { objectId: n3, anchor: 'right' },
      endBinding: { objectId: n4, anchor: 'left' },
      ...meta(),
    },
  ];
}
