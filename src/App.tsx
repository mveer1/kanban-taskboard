import { useEffect, useMemo, useState } from 'react';
import { useBoardStore } from './store/BoardContext';
import { UiProvider, useUi } from './store/UiContext';
import { useWorkspaces } from './store/WorkspaceContext';
import { useAuth } from './auth/AuthContext';
import { LoginScreen } from './auth/LoginScreen';
import { SetupScreen } from './auth/SetupScreen';
import { backendReady, isFirebaseBackend } from './data/backend';
import { filterStories } from './store/selectors';
import { useHotkeys, type Hotkey } from './hooks/useHotkeys';
import { Sidebar, type View } from './components/shell/Sidebar';
import { BottomNav } from './components/shell/BottomNav';
import { TopBar } from './components/shell/TopBar';
import { BoardView } from './components/board/Board';
import { StoryListView } from './components/tasks/StoryListView';
import { WhiteboardView } from './components/whiteboard/WhiteboardView';
import { StatsPanel } from './components/stats/StatsPanel';
import { InsightsView } from './components/stats/InsightsView';
import { SettingsPage } from './components/settings/SettingsPage';
import { StoryDetailModal } from './components/cards/StoryDetailModal';
import { StoryEditor } from './components/editors/StoryEditor';
import { TaskEditor } from './components/editors/TaskEditor';
import { ProjectEditor } from './components/editors/ProjectEditor';
import { TagEditor } from './components/editors/TagEditor';
import { MembersDialog } from './components/workspace/MembersDialog';
import { WorkspaceManager } from './components/workspace/WorkspaceManager';
import { AccountDialog } from './components/workspace/AccountDialog';
import { Modal } from './components/ui/Modal';
import { useToast } from './components/ui/Toast';
import type { PendingInvite } from './data/types';
import './App.css';

const VIEW_META: Record<View, { title: string; subtitle: string }> = {
  board: { title: 'Board', subtitle: 'Projects → Stories → Tasks' },
  tasks: { title: 'Tasks', subtitle: 'A focused list of everything across projects' },
  whiteboard: { title: 'Whiteboard', subtitle: 'Shared real-time collaborative canvas' },
  insights: { title: 'Insights', subtitle: 'Progress metrics and story dependencies' },
  settings: { title: 'Settings', subtitle: 'Preferences, appearance, and workspace data' },
};

