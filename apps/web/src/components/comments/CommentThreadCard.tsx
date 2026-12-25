import { useState } from 'react';
import {
  CheckCircle2,
  GitCommitHorizontal,
  MapPin,
  Pencil,
  RotateCcw,
  SmilePlus,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  COMMENT_REACTION_EMOJIS,
  type Comment,
  type CommentThread,
  canCommentOnGraph,
  canManageGraphAccess,
} from '@connections/shared';
import { useGraphStore } from '../../store/graphStore.js';
import { useAuthStore } from '../../store/authStore.js';
import { realtimeClient } from '../../realtime/socketClient.js';
import { getInitials } from '../../engine/geometry.js';
import { CommentBody } from './CommentBody.js';
import { CommentComposer } from './CommentComposer.js';
import ui from '../ui.module.css';
import styles from './Comments.module.css';

export function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function getThreadAnchorLabel(
  thread: CommentThread,
  peopleById: Map<string, { name: string }>,
  connectionsById: Map<string, { sourcePersonId: string; targetPersonId: string; typeId: string }>,
  typesById: Map<string, { name: string }>,
): string {
  if (thread.anchorType === 'person' && thread.personId) {
    return peopleById.get(thread.personId)?.name ?? 'Person';
  }
  if (thread.anchorType === 'connection' && thread.connectionId) {
    const conn = connectionsById.get(thread.connectionId);
    if (conn) {
      const src = peopleById.get(conn.sourcePersonId)?.name ?? 'Unknown';
      const tgt = peopleById.get(conn.targetPersonId)?.name ?? 'Unknown';
      const cType = typesById.get(conn.typeId)?.name;
      return cType ? `${src} ↔ ${tgt} (${cType})` : `${src} ↔ ${tgt}`;
    }
    return 'Connection';
  }
  return 'Canvas Note';
}

interface CommentThreadCardProps {
  thread: CommentThread;
  compactHeader?: boolean;
  onClose?: () => void;
  onFocusAnchor?: () => void;
  onFocusPerson?: (personId: string) => void;
}

