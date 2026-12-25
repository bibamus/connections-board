import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  Atom,
  BarChart3,
  ChevronDown,
  GitBranch,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  MessageSquareOff,
  MessageSquarePlus,
  MousePointer2,
  Redo2,
  RotateCcw,
  Route,
  Sliders,
  Sparkles,
  Undo2,
  UserPlus,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { type LayoutMode, canCommentOnGraph, canEditGraph } from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { useAnalyticsStore } from '../store/analyticsStore.js';
import { useHistoryStore } from '../store/historyStore.js';
import { useCommentsStore } from '../store/commentsStore.js';
import { detectCommunitiesLouvain } from '../engine/analytics/index.js';
import { computeAutoLayout, type ClusterBadge } from '../engine/layouts/index.js';
import { realtimeClient } from '../realtime/socketClient.js';
import ui from './ui.module.css';
import styles from './CanvasToolbar.module.css';

interface CanvasToolbarProps {
  zoomPercent: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitToScreen: () => void;
  onAnimateLayout: (
    positions: Array<{ id: string; x: number; y: number }>,
    clusters?: ClusterBadge[],
  ) => void;
}

const LAYOUT_MODES: Array<{ mode: LayoutMode; label: string; hint: string }> = [
  { mode: 'force', label: 'Force-Directed', hint: 'Organic clustering' },
  { mode: 'hierarchical', label: 'Hierarchical', hint: 'Layered flow' },
  { mode: 'radial', label: 'Radial / Rings', hint: 'Degrees of separation' },
  { mode: 'circular', label: 'Circular', hint: 'Sorted ring' },
  { mode: 'grid', label: 'Grid', hint: 'Sorted matrix' },
  { mode: 'clustered', label: 'Clustered', hint: 'Grouped by attribute' },
];

