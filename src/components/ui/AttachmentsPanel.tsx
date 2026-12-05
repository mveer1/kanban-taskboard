import { useRef, useState } from 'react';
import type { Attachment } from '@/types/board';
import { MAX_ATTACHMENT_BYTES } from '@/data/types';
import { useBoardStore } from '@/store/BoardContext';
import { useToast } from '@/components/ui/Toast';
import './AttachmentsPanel.css';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fileIcon(mimeType: string, name: string): string {
  const lower = name.toLowerCase();
  if (mimeType.startsWith('image/')) return '🖼';
  if (mimeType === 'application/pdf' || lower.endsWith('.pdf')) return '📄';
  if (
    mimeType.startsWith('text/') ||
    /\.(md|txt|json|csv|ya?ml|ts|tsx|js|jsx|py|sh|css|html)$/.test(lower)
  ) {
    return '📝';
  }
  if (/\.(zip|tar|gz|7z|rar)$/.test(lower)) return '🗜';
  if (/\.(xlsx?|csv|numbers)$/.test(lower)) return '📊';
  return '📎';
}

function canPreviewInline(mimeType: string): boolean {
  return (
    mimeType.startsWith('image/') ||
    mimeType === 'application/pdf' ||
    mimeType.startsWith('text/')
  );
}

interface AttachmentsPanelProps {
  attachments: Attachment[];
  /** Called after each file finishes uploading. */
  onAdd?: (attachment: Attachment) => void;
  /** Called when the user clicks remove on an attachment. */
  onRemove?: (attachment: Attachment) => void;
  /** Disables uploading and removing (e.g. for workspace viewers). */
  readOnly?: boolean;
  /** Compact variant for editors inside modals. */
  compact?: boolean;
}

/**
 * Reusable attachment manager for stories and tasks.
 *
 * Supports drag-and-drop and click-to-browse uploads, inline browser preview
 * (for images, PDFs, and text), one-click download, and removal. Binary I/O
 * goes exclusively through `BoardContext` -> `DataSource`.
 */
export function AttachmentsPanel({
  attachments,
  onAdd,
  onRemove,
  readOnly = false,
  compact = false,
}: AttachmentsPanelProps) {
  const { uploadAttachment, downloadAttachment } = useBoardStore();
  const notify = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || readOnly || !onAdd) return;
    const files = Array.from(fileList);
    setUploading(true);
    try {
      for (const file of files) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          notify(
            `“${file.name}” exceeds the ${(MAX_ATTACHMENT_BYTES / (1024 * 1024)).toFixed(0)} MB limit`,
            'error',
          );
          continue;
        }
        const meta = await uploadAttachment(file);
        onAdd(meta);
        notify(`Attached “${meta.name}”`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not upload file', 'error');
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const handleOpen = async (att: Attachment, downloadOnly: boolean) => {
    setBusyId(att.id);
    try {
      const blob = await downloadAttachment(att);
      const url = URL.createObjectURL(blob);
      if (!downloadOnly && canPreviewInline(att.mimeType)) {
        window.open(url, '_blank', 'noopener,noreferrer');
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = att.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not download file', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={`att-panel${compact ? ' compact' : ''}`}>
      {attachments.length === 0 ? (
        <div className="att-empty">No files attached yet.</div>
      ) : (
        <ul className="att-list">
          {attachments.map((att) => {
            const busy = busyId === att.id;
            const previewable = canPreviewInline(att.mimeType);
            return (
              <li className="att-item" key={att.id}>
                <span className="att-icon" aria-hidden="true">
                  {fileIcon(att.mimeType, att.name)}
                </span>

                <button
                  type="button"
                  className="att-info"
                  disabled={busy}
                  title={previewable ? `Open ${att.name}` : `Download ${att.name}`}
                  onClick={() => void handleOpen(att, !previewable)}
                >
                  <span className="att-name">{att.name}</span>
                  <span className="att-meta mono">
                    {formatBytes(att.size)} · {att.addedAt}
                  </span>
                </button>

                <div className="att-actions">
                  <button
                    type="button"
                    className="icon"
                    disabled={busy}
                    title={`Download ${att.name}`}
                    onClick={() => void handleOpen(att, true)}
                  >
                    {busy ? '…' : '↓'}
                  </button>
                  {!readOnly && onRemove ? (
                    <button
                      type="button"
                      className="icon"
                      disabled={busy}
                      title={`Remove ${att.name}`}
                      onClick={() => onRemove(att)}
                    >
                      ✕
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!readOnly && onAdd ? (
        <div
          className={`att-dropzone${dragging ? ' dragging' : ''}${uploading ? ' uploading' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploading) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!uploading) void handleFiles(e.dataTransfer.files);
          }}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            className="att-input"
            disabled={uploading}
            onChange={(e) => void handleFiles(e.target.files)}
          />
          <button
            type="button"
            className="tiny"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? 'Uploading…' : '+ Attach file'}
          </button>
          <span className="att-hint">
            or drop files here · max {(MAX_ATTACHMENT_BYTES / (1024 * 1024)).toFixed(0)} MB each
          </span>
        </div>
      ) : null}
    </div>
  );
}
