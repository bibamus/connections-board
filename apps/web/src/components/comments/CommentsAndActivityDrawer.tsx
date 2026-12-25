import { useMemo } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import {
  Activity,
  CheckCircle2,
  GitCommitHorizontal,
  MapPin,
  MessageSquare,
  RotateCcw,
  User,
  X,
} from 'lucide-react';
import {
  type CommentThread,
  type GraphEventEntry,
  canCommentOnGraph,
  commentBodyToPlainText,
} from '@connections/shared';
import { useGraphStore } from '../../store/graphStore.js';
import { useCommentsStore } from '../../store/commentsStore.js';
import { useHistoryStore } from '../../store/historyStore.js';
import { realtimeClient } from '../../realtime/socketClient.js';
import {
  CommentThreadCard,
  formatRelativeTime,
  getThreadAnchorLabel,
} from './CommentThreadCard.js';
import ui from '../ui.module.css';
import styles from './Comments.module.css';

interface CommentsAndActivityDrawerProps {
  onFocusPerson: (personId: string) => void;
  onFocusConnection: (connectionId: string) => void;
  onFocusThread: (threadId: string) => void;
}

interface ActivityFeedItem {
  id: string;
  kind: 'edit' | 'comment';
  actorName: string;
  actorColor: string;
  summary: string;
  createdAt: string;
  targetPersonId?: string;
  targetConnectionId?: string;
  targetThreadId?: string;
}

function extractTargetFromEvent(event: GraphEventEntry): {
  personId?: string;
  connectionId?: string;
} {
  if (!event.entityKey) return {};
  const [kind, id] = event.entityKey.split(':');
  if (kind === 'person' && id) return { personId: id };
  if (kind === 'connection' && id) return { connectionId: id };
  return {};
}