export function CanvasToolbar({
  zoomPercent,
  onZoomIn,
  onZoomOut,
  onFitToScreen,
  onAnimateLayout,
}: CanvasToolbarProps) {
  const graph = useGraphStore((s) => s.graph);
  const activeTool = useGraphStore((s) => s.activeTool);
  const setActiveTool = useGraphStore((s) => s.setActiveTool);
  const selectedPersonId = useGraphStore((s) => s.selectedPersonId);

  const physicsEnabled = useGraphStore((s) => s.physicsEnabled);
  const setPhysicsEnabled = useGraphStore((s) => s.setPhysicsEnabled);
  const physicsConfig = useGraphStore((s) => s.physicsConfig);
  const updatePhysicsConfig = useGraphStore((s) => s.updatePhysicsConfig);
  const resetPhysicsConfig = useGraphStore((s) => s.resetPhysicsConfig);

  const layoutOptions = useGraphStore((s) => s.layoutOptions);
  const updateLayoutOptions = useGraphStore((s) => s.updateLayoutOptions);
  const pushToast = useGraphStore((s) => s.pushToast);

  const analyticsOpen = useAnalyticsStore((s) => s.panelOpen);
  const analyticsTab = useAnalyticsStore((s) => s.activeTab);
  const openAnalytics = useAnalyticsStore((s) => s.openPanel);
  const toggleAnalytics = useAnalyticsStore((s) => s.togglePanel);

  const undoStack = useHistoryStore((s) => s.undoStack);
  const redoStack = useHistoryStore((s) => s.redoStack);
  const undoRedoBusy = useHistoryStore((s) => s.undoRedoBusy);
  const previewRevision = useHistoryStore((s) => s.previewRevision);

  const showCommentPins = useCommentsStore((s) => s.showCommentPins);
  const toggleShowCommentPins = useCommentsStore((s) => s.toggleShowCommentPins);
  const openThreadCount = useCommentsStore(
    (s) => s.threads.filter((t) => t.status === 'open').length,
  );

  const [sorting, setSorting] = useState(false);

  if (!graph) return null;

  const isPreview = previewRevision !== null;
  const editable = canEditGraph(graph.currentUserRole) && !isPreview;
  const commentable = canCommentOnGraph(graph.currentUserRole) && !isPreview;
  const topUndo = undoStack[undoStack.length - 1];
  const topRedo = redoStack[redoStack.length - 1];

  const runAutoSort = async (modeOverride?: LayoutMode) => {
    if (graph.people.length === 0) return;
    const mode = modeOverride ?? layoutOptions.mode;
    if (modeOverride) updateLayoutOptions({ mode: modeOverride });

    setSorting(true);
    try {
      let communityLabelsByPersonId: Record<string, string> | undefined;
      if (mode === 'clustered' && layoutOptions.clusterBy === 'community') {
        const commResult = detectCommunitiesLouvain(graph.people, graph.connections);
        communityLabelsByPersonId = {};
        for (const c of commResult.communities) {
          for (const pid of c.nodeIds) {
            communityLabelsByPersonId[pid] = c.label;
          }
        }
      }

      const result = await computeAutoLayout({
        mode,
        people: graph.people,
        connections: graph.connections,
        connectionTypes: graph.connectionTypes,
        selectedPersonId,
        sortBy: layoutOptions.sortBy,
        hierarchicalDirection: layoutOptions.hierarchicalDirection,
        clusterBy: layoutOptions.clusterBy,
        communityLabelsByPersonId,
      });

      onAnimateLayout(result.positions, result.clusters);

      if (editable && layoutOptions.syncToCollaborators) {
        await realtimeClient.commitPositions(result.positions);
      }

      setTimeout(() => onFitToScreen(), 480);
      const label = LAYOUT_MODES.find((m) => m.mode === mode)?.label ?? mode;
      pushToast(
        'info',
        editable
          ? `Applied ${label} auto-sort`
          : `Previewing ${label} layout locally (read-only)`,
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Auto-sort failed');
    } finally {
      setSorting(false);
    }
  };

  const activeModeLabel =
    LAYOUT_MODES.find((m) => m.mode === layoutOptions.mode)?.label ?? 'Auto-Sort';

  return (
    <div className={styles.toolbar}>
      {/* Interaction Tools */}
      <button
        type="button"
        className={`${ui.btn} ${activeTool === 'select' ? ui.btnActive : ''}`}
        onClick={() => setActiveTool('select')}
        title="Select & Pan (1)"
      >
        <MousePointer2 size={15} />
      </button>
      {editable && (
        <>
          <button
            type="button"
            className={`${ui.btn} ${activeTool === 'add-person' ? ui.btnActive : ''}`}
            onClick={() => setActiveTool(activeTool === 'add-person' ? 'select' : 'add-person')}
            title="Add Person on click (2)"
          >
            <UserPlus size={15} /> Add Person
          </button>
          <button
            type="button"
            className={`${ui.btn} ${activeTool === 'connect' ? ui.btnActive : ''}`}
            onClick={() => setActiveTool(activeTool === 'connect' ? 'select' : 'connect')}
            title="Drag between people to connect (3)"
          >
            <GitBranch size={15} /> Connect
          </button>

          <div className={styles.sep} />

          <button
            type="button"
            className={`${ui.btn} ${ui.btnIcon}`}
            disabled={!topUndo || undoRedoBusy}
            onClick={() => void realtimeClient.undo()}
            title={topUndo ? `Undo: ${topUndo.label} (Ctrl/Cmd+Z)` : 'Nothing to undo (Ctrl/Cmd+Z)'}
            aria-label="Undo"
          >
            <Undo2 size={15} />
          </button>
          <button
            type="button"
            className={`${ui.btn} ${ui.btnIcon}`}
            disabled={!topRedo || undoRedoBusy}
            onClick={() => void realtimeClient.redo()}
            title={
              topRedo
                ? `Redo: ${topRedo.label} (Ctrl/Cmd+Shift+Z)`
                : 'Nothing to redo (Ctrl/Cmd+Shift+Z)'
            }
            aria-label="Redo"
          >
            <Redo2 size={15} />
          </button>
        </>
      )}

      {commentable && (
        <button
          type="button"
          className={`${ui.btn} ${activeTool === 'comment' ? ui.btnActive : ''}`}
          onClick={() => setActiveTool(activeTool === 'comment' ? 'select' : 'comment')}
          title="Comment tool — click any person, connection, or canvas area (C)"
        >
          <MessageSquarePlus size={15} /> Comment
        </button>
      )}

      {!isPreview && (
        <button
          type="button"
          className={`${ui.btn} ${ui.btnIcon} ${showCommentPins && openThreadCount > 0 ? ui.btnActive : ''}`}
          onClick={toggleShowCommentPins}
          title={
            showCommentPins
              ? `Hide comment pins on canvas (${openThreadCount} open)`
              : `Show comment pins on canvas (${openThreadCount} open)`
          }
          aria-label="Toggle comment pins"
        >
          {showCommentPins ? <MessageSquare size={15} /> : <MessageSquareOff size={15} />}
        </button>
      )}

      <div className={styles.sep} />

      {/* Auto-Sort Controls */}
      <button
        type="button"
        className={ui.btn}
        onClick={() => void runAutoSort()}
        disabled={sorting || graph.people.length === 0}
        title={`Run ${activeModeLabel} Auto-Sort`}
      >
        <Sparkles size={15} /> {sorting ? 'Sorting...' : `Sort: ${activeModeLabel}`}
      </button>

      <Popover.Root>
        <Popover.Trigger asChild>
          <button
            type="button"
            className={`${ui.btn} ${ui.btnIcon}`}
            title="Choose Auto-Sort Mode & Options"
          >
            <ChevronDown size={15} />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content className={ui.popoverContent} side="top" sideOffset={10} align="center">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: 300 }}>
              <div className={ui.rowBetween}>
                <strong style={{ fontSize: 13 }}>
                  <LayoutGrid size={13} style={{ verticalAlign: -2, marginRight: 5 }} />
                  Auto-Sort Modes
                </strong>
              </div>

              <div className={styles.modeGrid}>
                {LAYOUT_MODES.map((m) => (
                  <button
                    key={m.mode}
                    type="button"
                    className={`${ui.btn} ${layoutOptions.mode === m.mode ? ui.btnActive : ''}`}
                    style={{
                      height: 'auto',
                      padding: '8px 10px',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: 2,
                    }}
                    onClick={() => void runAutoSort(m.mode)}
                  >
                    <span style={{ fontWeight: 600, fontSize: 12.5 }}>{m.label}</span>
                    <span style={{ fontSize: 11, opacity: 0.78 }}>{m.hint}</span>
                  </button>
                ))}
              </div>

              {(layoutOptions.mode === 'circular' || layoutOptions.mode === 'grid') && (
                <div className={ui.field}>
                  <label className={ui.fieldLabel}>Sort Order</label>
                  <select
                    className={ui.select}
                    value={layoutOptions.sortBy}
                    onChange={(e) => updateLayoutOptions({ sortBy: e.target.value })}
                  >
                    <option value="name">Name (A → Z)</option>
                    <option value="degree">Most Connected First</option>
                    <option value="createdAt">Date Added</option>
                    {graph.personPropertyDefs.map((def) => (
                      <option key={def.id} value={`prop:${def.key}`}>
                        Property: {def.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {layoutOptions.mode === 'hierarchical' && (
                <div className={ui.field}>
                  <label className={ui.fieldLabel}>Flow Direction</label>
                  <select
                    className={ui.select}
                    value={layoutOptions.hierarchicalDirection}
                    onChange={(e) =>
                      updateLayoutOptions({
                        hierarchicalDirection: e.target.value as 'DOWN' | 'RIGHT',
                      })
                    }
                  >
                    <option value="DOWN">Top to Bottom</option>
                    <option value="RIGHT">Left to Right</option>
                  </select>
                </div>
              )}

              {layoutOptions.mode === 'clustered' && (
                <div className={ui.field}>
                  <label className={ui.fieldLabel}>Cluster By</label>
                  <select
                    className={ui.select}
                    value={layoutOptions.clusterBy}
                    onChange={(e) => updateLayoutOptions({ clusterBy: e.target.value })}
                  >
                    <option value="tag">First Tag</option>
                    <option value="dominantType">Dominant Connection Type</option>
                    <option value="community">Detected Community (Louvain)</option>
                    {graph.personPropertyDefs.map((def) => (
                      <option key={def.id} value={`prop:${def.key}`}>
                        Property: {def.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {layoutOptions.mode === 'radial' && (
                <p className={ui.muted}>
                  Tip: Select a person first to place them at the center of the radial rings.
                </p>
              )}

              {editable ? (
                <label className={ui.row} style={{ fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={layoutOptions.syncToCollaborators}
                    onChange={(e) =>
                      updateLayoutOptions({ syncToCollaborators: e.target.checked })
                    }
                  />
                  Sync sorted layout to all collaborators
                </label>
              ) : (
                <p className={ui.muted}>
                  Read-only preview: auto-sort rearranges the canvas locally for you only.
                </p>
              )}

              <button
                type="button"
                className={`${ui.btn} ${ui.btnPrimary}`}
                onClick={() => void runAutoSort()}
                disabled={sorting}
              >
                <Sparkles size={14} /> Apply {activeModeLabel}
              </button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      {editable && (
        <>
          <div className={styles.sep} />

          {/* Interactive Physics Mode */}
          <button
            type="button"
            className={`${ui.btn} ${physicsEnabled ? styles.physicsOn : ''}`}
            onClick={() => setPhysicsEnabled(!physicsEnabled)}
            title="Toggle Interactive Physics Mode when moving nodes (P)"
          >
            <Atom size={15} /> Physics: {physicsEnabled ? 'ON' : 'OFF'}
          </button>

          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnIcon}`}
                title="Physics Settings"
              >
                <Sliders size={14} />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className={ui.popoverContent} side="top" sideOffset={10} align="center">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: 260 }}>
                  <div className={ui.rowBetween}>
                    <strong style={{ fontSize: 13 }}>Physics Tuning</strong>
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                      onClick={resetPhysicsConfig}
                    >
                      <RotateCcw size={12} /> Reset
                    </button>
                  </div>

                  <div className={styles.sliderRow}>
                    <div className={ui.rowBetween} style={{ fontSize: 12 }}>
                      <span>Repulsion</span>
                      <span className={ui.muted}>{Math.abs(physicsConfig.repulsion)}</span>
                    </div>
                    <input
                      type="range"
                      min={80}
                      max={900}
                      step={20}
                      value={Math.abs(physicsConfig.repulsion)}
                      onChange={(e) =>
                        updatePhysicsConfig({ repulsion: -Number(e.target.value) })
                      }
                    />
                  </div>

                  <div className={styles.sliderRow}>
                    <div className={ui.rowBetween} style={{ fontSize: 12 }}>
                      <span>Link Distance</span>
                      <span className={ui.muted}>{physicsConfig.linkDistance}px</span>
                    </div>
                    <input
                      type="range"
                      min={70}
                      max={340}
                      step={10}
                      value={physicsConfig.linkDistance}
                      onChange={(e) =>
                        updatePhysicsConfig({ linkDistance: Number(e.target.value) })
                      }
                    />
                  </div>

                  <div className={styles.sliderRow}>
                    <div className={ui.rowBetween} style={{ fontSize: 12 }}>
                      <span>Collision Radius</span>
                      <span className={ui.muted}>{physicsConfig.collisionRadius}px</span>
                    </div>
                    <input
                      type="range"
                      min={28}
                      max={95}
                      step={2}
                      value={physicsConfig.collisionRadius}
                      onChange={(e) =>
                        updatePhysicsConfig({ collisionRadius: Number(e.target.value) })
                      }
                    />
                  </div>

                  <label className={ui.row} style={{ fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={physicsConfig.continuous}
                      onChange={(e) => updatePhysicsConfig({ continuous: e.target.checked })}
                    />
                    Keep simulation continuously alive
                  </label>
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </>
      )}

      <div className={styles.sep} />

      {/* Analytics & Pathfinding Controls */}
      <button
        type="button"
        className={`${ui.btn} ${analyticsOpen && analyticsTab === 'pathfinder' ? ui.btnActive : ''}`}
        onClick={() => {
          if (selectedPersonId && !useAnalyticsStore.getState().pathSourceId) {
            useAnalyticsStore.getState().startPathFrom(selectedPersonId);
          } else {
            openAnalytics('pathfinder');
          }
        }}
        title="Find Shortest Path (Ctrl/Cmd+Shift+P)"
      >
        <Route size={15} /> Find Path
      </button>

      <button
        type="button"
        className={`${ui.btn} ${analyticsOpen ? ui.btnActive : ''}`}
        onClick={toggleAnalytics}
        title="Toggle Graph Analytics Panel"
      >
        <BarChart3 size={15} /> Analytics
      </button>

      <div className={styles.sep} />

      {/* Camera Zoom Controls */}
      <button
        type="button"
        className={`${ui.btn} ${ui.btnIcon}`}
        onClick={onZoomOut}
        title="Zoom out"
      >
        <ZoomOut size={15} />
      </button>
      <span className={styles.zoomLabel}>{zoomPercent}%</span>
      <button
        type="button"
        className={`${ui.btn} ${ui.btnIcon}`}
        onClick={onZoomIn}
        title="Zoom in"
      >
        <ZoomIn size={15} />
      </button>
      <button
        type="button"
        className={`${ui.btn} ${ui.btnIcon}`}
        onClick={onFitToScreen}
        title="Fit graph to screen (F)"
      >
        <Maximize2 size={14} />
      </button>
    </div>
  );
}