/** Loading and error states before the store has data. */
function Splash({ message, error }: { message: string; error?: boolean }) {
  return (
    <div className={`splash${error ? ' error' : ''}`}>
      <div>
        <h1>{error ? 'Could not load the board' : 'Task Board'}</h1>
        <p>{message}</p>
        {error && !isFirebaseBackend ? (
          <p className="splash-hint">
            Start the API with <code>npm run dev</code> from the <code>taskboard</code> folder.
          </p>
        ) : null}
        {error && isFirebaseBackend ? (
          <p className="splash-hint">
            Check that Cloud Firestore is enabled and <code>firestore.rules</code> is deployed.
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Inner shell — runs only once board and settings are loaded. */
const PENDING_INVITE_KEY = 'taskboard.pendingInvite';

function readAndPersistInviteParam(): string | null {
  const fromUrl = new URLSearchParams(window.location.search).get('invite');
  if (fromUrl) {
    try {
      window.sessionStorage.setItem(PENDING_INVITE_KEY, fromUrl);
    } catch {
      /* ignore private-mode storage failures */
    }
    const url = new URL(window.location.href);
    url.searchParams.delete('invite');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    return fromUrl;
  }
  try {
    return window.sessionStorage.getItem(PENDING_INVITE_KEY);
  } catch {
    return null;
  }
}

function clearPendingInvite(): void {
  try {
    window.sessionStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    /* ignore */
  }
}

function Shell() {
  const store = useBoardStore();
  const ui = useUi();
  const ws = useWorkspaces();
  const { user } = useAuth();
  const notify = useToast();
  const [view, setView] = useState<View>('board');
  const [invitePromptId, setInvitePromptId] = useState<string | null>(() =>
    readAndPersistInviteParam(),
  );
  const [inviteModal, setInviteModal] = useState<PendingInvite | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);

  useEffect(() => {
    if (!invitePromptId || !isFirebaseBackend || ws.loading) return;

    if (user?.isAnonymous) {
      notify('Sign in with your invited email to accept this workspace invitation', 'error');
      setInvitePromptId(null);
      return;
    }

    clearPendingInvite();
    setInvitePromptId(null);

    if (ws.workspaces.some((w) => w.id === invitePromptId)) {
      ws.select(invitePromptId);
      return;
    }

    const matched = ws.invites.find((i) => i.workspaceId === invitePromptId);
    if (matched) {
      setInviteModal(matched);
      return;
    }

    notify('No pending invitation found for your signed-in email', 'error');
  }, [invitePromptId, ws, user?.isAnonymous, notify]);

  const board = store.board!;
  const settings = store.settings!;
  const visible = filterStories(board, ui.filters);
  const canEdit = store.canEdit;

  const hotkeys = useMemo<Hotkey[]>(
    () => [
      { key: 'n', description: 'New story', run: () => canEdit && ui.openStoryEditor({}) },
      {
        key: 't',
        description: 'New task in the first visible story',
        run: () => {
          if (!canEdit) return;
          const target = visible[0] ?? board.stories[0];
          if (target) ui.openTaskEditor({ storyId: target.id });
        },
      },
      {
        key: '/',
        description: 'Focus search',
        run: () => document.getElementById('board-search')?.focus(),
      },
      { key: 'b', description: 'Go to Board', run: () => setView('board') },
      { key: 'k', description: 'Go to Tasks (simple list)', run: () => setView('tasks') },
      { key: 'w', description: 'Go to Whiteboard', run: () => setView('whiteboard') },
      { key: 'g', description: 'Go to Insights (graph)', run: () => setView('insights') },
      { key: ',', description: 'Go to Settings', run: () => setView('settings') },
      { key: 'p', description: 'Manage projects', run: () => ui.setProjectEditorOpen(true) },
      { key: 'l', description: 'Manage tags (labels)', run: () => ui.setTagEditorOpen(true) },
      {
        key: 'e',
        description: 'Expand all task lists',
        run: () => ui.setAllExpanded(board.stories.map((s) => s.id), true),
      },
      { key: 'c', description: 'Collapse all task lists', run: () => ui.setAllExpanded([], false) },
      { key: 'x', description: 'Clear all filters', run: ui.clearFilters },
      {
        key: 'Escape',
        description: 'Close dialogs',
        run: () => {
          ui.closeDetail();
          ui.closeStoryEditor();
          ui.closeTaskEditor();
          ui.setProjectEditorOpen(false);
          ui.setTagEditorOpen(false);
          ui.setMembersOpen(false);
          ui.setWorkspaceManagerOpen(false);
          ui.setAccountOpen(false);
        },
      },
    ],
    [ui, visible, board.stories, canEdit],
  );

  // Suspend board single-key shortcuts while using the Whiteboard canvas so
  // canvas tool hotkeys (p=pen, t=text, e=eraser, l=line, etc.) work cleanly.
  useHotkeys(hotkeys, settings.shortcuts.enabled && view !== 'whiteboard');

  return (
    <div className="app">
      <Sidebar
        view={view}
        onNavigate={setView}
        profile={settings.profile}
        workspaceName={ws.active?.name}
        counts={{
          stories: board.stories.length,
          tasks: board.tasks.length,
          projects: board.projects.length,
          tags: board.tags.length,
        }}
        showMembers={Boolean(store.source?.capabilities.workspaces)}
        memberCount={ws.active?.memberCount}
        inviteCount={ws.invites.length}
        onOpenProjects={() => ui.setProjectEditorOpen(true)}
        onOpenTags={() => ui.setTagEditorOpen(true)}
        onOpenMembers={() => ui.setMembersOpen(true)}
        onReload={store.saveNow}
      />

      <div className="main">
        <TopBar
          title={VIEW_META[view].title}
          subtitle={VIEW_META[view].subtitle}
          profile={settings.profile}
          saveState={store.saveState}
          saveErrors={store.saveErrors}
          onOpenSettings={() => setView('settings')}
          actions={
            view === 'board' || view === 'tasks' ? (
              <>
                <button className="primary" onClick={() => ui.openStoryEditor({})}>
                  + Story
                </button>
                <button className="ghost" onClick={() => ui.setProjectEditorOpen(true)}>
                  Projects
                </button>
                <button className="ghost" onClick={() => ui.setTagEditorOpen(true)}>
                  Tags
                </button>
              </>
            ) : null
          }
        />

        <main className={`content${view === 'whiteboard' ? ' content-fullbleed' : ''}`}>
          {view === 'board' ? (
            <>
              <BoardView />
              {settings.board.showStats ? (
                <section className="board-stats">
                  <h3 className="label">Overview</h3>
                  <StatsPanel board={board} stories={visible} />
                </section>
              ) : null}
            </>
          ) : null}

          {view === 'tasks' ? <StoryListView /> : null}
          {view === 'whiteboard' ? <WhiteboardView /> : null}
          {view === 'insights' ? <InsightsView /> : null}
          {view === 'settings' ? <SettingsPage hotkeys={hotkeys} /> : null}
        </main>
      </div>

      <BottomNav view={view} onNavigate={setView} />

      {/* Dialogs are mounted once, at the top level. */}
      {ui.detailStoryId ? <StoryDetailModal /> : null}
      {ui.storyEditor ? <StoryEditor /> : null}
      {ui.taskEditor ? <TaskEditor /> : null}
      {ui.projectEditorOpen ? <ProjectEditor /> : null}
      {ui.tagEditorOpen ? <TagEditor /> : null}
      {ui.membersOpen ? <MembersDialog /> : null}
      {ui.workspaceManagerOpen ? <WorkspaceManager /> : null}
      {ui.accountOpen ? <AccountDialog /> : null}
      {inviteModal ? (
        <Modal
          open
          size="md"
          title="Workspace invitation"
          onClose={() => setInviteModal(null)}
          footer={
            <>
              <button
                className="ghost"
                disabled={inviteBusy}
                onClick={() => setInviteModal(null)}
              >
                Later
              </button>
              <button
                className="ghost"
                disabled={inviteBusy}
                onClick={() => {
                  setInviteBusy(true);
                  void ws
                    .declineInvite(inviteModal.workspaceId)
                    .then(() => {
                      notify('Invitation dismissed');
                      setInviteModal(null);
                    })
                    .catch((err) => notify(String(err), 'error'))
                    .finally(() => setInviteBusy(false));
                }}
              >
                Decline
              </button>
              <button
                className="primary"
                disabled={inviteBusy}
                onClick={() => {
                  setInviteBusy(true);
                  void ws
                    .acceptInvite(inviteModal.workspaceId)
                    .then(() => {
                      notify(`Joined “${inviteModal.workspaceName}”`);
                      setInviteModal(null);
                    })
                    .catch((err) => notify(String(err), 'error'))
                    .finally(() => setInviteBusy(false));
                }}
              >
                {inviteBusy ? 'Joining…' : `Join as ${inviteModal.role}`}
              </button>
            </>
          }
        >
          <p style={{ margin: 0, lineHeight: 1.5 }}>
            You were invited to join <strong>{inviteModal.workspaceName}</strong> as{' '}
            <strong>{inviteModal.role}</strong>
            {inviteModal.invitedBy ? ` by ${inviteModal.invitedBy}` : ''}.
          </p>
        </Modal>
      ) : null}
    </div>
  );
}

export function App() {
  const { loading, loadError, board, settings } = useBoardStore();
  const auth = useAuth();
  const workspaces = useWorkspaces();

  useEffect(() => {
    if (isFirebaseBackend) readAndPersistInviteParam();
  }, []);

  if (!backendReady()) return <SetupScreen />;

  if (auth.initializing) return <Splash message="Checking your session…" />;
  if (!auth.user) return <LoginScreen />;

  if (workspaces.loading) return <Splash message="Opening your workspaces…" />;
  if (workspaces.error) return <Splash message={workspaces.error} error />;
  if (isFirebaseBackend && !workspaces.active) {
    return <Splash message="No workspace selected." error />;
  }

  if (loading) return <Splash message="Loading your board…" />;
  if (loadError) return <Splash message={loadError} error />;
  if (!board || !settings) return <Splash message="No data available" error />;

  return (
    <UiProvider>
      <Shell />
    </UiProvider>
  );
}
