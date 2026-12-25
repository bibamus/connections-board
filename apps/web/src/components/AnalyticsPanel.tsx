import { useEffect, useMemo, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  Award,
  BarChart3,
  Check,
  Copy,
  Eye,
  HeartPulse,
  Layers,
  Network,
  Route,
  Sparkles,
  Tag,
  Users,
  X,
} from 'lucide-react';
import { type CentralityMetric, canEditGraph } from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { type AnalyticsTab, useAnalyticsStore } from '../store/analyticsStore.js';
import { realtimeClient } from '../realtime/socketClient.js';
import { getInitials } from '../engine/geometry.js';
import {
  METRIC_DESCRIPTIONS,
  METRIC_LABELS,
  getHeatmapColor,
} from '../engine/analytics/index.js';
import { computeAutoLayout, type ClusterBadge } from '../engine/layouts/index.js';
import ui from './ui.module.css';
import styles from './AnalyticsPanel.module.css';

interface AnalyticsPanelProps {
  onFocusPerson: (personId: string) => void;
  onFocusPeople: (personIds: string[]) => void;
  onAnimateLayout: (
    positions: Array<{ id: string; x: number; y: number }>,
    clusters?: ClusterBadge[],
  ) => void;
  onFitToScreen: () => void;
}

const METRIC_ORDER: CentralityMetric[] = [
  'degree',
  'inDegree',
  'outDegree',
  'betweenness',
  'closeness',
  'pagerank',
];

function formatMetricValue(metric: CentralityMetric, value: number): string {
  if (metric === 'degree' || metric === 'inDegree' || metric === 'outDegree') {
    return String(Math.round(value));
  }
  if (metric === 'pagerank') {
    return `${(value * 100).toFixed(1)}%`;
  }
  return value.toFixed(3);
}

