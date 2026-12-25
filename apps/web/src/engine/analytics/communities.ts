import type {
  BridgeEdge,
  CommunityInfo,
  CommunityResult,
  Connection,
  Person,
} from '@connections/shared';
import type { Point } from '../geometry.js';
import { buildGraphAdjacency } from './adjacency.js';

export const COMMUNITY_PALETTE = [
  '#6366f1', // Indigo
  '#10b981', // Emerald
  '#f59e0b', // Amber
  '#ec4899', // Pink
  '#0ea5e9', // Sky
  '#8b5cf6', // Violet
  '#ef4444', // Coral/Red
  '#14b8a6', // Teal
  '#f97316', // Orange
  '#84cc16', // Lime
  '#06b6d4', // Cyan
  '#a855f7', // Purple
];

/**
 * Finds connected components on the undirected projection of the graph,
 * sorted largest-first.
 */
export function findConnectedComponents(
  people: Person[],
  connections: Connection[],
  allowedTypeIds?: string[],
): string[][] {
  const adj = buildGraphAdjacency(people, connections, {
    directed: false,
    allowedTypeIds,
  });

  const visited = new Set<string>();
  const components: string[][] = [];

  for (const startId of adj.nodeIds) {
    if (visited.has(startId)) continue;
    const comp: string[] = [];
    const queue: string[] = [startId];
    visited.add(startId);
    let head = 0;

    while (head < queue.length) {
      const curr = queue[head++]!;
      comp.push(curr);
      for (const edge of adj.undirectedEdges.get(curr) ?? []) {
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          queue.push(edge.to);
        }
      }
    }

    components.push(comp);
  }

  components.sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    return (a[0] ?? '').localeCompare(b[0] ?? '');
  });

  return components;
}

/**
 * Multigraph-safe Tarjan's algorithm for Articulation Points (cut vertices) and Bridges (cut edges).
 * Parallel edges between the same two people are properly recognized as redundant (not bridges).
 */
export function findArticulationPointsAndBridges(
  people: Person[],
  connections: Connection[],
  allowedTypeIds?: string[],
): { articulationPointIds: string[]; bridges: BridgeEdge[] } {
  const adj = buildGraphAdjacency(people, connections, {
    directed: false,
    allowedTypeIds,
  });

  const disc = new Map<string, number>();
  const low = new Map<string, number>();
  const visited = new Set<string>();
  const articulationSet = new Set<string>();
  const bridges: BridgeEdge[] = [];
  const connById = new Map(adj.filteredConnections.map((c) => [c.id, c]));

  let timer = 0;

  const dfs = (u: string, parentEdgeId: string | null) => {
    visited.add(u);
    disc.set(u, timer);
    low.set(u, timer);
    timer++;

    let children = 0;

    for (const edge of adj.undirectedEdges.get(u) ?? []) {
      const v = edge.to;
      if (v === u) continue; // ignore self-loops
      if (edge.connectionId === parentEdgeId) continue;

      if (!visited.has(v)) {
        children++;
        dfs(v, edge.connectionId);

        const lowV = low.get(v)!;
        const discU = disc.get(u)!;
        low.set(u, Math.min(low.get(u)!, lowV));

        if (parentEdgeId === null && children > 1) {
          articulationSet.add(u);
        }
        if (parentEdgeId !== null && lowV >= discU) {
          articulationSet.add(u);
        }
        if (lowV > discU) {
          const orig = connById.get(edge.connectionId);
          bridges.push({
            connectionId: edge.connectionId,
            sourcePersonId: orig?.sourcePersonId ?? u,
            targetPersonId: orig?.targetPersonId ?? v,
          });
        }
      } else {
        low.set(u, Math.min(low.get(u)!, disc.get(v)!));
      }
    }
  };

  for (const id of adj.nodeIds) {
    if (!visited.has(id)) {
      dfs(id, null);
    }
  }

  return {
    articulationPointIds: Array.from(articulationSet),
    bridges,
  };
}

