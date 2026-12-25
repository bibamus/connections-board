import { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  BarChart3,
  Crosshair,
  GitCommitHorizontal,
  Link2,
  MessageSquare,
  MessageSquarePlus,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Route,
  Settings2,
  Sparkles,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  type Connection,
  type EgoDirection,
  type Person,
  type PropertyBag,
  type PropertyValue,
  canCommentOnGraph,
  canEditGraph,
} from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { useAnalyticsStore } from '../store/analyticsStore.js';
import { useCommentsStore } from '../store/commentsStore.js';
import { realtimeClient } from '../realtime/socketClient.js';
import { getInitials } from '../engine/geometry.js';
import { computeAutoLayout, type ClusterBadge } from '../engine/layouts/index.js';
import { DynamicPropertyFields } from './DynamicPropertyFields.js';
import { CommentComposer } from './comments/CommentComposer.js';
import { CommentThreadCard } from './comments/CommentThreadCard.js';
import commentStyles from './comments/Comments.module.css';
import ui from './ui.module.css';
import styles from './InspectorPanel.module.css';

const PERSON_COLORS = [
  '#6366f1',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
  '#ef4444',
  '#14b8a6',
  '#f97316',
  '#3b82f6',
];

interface InspectorPanelProps {
  onFocusPerson: (personId: string) => void;
  onAnimateLayout?: (
    positions: Array<{ id: string; x: number; y: number }>,
    clusters?: ClusterBadge[],
  ) => void;
  onFitToScreen?: () => void;
}

