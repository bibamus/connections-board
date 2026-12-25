import type {
  CentralityMetric,
  CentralitySummary,
  Connection,
  NodeMetricScores,
  Person,
} from '@connections/shared';
import { buildGraphAdjacency } from './adjacency.js';

export interface CentralityOptions {
  directed?: boolean;
  allowedTypeIds?: string[];
  dampingFactor?: number;
  maxPageRankIterations?: number;
  tolerance?: number;
}

const ALL_METRICS: CentralityMetric[] = [
  'degree',
  'inDegree',
  'outDegree',
  'betweenness',
  'closeness',
  'pagerank',
];

/**
 * Computes Degree (total, in, out), Brandes' Betweenness Centrality,
 * Harmonic Closeness Centrality (safe on disconnected graphs), and iterative PageRank.
 */
export function computeCentrality(
  people: Person[],
  connections: Connection[],
  options: CentralityOptions = {},
): CentralitySummary {
  const {
    directed = false,
    allowedTypeIds,
    dampingFactor = 0.85,
    maxPageRankIterations = 100,
    tolerance = 1e-6,
  } = options;

  const adj = buildGraphAdjacency(people, connections, {
    directed,
    allowedTypeIds,
  });

  const nodeIds = adj.nodeIds;
  const n = nodeIds.length;

  const degree: Record<string, number> = {};
  const inDegree: Record<string, number> = {};
  const outDegree: Record<string, number> = {};
  const betweenness: Record<string, number> = {};
  const closeness: Record<string, number> = {};
  const pagerank: Record<string, number> = {};

  for (const id of nodeIds) {
    degree[id] = 0;
    inDegree[id] = 0;
    outDegree[id] = 0;
    betweenness[id] = 0;
    closeness[id] = 0;
    pagerank[id] = n > 0 ? 1 / n : 0;
  }

  // 1. Degree counts (total, in-degree, out-degree)
  for (const conn of adj.filteredConnections) {
    const u = conn.sourcePersonId;
    const v = conn.targetPersonId;
    if (u === v) {
      degree[u]! += 1;
      inDegree[u]! += 1;
      outDegree[u]! += 1;
      continue;
    }

    degree[u]! += 1;
    degree[v]! += 1;

    if (conn.direction === 'unidirectional') {
      outDegree[u]! += 1;
      inDegree[v]! += 1;
    } else {
      outDegree[u]! += 1;
      inDegree[u]! += 1;
      outDegree[v]! += 1;
      inDegree[v]! += 1;
    }
  }

  // Build deduplicated neighbor adjacency for shortest-path centrality (Brandes & Harmonic Closeness)
  const simpleNeighbors = new Map<string, string[]>();
  for (const id of nodeIds) {
    const set = new Set<string>();
    for (const edge of adj.outEdges.get(id) ?? []) {
      if (edge.to !== id) set.add(edge.to);
    }
    simpleNeighbors.set(id, Array.from(set));
  }

  // 2. Brandes' Betweenness Centrality + 3. Harmonic Closeness Centrality (single BFS pass per source!)
  for (const s of nodeIds) {
    const stack: string[] = [];
    const pred = new Map<string, string[]>();
    const sigma = new Map<string, number>();
    const dist = new Map<string, number>();

    for (const v of nodeIds) {
      pred.set(v, []);
      sigma.set(v, 0);
      dist.set(v, -1);
    }

    sigma.set(s, 1);
    dist.set(s, 0);

    const queue: string[] = [s];
    let head = 0;
    let harmonicSum = 0;

    while (head < queue.length) {
      const v = queue[head++]!;
      stack.push(v);
      const dv = dist.get(v)!;
      if (v !== s && dv > 0) {
        harmonicSum += 1 / dv;
      }

      for (const w of simpleNeighbors.get(v) ?? []) {
        const dw = dist.get(w)!;
        if (dw < 0) {
          queue.push(w);
          dist.set(w, dv + 1);
        }
        if (dist.get(w) === dv + 1) {
          sigma.set(w, sigma.get(w)! + sigma.get(v)!);
          pred.get(w)!.push(v);
        }
      }
    }

    closeness[s] = n > 1 ? harmonicSum / (n - 1) : 0;

    const delta = new Map<string, number>();
    for (const v of nodeIds) delta.set(v, 0);

    while (stack.length > 0) {
      const w = stack.pop()!;
      const sigmaW = sigma.get(w)!;
      if (sigmaW > 0) {
        const coeff = (1 + delta.get(w)!) / sigmaW;
        for (const v of pred.get(w)!) {
          delta.set(v, delta.get(v)! + sigma.get(v)! * coeff);
        }
      }
      if (w !== s) {
        betweenness[w]! += delta.get(w)!;
      }
    }
  }

  // Normalize Betweenness
  if (n > 2) {
    const scale = directed ? 1 / ((n - 1) * (n - 2)) : 1 / (((n - 1) * (n - 2)) / 2);
    for (const id of nodeIds) {
      const raw = directed ? betweenness[id]! : betweenness[id]! / 2;
      betweenness[id] = raw * scale;
    }
  } else {
    for (const id of nodeIds) {
      betweenness[id] = 0;
    }
  }

  // 4. Iterative PageRank (always respects edge directionality: unidirectional -> forward, bidirectional -> both)
  if (n > 0) {
    const prOut = new Map<string, string[]>();
    for (const id of nodeIds) prOut.set(id, []);

    for (const conn of adj.filteredConnections) {
      const u = conn.sourcePersonId;
      const v = conn.targetPersonId;
      if (u === v) continue;
      prOut.get(u)!.push(v);
      if (conn.direction === 'bidirectional') {
        prOut.get(v)!.push(u);
      }
    }

    let ranks = new Map<string, number>(nodeIds.map((id) => [id, 1 / n]));

    for (let iter = 0; iter < maxPageRankIterations; iter++) {
      const next = new Map<string, number>();
      let danglingMass = 0;

      for (const id of nodeIds) {
        next.set(id, (1 - dampingFactor) / n);
        if ((prOut.get(id)?.length ?? 0) === 0) {
          danglingMass += ranks.get(id)!;
        }
      }

      const danglingContrib = (dampingFactor * danglingMass) / n;
      for (const id of nodeIds) {
        next.set(id, next.get(id)! + danglingContrib);
      }

      for (const u of nodeIds) {
        const targets = prOut.get(u)!;
        if (targets.length === 0) continue;
        const share = (dampingFactor * ranks.get(u)!) / targets.length;
        for (const v of targets) {
          next.set(v, next.get(v)! + share);
        }
      }

      let diff = 0;
      for (const id of nodeIds) {
        diff += Math.abs(next.get(id)! - ranks.get(id)!);
      }

      ranks = next;
      if (diff < tolerance) break;
    }

    for (const id of nodeIds) {
      pagerank[id] = ranks.get(id)!;
    }
  }

  // Assemble raw scores + min/max + [0, 1] normalized maps
  const scores: Record<string, NodeMetricScores> = {};
  for (const id of nodeIds) {
    scores[id] = {
      degree: degree[id]!,
      inDegree: inDegree[id]!,
      outDegree: outDegree[id]!,
      betweenness: Number(betweenness[id]!.toFixed(6)),
      closeness: Number(closeness[id]!.toFixed(6)),
      pagerank: Number(pagerank[id]!.toFixed(6)),
    };
  }

  const min = {} as Record<CentralityMetric, number>;
  const max = {} as Record<CentralityMetric, number>;
  const normalized = {} as Record<CentralityMetric, Record<string, number>>;

  for (const metric of ALL_METRICS) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const id of nodeIds) {
      const val = scores[id]![metric];
      if (val < lo) lo = val;
      if (val > hi) hi = val;
    }
    if (nodeIds.length === 0) {
      lo = 0;
      hi = 0;
    }
    min[metric] = lo;
    max[metric] = hi;
    normalized[metric] = {};
    const span = hi - lo;
    for (const id of nodeIds) {
      const val = scores[id]![metric];
      if (span <= 1e-12) {
        normalized[metric][id] = hi > 0 ? 0.5 : 0;
      } else {
        normalized[metric][id] = (val - lo) / span;
      }
    }
  }

  return { scores, normalized, min, max };
}