interface LouvainGraph {
  nodeCount: number;
  // adjacency: neighborIndex -> weight (includes self-loops if present)
  adj: Array<Map<number, number>>;
  degree: number[];
  selfLoop: number[];
  totalWeight2: number; // 2 * m
}

function buildInitialLouvainGraph(
  nodeIds: string[],
  connections: Connection[],
): LouvainGraph {
  const n = nodeIds.length;
  const idxMap = new Map<string, number>();
  nodeIds.forEach((id, i) => idxMap.set(id, i));

  const adj: Array<Map<number, number>> = Array.from({ length: n }, () => new Map());
  const degree = new Array<number>(n).fill(0);
  const selfLoop = new Array<number>(n).fill(0);
  let totalWeight2 = 0;

  for (const conn of connections) {
    const u = idxMap.get(conn.sourcePersonId);
    const v = idxMap.get(conn.targetPersonId);
    if (u === undefined || v === undefined) continue;

    const w = 1;
    if (u === v) {
      selfLoop[u]! += w * 2;
      degree[u]! += w * 2;
      totalWeight2 += w * 2;
    } else {
      adj[u]!.set(v, (adj[u]!.get(v) ?? 0) + w);
      adj[v]!.set(u, (adj[v]!.get(u) ?? 0) + w);
      degree[u]! += w;
      degree[v]! += w;
      totalWeight2 += w * 2;
    }
  }

  return { nodeCount: n, adj, degree, selfLoop, totalWeight2 };
}

function runLouvainPhase1(g: LouvainGraph): { comm: number[]; movedAny: boolean } {
  const n = g.nodeCount;
  const comm = Array.from({ length: n }, (_, i) => i);
  const tot = [...g.degree];
  const m2 = g.totalWeight2;

  if (m2 <= 0) return { comm, movedAny: false };

  let movedAny = false;
  let improved = true;
  let pass = 0;
  const maxPasses = 30;

  while (improved && pass < maxPasses) {
    improved = false;
    pass++;

    for (let i = 0; i < n; i++) {
      const ki = g.degree[i]!;
      if (ki === 0) continue;

      const origC = comm[i]!;

      // Compute edge weight from node i to every neighboring community
      const commWeights = new Map<number, number>();
      commWeights.set(origC, 0);
      for (const [nb, w] of g.adj[i]!.entries()) {
        const nbC = comm[nb]!;
        commWeights.set(nbC, (commWeights.get(nbC) ?? 0) + w);
      }

      // Temporarily remove i from origC
      tot[origC]! -= ki;

      const origGain = (commWeights.get(origC) ?? 0) - (tot[origC]! * ki) / m2;
      let bestC = origC;
      let bestGain = origGain;

      for (const [candC, kIn] of commWeights.entries()) {
        if (candC === origC) continue;
        const gain = kIn - (tot[candC]! * ki) / m2;
        if (gain > bestGain + 1e-10) {
          bestGain = gain;
          bestC = candC;
        }
      }

      comm[i] = bestC;
      tot[bestC]! += ki;

      if (bestC !== origC) {
        improved = true;
        movedAny = true;
      }
    }
  }

  return { comm, movedAny };
}

function coarsenLouvainGraph(
  g: LouvainGraph,
  comm: number[],
): { nextGraph: LouvainGraph; remap: number[] } {
  const uniqueComms = new Map<number, number>();
  const remap = new Array<number>(g.nodeCount);
  for (let i = 0; i < g.nodeCount; i++) {
    const c = comm[i]!;
    let nextId = uniqueComms.get(c);
    if (nextId === undefined) {
      nextId = uniqueComms.size;
      uniqueComms.set(c, nextId);
    }
    remap[i] = nextId;
  }

  const newN = uniqueComms.size;
  const adj: Array<Map<number, number>> = Array.from({ length: newN }, () => new Map());
  const degree = new Array<number>(newN).fill(0);
  const selfLoop = new Array<number>(newN).fill(0);

  for (let i = 0; i < g.nodeCount; i++) {
    const ci = remap[i]!;
    selfLoop[ci]! += g.selfLoop[i]!;
    degree[ci]! += g.degree[i]!;

    for (const [nb, w] of g.adj[i]!.entries()) {
      const cj = remap[nb]!;
      if (ci === cj) {
        // Each internal edge is visited from both i and nb, contributing w each time = 2w total
        selfLoop[ci]! += w;
      } else {
        adj[ci]!.set(cj, (adj[ci]!.get(cj) ?? 0) + w);
      }
    }
  }

  return {
    nextGraph: {
      nodeCount: newN,
      adj,
      degree,
      selfLoop,
      totalWeight2: g.totalWeight2,
    },
    remap,
  };
}

