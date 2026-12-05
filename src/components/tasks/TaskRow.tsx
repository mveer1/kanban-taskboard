import type { Task } from '@/types/board';
import { useBoardStore } from '@/store/BoardContext';
import { useUi } from '@/store/UiContext';
import { useTaskMenu } from '@/components/cards/useItemMenus';
import { StatusToggle } from '@/components/ui/StatusToggle';
import { DueChip, EstimateChip, PriorityChip, TagList } from '@/components/ui/Badges';
import './TaskRow.css';

export function TaskRow({ task }: { task: Task }) {
  const { advanceTask, canEdit } = useBoardStore();
  const ui = useUi();
  const { openTaskMenu, requestDeleteTask } = useTaskMenu();
  const noteCount = task.notes?.length ?? 0;
  const attachmentCount = task.attachments?.length ?? 0;

  return (
    <div
      className={`task-row${task.status === 'done' ? ' done' : ''}`}
      // Stops at the row, so right-clicking a task does not also open the
      // parent story card's menu — see `show` in ContextMenu.tsx.
      onContextMenu={(e) => openTaskMenu(e, task)}
    >
      <StatusToggle status={task.status} onAdvance={(s) => advanceTask(task.id, s)} />

      <div className="task-main">
        <div className="task-title">{task.title}</div>
        {task.description ? <div className="task-desc">{task.description}</div> : null}

        <div className="row wrap task-meta">
          <PriorityChip priority={task.priority} />
          <TagList tags={task.tags} max={2} />
          <EstimateChip estimate={task.estimate} />
          <DueChip due={task.due} status={task.status} />
          {noteCount > 0 ? (
            <span className="tag-soft">
              {noteCount} note{noteCount > 1 ? 's' : ''}
            </span>
          ) : null}
          {attachmentCount > 0 ? (
            <button
              type="button"
              className="tag-soft"
              style={{ cursor: 'pointer' }}
              title={`${attachmentCount} file${attachmentCount > 1 ? 's' : ''} attached — click to view`}
              onClick={() => ui.openTaskEditor({ taskId: task.id, storyId: task.storyId })}
            >
              📎 {attachmentCount}
            </button>
          ) : null}
        </div>
      </div>

      {canEdit ? (
        <>
          <button
            className="icon"
            title="Edit task"
            onClick={() => ui.openTaskEditor({ taskId: task.id, storyId: task.storyId })}
          >
            ✎
          </button>
          <button
            className="icon"
            title="Delete task"
            onClick={() => void requestDeleteTask(task)}
          >
            ✕
          </button>
        </>
      ) : null}
    </div>
  );
}
