import type { Connection, PathQueryOptions, PathResult, Person } from '@connections/shared';
import { buildGraphAdjacency, type GraphAdjacency, type TraversableEdge } from './adjacency.js';

interface HeapItem {
  nodeId: string;
  dist: number;
  hops: number;
}

class MinHeap {
  private items: HeapItem[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: HeapItem): void {
    this.items.push(item);
    this.bubbleUp(this.items.length - 1);
  }

  pop(): HeapItem | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0]!;
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private compare(a: HeapItem, b: HeapItem): number {
    if (a.dist !== b.dist) return a.dist - b.dist;
    if (a.hops !== b.hops) return a.hops - b.hops;
    return a.nodeId.localeCompare(b.nodeId);
  }

  private bubbleUp(idx: number): void {
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.compare(this.items[idx]!, this.items[parent]!) < 0) {
        const tmp = this.items[idx]!;
        this.items[idx] = this.items[parent]!;
        this.items[parent] = tmp;
        idx = parent;
      } else {
        break;
      }
    }
  }

  private sinkDown(idx: number): void {
    const n = this.items.length;
    while (true) {
      let smallest = idx;
      const left = idx * 2 + 1;
      const right = idx * 2 + 2;
      if (left < n && this.compare(this.items[left]!, this.items[smallest]!) < 0) {
        smallest = left;
      }
      if (right < n && this.compare(this.items[right]!, this.items[smallest]!) < 0) {
        smallest = right;
      }
      if (smallest === idx) break;
      const tmp = this.items[idx]!;
      this.items[idx] = this.items[smallest]!;
      this.items[smallest] = tmp;
      idx = smallest;
    }
  }
}

/**
 * Unweighted BFS shortest path returning the exact connection IDs traversed.
 */
export function findShortestPathBFS(
  people: Person[],
  connections: Connection[],
  options: PathQueryOptions,
): PathResult | null {
  const adj = buildGraphAdjacency(people, connections, {
    directed: options.directed,
    allowedTypeIds: options.allowedTypeIds,
  });
  return bfsFromAdjacency(adj, options.sourceId, options.targetId);
}

function bfsFromAdjacency(
  adj: GraphAdjacency,
  sourceId: string,
  targetId: string,
  excludedNodes?: Set<string>,
  excludedEdges?: Set<string>,
): PathResult | null {
  if (!adj.nodeSet.has(sourceId) || !adj.nodeSet.has(targetId)) return null;
  if (excludedNodes?.has(sourceId) || excludedNodes?.has(targetId)) return null;
  if (sourceId === targetId) {
    return { nodeIds: [sourceId], edgeIds: [], hops: 0, totalWeight: 0 };
  }

  const prevNode = new Map<string, string>();
  const prevEdge = new Map<string, TraversableEdge>();
  const visited = new Set<string>([sourceId]);
  const queue: string[] = [sourceId];
  let head = 0;

  while (head < queue.length) {
    const curr = queue[head++]!;
    if (curr === targetId) break;

    for (const edge of adj.outEdges.get(curr) ?? []) {
      if (excludedEdges?.has(edge.connectionId)) continue;
      if (excludedNodes?.has(edge.to)) continue;
      if (visited.has(edge.to)) continue;

      visited.add(edge.to);
      prevNode.set(edge.to, curr);
      prevEdge.set(edge.to, edge);
      queue.push(edge.to);
    }
  }

  if (!visited.has(targetId)) return null;

  const nodeIds: string[] = [];
  const edgeIds: string[] = [];
  let totalWeight = 0;
  let curr: string | undefined = targetId;

  while (curr !== undefined) {
    nodeIds.push(curr);
    const e = prevEdge.get(curr);
    if (e) {
      edgeIds.push(e.connectionId);
      totalWeight += e.weight;
    }
    curr = prevNode.get(curr);
  }

  nodeIds.reverse();
  edgeIds.reverse();

  return {
    nodeIds,
    edgeIds,
    hops: edgeIds.length,
    totalWeight: Number(totalWeight.toFixed(6)),
  };
}

/**
 * Weighted Dijkstra shortest path supporting parallel multi-edges cleanly.
 */
export function findShortestPathDijkstra(
  people: Person[],
  connections: Connection[],
  options: PathQueryOptions,
): PathResult | null {
  const adj = buildGraphAdjacency(people, connections, {
    directed: options.directed,
    allowedTypeIds: options.allowedTypeIds,
    weightPropertyKey: options.weightPropertyKey,
  });
  return dijkstraFromAdjacency(adj, options.sourceId, options.targetId);
}