export function CommentThreadCard({
  thread,
  compactHeader = false,
  onClose,
  onFocusAnchor,
  onFocusPerson,
}: CommentThreadCardProps) {
  const graph = useGraphStore((s) => s.graph);
  const identity = useGraphStore((s) => s.identity);
  const authUser = useAuthStore((s) => s.user);

  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [reactionMenuCommentId, setReactionMenuCommentId] = useState<string | null>(null);

  if (!graph) return null;

  const canComment = canCommentOnGraph(graph.currentUserRole);
  const isOwner = canManageGraphAccess(graph.currentUserRole);
  const myActorKey = authUser
    ? `user:${authUser.id}`
    : identity.clientId
      ? `client:${identity.clientId}`
      : `guest:${identity.name}`;

  const peopleById = new Map(graph.people.map((p) => [p.id, p]));
  const connById = new Map(graph.connections.map((c) => [c.id, c]));
  const typesById = new Map(graph.connectionTypes.map((t) => [t.id, t]));
  const anchorLabel = getThreadAnchorLabel(thread, peopleById, connById, typesById);

  const canModifyComment = (comment: Comment): boolean => {
    if (!canComment) return false;
    if (isOwner) return true;
    if (comment.authorUserId !== null) {
      return authUser?.id === comment.authorUserId;
    }
    return !authUser && comment.authorName === identity.name;
  };

  const AnchorIcon =
    thread.anchorType === 'person'
      ? User
      : thread.anchorType === 'connection'
        ? GitCommitHorizontal
        : MapPin;

  return (
    <div className={styles.threadCard}>
      {!compactHeader && (
        <div className={styles.threadHeader}>
          <button
            type="button"
            className={styles.anchorLabelBtn}
            onClick={onFocusAnchor}
            title={`Focus ${anchorLabel}`}
          >
            <AnchorIcon size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span className={styles.anchorLabelText}>{anchorLabel}</span>
          </button>

          <div className={ui.row} style={{ gap: 4, flexShrink: 0 }}>
            {canComment && (
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSm}`}
                onClick={() =>
                  void realtimeClient.updateThread(thread.id, {
                    status: thread.status === 'open' ? 'resolved' : 'open',
                  })
                }
                title={thread.status === 'open' ? 'Resolve thread' : 'Reopen thread'}
              >
                {thread.status === 'open' ? (
                  <>
                    <CheckCircle2 size={12} /> Resolve
                  </>
                ) : (
                  <>
                    <RotateCcw size={12} /> Reopen
                  </>
                )}
              </button>
            )}
            {onClose && (
              <button
                type="button"
                className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
                style={{ width: 26, height: 26 }}
                onClick={onClose}
                aria-label="Close thread"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>
      )}

      {thread.status === 'resolved' && (
        <div className={styles.resolvedBanner}>
          <span>Resolved thread</span>
          {canComment && compactHeader && (
            <button
              type="button"
              className={`${ui.btn} ${ui.btnSm}`}
              onClick={() => void realtimeClient.updateThread(thread.id, { status: 'open' })}
            >
              <RotateCcw size={11} /> Reopen
            </button>
          )}
        </div>
      )}

      <div className={styles.commentList}>
        {thread.comments.map((comment) => {
          const isEditing = editingCommentId === comment.id;
          const canEdit = canModifyComment(comment);
          const reactionEntries = Object.entries(comment.reactions ?? {}).filter(
            ([, users]) => Array.isArray(users) && users.length > 0,
          );

          return (
            <div key={comment.id} className={styles.commentItem}>
              <div className={styles.commentTop}>
                <div className={styles.commentAuthor}>
                  <span
                    className={styles.authorAvatar}
                    style={{ background: comment.authorColor }}
                  >
                    {getInitials(comment.authorName)}
                  </span>
                  <span className={styles.authorName}>{comment.authorName}</span>
                  <span className={styles.commentMeta}>
                    {formatRelativeTime(comment.createdAt)}
                    {comment.editedAt ? ' · edited' : ''}
                  </span>
                </div>

                {canEdit && !isEditing && (
                  <div className={styles.commentActions}>
                    <button
                      type="button"
                      className={styles.tinyIconBtn}
                      title="Edit comment"
                      onClick={() => setEditingCommentId(comment.id)}
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      type="button"
                      className={`${styles.tinyIconBtn} ${styles.tinyIconBtnDanger}`}
                      title="Delete comment"
                      onClick={() => void realtimeClient.deleteComment(comment.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                )}
              </div>

              {isEditing ? (
                <CommentComposer
                  initialBody={comment.body}
                  submitLabel="Save"
                  autoFocus
                  onCancel={() => setEditingCommentId(null)}
                  onSubmit={async (body) => {
                    const updated = await realtimeClient.updateComment(comment.id, { body });
                    if (updated) {
                      setEditingCommentId(null);
                      return true;
                    }
                    return false;
                  }}
                />
              ) : (
                <>
                  <CommentBody body={comment.body} onFocusPerson={onFocusPerson} />

                  <div className={styles.reactionRow}>
                    {reactionEntries.map(([emoji, actorKeys]) => {
                      const active = actorKeys.includes(myActorKey);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          disabled={!canComment}
                          className={`${styles.reactionPill} ${
                            active ? styles.reactionPillActive : ''
                          }`}
                          onClick={() =>
                            void realtimeClient.updateComment(comment.id, {
                              toggleReaction: emoji,
                            })
                          }
                          title={canComment ? 'Toggle reaction' : undefined}
                        >
                          <span>{emoji}</span>
                          <span>{actorKeys.length}</span>
                        </button>
                      );
                    })}

                    {canComment &&
                      (reactionMenuCommentId === comment.id ? (
                        <div className={styles.reactionPicker}>
                          {COMMENT_REACTION_EMOJIS.map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              className={styles.reactionChoice}
                              onClick={() => {
                                setReactionMenuCommentId(null);
                                void realtimeClient.updateComment(comment.id, {
                                  toggleReaction: emoji,
                                });
                              }}
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <button
                          type="button"
                          className={styles.reactionAddBtn}
                          title="Add reaction"
                          onClick={() => setReactionMenuCommentId(comment.id)}
                        >
                          <SmilePlus size={12} />
                        </button>
                      ))}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {canComment && (
        <CommentComposer
          placeholder="Reply to thread... (@mention or #person)"
          submitLabel="Reply"
          onSubmit={async (body) => {
            const created = await realtimeClient.createComment(thread.id, { body });
            return Boolean(created);
          }}
        />
      )}
    </div>
  );
}