/**
 * Deterministic multi-level Louvain community detection maximizing Newman-Girvan modularity.
 */
export function detectCommunitiesLouvain(
  people: Person[],
  connections: Connection[],
  allowedTypeIds?: string[],
): CommunityResult {
  const adj = buildGraphAdjacency(people, connections, {
    directed: false,
    allowedTypeIds,
  });

  const nodeIds = adj.nodeIds;
  const n = nodeIds.length;
  if (n === 0) {
    return { communities: [], nodeCommunityMap: {}, modularity: 0 };
  }

  const peopleById = new Map(people.map((p) => [p.id, p]));
  let currentGraph = buildInitialLouvainGraph(nodeIds, adj.filteredConnections);

  // Maps original node index -> current super-node index
  let nodeToSuper = Array.from({ length: n }, (_, i) => i);

  for (let level = 0; level < 10; level++) {
    const { comm, movedAny } = runLouvainPhase1(currentGraph);
    if (!movedAny) break;

    const { nextGraph, remap } = coarsenLouvainGraph(currentGraph, comm);
    nodeToSuper = nodeToSuper.map((s) => remap[s]!);

    if (nextGraph.nodeCount >= currentGraph.nodeCount) break;
    currentGraph = nextGraph;
  }

  // Group original nodeIds by community ID
  const groups = new Map<number, string[]>();
  for (let i = 0; i < n; i++) {
    const c = nodeToSuper[i]!;
    const list = groups.get(c);
    if (list) list.push(nodeIds[i]!);
    else groups.set(c, [nodeIds[i]!]);
  }

  // Sort communities largest-first for clean numbering & palette assignment
  const sortedGroups = Array.from(groups.values()).sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    return (a[0] ?? '').localeCompare(b[0] ?? '');
  });

  const nodeCommunityMap: Record<string, number> = {};
  sortedGroups.forEach((members, cid) => {
    for (const id of members) {
      nodeCommunityMap[id] = cid;
    }
  });

  // Compute internal/external edge counts and exact modularity Q
  const internalEdges = new Array<number>(sortedGroups.length).fill(0);
  const externalEdges = new Array<number>(sortedGroups.length).fill(0);
  const commDegreeSum = new Array<number>(sortedGroups.length).fill(0);

  let totalEdges = 0;
  for (const conn of adj.filteredConnections) {
    const cu = nodeCommunityMap[conn.sourcePersonId];
    const cv = nodeCommunityMap[conn.targetPersonId];
    if (cu === undefined || cv === undefined) continue;
    totalEdges++;
    commDegreeSum[cu]! += 1;
    commDegreeSum[cv]! += 1;
    if (cu === cv) {
      internalEdges[cu]! += 1;
    } else {
      externalEdges[cu]! += 1;
      externalEdges[cv]! += 1;
    }
  }

  let modularity = 0;
  if (totalEdges > 0) {
    const m2 = totalEdges * 2;
    for (let cid = 0; cid < sortedGroups.length; cid++) {
      const sigmaIn = internalEdges[cid]! * 2;
      const sigmaTot = commDegreeSum[cid]!;
      modularity += sigmaIn / m2 - Math.pow(sigmaTot / m2, 2);
    }
  }

  // Auto-label communities using dominant tag (>= 50% of members) when available
  const usedLabels = new Set<string>();
  const communities: CommunityInfo[] = sortedGroups.map((members, cid) => {
    let label = `Community ${cid + 1}`;
    if (members.length >= 2) {
      const tagCounts = new Map<string, number>();
      for (const id of members) {
        const p = peopleById.get(id);
        for (const tag of p?.tags ?? []) {
          tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        }
      }
      let topTag: string | null = null;
      let topCount = 0;
      for (const [tag, count] of tagCounts.entries()) {
        if (count > topCount) {
          topCount = count;
          topTag = tag;
        }
      }
      if (topTag && topCount >= Math.ceil(members.length * 0.5) && !usedLabels.has(topTag)) {
        label = topTag;
      }
    }
    usedLabels.add(label);

    return {
      id: cid,
      label,
      color: COMMUNITY_PALETTE[cid % COMMUNITY_PALETTE.length]!,
      nodeIds: members,
      internalEdges: internalEdges[cid]!,
      externalEdges: externalEdges[cid]!,
    };
  });

  return {
    communities,
    nodeCommunityMap,
    modularity: Number(modularity.toFixed(4)),
  };
}

