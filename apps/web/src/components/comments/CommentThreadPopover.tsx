import { MapPin, MessageSquarePlus, X } from 'lucide-react';
import { canCommentOnGraph } from '@connections/shared';
import { useGraphStore } from '../../store/graphStore.js';
import { useCommentsStore } from '../../store/commentsStore.js';
import { realtimeClient } from '../../realtime/socketClient.js';
import { CommentComposer } from './CommentComposer.js';
import { CommentThreadCard } from './CommentThreadCard.js';
import ui from '../ui.module.css';
import styles from './Comments.module.css';

interface CommentThreadPopoverProps {
  screenPosition: { x: number; y: number } | null;
  containerSize: { width: number; height: number };
  onFocusPerson: (personId: string) => void;
  onFocusThread: (threadId: string) => void;
}

export function CommentThreadPopover({
  screenPosition,
  containerSize,
  onFocusPerson,
  onFocusThread,
}: CommentThreadPopoverProps) {
  const graph = useGraphStore((s) => s.graph);
  const threads = useCommentsStore((s) => s.threads);
  const activeThreadId = useCommentsStore((s) => s.activeThreadId);
  const draftAnchor = useCommentsStore((s) => s.draftAnchor);
  const closePopover = useCommentsStore((s) => s.closePopover);
  const openThreadPopover = useCommentsStore((s) => s.openThreadPopover);
  const setActiveTool = useGraphStore((s) => s.setActiveTool);

  if (!graph || !screenPosition) return null;

  const activeThread = activeThreadId
    ? threads.find((t) => t.id === activeThreadId) ?? null
    : null;

  if (!activeThread && !draftAnchor) return null;

  const popoverW = 320;
  const popoverH = activeThread ? 360 : 195;
  const rawLeft = screenPosition.x + 18;
  const left =
    rawLeft + popoverW <= containerSize.width - 12
      ? Math.max(12, rawLeft)
      : Math.max(12, screenPosition.x - popoverW - 18);
  const top = Math.max(
    12,
    Math.min(containerSize.height - popoverH - 12, screenPosition.y - 24),
  );

  if (activeThread) {
    return (
      <div
        className={styles.floatingPopover}
        style={{ left, top }}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <CommentThreadCard
          thread={activeThread}
          onClose={closePopover}
          onFocusAnchor={() => onFocusThread(activeThread.id)}
          onFocusPerson={onFocusPerson}
        />
      </div>
    );
  }

  if (draftAnchor && canCommentOnGraph(graph.currentUserRole)) {
    let draftLabel = 'Canvas Note';
    if (draftAnchor.anchorType === 'person') {
      const p = graph.people.find((item) => item.id === draftAnchor.personId);
      draftLabel = p ? `Comment on ${p.name}` : 'Comment on Person';
    } else if (draftAnchor.anchorType === 'connection') {
      const c = graph.connections.find((item) => item.id === draftAnchor.connectionId);
      if (c) {
        const src = graph.people.find((p) => p.id === c.sourcePersonId)?.name ?? 'Unknown';
        const tgt = graph.people.find((p) => p.id === c.targetPersonId)?.name ?? 'Unknown';
        draftLabel = `Comment on ${src} ↔ ${tgt}`;
      } else {
        draftLabel = 'Comment on Connection';
      }
    }

    return (
      <div
        className={styles.floatingPopover}
        style={{ left, top }}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className={styles.threadHeader}>
          <div className={ui.row} style={{ gap: 6, fontSize: 12.5, fontWeight: 700, minWidth: 0 }}>
            {draftAnchor.anchorType === 'canvas' ? (
              <MapPin size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            ) : (
              <MessageSquarePlus size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            )}
            <span className={styles.anchorLabelText}>{draftLabel}</span>
          </div>
          <button
            type="button"
            className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
            style={{ width: 26, height: 26 }}
            onClick={closePopover}
            aria-label="Cancel new comment"
          >
            <X size={14} />
          </button>
        </div>

        <CommentComposer
          autoFocus
          placeholder="Start a discussion... (@mention or #person)"
          submitLabel="Comment"
          onCancel={closePopover}
          onSubmit={async (body) => {
            const created = await realtimeClient.createThread({
              ...draftAnchor,
              body,
            });
            if (created) {
              openThreadPopover(created.id);
              setActiveTool('select');
              return true;
            }
            return false;
          }}
        />
      </div>
    );
  }

  return null;
}