export function CommentsAndActivityDrawer({
  onFocusPerson,
  onFocusConnection,
  onFocusThread,
}: CommentsAndActivityDrawerProps) {
  const graph = useGraphStore((s) => s.graph);
  const drawerOpen = useCommentsStore((s) => s.drawerOpen);
  const closeDrawer = useCommentsStore((s) => s.closeDrawer);
  const drawerTab = useCommentsStore((s) => s.drawerTab);
  const setDrawerTab = useCommentsStore((s) => s.setDrawerTab);
  const threadFilter = useCommentsStore((s) => s.threadFilter);
  const setThreadFilter = useCommentsStore((s) => s.setThreadFilter);
  const threads = useCommentsStore((s) => s.threads);
  const loadingThreads = useCommentsStore((s) => s.loadingThreads);
  const activeThreadId = useCommentsStore((s) => s.activeThreadId);
  const openThreadPopover = useCommentsStore((s) => s.openThreadPopover);

  const historyEvents = useHistoryStore((s) => s.events);
  const loadingHistory = useHistoryStore((s) => s.loading);

  const peopleById = useMemo(
    () => new Map((graph?.people ?? []).map((p) => [p.id, p])),
    [graph?.people],
  );
  const connById = useMemo(
    () => new Map((graph?.connections ?? []).map((c) => [c.id, c])),
    [graph?.connections],
  );
  const typesById = useMemo(
    () => new Map((graph?.connectionTypes ?? []).map((t) => [t.id, t])),
    [graph?.connectionTypes],
  );

  const filteredThreads = useMemo(() => {
    const list =
      threadFilter === 'all' ? threads : threads.filter((t) => t.status === threadFilter);
    return [...list].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
  }, [threads, threadFilter]);

  const openCount = useMemo(
    () => threads.filter((t) => t.status === 'open').length,
    [threads],
  );
  const resolvedCount = threads.length - openCount;

  const activityItems = useMemo<ActivityFeedItem[]>(() => {
    const items: ActivityFeedItem[] = [];

    for (const ev of historyEvents) {
      const target = extractTargetFromEvent(ev);
      items.push({
        id: `ev:${ev.id}`,
        kind: 'edit',
        actorName: ev.actorName,
        actorColor: ev.actorColor,
        summary: ev.summary,
        createdAt: ev.createdAt,
        targetPersonId: target.personId,
        targetConnectionId: target.connectionId,
      });
    }

    for (const thread of threads) {
      const anchor = getThreadAnchorLabel(thread, peopleById, connById, typesById);
      thread.comments.forEach((c, idx) => {
        const snippet = commentBodyToPlainText(c.body, 110);
        items.push({
          id: `cm:${c.id}`,
          kind: 'comment',
          actorName: c.authorName,
          actorColor: c.authorColor,
          summary:
            idx === 0
              ? `Commented on ${anchor}: "${snippet}"`
              : `Replied on ${anchor}: "${snippet}"`,
          createdAt: c.createdAt,
          targetThreadId: thread.id,
        });
      });
    }

    items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return items.slice(0, 120);
  }, [historyEvents, threads, peopleById, connById, typesById]);

  if (!drawerOpen || !graph) return null;

  const canComment = canCommentOnGraph(graph.currentUserRole);
  const expandedThread: CommentThread | null = activeThreadId
    ? filteredThreads.find((t) => t.id === activeThreadId) ?? null
    : null;

  return (
    <aside className={styles.drawer} aria-label="Comments and Activity">
      <div className={styles.drawerHeader}>
        <div className={styles.drawerTitle}>
          <MessageSquare size={16} style={{ color: 'var(--accent)' }} />
          <span>Discussion &amp; Activity</span>
        </div>
        <button
          type="button"
          className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
          onClick={closeDrawer}
          aria-label="Close drawer"
        >
          <X size={16} />
        </button>
      </div>

      <Tabs.Root
        className={styles.tabsRoot}
        value={drawerTab}
        onValueChange={(v) => setDrawerTab(graph.id, v as 'comments' | 'activity')}
      >
        <Tabs.List className={styles.tabsList}>
          <Tabs.Trigger className={styles.tabTrigger} value="comments">
            <MessageSquare size={13} /> Comments ({openCount})
          </Tabs.Trigger>
          <Tabs.Trigger className={styles.tabTrigger} value="activity">
            <Activity size={13} /> Activity Feed
          </Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content className={styles.tabContent} value="comments">
          <div className={styles.subFilterRow}>
            <button
              type="button"
              className={`${styles.subFilterBtn} ${
                threadFilter === 'open' ? styles.subFilterBtnActive : ''
              }`}
              onClick={() => setThreadFilter('open')}
            >
              Open ({openCount})
            </button>
            <button
              type="button"
              className={`${styles.subFilterBtn} ${
                threadFilter === 'resolved' ? styles.subFilterBtnActive : ''
              }`}
              onClick={() => setThreadFilter('resolved')}
            >
              Resolved ({resolvedCount})
            </button>
            <button
              type="button"
              className={`${styles.subFilterBtn} ${
                threadFilter === 'all' ? styles.subFilterBtnActive : ''
              }`}
              onClick={() => setThreadFilter('all')}
            >
              All ({threads.length})
            </button>
          </div>

          <div className={styles.drawerBody}>
            {loadingThreads ? (
              <div className={styles.emptyState}>Loading comment threads...</div>
            ) : filteredThreads.length === 0 ? (
              <div className={styles.emptyState}>
                <MessageSquare size={22} style={{ opacity: 0.45 }} />
                <span>
                  {threadFilter === 'open'
                    ? 'No open threads yet. Press C or pick the Comment tool to drop a comment anywhere.'
                    : 'No matching threads.'}
                </span>
              </div>
            ) : (
              filteredThreads.map((thread) => {
                const isSelected = expandedThread?.id === thread.id;
                const firstComment = thread.comments[0];
                const anchorLabel = getThreadAnchorLabel(thread, peopleById, connById, typesById);
                const AnchorIcon =
                  thread.anchorType === 'person'
                    ? User
                    : thread.anchorType === 'connection'
                      ? GitCommitHorizontal
                      : MapPin;

                if (isSelected) {
                  return (
                    <div
                      key={thread.id}
                      className={`${styles.threadSummaryCard} ${styles.threadSummaryCardActive}`}
                      style={{ cursor: 'default' }}
                    >
                      <CommentThreadCard
                        thread={thread}
                        onFocusAnchor={() => onFocusThread(thread.id)}
                        onFocusPerson={onFocusPerson}
                      />
                    </div>
                  );
                }

                return (
                  <div
                    key={thread.id}
                    className={styles.threadSummaryCard}
                    onClick={() => {
                      openThreadPopover(thread.id);
                      onFocusThread(thread.id);
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openThreadPopover(thread.id);
                        onFocusThread(thread.id);
                      }
                    }}
                  >
                    <div className={ui.rowBetween}>
                      <div
                        className={ui.row}
                        style={{ gap: 6, fontSize: 12, fontWeight: 700, minWidth: 0 }}
                      >
                        <AnchorIcon size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                        <span className={styles.anchorLabelText}>{anchorLabel}</span>
                      </div>
                      <div className={ui.row} style={{ gap: 5, flexShrink: 0 }}>
                        <span className={ui.badge}>
                          {thread.comments.length}{' '}
                          {thread.comments.length === 1 ? 'msg' : 'msgs'}
                        </span>
                        {canComment && (
                          <button
                            type="button"
                            className={styles.tinyIconBtn}
                            title={thread.status === 'open' ? 'Resolve thread' : 'Reopen thread'}
                            onClick={(e) => {
                              e.stopPropagation();
                              void realtimeClient.updateThread(thread.id, {
                                status: thread.status === 'open' ? 'resolved' : 'open',
                              });
                            }}
                          >
                            {thread.status === 'open' ? (
                              <CheckCircle2 size={13} />
                            ) : (
                              <RotateCcw size={13} />
                            )}
                          </button>
                        )}
                      </div>
                    </div>

                    {firstComment && (
                      <div className={styles.activityText}>
                        <strong>{firstComment.authorName}:</strong>{' '}
                        {commentBodyToPlainText(firstComment.body, 110)}
                      </div>
                    )}

                    <div className={ui.rowBetween} style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      <span>{formatRelativeTime(thread.updatedAt)}</span>
                      {thread.status === 'resolved' && (
                        <span style={{ color: 'var(--success)', fontWeight: 600 }}>Resolved</span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </Tabs.Content>

        <Tabs.Content className={styles.tabContent} value="activity">
          <div className={styles.drawerBody}>
            {loadingHistory && activityItems.length === 0 ? (
              <div className={styles.emptyState}>Loading activity feed...</div>
            ) : activityItems.length === 0 ? (
              <div className={styles.emptyState}>
                <Activity size={22} style={{ opacity: 0.45 }} />
                <span>No graph edits or comments yet.</span>
              </div>
            ) : (
              activityItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.activityCard}
                  onClick={() => {
                    if (item.targetThreadId) {
                      openThreadPopover(item.targetThreadId);
                      onFocusThread(item.targetThreadId);
                    } else if (item.targetPersonId && peopleById.has(item.targetPersonId)) {
                      useGraphStore.getState().selectPerson(item.targetPersonId);
                      onFocusPerson(item.targetPersonId);
                    } else if (item.targetConnectionId && connById.has(item.targetConnectionId)) {
                      useGraphStore.getState().selectConnection(item.targetConnectionId);
                      onFocusConnection(item.targetConnectionId);
                    }
                  }}
                >
                  <div className={styles.activityTop}>
                    <span className={styles.activityActor}>
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          background: item.actorColor,
                          flexShrink: 0,
                        }}
                      />
                      <span className={styles.anchorLabelText}>{item.actorName}</span>
                    </span>
                    <div className={ui.row} style={{ gap: 5, flexShrink: 0 }}>
                      <span
                        className={`${styles.activityKindBadge} ${
                          item.kind === 'comment' ? styles.activityKindComment : ''
                        }`}
                      >
                        {item.kind === 'comment' ? 'Comment' : 'Edit'}
                      </span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                        {formatRelativeTime(item.createdAt)}
                      </span>
                    </div>
                  </div>
                  <div className={styles.activityText}>{item.summary}</div>
                </button>
              ))
            )}
          </div>
        </Tabs.Content>
      </Tabs.Root>
    </aside>
  );
}
