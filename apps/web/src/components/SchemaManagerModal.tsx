import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tabs from '@radix-ui/react-tabs';
import { Lock, Plus, Save, Trash2, X } from 'lucide-react';
import {
  type ConnectionDirection,
  type ConnectionType,
  type LineStyle,
  type PropertyDefinition,
  type PropertyFieldType,
  canEditGraph,
} from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { realtimeClient } from '../realtime/socketClient.js';
import ui from './ui.module.css';
import styles from './SchemaManagerModal.module.css';

const TYPE_COLORS = [
  '#10b981',
  '#3b82f6',
  '#8b5cf6',
  '#f59e0b',
  '#ec4899',
  '#ef4444',
  '#14b8a6',
  '#6366f1',
  '#64748b',
];

const FIELD_TYPES: Array<{ value: PropertyFieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'longtext', label: 'Long Text' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Checkbox (Yes/No)' },
  { value: 'date', label: 'Date' },
  { value: 'select', label: 'Single Select' },
  { value: 'multiselect', label: 'Multi Select' },
  { value: 'url', label: 'URL' },
];

function slugKeyFromLabel(label: string): string {
  const cleaned = label
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^[^a-zA-Z]+/, '');
  return cleaned || `field_${Math.random().toString(36).slice(2, 6)}`;
}

function randomLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `prop-${Math.random().toString(36).slice(2, 9)}`;
}