function dijkstraFromAdjacency(
  adj: GraphAdjacency,
  sourceId: string,
  targetId: string,
  excludedNodes?: Set<string>,
  excludedEdges?: Set<string>,
): PathResult | null {
  if (!adj.nodeSet.has(sourceId) || !adj.nodeSet.has(targetId)) return null;
  if (excludedNodes?.has(sourceId) || excludedNodes?.has(targetId)) return null;
  if (sourceId === targetId) {
    return { nodeIds: [sourceId], edgeIds: [], hops: 0, totalWeight: 0 };
  }

  const dist = new Map<string, number>([[sourceId, 0]]);
  const hops = new Map<string, number>([[sourceId, 0]]);
  const prevNode = new Map<string, string>();
  const prevEdge = new Map<string, TraversableEdge>();
  const settled = new Set<string>();

  const heap = new MinHeap();
  heap.push({ nodeId: sourceId, dist: 0, hops: 0 });

  while (heap.size > 0) {
    const top = heap.pop()!;
    if (settled.has(top.nodeId)) continue;
    settled.add(top.nodeId);

    if (top.nodeId === targetId) break;

    for (const edge of adj.outEdges.get(top.nodeId) ?? []) {
      if (excludedEdges?.has(edge.connectionId)) continue;
      if (excludedNodes?.has(edge.to)) continue;
      if (settled.has(edge.to)) continue;

      const candDist = top.dist + edge.weight;
      const candHops = top.hops + 1;
      const curDist = dist.get(edge.to) ?? Infinity;
      const curHops = hops.get(edge.to) ?? Infinity;

      const isBetter =
        candDist < curDist - 1e-12 ||
        (Math.abs(candDist - curDist) <= 1e-12 && candHops < curHops);

      if (isBetter) {
        dist.set(edge.to, candDist);
        hops.set(edge.to, candHops);
        prevNode.set(edge.to, top.nodeId);
        prevEdge.set(edge.to, edge);
        heap.push({ nodeId: edge.to, dist: candDist, hops: candHops });
      }
    }
  }

  if (!dist.has(targetId)) return null;

  const nodeIds: string[] = [];
  const edgeIds: string[] = [];
  let totalWeight = 0;
  let curr: string | undefined = targetId;

  while (curr !== undefined) {
    nodeIds.push(curr);
    const e = prevEdge.get(curr);
    if (e) {
      edgeIds.push(e.connectionId);
      totalWeight += e.weight;
    }
    curr = prevNode.get(curr);
  }

  nodeIds.reverse();
  edgeIds.reverse();

  return {
    nodeIds,
    edgeIds,
    hops: edgeIds.length,
    totalWeight: Number(totalWeight.toFixed(6)),
  };
}

function pathSignature(path: PathResult): string {
  return `${path.nodeIds.join(',')}|${path.edgeIds.join(',')}`;
}

function comparePaths(a: PathResult, b: PathResult): number {
  if (Math.abs(a.totalWeight - b.totalWeight) > 1e-9) {
    return a.totalWeight - b.totalWeight;
  }
  if (a.hops !== b.hops) return a.hops - b.hops;
  return pathSignature(a).localeCompare(pathSignature(b));
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Yen's K-shortest loopless paths algorithm, extended to handle parallel multi-edges
 * by excluding specific edge IDs rather than whole node pairs.
 */
export function findKShortestPaths(
  people: Person[],
  connections: Connection[],
  options: PathQueryOptions,
): PathResult[] {
  const maxPaths = Math.max(1, Math.min(20, Math.floor(options.maxPaths ?? 5)));
  const useWeights = Boolean(options.weightPropertyKey);

  const adj = buildGraphAdjacency(people, connections, {
    directed: options.directed,
    allowedTypeIds: options.allowedTypeIds,
    weightPropertyKey: options.weightPropertyKey,
  });

  if (!adj.nodeSet.has(options.sourceId) || !adj.nodeSet.has(options.targetId)) {
    return [];
  }
  if (options.sourceId === options.targetId) {
    return [{ nodeIds: [options.sourceId], edgeIds: [], hops: 0, totalWeight: 0 }];
  }

  const edgeWeightById = new Map<string, number>();
  for (const list of adj.outEdges.values()) {
    for (const edge of list) {
      edgeWeightById.set(edge.connectionId, edge.weight);
    }
  }

  const shortestFn = useWeights ? dijkstraFromAdjacency : bfsFromAdjacency;
  const first = shortestFn(adj, options.sourceId, options.targetId);
  if (!first) return [];

  const accepted: PathResult[] = [first];
  const acceptedSigs = new Set<string>([pathSignature(first)]);

  const candidates: PathResult[] = [];
  const candidateSigs = new Set<string>();

  for (let k = 1; k < maxPaths; k++) {
    const prevPath = accepted[k - 1]!;

    for (let i = 0; i < prevPath.nodeIds.length - 1; i++) {
      const spurNode = prevPath.nodeIds[i]!;
      const rootNodeIds = prevPath.nodeIds.slice(0, i + 1);
      const rootEdgeIds = prevPath.edgeIds.slice(0, i);

      const excludedNodes = new Set<string>(rootNodeIds.slice(0, -1));
      const excludedEdges = new Set<string>();

      for (const p of accepted) {
        if (
          p.nodeIds.length > i &&
          arraysEqual(p.nodeIds.slice(0, i + 1), rootNodeIds) &&
          arraysEqual(p.edgeIds.slice(0, i), rootEdgeIds)
        ) {
          const nextEdgeId = p.edgeIds[i];
          if (nextEdgeId) excludedEdges.add(nextEdgeId);
        }
      }

      const spurPath = shortestFn(
        adj,
        spurNode,
        options.targetId,
        excludedNodes,
        excludedEdges,
      );

      if (!spurPath) continue;

      const combinedNodes = [...rootNodeIds.slice(0, -1), ...spurPath.nodeIds];
      const combinedEdges = [...rootEdgeIds, ...spurPath.edgeIds];
      let totalWeight = 0;
      for (const eid of combinedEdges) {
        totalWeight += edgeWeightById.get(eid) ?? 1;
      }

      const candidate: PathResult = {
        nodeIds: combinedNodes,
        edgeIds: combinedEdges,
        hops: combinedEdges.length,
        totalWeight: Number(totalWeight.toFixed(6)),
      };

      const sig = pathSignature(candidate);
      if (!acceptedSigs.has(sig) && !candidateSigs.has(sig)) {
        candidates.push(candidate);
        candidateSigs.add(sig);
      }
    }

    if (candidates.length === 0) break;

    candidates.sort(comparePaths);
    const best = candidates.shift()!;
    const bestSig = pathSignature(best);
    candidateSigs.delete(bestSig);

    accepted.push(best);
    acceptedSigs.add(bestSig);
  }

  return accepted;
}