/**
 * Andrew's monotone chain 2D convex hull algorithm.
 * Returns hull vertices in counter-clockwise order.
 */
export function computeConvexHull(points: Point[]): Point[] {
  if (points.length <= 1) return points.map((p) => ({ ...p }));

  const sorted = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const unique: Point[] = [];
  for (const pt of sorted) {
    const prev = unique[unique.length - 1];
    if (!prev || Math.abs(prev.x - pt.x) > 1e-6 || Math.abs(prev.y - pt.y) > 1e-6) {
      unique.push({ x: pt.x, y: pt.y });
    }
  }
  if (unique.length <= 2) return unique;

  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: Point[] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const p = unique[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/**
 * Expands a convex hull outward by `padding` pixels from its centroid/edge normals
 * so translucent community hulls comfortably wrap around node circles and labels.
 */
export function computePaddedHullPolygon(points: Point[], padding: number): Point[] {
  if (points.length === 0) return [];
  const hull = computeConvexHull(points);

  if (hull.length === 1) {
    const c = hull[0]!;
    const sides = 16;
    const poly: Point[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      poly.push({ x: c.x + Math.cos(a) * padding, y: c.y + Math.sin(a) * padding });
    }
    return poly;
  }

  if (hull.length === 2) {
    const [a, b] = hull as [Point, Point];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const angle = Math.atan2(dy, dx);
    const poly: Point[] = [];
    const capSteps = 8;
    // Semicircle around b
    for (let i = 0; i <= capSteps; i++) {
      const theta = angle - Math.PI / 2 + (i / capSteps) * Math.PI;
      poly.push({ x: b.x + Math.cos(theta) * padding, y: b.y + Math.sin(theta) * padding });
    }
    // Semicircle around a
    for (let i = 0; i <= capSteps; i++) {
      const theta = angle + Math.PI / 2 + (i / capSteps) * Math.PI;
      poly.push({ x: a.x + Math.cos(theta) * padding, y: a.y + Math.sin(theta) * padding });
    }
    return poly;
  }

  // 3+ hull points: push each vertex outward along bisector of adjacent outward normals
  const n = hull.length;
  const expanded: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prev = hull[(i - 1 + n) % n]!;
    const curr = hull[i]!;
    const next = hull[(i + 1) % n]!;

    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const l1 = Math.hypot(e1x, e1y) || 1;
    // Outward normal for CCW polygon is (dy, -dx)
    const n1x = e1y / l1;
    const n1y = -e1x / l1;

    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const l2 = Math.hypot(e2x, e2y) || 1;
    const n2x = e2y / l2;
    const n2y = -e2x / l2;

    let bx = n1x + n2x;
    let by = n1y + n2y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-6) {
      bx = n1x;
      by = n1y;
    } else {
      bx /= bl;
      by /= bl;
    }

    expanded.push({
      x: curr.x + bx * padding,
      y: curr.y + by * padding,
    });
  }

  return expanded;
}