export function SchemaManagerModal() {
  const graph = useGraphStore((s) => s.graph);
  const open = useGraphStore((s) => s.schemaModalOpen);
  const activeTab = useGraphStore((s) => s.schemaModalTab);
  const close = useGraphStore((s) => s.closeSchemaModal);
  const openWithTab = useGraphStore((s) => s.openSchemaModal);
  const pushToast = useGraphStore((s) => s.pushToast);

  // Connection Type editor state
  const [selectedTypeId, setSelectedTypeId] = useState<string | 'new'>('new');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState('#3b82f6');
  const [lineStyle, setLineStyle] = useState<LineStyle>('solid');
  const [defaultDirection, setDefaultDirection] = useState<ConnectionDirection>('bidirectional');
  const [propertySchema, setPropertySchema] = useState<PropertyDefinition[]>([]);
  const [saving, setSaving] = useState(false);

  // Safe delete state for connection type in use
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [reassignTargetId, setReassignTargetId] = useState<string>('');

  // Person property creation form
  const [newPersonPropLabel, setNewPersonPropLabel] = useState('');
  const [newPersonPropKey, setNewPersonPropKey] = useState('');
  const [newPersonPropType, setNewPersonPropType] = useState<PropertyFieldType>('text');
  const [newPersonPropOptions, setNewPersonPropOptions] = useState('');
  const [newPersonPropRequired, setNewPersonPropRequired] = useState(false);

  const loadTypeIntoEditor = (ct: ConnectionType | null) => {
    setDeleteConfirm(false);
    setReassignTargetId('');
    if (!ct) {
      setSelectedTypeId('new');
      setName('');
      setDescription('');
      setColor('#6366f1');
      setLineStyle('solid');
      setDefaultDirection('bidirectional');
      setPropertySchema([]);
      return;
    }
    setSelectedTypeId(ct.id);
    setName(ct.name);
    setDescription(ct.description);
    setColor(ct.color);
    setLineStyle(ct.lineStyle);
    setDefaultDirection(ct.defaultDirection);
    setPropertySchema(ct.propertySchema.map((p) => ({ ...p, options: p.options ? [...p.options] : undefined })));
  };

  useEffect(() => {
    if (!open || !graph) return;
    const first = graph.connectionTypes[0] ?? null;
    loadTypeIntoEditor(first);
  }, [open, graph?.id]);

  if (!graph || !canEditGraph(graph.currentUserRole)) return null;

  const usageCount =
    selectedTypeId === 'new'
      ? 0
      : graph.connections.filter((c) => c.typeId === selectedTypeId).length;
  const otherTypes = graph.connectionTypes.filter((t) => t.id !== selectedTypeId);

  const addSchemaField = () => {
    const idx = propertySchema.length;
    setPropertySchema((prev) => [
      ...prev,
      {
        id: randomLocalId(),
        key: `property_${idx + 1}`,
        label: `Property ${idx + 1}`,
        fieldType: 'text',
        required: false,
        sortOrder: idx,
      },
    ]);
  };

  const updateSchemaField = (id: string, patch: Partial<PropertyDefinition>) => {
    setPropertySchema((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const next = { ...item, ...patch };
        if (
          (next.fieldType === 'select' || next.fieldType === 'multiselect') &&
          (!next.options || next.options.length === 0)
        ) {
          next.options = ['Option 1', 'Option 2'];
        }
        return next;
      }),
    );
  };

  const removeSchemaField = (id: string) => {
    setPropertySchema((prev) =>
      prev.filter((item) => item.id !== id).map((item, idx) => ({ ...item, sortOrder: idx })),
    );
  };

  const handleSaveType = async () => {
    if (!name.trim()) {
      pushToast('error', 'Connection type name is required');
      return;
    }
    setSaving(true);
    const cleanedSchema = propertySchema.map((p, idx) => ({
      ...p,
      key: p.key.trim(),
      label: p.label.trim(),
      options:
        p.fieldType === 'select' || p.fieldType === 'multiselect'
          ? (p.options ?? []).map((o) => o.trim()).filter(Boolean)
          : undefined,
      sortOrder: idx,
    }));

    if (selectedTypeId === 'new') {
      const created = await realtimeClient.createConnectionType({
        name: name.trim(),
        description: description.trim(),
        color,
        lineStyle,
        defaultDirection,
        propertySchema: cleanedSchema,
      });
      if (created) {
        loadTypeIntoEditor(created);
        pushToast('success', `Created connection type "${created.name}"`);
      }
    } else {
      const updated = await realtimeClient.updateConnectionType(selectedTypeId, {
        name: name.trim(),
        description: description.trim(),
        color,
        lineStyle,
        defaultDirection,
        propertySchema: cleanedSchema,
      });
      if (updated) {
        loadTypeIntoEditor(updated);
        pushToast('success', `Saved "${updated.name}"`);
      }
    }
    setSaving(false);
  };

  const handleDeleteType = async (mode: 'reassign' | 'cascade') => {
    if (selectedTypeId === 'new') return;
    const res = await realtimeClient.deleteConnectionType(
      selectedTypeId,
      mode === 'reassign' && reassignTargetId
        ? { reassignToTypeId: reassignTargetId, deleteConnections: false }
        : { deleteConnections: true },
    );
    if (res) {
      pushToast('info', 'Connection type deleted');
      const next = graph.connectionTypes.find((t) => t.id !== selectedTypeId) ?? null;
      loadTypeIntoEditor(next);
    }
  };

  const handleCreatePersonProp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPersonPropLabel.trim()) return;
    const key = newPersonPropKey.trim() || slugKeyFromLabel(newPersonPropLabel);
    const options =
      newPersonPropType === 'select' || newPersonPropType === 'multiselect'
        ? newPersonPropOptions
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

    const created = await realtimeClient.createPersonPropertyDef({
      key,
      label: newPersonPropLabel.trim(),
      fieldType: newPersonPropType,
      options,
      required: newPersonPropRequired,
      sortOrder: graph.personPropertyDefs.length,
    });
    if (created) {
      setNewPersonPropLabel('');
      setNewPersonPropKey('');
      setNewPersonPropOptions('');
      setNewPersonPropRequired(false);
      pushToast('success', `Added person property "${created.label}"`);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className={ui.dialogOverlay} />
        <Dialog.Content className={ui.dialogContent}>
          <div className={ui.dialogHeader}>
            <Dialog.Title className={ui.dialogTitle}>
              Connection Types &amp; Property Schemas
            </Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}>
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <Tabs.Root
            value={activeTab}
            onValueChange={(v) => openWithTab(v as 'connection-types' | 'person-properties')}
          >
            <Tabs.List className={styles.tabsList}>
              <Tabs.Trigger value="connection-types" className={styles.tabTrigger}>
                Connection Types ({graph.connectionTypes.length})
              </Tabs.Trigger>
              <Tabs.Trigger value="person-properties" className={styles.tabTrigger}>
                People Properties ({graph.personPropertyDefs.length})
              </Tabs.Trigger>
            </Tabs.List>

            <Tabs.Content value="connection-types">
              <div className={styles.splitLayout}>
                <div className={styles.typeSidebar}>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnPrimary}`}
                    onClick={() => loadTypeIntoEditor(null)}
                  >
                    <Plus size={14} /> New Type
                  </button>

                  {graph.connectionTypes.map((ct) => (
                    <button
                      key={ct.id}
                      type="button"
                      className={`${styles.typeItem} ${
                        selectedTypeId === ct.id ? styles.typeItemActive : ''
                      }`}
                      onClick={() => loadTypeIntoEditor(ct)}
                    >
                      <span className={styles.colorDot} style={{ background: ct.color }} />
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {ct.name}
                      </span>
                      <span className={ui.badge}>{ct.propertySchema.length}</span>
                    </button>
                  ))}
                </div>

                <div className={styles.editorPane}>
                  <div className={ui.grid2}>
                    <div className={ui.field}>
                      <label className={ui.fieldLabel}>Type Name</label>
                      <input
                        className={ui.input}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g., Reports To, Collaborator"
                      />
                    </div>

                    <div className={ui.field}>
                      <label className={ui.fieldLabel}>Default Directionality</label>
                      <select
                        className={ui.select}
                        value={defaultDirection}
                        onChange={(e) =>
                          setDefaultDirection(e.target.value as ConnectionDirection)
                        }
                      >
                        <option value="bidirectional">Bidirectional (A ↔ B)</option>
                        <option value="unidirectional">Unidirectional (A → B)</option>
                      </select>
                    </div>
                  </div>

                  <div className={ui.field}>
                    <label className={ui.fieldLabel}>Type Description</label>
                    <input
                      className={ui.input}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Optional note explaining when to use this connection type"
                    />
                  </div>

                  <div className={ui.grid2}>
                    <div className={ui.field}>
                      <label className={ui.fieldLabel}>Edge Color</label>
                      <div className={styles.swatchRow}>
                        {TYPE_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            className={`${styles.swatch} ${color === c ? styles.swatchSelected : ''}`}
                            style={{ background: c }}
                            onClick={() => setColor(c)}
                            aria-label={`Color ${c}`}
                          />
                        ))}
                        <input
                          type="color"
                          value={color}
                          onChange={(e) => setColor(e.target.value)}
                          title="Custom color"
                          style={{ width: 26, height: 26, border: 'none', background: 'none' }}
                        />
                      </div>
                    </div>

                    <div className={ui.field}>
                      <label className={ui.fieldLabel}>Line Style</label>
                      <select
                        className={ui.select}
                        value={lineStyle}
                        onChange={(e) => setLineStyle(e.target.value as LineStyle)}
                      >
                        <option value="solid">Solid ───</option>
                        <option value="dashed">Dashed - - -</option>
                        <option value="dotted">Dotted · · ·</option>
                      </select>
                    </div>
                  </div>

                  <hr className={ui.divider} />

                  <div className={ui.rowBetween}>
                    <span className={ui.fieldLabel}>Connection Properties Schema</span>
                    <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={addSchemaField}>
                      <Plus size={13} /> Add Property
                    </button>
                  </div>

                  <div className={styles.builtInRow}>
                    <div className={ui.row}>
                      <Lock size={13} />
                      <strong>Description</strong>
                      <span className={ui.muted}>(key: description · Long Text)</span>
                    </div>
                    <span className={ui.badge}>Always available</span>
                  </div>

                  {propertySchema.map((field) => (
                    <div key={field.id} className={styles.propCard}>
                      <div className={styles.propCardRow}>
                        <input
                          className={ui.input}
                          value={field.label}
                          placeholder="Label"
                          onChange={(e) => {
                            const nextLabel = e.target.value;
                            updateSchemaField(field.id, {
                              label: nextLabel,
                              key: field.key.startsWith('property_')
                                ? slugKeyFromLabel(nextLabel)
                                : field.key,
                            });
                          }}
                        />
                        <input
                          className={ui.input}
                          value={field.key}
                          placeholder="key"
                          onChange={(e) => updateSchemaField(field.id, { key: e.target.value })}
                        />
                        <select
                          className={ui.select}
                          value={field.fieldType}
                          onChange={(e) =>
                            updateSchemaField(field.id, {
                              fieldType: e.target.value as PropertyFieldType,
                            })
                          }
                        >
                          {FIELD_TYPES.map((ft) => (
                            <option key={ft.value} value={ft.value}>
                              {ft.label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className={`${ui.btn} ${ui.btnDanger} ${ui.btnIcon}`}
                          onClick={() => removeSchemaField(field.id)}
                          title="Remove property"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className={ui.rowBetween}>
                        <label className={ui.row} style={{ fontSize: 12 }}>
                          <input
                            type="checkbox"
                            checked={field.required}
                            onChange={(e) =>
                              updateSchemaField(field.id, { required: e.target.checked })
                            }
                          />
                          Required field
                        </label>

                        {(field.fieldType === 'select' || field.fieldType === 'multiselect') && (
                          <input
                            className={ui.input}
                            style={{ maxWidth: 280 }}
                            value={(field.options ?? []).join(', ')}
                            placeholder="Options separated by comma"
                            onChange={(e) =>
                              updateSchemaField(field.id, {
                                options: e.target.value.split(',').map((s) => s.trim()),
                              })
                            }
                          />
                        )}
                      </div>
                    </div>
                  ))}

                  {deleteConfirm && selectedTypeId !== 'new' && (
                    <div className={styles.deleteBox}>
                      <strong>Delete “{name}”?</strong>
                      {usageCount > 0 ? (
                        <>
                          <span style={{ fontSize: 12 }}>
                            Used by {usageCount} connection(s). Choose how to handle them:
                          </span>
                          {otherTypes.length > 0 && (
                            <div className={ui.row}>
                              <select
                                className={ui.select}
                                value={reassignTargetId || otherTypes[0]!.id}
                                onChange={(e) => setReassignTargetId(e.target.value)}
                              >
                                {otherTypes.map((ot) => (
                                  <option key={ot.id} value={ot.id}>
                                    Reassign to {ot.name}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className={`${ui.btn} ${ui.btnPrimary}`}
                                onClick={() => {
                                  const target = reassignTargetId || otherTypes[0]!.id;
                                  setReassignTargetId(target);
                                  void realtimeClient
                                    .deleteConnectionType(selectedTypeId, {
                                      reassignToTypeId: target,
                                      deleteConnections: false,
                                    })
                                    .then((res) => {
                                      if (res) {
                                        pushToast('info', 'Type deleted and connections reassigned');
                                        loadTypeIntoEditor(otherTypes[0] ?? null);
                                      }
                                    });
                                }}
                              >
                                Reassign &amp; Delete
                              </button>
                            </div>
                          )}
                          <div className={ui.row}>
                            <button
                              type="button"
                              className={`${ui.btn} ${ui.btnDanger}`}
                              onClick={() => void handleDeleteType('cascade')}
                            >
                              Delete Type &amp; {usageCount} Connection(s)
                            </button>
                            <button
                              type="button"
                              className={ui.btn}
                              onClick={() => setDeleteConfirm(false)}
                            >
                              Cancel
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className={ui.row}>
                          <button
                            type="button"
                            className={`${ui.btn} ${ui.btnDanger}`}
                            onClick={() => void handleDeleteType('cascade')}
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            className={ui.btn}
                            onClick={() => setDeleteConfirm(false)}
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <div className={ui.rowBetween} style={{ marginTop: 'auto', paddingTop: 8 }}>
                    {selectedTypeId !== 'new' ? (
                      <button
                        type="button"
                        className={`${ui.btn} ${ui.btnDanger}`}
                        onClick={() => setDeleteConfirm(true)}
                      >
                        <Trash2 size={14} /> Delete Type
                      </button>
                    ) : (
                      <span />
                    )}

                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnPrimary}`}
                      onClick={() => void handleSaveType()}
                      disabled={saving}
                    >
                      <Save size={14} />{' '}
                      {selectedTypeId === 'new' ? 'Create Type' : 'Save Changes'}
                    </button>
                  </div>
                </div>
              </div>
            </Tabs.Content>

            <Tabs.Content value="person-properties">
              <div className={styles.personPropsWrap}>
                <p className={ui.muted}>
                  Define shared custom properties available on every Person in this graph. Changes
                  sync immediately to all collaborators.
                </p>

                <div className={styles.builtInRow}>
                  <div className={ui.row}>
                    <Lock size={13} />
                    <strong>Name, Description &amp; Tags</strong>
                    <span className={ui.muted}>(Built-in core person fields)</span>
                  </div>
                  <span className={ui.badge}>Always available</span>
                </div>

                {graph.personPropertyDefs.map((def) => (
                  <div key={def.id} className={styles.propCard}>
                    <div className={ui.rowBetween}>
                      <div>
                        <strong>{def.label}</strong>{' '}
                        <span className={ui.muted}>
                          ({def.key} · {def.fieldType}
                          {def.required ? ' · required' : ''})
                        </span>
                        {def.options && def.options.length > 0 && (
                          <div className={ui.muted}>Options: {def.options.join(', ')}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        className={`${ui.btn} ${ui.btnDanger} ${ui.btnIcon}`}
                        onClick={() => void realtimeClient.deletePersonPropertyDef(def.id)}
                        title="Delete property definition"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}

                <hr className={ui.divider} />

                <form onSubmit={handleCreatePersonProp} className={styles.propCard}>
                  <strong style={{ fontSize: 13 }}>Add New Person Property</strong>
                  <div className={styles.propCardRow}>
                    <input
                      className={ui.input}
                      placeholder="Label (e.g., Department)"
                      value={newPersonPropLabel}
                      onChange={(e) => {
                        setNewPersonPropLabel(e.target.value);
                        if (!newPersonPropKey) {
                          // auto-suggest left empty until submit
                        }
                      }}
                    />
                    <input
                      className={ui.input}
                      placeholder="Key (optional)"
                      value={newPersonPropKey}
                      onChange={(e) => setNewPersonPropKey(e.target.value)}
                    />
                    <select
                      className={ui.select}
                      value={newPersonPropType}
                      onChange={(e) => setNewPersonPropType(e.target.value as PropertyFieldType)}
                    >
                      {FIELD_TYPES.map((ft) => (
                        <option key={ft.value} value={ft.value}>
                          {ft.label}
                        </option>
                      ))}
                    </select>
                    <button type="submit" className={`${ui.btn} ${ui.btnPrimary}`}>
                      <Plus size={14} /> Add
                    </button>
                  </div>

                  <div className={ui.rowBetween}>
                    <label className={ui.row} style={{ fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={newPersonPropRequired}
                        onChange={(e) => setNewPersonPropRequired(e.target.checked)}
                      />
                      Required
                    </label>

                    {(newPersonPropType === 'select' || newPersonPropType === 'multiselect') && (
                      <input
                        className={ui.input}
                        style={{ maxWidth: 300 }}
                        placeholder="Comma-separated options (e.g., Core, External)"
                        value={newPersonPropOptions}
                        onChange={(e) => setNewPersonPropOptions(e.target.value)}
                      />
                    )}
                  </div>
                </form>
              </div>
            </Tabs.Content>
          </Tabs.Root>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