export function AnalyticsPanel({
  onFocusPerson,
  onFocusPeople,
  onAnimateLayout,
  onFitToScreen,
}: AnalyticsPanelProps) {
  const graph = useGraphStore((s) => s.graph);
  const selectPerson = useGraphStore((s) => s.selectPerson);
  const pushToast = useGraphStore((s) => s.pushToast);
  const layoutOptions = useGraphStore((s) => s.layoutOptions);
  const updateLayoutOptions = useGraphStore((s) => s.updateLayoutOptions);

  const panelOpen = useAnalyticsStore((s) => s.panelOpen);
  const activeTab = useAnalyticsStore((s) => s.activeTab);
  const closePanel = useAnalyticsStore((s) => s.closePanel);
  const setActiveTab = useAnalyticsStore((s) => s.setActiveTab);

  // Pathfinder state
  const pathSourceId = useAnalyticsStore((s) => s.pathSourceId);
  const pathTargetId = useAnalyticsStore((s) => s.pathTargetId);
  const pathDirected = useAnalyticsStore((s) => s.pathDirected);
  const pathAllowedTypeIds = useAnalyticsStore((s) => s.pathAllowedTypeIds);
  const pathWeightPropertyKey = useAnalyticsStore((s) => s.pathWeightPropertyKey);
  const pathMaxPaths = useAnalyticsStore((s) => s.pathMaxPaths);
  const pathResults = useAnalyticsStore((s) => s.pathResults);
  const selectedPathIndex = useAnalyticsStore((s) => s.selectedPathIndex);
  const pathHasSearched = useAnalyticsStore((s) => s.pathHasSearched);

  const setPathSource = useAnalyticsStore((s) => s.setPathSource);
  const setPathTarget = useAnalyticsStore((s) => s.setPathTarget);
  const swapPathEndpoints = useAnalyticsStore((s) => s.swapPathEndpoints);
  const setPathDirected = useAnalyticsStore((s) => s.setPathDirected);
  const togglePathAllowedType = useAnalyticsStore((s) => s.togglePathAllowedType);
  const clearPathAllowedTypes = useAnalyticsStore((s) => s.clearPathAllowedTypes);
  const setPathWeightPropertyKey = useAnalyticsStore((s) => s.setPathWeightPropertyKey);
  const setPathMaxPaths = useAnalyticsStore((s) => s.setPathMaxPaths);
  const runPathfinding = useAnalyticsStore((s) => s.runPathfinding);
  const selectPathIndex = useAnalyticsStore((s) => s.selectPathIndex);
  const clearPath = useAnalyticsStore((s) => s.clearPath);

  // Visual encodings & cached results
  const sizeByMetric = useAnalyticsStore((s) => s.sizeByMetric);
  const colorByMetric = useAnalyticsStore((s) => s.colorByMetric);
  const rankingsMetric = useAnalyticsStore((s) => s.rankingsMetric);
  const centralityDirected = useAnalyticsStore((s) => s.centralityDirected);
  const showCommunityHulls = useAnalyticsStore((s) => s.showCommunityHulls);
  const highlightArticulationPoints = useAnalyticsStore((s) => s.highlightArticulationPoints);
  const centrality = useAnalyticsStore((s) => s.centrality);
  const communities = useAnalyticsStore((s) => s.communities);
  const health = useAnalyticsStore((s) => s.health);

  const setSizeByMetric = useAnalyticsStore((s) => s.setSizeByMetric);
  const setColorByMetric = useAnalyticsStore((s) => s.setColorByMetric);
  const setRankingsMetric = useAnalyticsStore((s) => s.setRankingsMetric);
  const setCentralityDirected = useAnalyticsStore((s) => s.setCentralityDirected);
  const setShowCommunityHulls = useAnalyticsStore((s) => s.setShowCommunityHulls);
  const setHighlightedCommunityId = useAnalyticsStore((s) => s.setHighlightedCommunityId);
  const setHighlightArticulationPoints = useAnalyticsStore((s) => s.setHighlightArticulationPoints);
  const clearVisualEncodings = useAnalyticsStore((s) => s.clearVisualEncodings);
  const ensureComputed = useAnalyticsStore((s) => s.ensureComputed);
  const buildShareableUrl = useAnalyticsStore((s) => s.buildShareableUrl);

  const [applyingTagsCommId, setApplyingTagsCommId] = useState<number | null>(null);
  const [clusteringLayout, setClusteringLayout] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    if (graph && panelOpen) {
      ensureComputed(graph);
    }
  }, [graph, graph?.revision, panelOpen, centralityDirected, ensureComputed]);

  const sortedPeople = useMemo(() => {
    if (!graph) return [];
    return [...graph.people].sort((a, b) => a.name.localeCompare(b.name));
  }, [graph]);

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

  // Discover numeric properties across connection types and actual connection bags
  const numericWeightKeys = useMemo(() => {
    if (!graph) return [];
    const map = new Map<string, string>();
    for (const ct of graph.connectionTypes) {
      for (const prop of ct.propertySchema) {
        if (prop.fieldType === 'number') {
          map.set(prop.key, prop.label);
        }
      }
    }
    for (const conn of graph.connections) {
      for (const [k, v] of Object.entries(conn.properties ?? {})) {
        if (typeof v === 'number' && Number.isFinite(v) && !map.has(k)) {
          map.set(k, k);
        }
      }
    }
    return Array.from(map.entries()).map(([key, label]) => ({ key, label }));
  }, [graph]);

  const rankedPeople = useMemo(() => {
    if (!graph || !centrality) return [];
    return [...graph.people]
      .map((person) => ({
        person,
        score: centrality.scores[person.id]?.[rankingsMetric] ?? 0,
        normalized: centrality.normalized[rankingsMetric]?.[person.id] ?? 0,
      }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.person.name.localeCompare(b.person.name);
      });
  }, [graph, centrality, rankingsMetric]);

  if (!panelOpen || !graph) return null;

  const editable = canEditGraph(graph.currentUserRole);
  const activePath = pathResults[selectedPathIndex] ?? null;

  const jumpToPerson = (personId: string) => {
    selectPerson(personId);
    onFocusPerson(personId);
    realtimeClient.emitSelection([personId], [], null);
  };

  const handleFindPaths = () => {
    if (!pathSourceId || !pathTargetId) {
      pushToast('info', 'Select both Person A and Person B first');
      return;
    }
    const found = runPathfinding(graph);
    if (found[0]) {
      onFocusPeople(found[0].nodeIds);
    }
  };

  const handleCopyViewLink = async () => {
    const shareUrl = buildShareableUrl();
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedUrl(true);
      pushToast('success', 'Copied shareable analytics view link');
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      pushToast('info', shareUrl);
    }
  };

  const handleApplyCommunityAsTags = async (communityId: number, label: string, nodeIds: string[]) => {
    if (!editable) return;
    setApplyingTagsCommId(communityId);
    try {
      let updatedCount = 0;
      for (const pid of nodeIds) {
        const person = peopleById.get(pid);
        if (!person) continue;
        if (person.tags.includes(label)) continue;
        await realtimeClient.updatePerson(pid, { tags: [...person.tags, label] });
        updatedCount++;
      }
      pushToast(
        'success',
        updatedCount > 0
          ? `Added tag "${label}" to ${updatedCount} ${updatedCount === 1 ? 'person' : 'people'}`
          : `All members already have tag "${label}"`,
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to apply community tags');
    } finally {
      setApplyingTagsCommId(null);
    }
  };

  const handleClusterByCommunity = async () => {
    if (!communities || graph.people.length === 0) return;
    setClusteringLayout(true);
    try {
      const communityLabelsByPersonId: Record<string, string> = {};
      for (const comm of communities.communities) {
        for (const pid of comm.nodeIds) {
          communityLabelsByPersonId[pid] = comm.label;
        }
      }
      updateLayoutOptions({ mode: 'clustered', clusterBy: 'community' });
      const result = await computeAutoLayout({
        mode: 'clustered',
        people: graph.people,
        connections: graph.connections,
        connectionTypes: graph.connectionTypes,
        clusterBy: 'community',
        communityLabelsByPersonId,
      });
      onAnimateLayout(result.positions, result.clusters);
      setShowCommunityHulls(true);
      if (editable && layoutOptions.syncToCollaborators) {
        await realtimeClient.commitPositions(result.positions);
      }
      setTimeout(() => onFitToScreen(), 480);
      pushToast('success', 'Clustered layout by detected communities');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Community layout failed');
    } finally {
      setClusteringLayout(false);
    }
  };

  return (
    <aside className={styles.panel} aria-label="Graph Analytics">
      <div className={styles.header}>
        <div className={styles.headerTitle}>
          <BarChart3 size={16} style={{ color: 'var(--accent)' }} />
          <span>Graph Analytics</span>
        </div>
        <div className={ui.row}>
          <button
            type="button"
            className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
            onClick={() => void handleCopyViewLink()}
            title="Copy shareable analytics view link"
          >
            {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
          </button>
          <button
            type="button"
            className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
            onClick={closePanel}
            aria-label="Close analytics panel"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <Tabs.Root
        className={styles.tabsRoot}
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as AnalyticsTab)}
      >
        <Tabs.List className={styles.tabsList}>
          <Tabs.Trigger className={styles.tabTrigger} value="overview">
            <Activity size={14} />
            <span>Overview</span>
          </Tabs.Trigger>
          <Tabs.Trigger className={styles.tabTrigger} value="pathfinder">
            <Route size={14} />
            <span>Paths</span>
          </Tabs.Trigger>
          <Tabs.Trigger className={styles.tabTrigger} value="rankings">
            <Award size={14} />
            <span>Rankings</span>
          </Tabs.Trigger>
          <Tabs.Trigger className={styles.tabTrigger} value="communities">
            <Users size={14} />
            <span>Groups</span>
          </Tabs.Trigger>
          <Tabs.Trigger className={styles.tabTrigger} value="health">
            <HeartPulse size={14} />
            <span>Health</span>
          </Tabs.Trigger>
        </Tabs.List>

        {/* OVERVIEW TAB */}
        <Tabs.Content className={styles.tabContent} value="overview">
          {health && (
            <div className={styles.kpiGrid}>
              <div className={styles.kpiCard}>
                <span className={styles.kpiValue}>{health.nodeCount}</span>
                <span className={styles.kpiLabel}>People</span>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiValue}>{health.edgeCount}</span>
                <span className={styles.kpiLabel}>Connections</span>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiValue}>{(health.density * 100).toFixed(1)}%</span>
                <span className={styles.kpiLabel}>Graph Density</span>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiValue}>{health.connectedComponents}</span>
                <span className={styles.kpiLabel}>Components</span>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiValue}>
                  {health.averagePathLength !== null ? health.averagePathLength.toFixed(2) : '—'}
                </span>
                <span className={styles.kpiLabel}>Avg Path Length</span>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiValue}>{health.diameter}</span>
                <span className={styles.kpiLabel}>Diameter (max hops)</span>
              </div>
            </div>
          )}

          <div className={styles.section}>
            <div className={styles.sectionTitle}>
              <span>Canvas Visual Encoding</span>
              {(sizeByMetric || colorByMetric || showCommunityHulls || highlightArticulationPoints) && (
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                  onClick={clearVisualEncodings}
                >
                  Clear All
                </button>
              )}
            </div>

            <div className={styles.card}>
              <div className={ui.field}>
                <label className={ui.fieldLabel}>Scale Node Radius By</label>
                <select
                  className={ui.select}
                  value={sizeByMetric ?? ''}
                  onChange={(e) =>
                    setSizeByMetric((e.target.value || null) as CentralityMetric | null)
                  }
                >
                  <option value="">Uniform size (default)</option>
                  {METRIC_ORDER.map((m) => (
                    <option key={m} value={m}>
                      {METRIC_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>

              <div className={ui.field}>
                <label className={ui.fieldLabel}>Heat-Map Color Ring By</label>
                <select
                  className={ui.select}
                  value={colorByMetric ?? ''}
                  onChange={(e) =>
                    setColorByMetric((e.target.value || null) as CentralityMetric | null)
                  }
                >
                  <option value="">None</option>
                  {METRIC_ORDER.map((m) => (
                    <option key={m} value={m}>
                      {METRIC_LABELS[m]}
                    </option>
                  ))}
                </select>
                {colorByMetric && (
                  <>
                    <div className={styles.gradientBar} />
                    <div className={ui.rowBetween} style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      <span>Low</span>
                      <span>High {METRIC_LABELS[colorByMetric]}</span>
                    </div>
                  </>
                )}
              </div>

              <label className={ui.row} style={{ fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={showCommunityHulls}
                  onChange={(e) => setShowCommunityHulls(e.target.checked)}
                />
                Show detected community hulls ({communities?.communities.length ?? 0})
              </label>

              <label className={ui.row} style={{ fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={highlightArticulationPoints}
                  onChange={(e) => setHighlightArticulationPoints(e.target.checked)}
                />
                Highlight fragile bridges &amp; cut points ({health?.articulationPointIds.length ?? 0})
              </label>
            </div>
          </div>

          {communities && communities.communities.length > 0 && (
            <div className={styles.section}>
              <div className={styles.sectionTitle}>
                <span>Quick Insights</span>
              </div>
              <div className={styles.card}>
                <div className={ui.rowBetween} style={{ fontSize: 12.5 }}>
                  <span>Detected Communities</span>
                  <strong>{communities.communities.length}</strong>
                </div>
                <div className={ui.rowBetween} style={{ fontSize: 12.5 }}>
                  <span>Modularity Score (Q)</span>
                  <strong>{communities.modularity.toFixed(3)}</strong>
                </div>
                <div className={ui.rowBetween} style={{ fontSize: 12.5 }}>
                  <span>Isolated People</span>
                  <strong>{health?.isolatedPersonIds.length ?? 0}</strong>
                </div>
                <div className={ui.rowBetween} style={{ fontSize: 12.5 }}>
                  <span>Potential Duplicates</span>
                  <strong>{health?.duplicates.length ?? 0}</strong>
                </div>
              </div>
            </div>
          )}
        </Tabs.Content>

        {/* PATHFINDER TAB */}
        <Tabs.Content className={styles.tabContent} value="pathfinder">
          <div className={styles.section}>
            <div className={ui.field}>
              <label className={ui.fieldLabel}>Person A (Start)</label>
              <select
                className={ui.select}
                value={pathSourceId ?? ''}
                onChange={(e) => setPathSource(e.target.value || null)}
              >
                <option value="">Choose starting person...</option>
                {sortedPeople.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className={ui.rowBetween}>
              <label className={ui.fieldLabel} style={{ margin: 0 }}>
                Person B (Destination)
              </label>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                onClick={() => swapPathEndpoints(graph)}
                disabled={!pathSourceId && !pathTargetId}
                title="Swap start and destination"
              >
                <ArrowUpDown size={12} /> Swap
              </button>
            </div>
            <select
              className={ui.select}
              value={pathTargetId ?? ''}
              onChange={(e) => setPathTarget(e.target.value || null)}
            >
              <option value="">Choose destination person...</option>
              {sortedPeople.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <label className={ui.row} style={{ fontSize: 12.5, marginTop: 2 }}>
              <input
                type="checkbox"
                checked={pathDirected}
                onChange={(e) => setPathDirected(e.target.checked)}
              />
              <span>
                Follow arrows only{' '}
                <span className={ui.muted}>
                  ({pathDirected ? 'A → B strict' : 'ignores arrow direction'})
                </span>
              </span>
            </label>

            {graph.connectionTypes.length > 0 && (
              <div className={ui.field}>
                <div className={ui.rowBetween}>
                  <span className={ui.fieldLabel}>Allowed Connection Types</span>
                  {pathAllowedTypeIds.length > 0 && (
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                      onClick={clearPathAllowedTypes}
                    >
                      All
                    </button>
                  )}
                </div>
                <div className={styles.typePills}>
                  {graph.connectionTypes.map((ct) => {
                    const selected = pathAllowedTypeIds.includes(ct.id);
                    return (
                      <button
                        key={ct.id}
                        type="button"
                        className={`${ui.btn} ${ui.btnSm} ${selected ? ui.btnActive : ''}`}
                        onClick={() => togglePathAllowedType(ct.id)}
                      >
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: '50%',
                            background: ct.color,
                          }}
                        />
                        {ct.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className={ui.grid2}>
              <div className={ui.field}>
                <label className={ui.fieldLabel}>Weight Property</label>
                <select
                  className={ui.select}
                  value={pathWeightPropertyKey ?? ''}
                  onChange={(e) => setPathWeightPropertyKey(e.target.value || null)}
                >
                  <option value="">Unweighted (hops)</option>
                  {numericWeightKeys.map((wk) => (
                    <option key={wk.key} value={wk.key}>
                      {wk.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className={ui.field}>
                <label className={ui.fieldLabel}>Max Paths (K)</label>
                <select
                  className={ui.select}
                  value={pathMaxPaths}
                  onChange={(e) => setPathMaxPaths(Number(e.target.value))}
                >
                  <option value={1}>1 (Shortest only)</option>
                  <option value={3}>Top 3 paths</option>
                  <option value={5}>Top 5 paths</option>
                  <option value={8}>Top 8 paths</option>
                </select>
              </div>
            </div>

            <div className={ui.row}>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnPrimary}`}
                style={{ flex: 1 }}
                onClick={handleFindPaths}
                disabled={!pathSourceId || !pathTargetId}
              >
                <Route size={14} /> Find Shortest Paths
              </button>
              {pathHasSearched && (
                <button type="button" className={ui.btn} onClick={clearPath}>
                  Clear
                </button>
              )}
            </div>
          </div>

          {pathHasSearched && pathResults.length === 0 && (
            <div className={styles.emptyState}>
              No path found between these people
              {pathDirected ? ' when following arrow direction' : ''}
              {pathAllowedTypeIds.length > 0 ? ' with the selected connection types' : ''}.
            </div>
          )}

          {activePath && (
            <div className={styles.section}>
              <div className={styles.pathBanner}>
                <div className={styles.pathSummary}>
                  <span>
                    {activePath.hops === 0
                      ? 'Same person (0 hops)'
                      : `${activePath.hops} ${
                          activePath.hops === 1 ? 'degree' : 'degrees'
                        } of separation`}
                  </span>
                  {pathWeightPropertyKey && (
                    <span className={ui.badge}>
                      Weight: {activePath.totalWeight}
                    </span>
                  )}
                </div>

                <div className={styles.breadcrumbs}>
                  {activePath.nodeIds.map((pid, idx) => {
                    const person = peopleById.get(pid);
                    const edgeId = activePath.edgeIds[idx];
                    const conn = edgeId ? connById.get(edgeId) : undefined;
                    const cType = conn ? typesById.get(conn.typeId) : undefined;
                    return (
                      <span key={`${pid}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className={styles.crumbBtn}
                          onClick={() => jumpToPerson(pid)}
                          title={`Jump to ${person?.name ?? pid}`}
                        >
                          <span className={styles.crumbStep}>{idx + 1}</span>
                          <span>{person?.name ?? 'Unknown'}</span>
                        </button>
                        {idx < activePath.nodeIds.length - 1 && (
                          <span
                            className={styles.crumbArrow}
                            title={cType?.name ?? 'Connection'}
                          >
                            <ArrowRight size={11} style={{ color: cType?.color }} />
                          </span>
                        )}
                      </span>
                    );
                  })}
                </div>
              </div>

              {pathResults.length > 1 && (
                <div className={styles.section}>
                  <div className={styles.sectionTitle}>
                    <span>Alternative Paths ({pathResults.length})</span>
                  </div>
                  {pathResults.map((path, idx) => {
                    const isSelected = idx === selectedPathIndex;
                    const names = path.nodeIds
                      .map((id) => peopleById.get(id)?.name ?? '?')
                      .join(' → ');
                    return (
                      <button
                        key={`${path.nodeIds.join('-')}-${path.edgeIds.join('-')}`}
                        type="button"
                        className={`${styles.pathOption} ${isSelected ? styles.pathOptionActive : ''}`}
                        onClick={() => {
                          selectPathIndex(idx);
                          onFocusPeople(path.nodeIds);
                        }}
                      >
                        <div className={ui.rowBetween}>
                          <strong style={{ fontSize: 12 }}>
                            {idx === 0 ? 'Shortest Path' : `Route #${idx + 1}`}
                          </strong>
                          <span className={ui.badge}>
                            {path.hops} {path.hops === 1 ? 'hop' : 'hops'}
                            {pathWeightPropertyKey ? ` · w=${path.totalWeight}` : ''}
                          </span>
                        </div>
                        <span className={ui.muted} style={{ lineHeight: 1.35 }}>
                          {names}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </Tabs.Content>

        {/* RANKINGS TAB */}
        <Tabs.Content className={styles.tabContent} value="rankings">
          <div className={styles.section}>
            <div className={ui.field}>
              <label className={ui.fieldLabel}>Centrality Metric</label>
              <select
                className={ui.select}
                value={rankingsMetric}
                onChange={(e) => setRankingsMetric(e.target.value as CentralityMetric)}
              >
                {METRIC_ORDER.map((m) => (
                  <option key={m} value={m}>
                    {METRIC_LABELS[m]}
                  </option>
                ))}
              </select>
              <span className={ui.muted}>{METRIC_DESCRIPTIONS[rankingsMetric]}</span>
            </div>

            <label className={ui.row} style={{ fontSize: 12 }}>
              <input
                type="checkbox"
                checked={centralityDirected}
                onChange={(e) => setCentralityDirected(e.target.checked)}
              />
              Respect arrow direction in Betweenness &amp; Closeness
            </label>

            <div className={ui.grid2}>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSm} ${
                  sizeByMetric === rankingsMetric ? ui.btnActive : ''
                }`}
                onClick={() =>
                  setSizeByMetric(sizeByMetric === rankingsMetric ? null : rankingsMetric)
                }
              >
                <Sparkles size={12} />
                {sizeByMetric === rankingsMetric ? 'Scaling Nodes' : 'Scale Nodes'}
              </button>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSm} ${
                  colorByMetric === rankingsMetric ? ui.btnActive : ''
                }`}
                onClick={() =>
                  setColorByMetric(colorByMetric === rankingsMetric ? null : rankingsMetric)
                }
              >
                <Eye size={12} />
                {colorByMetric === rankingsMetric ? 'Heat-Map ON' : 'Heat-Map Ring'}
              </button>
            </div>
          </div>

          <div className={styles.section}>
            <div className={styles.sectionTitle}>
              <span>Top People by {METRIC_LABELS[rankingsMetric]}</span>
              <span>{rankedPeople.length}</span>
            </div>

            {rankedPeople.length === 0 ? (
              <div className={styles.emptyState}>Add people to compute centrality rankings.</div>
            ) : (
              rankedPeople.slice(0, 30).map((entry, idx) => (
                <button
                  key={entry.person.id}
                  type="button"
                  className={styles.rankRow}
                  onClick={() => jumpToPerson(entry.person.id)}
                >
                  <div className={styles.rankTop}>
                    <span className={styles.rankIndex}>#{idx + 1}</span>
                    <span
                      className={styles.rankAvatar}
                      style={{ background: entry.person.avatarColor }}
                    >
                      {getInitials(entry.person.name)}
                    </span>
                    <span className={styles.rankName}>{entry.person.name}</span>
                    <span className={styles.rankScore}>
                      {formatMetricValue(rankingsMetric, entry.score)}
                    </span>
                  </div>
                  <div className={styles.barTrack}>
                    <div
                      className={styles.barFill}
                      style={{
                        width: `${Math.max(4, Math.round(entry.normalized * 100))}%`,
                        background: getHeatmapColor(entry.normalized),
                      }}
                    />
                  </div>
                </button>
              ))
            )}
          </div>
        </Tabs.Content>

        {/* COMMUNITIES TAB */}
        <Tabs.Content className={styles.tabContent} value="communities">
          <div className={styles.section}>
            <div className={styles.card}>
              <div className={ui.rowBetween}>
                <div>
                  <strong style={{ fontSize: 13 }}>
                    {communities?.communities.length ?? 0} Detected Communities
                  </strong>
                  <div className={ui.muted}>
                    Louvain modularity Q = {(communities?.modularity ?? 0).toFixed(3)}
                  </div>
                </div>
                <Network size={18} style={{ color: 'var(--accent)' }} />
              </div>

              <div className={ui.grid2}>
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnSm} ${showCommunityHulls ? ui.btnActive : ''}`}
                  onClick={() => setShowCommunityHulls(!showCommunityHulls)}
                >
                  <Layers size={12} /> {showCommunityHulls ? 'Hulls ON' : 'Show Hulls'}
                </button>
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnSm}`}
                  onClick={() => void handleClusterByCommunity()}
                  disabled={clusteringLayout || graph.people.length === 0}
                >
                  <Sparkles size={12} /> {clusteringLayout ? 'Laying out...' : 'Cluster Layout'}
                </button>
              </div>
            </div>
          </div>

          <div className={styles.section}>
            {!communities || communities.communities.length === 0 ? (
              <div className={styles.emptyState}>Add people and connections to detect communities.</div>
            ) : (
              communities.communities.map((comm) => (
                <div
                  key={comm.id}
                  className={styles.communityCard}
                  onMouseEnter={() => {
                    if (showCommunityHulls) setHighlightedCommunityId(comm.id);
                  }}
                  onMouseLeave={() => setHighlightedCommunityId(null)}
                >
                  <div className={ui.rowBetween}>
                    <div className={ui.row}>
                      <span className={styles.colorSwatch} style={{ background: comm.color }} />
                      <strong style={{ fontSize: 13 }}>{comm.label}</strong>
                      <span className={ui.badge}>{comm.nodeIds.length}</span>
                    </div>
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                      onClick={() => onFocusPeople(comm.nodeIds)}
                      title="Focus this community on canvas"
                    >
                      Focus
                    </button>
                  </div>

                  <div className={ui.muted}>
                    {comm.internalEdges} internal · {comm.externalEdges} cross-community{' '}
                    {comm.externalEdges === 1 ? 'link' : 'links'}
                  </div>

                  <div className={styles.memberChips}>
                    {comm.nodeIds.slice(0, 12).map((pid) => {
                      const p = peopleById.get(pid);
                      if (!p) return null;
                      return (
                        <button
                          key={pid}
                          type="button"
                          className={styles.memberChip}
                          onClick={() => jumpToPerson(pid)}
                        >
                          {p.name}
                        </button>
                      );
                    })}
                    {comm.nodeIds.length > 12 && (
                      <span className={ui.badge}>+{comm.nodeIds.length - 12} more</span>
                    )}
                  </div>

                  {editable && (
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnSm}`}
                      disabled={applyingTagsCommId === comm.id}
                      onClick={() =>
                        void handleApplyCommunityAsTags(comm.id, comm.label, comm.nodeIds)
                      }
                    >
                      <Tag size={12} />
                      {applyingTagsCommId === comm.id
                        ? 'Applying tag...'
                        : `Apply "${comm.label}" as Tag`}
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </Tabs.Content>

        {/* HEALTH TAB */}
        <Tabs.Content className={styles.tabContent} value="health">
          {health && (
            <>
              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  <span>Structural Fragility</span>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnSm} ${
                      highlightArticulationPoints ? ui.btnActive : ''
                    }`}
                    onClick={() => setHighlightArticulationPoints(!highlightArticulationPoints)}
                  >
                    <AlertTriangle size={12} />
                    {highlightArticulationPoints ? 'Highlighting' : 'Show on Canvas'}
                  </button>
                </div>

                <div className={styles.kpiGrid}>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiValue}>{health.articulationPointIds.length}</span>
                    <span className={styles.kpiLabel}>Single Points of Failure</span>
                  </div>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiValue}>{health.bridges.length}</span>
                    <span className={styles.kpiLabel}>Bridge Connections</span>
                  </div>
                </div>

                {health.articulationPointIds.length > 0 && (
                  <div className={styles.section}>
                    <span className={ui.muted}>
                      Removing any of these people splits the network into disconnected parts:
                    </span>
                    {health.articulationPointIds.map((pid) => {
                      const p = peopleById.get(pid);
                      if (!p) return null;
                      return (
                        <button
                          key={pid}
                          type="button"
                          className={styles.personItem}
                          onClick={() => jumpToPerson(pid)}
                        >
                          <div className={ui.row}>
                            <span
                              className={styles.rankAvatar}
                              style={{ background: p.avatarColor }}
                            >
                              {getInitials(p.name)}
                            </span>
                            <span>{p.name}</span>
                          </div>
                          <span className={ui.badge}>Bridge Node</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  <span>Isolated People (0 Connections)</span>
                  <span className={ui.badge}>{health.isolatedPersonIds.length}</span>
                </div>
                {health.isolatedPersonIds.length === 0 ? (
                  <div className={ui.muted}>Everyone in this graph has at least one connection.</div>
                ) : (
                  health.isolatedPersonIds.map((pid) => {
                    const p = peopleById.get(pid);
                    if (!p) return null;
                    return (
                      <button
                        key={pid}
                        type="button"
                        className={styles.personItem}
                        onClick={() => jumpToPerson(pid)}
                      >
                        <div className={ui.row}>
                          <span
                            className={styles.rankAvatar}
                            style={{ background: p.avatarColor }}
                          >
                            {getInitials(p.name)}
                          </span>
                          <span>{p.name}</span>
                        </div>
                        <span className={ui.muted}>Jump →</span>
                      </button>
                    );
                  })
                )}
              </div>

              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  <span>Single-Link People (1 Neighbor)</span>
                  <span className={ui.badge}>{health.leafPersonIds.length}</span>
                </div>
                {health.leafPersonIds.length === 0 ? (
                  <div className={ui.muted}>No single-link leaf nodes detected.</div>
                ) : (
                  <div className={styles.memberChips}>
                    {health.leafPersonIds.map((pid) => {
                      const p = peopleById.get(pid);
                      if (!p) return null;
                      return (
                        <button
                          key={pid}
                          type="button"
                          className={styles.memberChip}
                          onClick={() => jumpToPerson(pid)}
                        >
                          {p.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  <span>Potential Duplicate People</span>
                  <span className={ui.badge}>{health.duplicates.length}</span>
                </div>
                {health.duplicates.length === 0 ? (
                  <div className={ui.muted}>No similar or duplicate names detected.</div>
                ) : (
                  health.duplicates.map((dup) => {
                    const a = peopleById.get(dup.personAId);
                    const b = peopleById.get(dup.personBId);
                    if (!a || !b) return null;
                    return (
                      <div key={`${dup.personAId}-${dup.personBId}`} className={styles.duplicateCard}>
                        <div className={ui.rowBetween}>
                          <span className={ui.badge}>
                            {Math.round(dup.similarity * 100)}% match
                          </span>
                          <span className={ui.muted}>{dup.reason}</span>
                        </div>
                        <div className={ui.grid2}>
                          <button
                            type="button"
                            className={`${ui.btn} ${ui.btnSm}`}
                            onClick={() => jumpToPerson(a.id)}
                          >
                            {a.name}
                          </button>
                          <button
                            type="button"
                            className={`${ui.btn} ${ui.btnSm}`}
                            onClick={() => jumpToPerson(b.id)}
                          >
                            {b.name}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </Tabs.Content>
      </Tabs.Root>
    </aside>
  );
}
