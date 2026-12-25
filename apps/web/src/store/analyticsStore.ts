import { create } from 'zustand';
import type {
  CentralityMetric,
  CentralitySummary,
  CommunityResult,
  EgoDirection,
  EgoNetworkResult,
  GraphHealthSummary,
  GraphSnapshot,
  PathResult,
} from '@connections/shared';
import {
  computeCentrality,
  computeGraphHealth,
  detectCommunitiesLouvain,
  extractEgoNetwork,
  findKShortestPaths,
} from '../engine/analytics/index.js';

export type AnalyticsTab = 'overview' | 'pathfinder' | 'rankings' | 'communities' | 'health';

const VALID_METRICS = new Set<CentralityMetric>([
  'degree',
  'inDegree',
  'outDegree',
  'betweenness',
  'closeness',
  'pagerank',
]);

export interface AnalyticsState {
  // Panel UI
  panelOpen: boolean;
  activeTab: AnalyticsTab;

  // Pathfinder state
  pathSourceId: string | null;
  pathTargetId: string | null;
  pathDirected: boolean;
  pathAllowedTypeIds: string[]; // empty = all types
  pathWeightPropertyKey: string | null;
  pathMaxPaths: number;
  pathResults: PathResult[];
  selectedPathIndex: number;
  pathHasSearched: boolean;

  // Ego-Network Focus state
  egoCenterPersonId: string | null;
  egoHops: 1 | 2 | 3;
  egoDirection: EgoDirection;
  egoHideNonNeighbors: boolean;
  egoResult: EgoNetworkResult | null;

  // Visual Encoding & Overlays
  sizeByMetric: CentralityMetric | null;
  colorByMetric: CentralityMetric | null;
  rankingsMetric: CentralityMetric;
  centralityDirected: boolean;
  showCommunityHulls: boolean;
  highlightedCommunityId: number | null;
  highlightArticulationPoints: boolean;

  // Memoized Analytics Cache (invalidated on graph.id / graph.revision / filterSignature)
  cacheKey: string | null;
  centrality: CentralitySummary | null;
  communities: CommunityResult | null;
  health: GraphHealthSummary | null;

  // Actions
  openPanel: (tab?: AnalyticsTab) => void;
  closePanel: () => void;
  togglePanel: () => void;
  setActiveTab: (tab: AnalyticsTab) => void;

  // Pathfinder actions
  startPathFrom: (personId: string) => void;
  setPathSource: (personId: string | null) => void;
  setPathTarget: (personId: string | null) => void;
  swapPathEndpoints: (graph?: GraphSnapshot | null) => void;
  setPathDirected: (directed: boolean) => void;
  togglePathAllowedType: (typeId: string) => void;
  clearPathAllowedTypes: () => void;
  setPathWeightPropertyKey: (key: string | null) => void;
  setPathMaxPaths: (maxPaths: number) => void;
  runPathfinding: (graph: GraphSnapshot) => PathResult[];
  selectPathIndex: (index: number) => void;
  clearPath: () => void;

  // Ego-Network actions
  startEgoFocus: (personId: string, graph: GraphSnapshot, hops?: 1 | 2 | 3) => void;
  setEgoHops: (hops: 1 | 2 | 3, graph: GraphSnapshot) => void;
  setEgoDirection: (direction: EgoDirection, graph: GraphSnapshot) => void;
  setEgoHideNonNeighbors: (hide: boolean) => void;
  clearEgoFocus: () => void;

  // Visual Encoding actions
  setSizeByMetric: (metric: CentralityMetric | null) => void;
  setColorByMetric: (metric: CentralityMetric | null) => void;
  setRankingsMetric: (metric: CentralityMetric) => void;
  setCentralityDirected: (directed: boolean) => void;
  setShowCommunityHulls: (show: boolean) => void;
  setHighlightedCommunityId: (id: number | null) => void;
  setHighlightArticulationPoints: (show: boolean) => void;
  clearVisualEncodings: () => void;

