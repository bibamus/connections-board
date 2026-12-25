import { useMemo, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
  Clock,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  type GraphEventEntry,
  type GraphSnapshotSummary,
  canEditGraph,
} from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { useHistoryStore } from '../store/historyStore.js';
import ui from './ui.module.css';
import styles from './HistoryDrawer.module.css';

interface TimelineGroup {
  id: string;
  latest: GraphEventEntry;
  events: GraphEventEntry[];
  summary: string;
}

function formatRelativeTime(iso: string): string {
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

function groupTimelineEvents(
  events: GraphEventEntry[],
  snapshotRevSet: Set<number>,
): TimelineGroup[] {
  const groups: TimelineGroup[] = [];

  for (const ev of events) {
    const hasSnapshot = snapshotRevSet.has(ev.revision);
    const prev = groups[groups.length - 1];
    const prevHasSnapshot = prev ? snapshotRevSet.has(prev.latest.revision) : false;

    const canMerge =
      prev &&
      !hasSnapshot &&
      !prevHasSnapshot &&
      ev.eventType !== 'graph.restore' &&
      ev.eventType !== 'graph.import' &&
      prev.latest.eventType === ev.eventType &&
      prev.latest.actorName === ev.actorName &&
      prev.latest.clientId === ev.clientId &&
      Math.abs(new Date(prev.latest.createdAt).getTime() - new Date(ev.createdAt).getTime()) <=
        60_000;

    if (canMerge) {
      prev.events.push(ev);
      if (ev.eventType === 'nodes.positions') {
        prev.summary = `${prev.events.length} position updates by ${ev.actorName}`;
      } else {
        prev.summary = `${prev.events.length} ${ev.eventType.replace(/[._]/g, ' ')} actions (${prev.latest.summary})`;
      }
    } else {
      groups.push({
        id: ev.id,
        latest: ev,
        events: [ev],
        summary: ev.summary,
      });
    }
  }

  return groups;
}

export function HistoryDrawer() {
  const graph = useGraphStore((s) => s.graph);
  const drawerOpen = useHistoryStore((s) => s.drawerOpen);
  const closeDrawer = useHistoryStore((s) => s.closeDrawer);
  const filterMode = useHistoryStore((s) => s.filterMode);
  const setFilterMode = useHistoryStore((s) => s.setFilterMode);
  const events = useHistoryStore((s) => s.events);
  const snapshots = useHistoryStore((s) => s.snapshots);
  const nextCursor = useHistoryStore((s) => s.nextCursor);
  const loading = useHistoryStore((s) => s.loading);
  const loadingMore = useHistoryStore((s) => s.loadingMore);
  const loadMore = useHistoryStore((s) => s.loadMore);
  const previewRevision = useHistoryStore((s) => s.previewRevision);
  const enterPreview = useHistoryStore((s) => s.enterPreview);
  const exitPreview = useHistoryStore((s) => s.exitPreview);
  const createSnapshot = useHistoryStore((s) => s.createSnapshot);
  const updateSnapshot = useHistoryStore((s) => s.updateSnapshot);
  const deleteSnapshot = useHistoryStore((s) => s.deleteSnapshot);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [snapLabel, setSnapLabel] = useState('');
  const [snapDesc, setSnapDesc] = useState('');
  const [savingSnap, setSavingSnap] = useState(false);

  const [editingSnapId, setEditingSnapId] = useState<string | null>(null);
  const [editSnapLabel, setEditSnapLabel] = useState('');
  const [editSnapDesc, setEditSnapDesc] = useState('');

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  const snapshotsByRev = useMemo(() => {
    const map = new Map<number, GraphSnapshotSummary[]>();
    for (const s of snapshots) {
      const list = map.get(s.revision) ?? [];
      list.push(s);
      map.set(s.revision, list);
    }
    return map;
  }, [snapshots]);

  const groups = useMemo(() => {
    const revSet = new Set(snapshots.map((s) => s.revision));
    return groupTimelineEvents(events, revSet);
  }, [events, snapshots]);

  if (!drawerOpen || !graph) return null;

  const editable = canEditGraph(graph.currentUserRole);

  const handleCreateSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = snapLabel.trim();
    if (!clean) return;
    setSavingSnap(true);
    const ok = await createSnapshot(graph.id, clean, snapDesc.trim());
    setSavingSnap(false);
    if (ok) {
      setSnapLabel('');
      setSnapDesc('');
      setShowCreateForm(false);
    }
  };

  const handleSaveEditSnapshot = async (snapshotId: string) => {
    const clean = editSnapLabel.trim();
    if (!clean) return;
    const ok = await updateSnapshot(graph.id, snapshotId, {
      label: clean,
      description: editSnapDesc.trim(),
    });
    if (ok) {
      setEditingSnapId(null);
    }
  };

  return (
    <aside className={styles.drawer} aria-label="Version History">
      <div className={styles.header}>
        <div className={styles.headerTitle}>
          <Clock size={16} style={{ color: 'var(--accent)' }} />
          <span>Version History</span>
        </div>
        <div className={ui.row} style={{ gap: 4 }}>
          {editable && (
            <button
              type="button"
              className={`${ui.btn} ${ui.btnSm} ${showCreateForm ? ui.btnActive : ''}`}
              onClick={() => setShowCreateForm((v) => !v)}
              title="Bookmark current revision as a named snapshot"
            >
              <Plus size={13} /> Snapshot
            </button>
          )}
          <button
            type="button"
            className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
            onClick={closeDrawer}
            aria-label="Close history"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {showCreateForm && editable && (
        <form className={styles.snapshotForm} onSubmit={handleCreateSnapshot}>
          <div className={ui.field}>
            <label className={ui.fieldLabel}>Snapshot Name</label>
            <input
              className={ui.input}
              placeholder="e.g. Q1 Org Chart Baseline"
              value={snapLabel}
              onChange={(e) => setSnapLabel(e.target.value)}
              autoFocus
              required
            />
          </div>
          <div className={ui.field}>
            <label className={ui.fieldLabel}>Description (optional)</label>
            <input
              className={ui.input}
              placeholder="Notes about this milestone..."
              value={snapDesc}
              onChange={(e) => setSnapDesc(e.target.value)}
            />
          </div>
          <div className={ui.row} style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnSm}`}
              onClick={() => setShowCreateForm(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
              disabled={savingSnap || !snapLabel.trim()}
            >
              <Bookmark size={12} /> {savingSnap ? 'Saving...' : 'Save Snapshot'}
            </button>
          </div>
        </form>
      )}

      <div className={styles.filterBar}>
        <button
          type="button"
          className={`${styles.filterTab} ${filterMode === 'all' ? styles.filterTabActive : ''}`}
          onClick={() => setFilterMode(graph.id, 'all')}
        >
          All Changes
        </button>
        <button
          type="button"
          className={`${styles.filterTab} ${filterMode === 'snapshots' ? styles.filterTabActive : ''}`}
          onClick={() => setFilterMode(graph.id, 'snapshots')}
        >
          <Bookmark size={12} /> Snapshots ({snapshots.length})
        </button>
      </div>

      <div className={styles.body}>
        {loading ? (
          <div className={styles.empty}>Loading version history...</div>
        ) : filterMode === 'snapshots' ? (
          snapshots.length === 0 ? (
            <div className={styles.empty}>
              <Bookmark size={22} style={{ opacity: 0.45 }} />
              <span>No named snapshots yet.</span>
              {editable && (
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
                  onClick={() => setShowCreateForm(true)}
                >
                  <Plus size={13} /> Save First Snapshot
                </button>
              )}
            </div>
          ) : (
            snapshots.map((snap) => {
              const isPreviewed = previewRevision === snap.revision;
              const isCurrent = snap.revision === graph.revision && previewRevision === null;
              const isEditing = editingSnapId === snap.id;

              return (
                <div
                  key={snap.id}
                  className={`${styles.entryCard} ${styles.entryCardSnapshot} ${
                    isPreviewed ? styles.entryCardActive : ''
                  }`}
                >
                  {isEditing ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <input
                        className={ui.input}
                        value={editSnapLabel}
                        onChange={(e) => setEditSnapLabel(e.target.value)}
                        autoFocus
                      />
                      <input
                        className={ui.input}
                        placeholder="Description..."
                        value={editSnapDesc}
                        onChange={(e) => setEditSnapDesc(e.target.value)}
                      />
                      <div className={ui.row} style={{ justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className={`${ui.btn} ${ui.btnSm}`}
                          onClick={() => setEditingSnapId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
                          onClick={() => void handleSaveEditSnapshot(snap.id)}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className={styles.entryTop}>
                        <button
                          type="button"
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            textAlign: 'left',
                            flex: 1,
                            minWidth: 0,
                            cursor: 'pointer',
                          }}
                          onClick={() =>
                            void enterPreview(graph.id, snap.revision, {
                              label: snap.label,
                              timestamp: snap.createdAt,
                            })
                          }
                        >
                          <div className={styles.snapshotTagText} style={{ color: 'var(--accent)', fontWeight: 700, fontSize: 13 }}>
                            <Bookmark size={13} />
                            <span>{snap.label ?? `Snapshot #${snap.revision}`}</span>
                          </div>
                        </button>
                        <div className={styles.metaRight}>
                          <span className={styles.revBadge}>#{snap.revision}</span>
                          {isCurrent && <span className={styles.currentPill}>Live</span>}
                          {editable && (
                            <>
                              <button
                                type="button"
                                className={styles.iconAction}
                                title="Rename snapshot"
                                onClick={() => {
                                  setEditingSnapId(snap.id);
                                  setEditSnapLabel(snap.label ?? '');
                                  setEditSnapDesc(snap.description ?? '');
                                }}
                              >
                                <Pencil size={12} />
                              </button>
                              <button
                                type="button"
                                className={`${styles.iconAction} ${styles.iconActionDanger}`}
                                title="Delete snapshot"
                                onClick={() => void deleteSnapshot(graph.id, snap.id)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      {snap.description && (
                        <div className={styles.snapshotDesc}>{snap.description}</div>
                      )}
                      <div className={ui.rowBetween} style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        <span>
                          by {snap.createdByName} · {formatRelativeTime(snap.createdAt)}
                        </span>
                        <span>
                          {snap.peopleCount}p · {snap.connectionsCount}c
                        </span>
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )
        ) : (
          <>
            {previewRevision !== null && (
              <button
                type="button"
                className={`${styles.entryCard}`}
                onClick={exitPreview}
                style={{ borderStyle: 'dashed' }}
              >
                <div className={styles.entryTop}>
                  <span className={styles.actorRow}>Current Live State</span>
                  <div className={styles.metaRight}>
                    <span className={styles.revBadge}>#{graph.revision}</span>
                    <span className={styles.currentPill}>Live</span>
                  </div>
                </div>
                <span className={styles.summary}>Click to return to live editing</span>
              </button>
            )}

            {groups.length === 0 ? (
              <div className={styles.empty}>
                <Clock size={22} style={{ opacity: 0.45 }} />
                <span>No edits recorded yet. Changes you make will appear here in real time.</span>
              </div>
            ) : (
              groups.map((group) => {
                const ev = group.latest;
                const revSnaps = snapshotsByRev.get(ev.revision) ?? [];
                const isPreviewed = previewRevision === ev.revision;
                const isCurrent = ev.revision === graph.revision && previewRevision === null;
                const isGrouped = group.events.length > 1;
                const isExpanded = Boolean(expandedGroups[group.id]);

                return (
                  <div
                    key={group.id}
                    className={`${styles.entryCard} ${
                      revSnaps.length > 0 ? styles.entryCardSnapshot : ''
                    } ${isPreviewed ? styles.entryCardActive : ''}`}
                  >
                    <button
                      type="button"
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        textAlign: 'left',
                        width: '100%',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                        cursor: 'pointer',
                      }}
                      onClick={() =>
                        void enterPreview(graph.id, ev.revision, {
                          label: revSnaps[0]?.label ?? ev.summary,
                          timestamp: ev.createdAt,
                        })
                      }
                    >
                      <div className={styles.entryTop}>
                        <span className={styles.actorRow}>
                          <span
                            className={styles.actorDot}
                            style={{ background: ev.actorColor }}
                          />
                          <span className={styles.actorName}>{ev.actorName}</span>
                        </span>
                        <span className={styles.metaRight}>
                          <span>{formatRelativeTime(ev.createdAt)}</span>
                          <span className={styles.revBadge}>#{ev.revision}</span>
                          {isCurrent && <span className={styles.currentPill}>Live</span>}
                        </span>
                      </div>

                      <div className={styles.summary}>{group.summary}</div>
                    </button>

                    {revSnaps.map((snap) => (
                      <div key={snap.id} className={styles.snapshotTag}>
                        <span className={styles.snapshotTagText}>
                          <Bookmark size={12} />
                          <span>{snap.label}</span>
                        </span>
                        {editable && (
                          <button
                            type="button"
                            className={`${styles.iconAction} ${styles.iconActionDanger}`}
                            title="Delete snapshot"
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteSnapshot(graph.id, snap.id);
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    ))}

                    {isGrouped && (
                      <div>
                        <button
                          type="button"
                          className={styles.groupToggle}
                          onClick={() =>
                            setExpandedGroups((prev) => ({
                              ...prev,
                              [group.id]: !prev[group.id],
                            }))
                          }
                        >
                          {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                          {isExpanded
                            ? 'Hide individual steps'
                            : `Show ${group.events.length} grouped steps`}
                        </button>

                        {isExpanded && (
                          <div className={styles.groupChildren}>
                            {group.events.map((child) => (
                              <button
                                key={child.id}
                                type="button"
                                className={`${styles.childRow} ${
                                  previewRevision === child.revision ? styles.childRowActive : ''
                                }`}
                                onClick={() =>
                                  void enterPreview(graph.id, child.revision, {
                                    label: child.summary,
                                    timestamp: child.createdAt,
                                  })
                                }
                              >
                                <span
                                  style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {child.summary}
                                </span>
                                <span className={styles.revBadge}>#{child.revision}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {/* Always offer revision #1 baseline if we reached the bottom */}
            {nextCursor === null && graph.revision > 1 && (
              <button
                type="button"
                className={`${styles.entryCard} ${
                  previewRevision === 1 ? styles.entryCardActive : ''
                }`}
                onClick={() =>
                  void enterPreview(graph.id, 1, {
                    label: 'Initial Graph State',
                    timestamp: graph.createdAt,
                  })
                }
              >
                <div className={styles.entryTop}>
                  <span className={styles.actorRow}>
                    <span className={styles.actorDot} style={{ background: 'var(--text-muted)' }} />
                    <span>Initial State</span>
                  </span>
                  <span className={styles.metaRight}>
                    <span className={styles.revBadge}>#1</span>
                  </span>
                </div>
                <div className={styles.summary}>Original graph baseline</div>
              </button>
            )}

            {nextCursor !== null && (
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSm}`}
                disabled={loadingMore}
                onClick={() => void loadMore(graph.id)}
                style={{ width: '100%' }}
              >
                {loadingMore ? 'Loading older changes...' : 'Load older history'}
              </button>
            )}
          </>
        )}
      </div>

      <div className={styles.footer}>
        <span>Current revision #{graph.revision}</span>
        <span>Click any revision to preview</span>
      </div>
    </aside>
  );
}
