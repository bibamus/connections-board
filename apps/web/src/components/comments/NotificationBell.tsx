import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Bell, CheckCheck, MessageSquare, Shield, UserPlus } from 'lucide-react';
import type { Notification } from '@connections/shared';
import { useAuthStore } from '../../store/authStore.js';
import { useCommentsStore } from '../../store/commentsStore.js';
import { useGraphStore } from '../../store/graphStore.js';
import { formatRelativeTime } from './CommentThreadCard.js';
import ui from '../ui.module.css';
import styles from './Comments.module.css';

interface NotificationBellProps {
  onNavigate?: (path: string) => void;
  onFocusThread?: (threadId: string) => void;
}

export function NotificationBell({ onNavigate, onFocusThread }: NotificationBellProps) {
  const user = useAuthStore((s) => s.user);
  const graph = useGraphStore((s) => s.graph);
  const notifications = useCommentsStore((s) => s.notifications);
  const unreadCount = useCommentsStore((s) => s.unreadCount);
  const markNotificationsRead = useCommentsStore((s) => s.markNotificationsRead);
  const openThreadPopover = useCommentsStore((s) => s.openThreadPopover);
  const setPendingFocusThreadId = useCommentsStore((s) => s.setPendingFocusThreadId);

  const [open, setOpen] = useState(false);

  if (!user) return null;

  const handleClickNotification = async (notif: Notification) => {
    setOpen(false);
    if (!notif.readAt) {
      void markNotificationsRead([notif.id]);
    }

    const threadId = notif.payload.threadId;
    if (graph && graph.id === notif.graphId) {
      if (threadId) {
        openThreadPopover(threadId);
        onFocusThread?.(threadId);
      }
      return;
    }

    if (notif.payload.graphSlug && onNavigate) {
      if (threadId) {
        setPendingFocusThreadId(threadId);
      }
      onNavigate(`/g/${encodeURIComponent(notif.payload.graphSlug)}`);
    }
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`${ui.btn} ${ui.btnIcon} ${styles.bellBtn}`}
          title={unreadCount > 0 ? `${unreadCount} unread notifications` : 'Notifications'}
          aria-label="Notifications"
        >
          <Bell size={15} />
          {unreadCount > 0 && (
            <span className={styles.unreadBadge}>
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={ui.popoverContent} sideOffset={8} align="end">
          <div className={styles.notifPopover}>
            <div className={ui.rowBetween}>
              <strong style={{ fontSize: 13 }}>Notifications</strong>
              {unreadCount > 0 && (
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                  onClick={() => void markNotificationsRead()}
                >
                  <CheckCheck size={13} /> Mark all read
                </button>
              )}
            </div>

            {notifications.length === 0 ? (
              <div className={styles.emptyState} style={{ padding: '24px 12px' }}>
                <Bell size={20} style={{ opacity: 0.4 }} />
                <span>No notifications yet. Mentions and replies will show up here.</span>
              </div>
            ) : (
              <div className={styles.notifList}>
                {notifications.map((n) => {
                  const Icon =
                    n.kind === 'invite'
                      ? UserPlus
                      : n.kind === 'role_changed'
                        ? Shield
                        : MessageSquare;
                  const titleText =
                    n.kind === 'mention'
                      ? `${n.payload.actorName} mentioned you`
                      : n.kind === 'thread_reply'
                        ? `${n.payload.actorName} replied in a thread`
                        : n.kind === 'invite'
                          ? `${n.payload.actorName} invited you`
                          : `${n.payload.actorName} updated your access`;

                  return (
                    <button
                      key={n.id}
                      type="button"
                      className={`${styles.notifItem} ${
                        !n.readAt ? styles.notifItemUnread : ''
                      }`}
                      onClick={() => void handleClickNotification(n)}
                    >
                      <div className={ui.rowBetween} style={{ fontSize: 12 }}>
                        <span className={ui.row} style={{ gap: 6, fontWeight: 600 }}>
                          <Icon size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                          <span>{titleText}</span>
                        </span>
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {formatRelativeTime(n.createdAt)}
                        </span>
                      </div>
                      <div className={styles.notifSnippet}>{n.payload.snippet}</div>
                      {n.payload.graphName && (
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          in {n.payload.graphName}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
