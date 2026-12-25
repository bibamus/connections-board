import { AlertTriangle, Crosshair, Layers, Route, Sparkles, X } from 'lucide-react';
import { canEditGraph, type EgoDirection } from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { useAnalyticsStore } from '../store/analyticsStore.js';
import { METRIC_LABELS } from '../engine/analytics/index.js';
import { computeAutoLayout, type ClusterBadge } from '../engine/layouts/index.js';
import { realtimeClient } from '../realtime/socketClient.js';
import ui from './ui.module.css';
import styles from './CanvasAnalyticsOverlay.module.css';

interface CanvasAnalyticsOverlayProps {
  onAnimateLayout: (
    positions: Array<{ id: string; x: number; y: number }>,
    clusters?: ClusterBadge[],
  ) => void;
  onFitToScreen: () => void;
}

export function CanvasAnalyticsOverlay({
  onAnimateLayout,
  onFitToScreen,
}: CanvasAnalyticsOverlayProps) {
  const graph = useGraphStore((s) => s.graph);
  const layoutOptions = useGraphStore((s) => s.layoutOptions);
  const pushToast = useGraphStore((s) => s.pushToast);

  const egoCenterPersonId = useAnalyticsStore((s) => s.egoCenterPersonId);
  const egoHops = useAnalyticsStore((s) => s.egoHops);
  const egoDirection = useAnalyticsStore((s) => s.egoDirection);
  const egoHideNonNeighbors = useAnalyticsStore((s) => s.egoHideNonNeighbors);
  const egoResult = useAnalyticsStore((s) => s.egoResult);
  const setEgoHops = useAnalyticsStore((s) => s.setEgoHops);
  const setEgoDirection = useAnalyticsStore((s) => s.setEgoDirection);
  const setEgoHideNonNeighbors = useAnalyticsStore((s) => s.setEgoHideNonNeighbors);
  const clearEgoFocus = useAnalyticsStore((s) => s.clearEgoFocus);

  const pathResults = useAnalyticsStore((s) => s.pathResults);
  const selectedPathIndex = useAnalyticsStore((s) => s.selectedPathIndex);
  const clearPath = useAnalyticsStore((s) => s.clearPath);
  const openPanel = useAnalyticsStore((s) => s.openPanel);

  const sizeByMetric = useAnalyticsStore((s) => s.sizeByMetric);
  const colorByMetric = useAnalyticsStore((s) => s.colorByMetric);
  const showCommunityHulls = useAnalyticsStore((s) => s.showCommunityHulls);
  const highlightArticulationPoints = useAnalyticsStore((s) => s.highlightArticulationPoints);
  const centrality = useAnalyticsStore((s) => s.centrality);
  const communities = useAnalyticsStore((s) => s.communities);
  const clearVisualEncodings = useAnalyticsStore((s) => s.clearVisualEncodings);

  if (!graph) return null;

  const activePath = pathResults[selectedPathIndex] ?? null;
  const egoPerson = egoCenterPersonId
    ? graph.people.find((p) => p.id === egoCenterPersonId) ?? null
    : null;

  const hasEncoding = Boolean(
    sizeByMetric || colorByMetric || showCommunityHulls || highlightArticulationPoints,
  );

  if (!egoResult && !activePath && !hasEncoding) return null;

  const handleRadialFromEgo = async () => {
    if (!egoCenterPersonId) return;
    const result = await computeAutoLayout({
      mode: 'radial',
      people: graph.people,
      connections: graph.connections,
      connectionTypes: graph.connectionTypes,
      selectedPersonId: egoCenterPersonId,
    });
    onAnimateLayout(result.positions, result.clusters);
    if (canEditGraph(graph.currentUserRole) && layoutOptions.syncToCollaborators) {
      await realtimeClient.commitPositions(result.positions);
    }
    setTimeout(() => onFitToScreen(), 480);
    pushToast('info', `Centered radial layout on ${egoPerson?.name ?? 'person'}`);
  };

  return (
    <div className={styles.overlayStack}>
      {/* Active Ego-Network Focus Controls */}
      {egoResult && egoPerson && (
        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <span className={styles.cardTitle}>
              <Crosshair size={13} style={{ color: 'var(--accent)' }} />
              Focus: {egoPerson.name}
            </span>
            <button
              type="button"
              className={styles.closeBtn}
              onClick={clearEgoFocus}
              title="Clear neighborhood focus (Esc)"
            >
              <X size={13} />
            </button>
          </div>

          <div className={ui.muted}>
            Showing {egoResult.nodeIds.length} of {graph.people.length} people within {egoHops}{' '}
            {egoHops === 1 ? 'hop' : 'hops'}
          </div>

          <div className={styles.pillGroup}>
            {([1, 2, 3] as const).map((h) => (
              <button
                key={h}
                type="button"
                className={`${styles.segBtn} ${egoHops === h ? styles.segBtnActive : ''}`}
                onClick={() => setEgoHops(h, graph)}
              >
                {h} {h === 1 ? 'hop' : 'hops'}
              </button>
            ))}
          </div>

          <div className={styles.pillGroup}>
            {(['all', 'incoming', 'outgoing'] as EgoDirection[]).map((dir) => (
              <button
                key={dir}
                type="button"
                className={`${styles.segBtn} ${egoDirection === dir ? styles.segBtnActive : ''}`}
                onClick={() => setEgoDirection(dir, graph)}
              >
                {dir === 'all' ? 'All' : dir === 'incoming' ? 'In ←' : 'Out →'}
              </button>
            ))}
            <button
              type="button"
              className={`${styles.segBtn} ${egoHideNonNeighbors ? styles.segBtnActive : ''}`}
              onClick={() => setEgoHideNonNeighbors(!egoHideNonNeighbors)}
              title="Toggle between dimming or hiding outside nodes"
            >
              {egoHideNonNeighbors ? 'Hidden' : 'Dimmed'}
            </button>
          </div>

          <button
            type="button"
            className={`${ui.btn} ${ui.btnSm}`}
            onClick={() => void handleRadialFromEgo()}
          >
            <Sparkles size={12} /> Radial Layout Centered Here
          </button>
        </div>
      )}

      {/* Active Shortest Path Pill */}
      {activePath && (
        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <span className={styles.cardTitle}>
              <Route size={13} style={{ color: 'var(--accent)' }} />
              Path: {activePath.hops} {activePath.hops === 1 ? 'hop' : 'hops'}
            </span>
            <div className={ui.row} style={{ gap: 4 }}>
              <button
                type="button"
                className={styles.segBtn}
                onClick={() => openPanel('pathfinder')}
              >
                Details
              </button>
              <button
                type="button"
                className={styles.closeBtn}
                onClick={clearPath}
                title="Clear path highlight (Esc)"
              >
                <X size={13} />
              </button>
            </div>
          </div>
          <div className={ui.muted}>
            {activePath.nodeIds
              .map((id) => graph.people.find((p) => p.id === id)?.name ?? '?')
              .join(' → ')}
          </div>
        </div>
      )}

      {/* Active Visual Encoding Legend */}
      {hasEncoding && (
        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <span className={styles.cardTitle}>
              <Layers size={13} style={{ color: 'var(--accent)' }} />
              Visual Legend
            </span>
            <button
              type="button"
              className={styles.closeBtn}
              onClick={clearVisualEncodings}
              title="Clear visual encodings"
            >
              <X size={13} />
            </button>
          </div>

          {sizeByMetric && (
            <div className={styles.scalePreview}>
              <span>Size: {METRIC_LABELS[sizeByMetric]}</span>
              <div className={styles.dots}>
                <span className={styles.dot} style={{ width: 7, height: 7 }} />
                <span className={styles.dot} style={{ width: 11, height: 11 }} />
                <span className={styles.dot} style={{ width: 15, height: 15 }} />
              </div>
            </div>
          )}

          {colorByMetric && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div className={ui.rowBetween} style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                <span>Ring: {METRIC_LABELS[colorByMetric]}</span>
                {centrality && (
                  <span>
                    {centrality.min[colorByMetric].toFixed(
                      colorByMetric === 'degree' ||
                        colorByMetric === 'inDegree' ||
                        colorByMetric === 'outDegree'
                        ? 0
                        : 2,
                    )}{' '}
                    –{' '}
                    {centrality.max[colorByMetric].toFixed(
                      colorByMetric === 'degree' ||
                        colorByMetric === 'inDegree' ||
                        colorByMetric === 'outDegree'
                        ? 0
                        : 2,
                    )}
                  </span>
                )}
              </div>
              <div className={styles.gradientBar} />
            </div>
          )}

          {showCommunityHulls && communities && (
            <div className={ui.rowBetween} style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              <span>Communities ({communities.communities.length})</span>
              <span>Q = {communities.modularity.toFixed(2)}</span>
            </div>
          )}

          {highlightArticulationPoints && (
            <div className={ui.row} style={{ fontSize: 11, color: 'var(--warning)' }}>
              <AlertTriangle size={12} />
              <span>Highlighting bridges &amp; cut points</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
