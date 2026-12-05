import type { Profile } from '@/types/board';
import type { SaveState } from '@/store/BoardContext';
import { useBoardStore } from '@/store/BoardContext';
import { useWorkspaces } from '@/store/WorkspaceContext';
import { UserMenu } from './UserMenu';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';
import './TopBar.css';

/** Save indicator — makes autosave visible so nothing feels lost. */
function SaveBadge({
  state,
  errors,
  target,
}: {
  state: SaveState;
  errors: string[];
  target: string;
}) {
  const text: Record<SaveState, string> = {
    idle: 'Saved',
    dirty: 'Unsaved',
    saving: 'Saving…',
    saved: 'Saved',
    error: 'Save failed',
    conflict: 'Refreshed',
  };
  return (
    <span
      className={`save-badge ${state}`}
      title={
        state === 'error' || state === 'conflict'
          ? errors.join('\n')
          : `Autosaves to ${target}`
      }
    >
      <span className="save-dot" />
      {text[state]}
    </span>
  );
}

export function TopBar({
  title,
  subtitle,
  profile,
  saveState,
  saveErrors,
  onOpenSettings,
  actions,
}: {
  title: string;
  subtitle?: string;
  profile: Profile;
  saveState: SaveState;
  saveErrors: string[];
  onOpenSettings: () => void;
  actions?: React.ReactNode;
}) {
  const { source, canEdit } = useBoardStore();
  const ws = useWorkspaces();

  return (
    <header className="topbar">
      <div className="topbar-titles">
        <div className="topbar-breadcrumb">
          {ws.active ? (
            <>
              <span className="topbar-ws-crumb">{ws.active.name}</span>
              <span className="topbar-sep">/</span>
            </>
          ) : null}
          <h1>{title}</h1>
        </div>
        {subtitle ? <div className="topbar-sub">{subtitle}</div> : null}
      </div>

      <div className="topbar-right">
        {canEdit ? actions : <span className="topbar-readonly">Read-only access</span>}
        {source?.capabilities.workspaces ? <WorkspaceSwitcher /> : null}
        <SaveBadge
          state={saveState}
          errors={saveErrors}
          target={source?.describe ?? 'storage'}
        />
        <UserMenu profile={profile} onOpenSettings={onOpenSettings} />
      </div>
    </header>
  );
}