export function InspectorPanel({
  onFocusPerson,
  onAnimateLayout,
  onFitToScreen,
}: InspectorPanelProps) {
  const graph = useGraphStore((s) => s.graph);
  const open = useGraphStore((s) => s.inspectorOpen);
  const setOpen = useGraphStore((s) => s.setInspectorOpen);
  const selectedPersonId = useGraphStore((s) => s.selectedPersonId);
  const selectedConnectionId = useGraphStore((s) => s.selectedConnectionId);
  const selectPerson = useGraphStore((s) => s.selectPerson);
  const selectConnection = useGraphStore((s) => s.selectConnection);
  const openSchemaModal = useGraphStore((s) => s.openSchemaModal);
  const setQuickConnectDraft = useGraphStore((s) => s.setQuickConnectDraft);
  const filterTypeIds = useGraphStore((s) => s.filterTypeIds);
  const toggleFilterTypeId = useGraphStore((s) => s.toggleFilterTypeId);

  if (!open || !graph) return null;

  const editable = canEditGraph(graph.currentUserRole);

  const selectedPerson = selectedPersonId
    ? graph.people.find((p) => p.id === selectedPersonId) ?? null
    : null;
  const selectedConnection = selectedConnectionId
    ? graph.connections.find((c) => c.id === selectedConnectionId) ?? null
    : null;

  if (selectedPerson) {
    return (
      <PersonInspector
        person={selectedPerson}
        readOnly={!editable}
        onClose={() => setOpen(false)}
        onFocusPerson={onFocusPerson}
        onAnimateLayout={onAnimateLayout}
        onFitToScreen={onFitToScreen}
        onSelectConnection={(cid) => {
          selectConnection(cid);
          realtimeClient.emitSelection([], [cid], null);
        }}
        onOpenConnect={() => {
          const other = graph.people.find((p) => p.id !== selectedPerson.id);
          if (other) {
            setQuickConnectDraft({ sourcePersonId: selectedPerson.id, targetPersonId: other.id });
          }
        }}
        onManageProperties={() => openSchemaModal('person-properties')}
      />
    );
  }

  if (selectedConnection) {
    return (
      <ConnectionInspector
        connection={selectedConnection}
        readOnly={!editable}
        onClose={() => setOpen(false)}
        onSelectPerson={(pid) => {
          selectPerson(pid);
          onFocusPerson(pid);
          realtimeClient.emitSelection([pid], [], null);
        }}
        onManageTypes={() => openSchemaModal('connection-types')}
      />
    );
  }

  return (
    <aside className={styles.panel}>
      <div className={styles.header}>
        <div className={styles.headerTitle}>Graph Overview</div>
        <button
          type="button"
          className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
          onClick={() => setOpen(false)}
          aria-label="Close inspector"
        >
          <X size={16} />
        </button>
      </div>

      <div className={styles.body}>
        <div className={styles.statGrid}>
          <div className={styles.statCard}>
            <div className={styles.statNum}>{graph.people.length}</div>
            <div className={styles.statLabel}>People</div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statNum}>{graph.connections.length}</div>
            <div className={styles.statLabel}>Connections</div>
          </div>
        </div>

        <GraphDescriptionField initialDescription={graph.description} readOnly={!editable} />

        <div className={styles.section}>
          <div className={styles.sectionTitle}>
            <span>Connection Types Legend</span>
            <div className={styles.section}>
          <div className={styles.sectionTitle}>Network Intelligence</div>
          <button
            type="button"
            className={ui.btn}
            onClick={() => useAnalyticsStore.getState().openPanel('overview')}
          >
            <BarChart3 size={14} /> Open Graph Analytics
          </button>
          <button
            type="button"
            className={ui.btn}
            onClick={() => useAnalyticsStore.getState().openPanel('pathfinder')}
          >
            <Route size={14} /> Find Shortest Path
          </button>
        </div>

        {editable && (
              <button
                type="button"
                className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                onClick={() => openSchemaModal('connection-types')}
              >
                <Settings2 size={12} /> Manage
              </button>
            )}
          </div>
          {graph.connectionTypes.map((ct) => {
            const active = filterTypeIds.includes(ct.id);
            const count = graph.connections.filter((c) => c.typeId === ct.id).length;
            return (
              <button
                key={ct.id}
                type="button"
                className={`${styles.legendRow} ${active ? styles.legendRowActive : ''}`}
                onClick={() => toggleFilterTypeId(ct.id)}
                title="Click to filter graph by this connection type"
              >
                <span
                  className={styles.legendLine}
                  style={{ borderTopColor: ct.color, borderTopStyle: ct.lineStyle }}
                />
                <span style={{ flex: 1 }}>{ct.name}</span>
                <span className={ui.muted}>
                  {ct.defaultDirection === 'unidirectional' ? '→' : '↔'}
                </span>
                <span className={ui.badge}>{count}</span>
              </button>
            );
          })}
        </div>

        <div className={styles.section}>
          <div className={styles.sectionTitle}>Network Intelligence</div>
          <button
            type="button"
            className={ui.btn}
            onClick={() => useAnalyticsStore.getState().openPanel('overview')}
          >
            <BarChart3 size={14} /> Open Graph Analytics
          </button>
          <button
            type="button"
            className={ui.btn}
            onClick={() => useAnalyticsStore.getState().openPanel('pathfinder')}
          >
            <Route size={14} /> Find Shortest Path
          </button>
        </div>

        {editable && (
          <div className={styles.section}>
            <div className={styles.sectionTitle}>Quick Actions</div>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnPrimary}`}
              onClick={async () => {
                const p = await realtimeClient.createPerson({
                  name: `Person ${graph.people.length + 1}`,
                  description: '',
                  tags: [],
                  properties: {},
                  avatarUrl: null,
                  pinned: false,
                });
                if (p) {
                  selectPerson(p.id);
                  onFocusPerson(p.id);
                }
              }}
            >
              <UserPlus size={14} /> Add Person
            </button>
            <button
              type="button"
              className={ui.btn}
              onClick={() => openSchemaModal('connection-types')}
            >
              <Settings2 size={14} /> Configure Connection Types
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}

function GraphDescriptionField({
  initialDescription,
  readOnly,
}: {
  initialDescription: string;
  readOnly: boolean;
}) {
  const [desc, setDesc] = useState(initialDescription);
  useEffect(() => setDesc(initialDescription), [initialDescription]);

  return (
    <div className={ui.field}>
      <label className={ui.fieldLabel}>Graph Description</label>
      <textarea
        className={ui.textarea}
        value={desc}
        readOnly={readOnly}
        placeholder="Add context about this people network..."
        onChange={(e) => !readOnly && setDesc(e.target.value)}
        onBlur={() => {
          if (!readOnly && desc !== initialDescription) {
            void realtimeClient.updateGraph({ description: desc });
          }
        }}
      />
    </div>
  );
}

interface PersonInspectorProps {
  person: Person;
  readOnly: boolean;
  onClose: () => void;
  onFocusPerson: (personId: string) => void;
  onAnimateLayout?: (
    positions: Array<{ id: string; x: number; y: number }>,
    clusters?: ClusterBadge[],
  ) => void;
  onFitToScreen?: () => void;
  onSelectConnection: (connectionId: string) => void;
  onOpenConnect: () => void;
  onManageProperties: () => void;
}

function PersonInspector({
  person,
  readOnly,
  onClose,
  onFocusPerson,
  onAnimateLayout,
  onFitToScreen,
  onSelectConnection,
  onOpenConnect,
  onManageProperties,
}: PersonInspectorProps) {
  const graph = useGraphStore((s) => s.graph)!;
  const layoutOptions = useGraphStore((s) => s.layoutOptions);
  const pushToast = useGraphStore((s) => s.pushToast);

  const egoCenterPersonId = useAnalyticsStore((s) => s.egoCenterPersonId);
  const egoHops = useAnalyticsStore((s) => s.egoHops);
  const egoDirection = useAnalyticsStore((s) => s.egoDirection);
  const egoHideNonNeighbors = useAnalyticsStore((s) => s.egoHideNonNeighbors);
  const startEgoFocus = useAnalyticsStore((s) => s.startEgoFocus);
  const setEgoHops = useAnalyticsStore((s) => s.setEgoHops);
  const setEgoDirection = useAnalyticsStore((s) => s.setEgoDirection);
  const setEgoHideNonNeighbors = useAnalyticsStore((s) => s.setEgoHideNonNeighbors);
  const clearEgoFocus = useAnalyticsStore((s) => s.clearEgoFocus);
  const startPathFrom = useAnalyticsStore((s) => s.startPathFrom);

  const isEgoFocusedHere = egoCenterPersonId === person.id;

  const [name, setName] = useState(person.name);
  const [description, setDescription] = useState(person.description);
  const [tagDraft, setTagDraft] = useState('');
  const [propsDraft, setPropsDraft] = useState<PropertyBag>(person.properties);
  const [adHocKey, setAdHocKey] = useState('');
  const [adHocVal, setAdHocVal] = useState('');

  useEffect(() => {
    setName(person.name);
    setDescription(person.description);
    setPropsDraft(person.properties);
  }, [person]);

  const definedKeys = new Set(graph.personPropertyDefs.map((d) => d.key));
  const adHocEntries = Object.entries(propsDraft).filter(
    ([k, v]) => !definedKeys.has(k) && v !== null && v !== undefined,
  );

  const personConnections = graph.connections.filter(
    (c) => c.sourcePersonId === person.id || c.targetPersonId === person.id,
  );
  const peopleById = new Map(graph.people.map((p) => [p.id, p]));
  const typesById = new Map(graph.connectionTypes.map((t) => [t.id, t]));

  const commitProp = (key: string, value: PropertyValue) => {
    void realtimeClient.updatePerson(person.id, {
      properties: { [key]: value },
    });
  };

  const addTag = () => {
    const clean = tagDraft.trim();
    if (!clean || person.tags.includes(clean)) {
      setTagDraft('');
      return;
    }
    void realtimeClient.updatePerson(person.id, { tags: [...person.tags, clean] });
    setTagDraft('');
  };

  const addAdHocProp = (e: React.FormEvent) => {
    e.preventDefault();
    const k = adHocKey.trim();
    const v = adHocVal.trim();
    if (!k || !v) return;
    setPropsDraft((prev) => ({ ...prev, [k]: v }));
    void realtimeClient.updatePerson(person.id, { properties: { [k]: v } });
    setAdHocKey('');
    setAdHocVal('');
  };

  return (
    <aside className={styles.panel}>
      <div className={styles.header}>
        <div className={styles.headerTitle}>
          <div className={styles.avatarPreview} style={{ background: person.avatarColor }}>
            {getInitials(name)}
          </div>
          <span>Person Details</span>
        </div>
        <div className={ui.row}>
          {!readOnly && (
            <button
              type="button"
              className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
              onClick={() => void realtimeClient.updatePerson(person.id, { pinned: !person.pinned })}
              title={person.pinned ? 'Unpin position (allow physics)' : 'Pin position during physics'}
            >
              {person.pinned ? <PinOff size={15} /> : <Pin size={15} />}
            </button>
          )}
          <button
            type="button"
            className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
            onClick={onClose}
            aria-label="Close inspector"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className={styles.body}>
        <div className={styles.section}>
          <div className={ui.field}>
            <label className={ui.fieldLabel}>Name</label>
            <input
              className={ui.input}
              value={name}
              readOnly={readOnly}
              onChange={(e) => !readOnly && setName(e.target.value)}
              onBlur={() => {
                if (!readOnly && name.trim() && name.trim() !== person.name) {
                  void realtimeClient.updatePerson(person.id, { name: name.trim() });
                }
              }}
            />
          </div>

          {!readOnly && (
            <div className={ui.field}>
              <label className={ui.fieldLabel}>Avatar Color</label>
              <div className={styles.swatches}>
                {PERSON_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`${styles.swatch} ${person.avatarColor === c ? styles.swatchActive : ''}`}
                    style={{ background: c }}
                    onClick={() => void realtimeClient.updatePerson(person.id, { avatarColor: c })}
                    aria-label={`Set color ${c}`}
                  />
                ))}
              </div>
            </div>
          )}

          <div className={ui.field}>
            <label className={ui.fieldLabel}>Description</label>
            <textarea
              className={ui.textarea}
              value={description}
              readOnly={readOnly}
              placeholder="Bio, notes, or background..."
              onChange={(e) => !readOnly && setDescription(e.target.value)}
              onBlur={() => {
                if (!readOnly && description !== person.description) {
                  void realtimeClient.updatePerson(person.id, { description });
                }
              }}
            />
          </div>

          <div className={ui.field}>
            <label className={ui.fieldLabel}>Tags</label>
            <div className={styles.tagsWrap}>
              {person.tags.map((tag) => (
                <span key={tag} className={styles.tagPill}>
                  {tag}
                  {!readOnly && (
                    <button
                      type="button"
                      className={styles.tagRemove}
                      onClick={() =>
                        void realtimeClient.updatePerson(person.id, {
                          tags: person.tags.filter((t) => t !== tag),
                        })
                      }
                      aria-label={`Remove ${tag}`}
                    >
                      <X size={11} />
                    </button>
                  )}
                </span>
              ))}
            </div>
            {!readOnly && (
              <div className={ui.row}>
                <input
                  className={ui.input}
                  value={tagDraft}
                  placeholder="Add tag & press Enter..."
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                />
                <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={addTag}>
                  <Plus size={13} />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className={styles.section}>
          <div className={styles.sectionTitle}>
            <span>Network &amp; Path Actions</span>
          </div>
          <div className={ui.grid2}>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnSm} ${isEgoFocusedHere ? ui.btnActive : ''}`}
              onClick={() => {
                if (isEgoFocusedHere) {
                  clearEgoFocus();
                } else {
                  startEgoFocus(person.id, graph);
                  onFocusPerson(person.id);
                }
              }}
            >
              <Crosshair size={13} />
              {isEgoFocusedHere ? 'Unfocus' : 'Focus Neighborhood'}
            </button>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnSm}`}
              onClick={() => startPathFrom(person.id)}
            >
              <Route size={13} /> Find Path From Here
            </button>
          </div>

          {isEgoFocusedHere && (
            <div
              style={{
                padding: 10,
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div className={ui.rowBetween} style={{ fontSize: 12 }}>
                <span style={{ fontWeight: 600 }}>Hop Depth</span>
                <span className={ui.badge}>
                  {egoHops} {egoHops === 1 ? 'hop' : 'hops'}
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={3}
                step={1}
                value={egoHops}
                style={{ width: '100%', accentColor: 'var(--accent)' }}
                onChange={(e) => setEgoHops(Number(e.target.value) as 1 | 2 | 3, graph)}
              />

              <div className={ui.field}>
                <span className={ui.fieldLabel}>Direction</span>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
                  {(['all', 'incoming', 'outgoing'] as EgoDirection[]).map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      className={`${ui.btn} ${ui.btnSm} ${egoDirection === dir ? ui.btnActive : ''}`}
                      onClick={() => setEgoDirection(dir, graph)}
                    >
                      {dir === 'all' ? 'All' : dir === 'incoming' ? 'In' : 'Out'}
                    </button>
                  ))}
                </div>
              </div>

              <label className={ui.row} style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={egoHideNonNeighbors}
                  onChange={(e) => setEgoHideNonNeighbors(e.target.checked)}
                />
                Hide non-neighbor nodes
              </label>

              {onAnimateLayout && (
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnSm}`}
                  onClick={async () => {
                    const result = await computeAutoLayout({
                      mode: 'radial',
                      people: graph.people,
                      connections: graph.connections,
                      connectionTypes: graph.connectionTypes,
                      selectedPersonId: person.id,
                    });
                    onAnimateLayout(result.positions, result.clusters);
                    if (!readOnly && layoutOptions.syncToCollaborators) {
                      await realtimeClient.commitPositions(result.positions);
                    }
                    setTimeout(() => onFitToScreen?.(), 480);
                    pushToast('info', `Centered radial layout on ${person.name}`);
                  }}
                >
                  <Sparkles size={12} /> Center Radial Layout Here
                </button>
              )}
            </div>
          )}
        </div>

        <hr className={ui.divider} />

        <div className={styles.section}>
          <div className={styles.sectionTitle}>
            <span>Properties</span>
            {!readOnly && (
              <button
                type="button"
                className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                onClick={onManageProperties}
              >
                <Settings2 size={12} /> Schema
              </button>
            )}
          </div>
          <DynamicPropertyFields
            schema={graph.personPropertyDefs}
            values={propsDraft}
            readOnly={readOnly}
            onChange={(k, v) => setPropsDraft((prev) => ({ ...prev, [k]: v }))}
            onBlurCommit={commitProp}
          />

          {adHocEntries.length > 0 && (
            <div className={styles.section}>
              <span className={ui.muted}>Additional Custom Fields</span>
              {adHocEntries.map(([k, v]) => (
                <div key={k} className={styles.adHocRow}>
                  <span>
                    <strong>{k}:</strong> {String(v)}
                  </span>
                  {!readOnly && (
                    <button
                      type="button"
                      className={styles.tagRemove}
                      onClick={() => {
                        const next = { ...propsDraft };
                        delete next[k];
                        setPropsDraft(next);
                        void realtimeClient.updatePerson(person.id, { properties: { [k]: null } });
                      }}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {!readOnly && (
            <form onSubmit={addAdHocProp} className={ui.row}>
              <input
                className={ui.input}
                placeholder="Field"
                value={adHocKey}
                onChange={(e) => setAdHocKey(e.target.value)}
              />
              <input
                className={ui.input}
                placeholder="Value"
                value={adHocVal}
                onChange={(e) => setAdHocVal(e.target.value)}
              />
              <button type="submit" className={`${ui.btn} ${ui.btnSm}`} title="Add extra property">
                <Plus size={13} />
              </button>
            </form>
          )}
        </div>

        <hr className={ui.divider} />

        <div className={styles.section}>
          <div className={styles.sectionTitle}>
            <span>Connections ({personConnections.length})</span>
            {!readOnly && (
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSm}`}
                onClick={onOpenConnect}
                disabled={graph.people.length < 2}
              >
                <Link2 size={12} /> Connect
              </button>
            )}
          </div>
          {personConnections.length === 0 ? (
            <p className={ui.muted}>No connections yet.</p>
          ) : (
            personConnections.map((conn) => {
              const isSource = conn.sourcePersonId === person.id;
              const otherId = isSource ? conn.targetPersonId : conn.sourcePersonId;
              const other = peopleById.get(otherId);
              const cType = typesById.get(conn.typeId);
              const arrow =
                conn.direction === 'bidirectional' ? '↔' : isSource ? '→' : '←';
              return (
                <button
                  key={conn.id}
                  type="button"
                  className={styles.connCard}
                  onClick={() => onSelectConnection(conn.id)}
                >
                  <span
                    className={styles.connDot}
                    style={{ background: cType?.color ?? '#64748b' }}
                  />
                  <div className={styles.connMeta}>
                    <span className={styles.connTitle}>
                      {arrow} {other?.name ?? 'Unknown'}
                    </span>
                    <span className={styles.connSub}>
                      {cType?.name ?? 'Connection'}
                      {conn.description ? ` · ${conn.description}` : ''}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <hr className={ui.divider} />

        <EntityCommentsSection
          anchor={{ anchorType: 'person', personId: person.id }}
          onFocusPerson={onFocusPerson}
        />
      </div>

      {!readOnly && (
        <div className={styles.footer}>
          <button
            type="button"
            className={`${ui.btn} ${ui.btnDanger}`}
            style={{ width: '100%' }}
            onClick={() => void realtimeClient.deletePerson(person.id)}
          >
            <Trash2 size={14} /> Delete Person
          </button>
        </div>
      )}
    </aside>
  );
}

interface ConnectionInspectorProps {
  connection: Connection;
  readOnly: boolean;
  onClose: () => void;
  onSelectPerson: (personId: string) => void;
  onManageTypes: () => void;
}

function ConnectionInspector({
  connection,
  readOnly,
  onClose,
  onSelectPerson,
  onManageTypes,
}: ConnectionInspectorProps) {
  const graph = useGraphStore((s) => s.graph)!;
  const [description, setDescription] = useState(connection.description);
  const [propsDraft, setPropsDraft] = useState<PropertyBag>(connection.properties);

  useEffect(() => {
    setDescription(connection.description);
    setPropsDraft(connection.properties);
  }, [connection]);

  const source = graph.people.find((p) => p.id === connection.sourcePersonId);
  const target = graph.people.find((p) => p.id === connection.targetPersonId);
  const connType = graph.connectionTypes.find((t) => t.id === connection.typeId);

  const handleReverse = () => {
    void realtimeClient.updateConnection(connection.id, {
      sourcePersonId: connection.targetPersonId,
      targetPersonId: connection.sourcePersonId,
    });
  };

  return (
    <aside className={styles.panel}>
      <div className={styles.header}>
        <div className={styles.headerTitle}>
          <GitCommitHorizontal size={17} style={{ color: connType?.color }} />
          <span>Connection Details</span>
        </div>
        <button
          type="button"
          className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
          onClick={onClose}
          aria-label="Close inspector"
        >
          <X size={16} />
        </button>
      </div>

      <div className={styles.body}>
        <div className={styles.endpointBanner}>
          <button
            type="button"
            className={styles.endpointBtn}
            onClick={() => source && onSelectPerson(source.id)}
            title={source?.name}
          >
            {source?.name ?? 'Unknown'}
          </button>
          <span style={{ color: connType?.color, fontWeight: 700 }}>
            {connection.direction === 'bidirectional' ? (
              <ArrowLeftRight size={16} />
            ) : (
              <ArrowRight size={16} />
            )}
          </span>
          <button
            type="button"
            className={styles.endpointBtn}
            onClick={() => target && onSelectPerson(target.id)}
            title={target?.name}
          >
            {target?.name ?? 'Unknown'}
          </button>
        </div>

        <div className={styles.section}>
          <div className={ui.field}>
            <div className={ui.rowBetween}>
              <label className={ui.fieldLabel}>Connection Type</label>
              {!readOnly && (
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                  onClick={onManageTypes}
                >
                  <Settings2 size={12} /> Edit Types
                </button>
              )}
            </div>
            <select
              className={ui.select}
              value={connection.typeId}
              disabled={readOnly}
              onChange={(e) =>
                !readOnly &&
                void realtimeClient.updateConnection(connection.id, { typeId: e.target.value })
              }
            >
              {graph.connectionTypes.map((ct) => (
                <option key={ct.id} value={ct.id}>
                  {ct.name}
                </option>
              ))}
            </select>
          </div>

          <div className={ui.field}>
            <label className={ui.fieldLabel}>Directionality</label>
            <div className={ui.grid2}>
              <button
                type="button"
                disabled={readOnly}
                className={`${ui.btn} ${ui.btnSm} ${
                  connection.direction === 'bidirectional' ? ui.btnActive : ''
                }`}
                onClick={() =>
                  !readOnly &&
                  void realtimeClient.updateConnection(connection.id, {
                    direction: 'bidirectional',
                  })
                }
              >
                <ArrowLeftRight size={13} /> Bidirectional
              </button>
              <button
                type="button"
                disabled={readOnly}
                className={`${ui.btn} ${ui.btnSm} ${
                  connection.direction === 'unidirectional' ? ui.btnActive : ''
                }`}
                onClick={() =>
                  !readOnly &&
                  void realtimeClient.updateConnection(connection.id, {
                    direction: 'unidirectional',
                  })
                }
              >
                <ArrowRight size={13} /> Unidirectional
              </button>
            </div>
            {!readOnly && connection.direction === 'unidirectional' && (
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSm}`}
                onClick={handleReverse}
              >
                <RefreshCw size={12} /> Reverse Direction
              </button>
            )}
          </div>

          <div className={ui.field}>
            <label className={ui.fieldLabel}>
              <span>Description</span>
              <span className={ui.badge}>Always available</span>
            </label>
            <textarea
              className={ui.textarea}
              value={description}
              readOnly={readOnly}
              placeholder="General notes about this connection..."
              onChange={(e) => !readOnly && setDescription(e.target.value)}
              onBlur={() => {
                if (!readOnly && description !== connection.description) {
                  void realtimeClient.updateConnection(connection.id, { description });
                }
              }}
            />
          </div>
        </div>

        <hr className={ui.divider} />

        <div className={styles.section}>
          <div className={styles.sectionTitle}>
            <span>{connType?.name ?? 'Type'} Properties</span>
            {!readOnly && (
              <button
                type="button"
                className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                onClick={onManageTypes}
              >
                <Plus size={12} /> Customize
              </button>
            )}
          </div>

          <DynamicPropertyFields
            schema={connType?.propertySchema ?? []}
            values={propsDraft}
            readOnly={readOnly}
            onChange={(k, v) => setPropsDraft((prev) => ({ ...prev, [k]: v }))}
            onBlurCommit={(k, v) =>
              !readOnly &&
              void realtimeClient.updateConnection(connection.id, {
                properties: { [k]: v },
              })
            }
          />
        </div>

        <hr className={ui.divider} />

        <EntityCommentsSection
          anchor={{ anchorType: 'connection', connectionId: connection.id }}
          onFocusPerson={onSelectPerson}
        />
      </div>

      {!readOnly && (
        <div className={styles.footer}>
          <button
            type="button"
            className={`${ui.btn} ${ui.btnDanger}`}
            style={{ width: '100%' }}
            onClick={() => void realtimeClient.deleteConnection(connection.id)}
          >
            <Trash2 size={14} /> Delete Connection
          </button>
        </div>
      )}
    </aside>
  );
}

function EntityCommentsSection({
  anchor,
  onFocusPerson,
}: {
  anchor:
    | { anchorType: 'person'; personId: string }
    | { anchorType: 'connection'; connectionId: string };
  onFocusPerson: (personId: string) => void;
}) {
  const graph = useGraphStore((s) => s.graph);
  const threads = useCommentsStore((s) => s.threads);
  const openThreadPopover = useCommentsStore((s) => s.openThreadPopover);
  const [showResolved, setShowResolved] = useState(false);
  const [composing, setComposing] = useState(false);

  if (!graph) return null;

  const canComment = canCommentOnGraph(graph.currentUserRole);
  const matching = threads.filter((t) =>
    anchor.anchorType === 'person'
      ? t.anchorType === 'person' && t.personId === anchor.personId
      : t.anchorType === 'connection' && t.connectionId === anchor.connectionId,
  );
  const openThreads = matching.filter((t) => t.status === 'open');
  const resolvedThreads = matching.filter((t) => t.status === 'resolved');
  const visible = showResolved ? matching : openThreads;

  return (
    <div className={styles.section}>
      <div className={styles.sectionTitle}>
        <span className={ui.row} style={{ gap: 5 }}>
          <MessageSquare size={12} />
          <span>Comments ({openThreads.length})</span>
        </span>
        <div className={ui.row} style={{ gap: 4 }}>
          {resolvedThreads.length > 0 && (
            <button
              type="button"
              className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
              onClick={() => setShowResolved((v) => !v)}
            >
              {showResolved ? 'Hide resolved' : `+${resolvedThreads.length} resolved`}
            </button>
          )}
          {canComment && (
            <button
              type="button"
              className={`${ui.btn} ${ui.btnSm}`}
              onClick={() => setComposing((v) => !v)}
            >
              <MessageSquarePlus size={12} /> Add
            </button>
          )}
        </div>
      </div>

      {composing && canComment && (
        <div className={commentStyles.inspectorThreadBox}>
          <CommentComposer
            autoFocus
            placeholder="Start a thread... (@mention or #person)"
            submitLabel="Comment"
            onCancel={() => setComposing(false)}
            onSubmit={async (body) => {
              const created = await realtimeClient.createThread({
                ...anchor,
                body,
              });
              if (created) {
                setComposing(false);
                return true;
              }
              return false;
            }}
          />
        </div>
      )}

      {visible.length === 0 && !composing ? (
        <p className={ui.muted}>No open comments yet.</p>
      ) : (
        visible.map((thread) => (
          <div key={thread.id} className={commentStyles.inspectorThreadBox}>
            <CommentThreadCard
              thread={thread}
              onFocusAnchor={() => openThreadPopover(thread.id)}
              onFocusPerson={onFocusPerson}
            />
          </div>
        ))
      )}
    </div>
  );
}
