import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeftRight, ArrowRight, Plus, X } from 'lucide-react';
import { type ConnectionDirection, type PropertyBag, canEditGraph } from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { realtimeClient } from '../realtime/socketClient.js';
import { DynamicPropertyFields } from './DynamicPropertyFields.js';
import ui from './ui.module.css';

export function QuickConnectModal() {
  const graph = useGraphStore((s) => s.graph);
  const draft = useGraphStore((s) => s.quickConnectDraft);
  const setDraft = useGraphStore((s) => s.setQuickConnectDraft);
  const selectConnection = useGraphStore((s) => s.selectConnection);
  const openSchemaModal = useGraphStore((s) => s.openSchemaModal);

  const [sourceId, setSourceId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [typeId, setTypeId] = useState('');
  const [direction, setDirection] = useState<ConnectionDirection>('bidirectional');
  const [description, setDescription] = useState('');
  const [properties, setProperties] = useState<PropertyBag>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!draft || !graph) return;
    setSourceId(draft.sourcePersonId);
    setTargetId(draft.targetPersonId);
    const firstType = graph.connectionTypes[0];
    setTypeId(firstType?.id ?? '');
    setDirection(firstType?.defaultDirection ?? 'bidirectional');
    setDescription('');
    const defaults: PropertyBag = {};
    for (const field of firstType?.propertySchema ?? []) {
      if (field.defaultValue !== undefined) defaults[field.key] = field.defaultValue;
    }
    setProperties(defaults);
  }, [draft, graph]);

  if (!draft || !graph || !canEditGraph(graph.currentUserRole)) return null;

  const selectedType = graph.connectionTypes.find((t) => t.id === typeId);

  const handleTypeChange = (nextTypeId: string) => {
    setTypeId(nextTypeId);
    const nextType = graph.connectionTypes.find((t) => t.id === nextTypeId);
    if (nextType) {
      setDirection(nextType.defaultDirection);
      const defaults: PropertyBag = {};
      for (const field of nextType.propertySchema) {
        if (field.defaultValue !== undefined) defaults[field.key] = field.defaultValue;
      }
      setProperties(defaults);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceId || !targetId || !typeId || sourceId === targetId) return;
    setSubmitting(true);
    const created = await realtimeClient.createConnection({
      sourcePersonId: sourceId,
      targetPersonId: targetId,
      typeId,
      direction,
      description,
      properties,
    });
    setSubmitting(false);
    if (created) {
      setDraft(null);
      selectConnection(created.id);
      realtimeClient.emitSelection([], [created.id], null);
    }
  };

  return (
    <Dialog.Root open={Boolean(draft)} onOpenChange={(open) => !open && setDraft(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className={ui.dialogOverlay} />
        <Dialog.Content className={`${ui.dialogContent} ${ui.dialogContentSm}`}>
          <div className={ui.dialogHeader}>
            <Dialog.Title className={ui.dialogTitle}>New Connection</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}>
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit}>
            <div className={ui.dialogBody}>
              <div className={ui.grid2}>
                <div className={ui.field}>
                  <label className={ui.fieldLabel}>From</label>
                  <select
                    className={ui.select}
                    value={sourceId}
                    onChange={(e) => setSourceId(e.target.value)}
                  >
                    {graph.people.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className={ui.field}>
                  <label className={ui.fieldLabel}>To</label>
                  <select
                    className={ui.select}
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                  >
                    {graph.people.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {sourceId === targetId && (
                <p className={ui.errorText}>Choose two different people to connect.</p>
              )}

              <div className={ui.field}>
                <div className={ui.rowBetween}>
                  <label className={ui.fieldLabel}>Connection Type</label>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                    onClick={() => {
                      setDraft(null);
                      openSchemaModal('connection-types');
                    }}
                  >
                    <Plus size={13} /> Manage Types
                  </button>
                </div>
                <select
                  className={ui.select}
                  value={typeId}
                  onChange={(e) => handleTypeChange(e.target.value)}
                >
                  {graph.connectionTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className={ui.field}>
                <label className={ui.fieldLabel}>Directionality</label>
                <div className={ui.grid2}>
                  <button
                    type="button"
                    className={`${ui.btn} ${direction === 'bidirectional' ? ui.btnActive : ''}`}
                    onClick={() => setDirection('bidirectional')}
                  >
                    <ArrowLeftRight size={14} /> Bidirectional
                  </button>
                  <button
                    type="button"
                    className={`${ui.btn} ${direction === 'unidirectional' ? ui.btnActive : ''}`}
                    onClick={() => setDirection('unidirectional')}
                  >
                    <ArrowRight size={14} /> Unidirectional
                  </button>
                </div>
              </div>

              <div className={ui.field}>
                <label className={ui.fieldLabel}>
                  <span>Description</span>
                  <span className={ui.badge}>Always available</span>
                </label>
                <textarea
                  className={ui.textarea}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe how these people are connected..."
                />
              </div>

              {selectedType && selectedType.propertySchema.length > 0 && (
                <>
                  <hr className={ui.divider} />
                  <span className={ui.fieldLabel}>{selectedType.name} Properties</span>
                  <DynamicPropertyFields
                    schema={selectedType.propertySchema}
                    values={properties}
                    onChange={(k, v) => setProperties((prev) => ({ ...prev, [k]: v }))}
                  />
                </>
              )}
            </div>

            <div className={ui.dialogFooter}>
              <Dialog.Close asChild>
                <button type="button" className={ui.btn}>
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="submit"
                className={`${ui.btn} ${ui.btnPrimary}`}
                disabled={submitting || !typeId || sourceId === targetId}
              >
                {submitting ? 'Creating...' : 'Create Connection'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
