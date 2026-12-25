import type {
  CentralityMetric,
  Connection,
  GraphHealthSummary,
  Person,
} from '@connections/shared';
import { NODE_RADIUS } from '../geometry.js';
import { buildGraphAdjacency } from './adjacency.js';
import {
  findArticulationPointsAndBridges,
  findConnectedComponents,
} from './communities.js';
import { findDuplicatePeople } from './duplicates.js';

export * from './adjacency.js';
export * from './pathfinding.js';
export * from './centrality.js';
export * from './communities.js';
export * from './duplicates.js';

export const METRIC_LABELS: Record<CentralityMetric, string> = {
  degree: 'Total Degree',
  inDegree: 'In-Degree',
  outDegree: 'Out-Degree',
  betweenness: 'Betweenness',
  closeness: 'Closeness',
  pagerank: 'PageRank',
};

export const METRIC_DESCRIPTIONS: Record<CentralityMetric, string> = {
  degree: 'Total connections touching each person (overall connectivity).',
  inDegree: 'Incoming connections (mentions, reports, or bidirectional ties).',
  outDegree: 'Outgoing connections initiated from this person.',
  betweenness: 'Identifies brokers & bridges whose removal separates communities.',
  closeness: 'Harmonic closeness: who reaches everyone else in the fewest hops.',
  pagerank: 'Influence weighted by directional links and neighbor importance.',
};

/**
 * Computes scaled canvas node radius for a normalized metric score in [0, 1].
 * Maps [0, 1] -> NODE_RADIUS * [0.8, 1.85].
 */
export function getScaledNodeRadius(normalizedScore: number): number {
  const clamped = Math.max(0, Math.min(1, normalizedScore));
  return NODE_RADIUS * (0.8 + clamped * 1.05);
}

/**
 * Smooth multi-stop heat-map color ramp for centrality visualization (low -> high).
 */
export function getHeatmapColor(normalizedScore: number): string {
  const t = Math.max(0, Math.min(1, normalizedScore));
  // 4-stop perceptual gradient: Slate-Blue -> Teal -> Amber -> Crimson
  const stops: Array<[number, number, number, number]> = [
    [0.0, 99, 102, 241], // #6366f1
    [0.35, 20, 184, 166], // #14b8a6
    [0.7, 245, 158, 11], // #f59e0b
    [1.0, 239, 68, 68], // #ef4444
  ];

  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i]!;
    const [t1, r1, g1, b1] = stops[i + 1]!;
    if (t >= t0 && t <= t1) {
      const f = (t - t0) / (t1 - t0 || 1);
      const r = Math.round(r0 + (r1 - r0) * f);
      const g = Math.round(g0 + (g1 - g0) * f);
      const b = Math.round(b0 + (b1 - b0) * f);
      return `rgb(${r}, ${g}, ${b})`;
    }
  }
  return 'rgb(239, 68, 68)';
}

/**
 * Computes comprehensive structural health & summary metrics for a graph.
 */
export function computeGraphHealth(
  people: Person[],
  connections: Connection[],
  allowedTypeIds?: string[],
): GraphHealthSummary {
  const adj = buildGraphAdjacency(people, connections, {
    directed: false,
    allowedTypeIds,
  });

  const nodeCount = adj.nodeIds.length;
  const edgeCount = adj.filteredConnections.length;

  const components = findConnectedComponents(people, connections, allowedTypeIds);
  const { articulationPointIds, bridges } = findArticulationPointsAndBridges(
    people,
    connections,
    allowedTypeIds,
  );

  // Deduplicated undirected edge pairs for simple graph density
  const uniquePairs = new Set<string>();
  const neighborSets = new Map<string, Set<string>>();
  for (const id of adj.nodeIds) neighborSets.set(id, new Set());

  for (const conn of adj.filteredConnections) {
    const u = conn.sourcePersonId;
    const v = conn.targetPersonId;
    if (u === v) continue;
    const key = u < v ? `${u}|${v}` : `${v}|${u}`;
    uniquePairs.add(key);
    neighborSets.get(u)!.add(v);
    neighborSets.get(v)!.add(u);
  }

  const maxPossibleEdges = (nodeCount * (nodeCount - 1)) / 2;
  const density =
    maxPossibleEdges > 0 ? Number((uniquePairs.size / maxPossibleEdges).toFixed(4)) : 0;

  // Degree counts (total incident connections per node)
  const degCounts = new Map<string, number>();
  for (const id of adj.nodeIds) degCounts.set(id, 0);
  for (const conn of adj.filteredConnections) {
    degCounts.set(conn.sourcePersonId, (degCounts.get(conn.sourcePersonId) ?? 0) + 1);
    if (conn.sourcePersonId !== conn.targetPersonId) {
      degCounts.set(conn.targetPersonId, (degCounts.get(conn.targetPersonId) ?? 0) + 1);
    }
  }

  let degSum = 0;
  const isolatedPersonIds: string[] = [];
  const leafPersonIds: string[] = [];
  for (const id of adj.nodeIds) {
    const d = degCounts.get(id) ?? 0;
    degSum += d;
    if (d === 0) isolatedPersonIds.push(id);
    else if (neighborSets.get(id)!.size === 1) leafPersonIds.push(id);
  }
  const averageDegree = nodeCount > 0 ? Number((degSum / nodeCount).toFixed(2)) : 0;

  // Average shortest path length & diameter across all reachable unordered pairs
  let distSum = 0;
  let pairCount = 0;
  let diameter = 0;

  for (let i = 0; i < adj.nodeIds.length; i++) {
    const s = adj.nodeIds[i]!;
    const dist = new Map<string, number>([[s, 0]]);
    const queue: string[] = [s];
    let head = 0;

    while (head < queue.length) {
      const curr = queue[head++]!;
      const dc = dist.get(curr)!;
      for (const nb of neighborSets.get(curr) ?? []) {
        if (!dist.has(nb)) {
          const nd = dc + 1;
          dist.set(nb, nd);
          queue.push(nb);
          if (nd > diameter) diameter = nd;
        }
      }
    }

    for (let j = i + 1; j < adj.nodeIds.length; j++) {
      const t = adj.nodeIds[j]!;
      const d = dist.get(t);
      if (d !== undefined) {
        distSum += d;
        pairCount++;
      }
    }
  }

  const averagePathLength =
    pairCount > 0 ? Number((distSum / pairCount).toFixed(2)) : null;

  const duplicates = findDuplicatePeople(people);

  return {
    nodeCount,
    edgeCount,
    connectedComponents: components.length,
    components,
    density,
    averageDegree,
    averagePathLength,
    diameter,
    isolatedPersonIds,
    leafPersonIds,
    articulationPointIds,
    bridges,
    duplicates,
  };
}