  // Memoized compute & lifecycle
  ensureComputed: (graph: GraphSnapshot, filterSignature?: string) => void;
  recomputeActiveQueries: (graph: GraphSnapshot) => void;
  hydrateFromUrl: (graph: GraphSnapshot, search: string) => void;
  buildShareableUrl: () => string;
  resetForGraph: () => void;
}

export const useAnalyticsStore = create<AnalyticsState>((set, get) => ({
  panelOpen: false,
  activeTab: 'overview',

  pathSourceId: null,
  pathTargetId: null,
  pathDirected: false,
  pathAllowedTypeIds: [],
  pathWeightPropertyKey: null,
  pathMaxPaths: 5,
  pathResults: [],
  selectedPathIndex: 0,
  pathHasSearched: false,

  egoCenterPersonId: null,
  egoHops: 2,
  egoDirection: 'all',
  egoHideNonNeighbors: false,
  egoResult: null,

  sizeByMetric: null,
  colorByMetric: null,
  rankingsMetric: 'betweenness',
  centralityDirected: false,
  showCommunityHulls: false,
  highlightedCommunityId: null,
  highlightArticulationPoints: false,

  cacheKey: null,
  centrality: null,
  communities: null,
  health: null,

  openPanel: (tab) =>
    set((s) => ({
      panelOpen: true,
      activeTab: tab ?? s.activeTab,
    })),

  closePanel: () => set({ panelOpen: false }),

  togglePanel: () => set((s) => ({ panelOpen: !s.panelOpen })),

  setActiveTab: (activeTab) => set({ activeTab }),

  startPathFrom: (personId) =>
    set({
      panelOpen: true,
      activeTab: 'pathfinder',
      pathSourceId: personId,
      pathHasSearched: false,
    }),

  setPathSource: (pathSourceId) =>
    set({
      pathSourceId,
      pathResults: [],
      selectedPathIndex: 0,
      pathHasSearched: false,
    }),

  setPathTarget: (pathTargetId) =>
    set({
      pathTargetId,
      pathResults: [],
      selectedPathIndex: 0,
      pathHasSearched: false,
    }),

  swapPathEndpoints: (graph) => {
    const s = get();
    const nextSource = s.pathTargetId;
    const nextTarget = s.pathSourceId;
    set({
      pathSourceId: nextSource,
      pathTargetId: nextTarget,
      pathResults: [],
      selectedPathIndex: 0,
      pathHasSearched: false,
    });
    if (graph && nextSource && nextTarget) {
      get().runPathfinding(graph);
    }
  },

  setPathDirected: (pathDirected) => set({ pathDirected }),

  togglePathAllowedType: (typeId) =>
    set((s) => ({
      pathAllowedTypeIds: s.pathAllowedTypeIds.includes(typeId)
        ? s.pathAllowedTypeIds.filter((id) => id !== typeId)
        : [...s.pathAllowedTypeIds, typeId],
    })),

  clearPathAllowedTypes: () => set({ pathAllowedTypeIds: [] }),

  setPathWeightPropertyKey: (pathWeightPropertyKey) => set({ pathWeightPropertyKey }),

  setPathMaxPaths: (pathMaxPaths) =>
    set({ pathMaxPaths: Math.max(1, Math.min(10, pathMaxPaths)) }),

  runPathfinding: (graph) => {
    const s = get();
    if (!s.pathSourceId || !s.pathTargetId) {
      set({ pathResults: [], selectedPathIndex: 0, pathHasSearched: false });
      return [];
    }
    const results = findKShortestPaths(graph.people, graph.connections, {
      sourceId: s.pathSourceId,
      targetId: s.pathTargetId,
      directed: s.pathDirected,
      allowedTypeIds: s.pathAllowedTypeIds.length > 0 ? s.pathAllowedTypeIds : undefined,
      weightPropertyKey: s.pathWeightPropertyKey,
      maxPaths: s.pathMaxPaths,
    });
    set({
      pathResults: results,
      selectedPathIndex: 0,
      pathHasSearched: true,
    });
    return results;
  },

  selectPathIndex: (selectedPathIndex) =>
    set((s) => ({
      selectedPathIndex: Math.max(0, Math.min(selectedPathIndex, Math.max(0, s.pathResults.length - 1))),
    })),

  clearPath: () =>
    set({
      pathResults: [],
      selectedPathIndex: 0,
      pathHasSearched: false,
    }),

  startEgoFocus: (personId, graph, hops) => {
    const s = get();
    const nextHops = hops ?? s.egoHops;
    const egoResult = extractEgoNetwork(
      graph.people,
      graph.connections,
      personId,
      nextHops,
      s.egoDirection,
    );
    set({
      egoCenterPersonId: personId,
      egoHops: nextHops,
      egoResult,
    });
  },

  setEgoHops: (egoHops, graph) => {
    const s = get();
    if (!s.egoCenterPersonId) {
      set({ egoHops });
      return;
    }
    const egoResult = extractEgoNetwork(
      graph.people,
      graph.connections,
      s.egoCenterPersonId,
      egoHops,
      s.egoDirection,
    );
    set({ egoHops, egoResult });
  },

  setEgoDirection: (egoDirection, graph) => {
    const s = get();
    if (!s.egoCenterPersonId) {
      set({ egoDirection });
      return;
    }
    const egoResult = extractEgoNetwork(
      graph.people,
      graph.connections,
      s.egoCenterPersonId,
      s.egoHops,
      egoDirection,
    );
    set({ egoDirection, egoResult });
  },

  setEgoHideNonNeighbors: (egoHideNonNeighbors) => set({ egoHideNonNeighbors }),

  clearEgoFocus: () =>
    set({
      egoCenterPersonId: null,
      egoResult: null,
    }),

  setSizeByMetric: (sizeByMetric) => set({ sizeByMetric }),
  setColorByMetric: (colorByMetric) => set({ colorByMetric }),
  setRankingsMetric: (rankingsMetric) => set({ rankingsMetric }),
  setCentralityDirected: (centralityDirected) =>
    set({ centralityDirected, cacheKey: null }),
  setShowCommunityHulls: (showCommunityHulls) => set({ showCommunityHulls }),
  setHighlightedCommunityId: (highlightedCommunityId) => set({ highlightedCommunityId }),
  setHighlightArticulationPoints: (highlightArticulationPoints) =>
    set({ highlightArticulationPoints }),

  clearVisualEncodings: () =>
    set({
      sizeByMetric: null,
      colorByMetric: null,
      showCommunityHulls: false,
      highlightedCommunityId: null,
      highlightArticulationPoints: false,
    }),

  ensureComputed: (graph, filterSignature = '') => {
    const s = get();
    const needsCompute =
      s.panelOpen ||
      s.sizeByMetric !== null ||
      s.colorByMetric !== null ||
      s.showCommunityHulls ||
      s.highlightArticulationPoints;

    if (!needsCompute) return;

    const nextKey = `${graph.id}:${graph.revision}:${s.centralityDirected ? 'dir' : 'undir'}:${filterSignature}`;
    if (s.cacheKey === nextKey && s.centrality && s.communities && s.health) {
      return;
    }

    const centrality = computeCentrality(graph.people, graph.connections, {
      directed: s.centralityDirected,
    });
    const communities = detectCommunitiesLouvain(graph.people, graph.connections);
    const health = computeGraphHealth(graph.people, graph.connections);

    set({
      cacheKey: nextKey,
      centrality,
      communities,
      health,
    });
  },

  recomputeActiveQueries: (graph) => {
    const s = get();
    const personIds = new Set(graph.people.map((p) => p.id));

    // Recompute active ego network if person still exists, else clear
    if (s.egoCenterPersonId) {
      if (!personIds.has(s.egoCenterPersonId)) {
        set({ egoCenterPersonId: null, egoResult: null });
      } else {
        const egoResult = extractEgoNetwork(
          graph.people,
          graph.connections,
          s.egoCenterPersonId,
          s.egoHops,
          s.egoDirection,
        );
        set({ egoResult });
      }
    }

    // Recompute active pathfinding query if endpoints still exist
    if (s.pathHasSearched && s.pathSourceId && s.pathTargetId) {
      if (!personIds.has(s.pathSourceId) || !personIds.has(s.pathTargetId)) {
        set({
          pathSourceId: personIds.has(s.pathSourceId) ? s.pathSourceId : null,
          pathTargetId: personIds.has(s.pathTargetId) ? s.pathTargetId : null,
          pathResults: [],
          selectedPathIndex: 0,
          pathHasSearched: false,
        });
      } else {
        get().runPathfinding(graph);
      }
    }
  },

  hydrateFromUrl: (graph, search) => {
    const params = new URLSearchParams(search);
    const personIds = new Set(graph.people.map((p) => p.id));
    let shouldOpen = false;
    let targetTab: AnalyticsTab = 'overview';

    const metricParam = params.get('metric') as CentralityMetric | null;
    if (metricParam && VALID_METRICS.has(metricParam)) {
      set({
        sizeByMetric: metricParam,
        colorByMetric: metricParam,
        rankingsMetric: metricParam,
      });
      shouldOpen = true;
      targetTab = 'rankings';
    }

    const communitiesParam = params.get('communities');
    if (communitiesParam === '1' || communitiesParam === 'true') {
      set({ showCommunityHulls: true });
      shouldOpen = true;
      targetTab = 'communities';
    }

    const egoParam = params.get('ego');
    if (egoParam) {
      const [pid, hopsRaw] = egoParam.split(',');
      if (pid && personIds.has(pid)) {
        const hopsNum = Number(hopsRaw);
        const hops = hopsNum === 1 || hopsNum === 2 || hopsNum === 3 ? hopsNum : 2;
        get().startEgoFocus(pid, graph, hops);
      }
    }

    const pathParam = params.get('path');
    if (pathParam) {
      const [srcId, tgtId] = pathParam.split(',');
      if (srcId && tgtId && personIds.has(srcId) && personIds.has(tgtId)) {
        const directed = params.get('directed') === '1';
        set({
          pathSourceId: srcId,
          pathTargetId: tgtId,
          pathDirected: directed,
        });
        get().runPathfinding(graph);
        shouldOpen = true;
        targetTab = 'pathfinder';
      }
    }

    if (shouldOpen) {
      set({ panelOpen: true, activeTab: targetTab });
      get().ensureComputed(graph);
    }
  },

  buildShareableUrl: () => {
    const s = get();
    const url = new URL(window.location.href);
    url.searchParams.delete('path');
    url.searchParams.delete('directed');
    url.searchParams.delete('metric');
    url.searchParams.delete('communities');
    url.searchParams.delete('ego');

    if (s.pathHasSearched && s.pathSourceId && s.pathTargetId) {
      url.searchParams.set('path', `${s.pathSourceId},${s.pathTargetId}`);
      if (s.pathDirected) url.searchParams.set('directed', '1');
    }
    const activeMetric = s.colorByMetric ?? s.sizeByMetric;
    if (activeMetric) {
      url.searchParams.set('metric', activeMetric);
    }
    if (s.showCommunityHulls) {
      url.searchParams.set('communities', '1');
    }
    if (s.egoCenterPersonId) {
      url.searchParams.set('ego', `${s.egoCenterPersonId},${s.egoHops}`);
    }
    return url.toString();
  },

  resetForGraph: () =>
    set({
      pathSourceId: null,
      pathTargetId: null,
      pathAllowedTypeIds: [],
      pathWeightPropertyKey: null,
      pathResults: [],
      selectedPathIndex: 0,
      pathHasSearched: false,
      egoCenterPersonId: null,
      egoResult: null,
      sizeByMetric: null,
      colorByMetric: null,
      showCommunityHulls: false,
      highlightedCommunityId: null,
      highlightArticulationPoints: false,
      cacheKey: null,
      centrality: null,
      communities: null,
      health: null,
    }),
}));
