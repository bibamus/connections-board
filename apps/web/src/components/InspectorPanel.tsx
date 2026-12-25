import { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  GitCommitHorizontal,
  Link2,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type { Connection, Person, PropertyBag, PropertyValue } from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { realtimeClient } from '../realtime/socketClient.js';
import { getInitials } from '../engine/geometry.js';
import { DynamicPropertyFields } from './DynamicPropertyFields.js';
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
}

export function InspectorPanel({ onFocusPerson }: InspectorPanelProps) {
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
        onClose={() => setOpen(false)}
        onFocusPerson={onFocusPerson}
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

        <GraphDescriptionField initialDescription={graph.description} />

        <div className={styles.section}>
          <div className={styles.sectionTitle}>
            <span>Connection Types Legend</span>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
              onClick={() => openSchemaModal('connection-types')}
            >
              <Settings2 size={12} /> Manage
            </button>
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
      </div>
    </aside>
  );
}

function GraphDescriptionField({ initialDescription }: { initialDescription: string }) {
  const [desc, setDesc] = useState(initialDescription);
  useEffect(() => setDesc(initialDescription), [initialDescription]);

  return (
    <div className={ui.field}>
      <label className={ui.fieldLabel}>Graph Description</label>
      <textarea
        className={ui.textarea}
        value={desc}
        placeholder="Add context about this people network..."
        onChange={(e) => setDesc(e.target.value)}
        onBlur={() => {
          if (desc !== initialDescription) {
            void realtimeClient.updateGraph({ description: desc });
          }
        }}
      />
    </div>
  );
}

interface PersonInspectorProps {
  person: Person;
  onClose: () => void;
  onFocusPerson: (personId: string) => void;
  onSelectConnection: (connectionId: string) => void;
  onOpenConnect: () => void;
  onManageProperties: () => void;
}

function PersonInspector({
  person,
  onClose,
  onSelectConnection,
  onOpenConnect,
  onManageProperties,
}: PersonInspectorProps) {
  const graph = useGraphStore((s) => s.graph)!;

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
          <button
            type="button"
            className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
            onClick={() => void realtimeClient.updatePerson(person.id, { pinned: !person.pinned })}
            title={person.pinned ? 'Unpin position (allow physics)' : 'Pin position during physics'}
          >
            {person.pinned ? <PinOff size={15} /> : <Pin size={15} />}
          </button>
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
              onChange={(e) => setName(e.target.value)}
              onBlur={() => {
                if (name.trim() && name.trim() !== person.name) {
                  void realtimeClient.updatePerson(person.id, { name: name.trim() });
                }
              }}
            />
          </div>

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

          <div className={ui.field}>
            <label className={ui.fieldLabel}>Description</label>
            <textarea
              className={ui.textarea}
              value={description}
              placeholder="Bio, notes, or background..."
              onChange={(e) => setDescription(e.target.value)}
              onBlur={() => {
                if (description !== person.description) {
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
                </span>
              ))}
            </div>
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
          </div>
        </div>

        <hr className={ui.divider} />

        <div className={styles.section}>
          <div className={styles.sectionTitle}>
            <span>Properties</span>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
              onClick={onManageProperties}
            >
              <Settings2 size={12} /> Schema
            </button>
          </div>
          <DynamicPropertyFields
            schema={graph.personPropertyDefs}
            values={propsDraft}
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
                </div>
              ))}
            </div>
          )}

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
        </div>

        <hr className={ui.divider} />

        <div className={styles.section}>
          <div className={styles.sectionTitle}>
            <span>Connections ({personConnections.length})</span>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnSm}`}
              onClick={onOpenConnect}
              disabled={graph.people.length < 2}
            >
              <Link2 size={12} /> Connect
            </button>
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
      </div>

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
    </aside>
  );
}

interface ConnectionInspectorProps {
  connection: Connection;
  onClose: () => void;
  onSelectPerson: (personId: string) => void;
  onManageTypes: () => void;
}

function ConnectionInspector({
  connection,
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
              <button
                type="button"
                className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                onClick={onManageTypes}
              >
                <Settings2 size={12} /> Edit Types
              </button>
            </div>
            <select
              className={ui.select}
              value={connection.typeId}
              onChange={(e) =>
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
                className={`${ui.btn} ${ui.btnSm} ${
                  connection.direction === 'bidirectional' ? ui.btnActive : ''
                }`}
                onClick={() =>
                  void realtimeClient.updateConnection(connection.id, {
                    direction: 'bidirectional',
                  })
                }
              >
                <ArrowLeftRight size={13} /> Bidirectional
              </button>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSm} ${
                  connection.direction === 'unidirectional' ? ui.btnActive : ''
                }`}
                onClick={() =>
                  void realtimeClient.updateConnection(connection.id, {
                    direction: 'unidirectional',
                  })
                }
              >
                <ArrowRight size={13} /> Unidirectional
              </button>
            </div>
            {connection.direction === 'unidirectional' && (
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
              placeholder="General notes about this connection..."
              onChange={(e) => setDescription(e.target.value)}
              onBlur={() => {
                if (description !== connection.description) {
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
            <button
              type="button"
              className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
              onClick={onManageTypes}
            >
              <Plus size={12} /> Customize
            </button>
          </div>

          <DynamicPropertyFields
            schema={connType?.propertySchema ?? []}
            values={propsDraft}
            onChange={(k, v) => setPropsDraft((prev) => ({ ...prev, [k]: v }))}
            onBlurCommit={(k, v) =>
              void realtimeClient.updateConnection(connection.id, {
                properties: { [k]: v },
              })
            }
          />
        </div>
      </div>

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
    </aside>
  );
}
