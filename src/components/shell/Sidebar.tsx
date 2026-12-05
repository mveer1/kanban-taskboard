import type { ReactNode } from 'react';
import type { Profile } from '@/types/board';
import {
  IconBoard,
  IconBrandMark,
  IconInsights,
  IconMembers,
  IconProjects,
  IconSettings,
  IconTags,
  IconTasks,
  IconWhiteboard,
} from '@/components/ui/Icons';
import './Sidebar.css';

/**
 * Left navigation. Views are local state in App.tsx rather than routes —
 * swap this for a router when the app moves to a real host.
 */

export type View = 'board' | 'tasks' | 'whiteboard' | 'insights' | 'settings';

/**
 * Exported so BottomNav renders the exact same primary destinations in order.
 */
export const NAV: Array<{ id: View; label: string; icon: ReactNode; hint: string }> = [
  { id: 'board', label: 'Board', icon: <IconBoard size={16} />, hint: 'Kanban board (b)' },
  { id: 'tasks', label: 'Tasks', icon: <IconTasks size={16} />, hint: 'All stories and tasks (k)' },
  { id: 'whiteboard', label: 'Whiteboard', icon: <IconWhiteboard size={16} />, hint: 'Collaborative canvas (w)' },
  { id: 'insights', label: 'Insights', icon: <IconInsights size={16} />, hint: 'Metrics and dependencies (g)' },
  { id: 'settings', label: 'Settings', icon: <IconSettings size={16} />, hint: 'Preferences and data (,)' },
];

export function Sidebar({
  view,
  onNavigate,
  profile,
  workspaceName,
  counts,
  showMembers,
  memberCount,
  inviteCount,
  onOpenProjects,
  onOpenTags,
  onOpenMembers,
  onReload,
}: {
  view: View;
  onNavigate: (v: View) => void;
  profile: Profile;
  workspaceName?: string;
  counts: { stories: number; tasks: number; projects: number; tags: number };
  showMembers?: boolean;
  memberCount?: number;
  inviteCount?: number;
  onOpenProjects?: () => void;
  onOpenTags?: () => void;
  onOpenMembers?: () => void;
  /** Flush pending edits before the reload discards them. */
  onReload?: () => Promise<void> | void;
}) {
  const primaryNav = NAV.filter((item) => item.id !== 'settings');
  const settingsItem = NAV.find((item) => item.id === 'settings')!;

  return (
    <aside className="sidebar">
      <button
        className="brand"
        title="Reload workspace"
        onClick={() => {
          void Promise.resolve(onReload?.()).finally(() => window.location.reload());
        }}
      >
        <span className="brand-mark">
          <IconBrandMark size={18} />
        </span>
        <span className="brand-copy">
          <span className="brand-name">Task Board</span>
          {workspaceName ? <span className="brand-ws">{workspaceName}</span> : null}
        </span>
      </button>

      <div className="nav-section">
        <div className="nav-section-label">Workspace</div>
        <nav className="nav" aria-label="Workspace views">
          {primaryNav.map((item) => (
            <button
              key={item.id}
              className={`nav-item${view === item.id ? ' on' : ''}`}
              onClick={() => onNavigate(item.id)}
              title={item.hint}
              aria-current={view === item.id ? 'page' : undefined}
            >
              <span className="nav-icon">{item.icon}</span>
              <span className="nav-label">{item.label}</span>
              {item.id === 'whiteboard' ? <span className="nav-pill">Live</span> : null}
            </button>
          ))}
        </nav>
      </div>

      <div className="nav-section">
        <div className="nav-section-label">Organize</div>
        <div className="nav">
          {onOpenProjects ? (
            <button className="nav-item" onClick={onOpenProjects} title="Manage projects (p)">
              <span className="nav-icon">
                <IconProjects size={15} />
              </span>
              <span className="nav-label">Projects</span>
              <span className="nav-count">{counts.projects}</span>
            </button>
          ) : null}
          {onOpenTags ? (
            <button className="nav-item" onClick={onOpenTags} title="Manage tags (l)">
              <span className="nav-icon">
                <IconTags size={15} />
              </span>
              <span className="nav-label">Tags</span>
              <span className="nav-count">{counts.tags}</span>
            </button>
          ) : null}
          {showMembers && onOpenMembers ? (
            <button className="nav-item" onClick={onOpenMembers} title="Workspace members and sharing">
              <span className="nav-icon">
                <IconMembers size={15} />
              </span>
              <span className="nav-label">Members</span>
              {inviteCount && inviteCount > 0 ? (
                <span className="nav-badge">{inviteCount}</span>
              ) : memberCount !== undefined ? (
                <span className="nav-count">{memberCount}</span>
              ) : null}
            </button>
          ) : null}
        </div>
      </div>

      <div className="sidebar-foot">
        <button
          className={`nav-item${view === 'settings' ? ' on' : ''}`}
          onClick={() => onNavigate('settings')}
          title={settingsItem.hint}
          aria-current={view === 'settings' ? 'page' : undefined}
        >
          <span className="nav-icon">{settingsItem.icon}</span>
          <span className="nav-label">{settingsItem.label}</span>
        </button>

        <div className="sidebar-counts">
          <span>{counts.stories} stories</span>
          <span className="sidebar-dot">·</span>
          <span>{counts.tasks} tasks</span>
        </div>

        <div className="sidebar-user">
          <span className="avatar sm" style={{ background: profile.avatarColor }}>
            {profile.initials}
          </span>
          <span className="sidebar-user-name">{profile.name}</span>
        </div>
      </div>
    </aside>
  );
}
