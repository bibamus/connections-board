import type {
  Connection,
  ConnectionDirection,
  EgoDirection,
  EgoNetworkResult,
  Person,
} from '@connections/shared';

export interface TraversableEdge {
  connectionId: string;
  from: string;
  to: string;
  typeId: string;
  weight: number;
  originalDirection: ConnectionDirection;
}

export interface AdjacencyOptions {
  directed?: boolean;
  allowedTypeIds?: string[];
  weightPropertyKey?: string | null;
}

export interface GraphAdjacency {
  nodeIds: string[];
  nodeSet: Set<string>;
  filteredConnections: Connection[];
  outEdges: Map<string, TraversableEdge[]>;
  inEdges: Map<string, TraversableEdge[]>;
  undirectedEdges: Map<string, TraversableEdge[]>;
}

/**
 * Extracts a positive finite numeric weight from a connection's properties.
 * Falls back to 1 when no weight property is specified or the value is invalid/non-positive.
 */
export function extractEdgeWeight(
  conn: Connection,
  weightPropertyKey?: string | null,
): number {
  if (!weightPropertyKey) return 1;
  const raw = conn.properties?.[weightPropertyKey];
  if (raw === null || raw === undefined || raw === '') return 1;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (Number.isFinite(num) && num > 0) return num;
  return 1;
}

/**
 * Builds direction-aware and filter-aware adjacency lists that cleanly preserve
 * parallel multi-edges with their individual connection IDs and weights.
 */
export function buildGraphAdjacency(
  people: Person[],
  connections: Connection[],
  options: AdjacencyOptions = {},
): GraphAdjacency {
  const { directed = false, allowedTypeIds, weightPropertyKey } = options;
  const allowedSet =
    allowedTypeIds && allowedTypeIds.length > 0 ? new Set(allowedTypeIds) : null;

  const nodeIds = people.map((p) => p.id);
  const nodeSet = new Set(nodeIds);

  const outEdges = new Map<string, TraversableEdge[]>();
  const inEdges = new Map<string, TraversableEdge[]>();
  const undirectedEdges = new Map<string, TraversableEdge[]>();

  for (const id of nodeIds) {
    outEdges.set(id, []);
    inEdges.set(id, []);
    undirectedEdges.set(id, []);
  }

  const filteredConnections: Connection[] = [];

  for (const conn of connections) {
    if (!nodeSet.has(conn.sourcePersonId) || !nodeSet.has(conn.targetPersonId)) continue;
    if (allowedSet && !allowedSet.has(conn.typeId)) continue;

    filteredConnections.push(conn);
    const weight = extractEdgeWeight(conn, weightPropertyKey);
    const u = conn.sourcePersonId;
    const v = conn.targetPersonId;

    const fwd: TraversableEdge = {
      connectionId: conn.id,
      from: u,
      to: v,
      typeId: conn.typeId,
      weight,
      originalDirection: conn.direction,
    };
    const rev: TraversableEdge = {
      connectionId: conn.id,
      from: v,
      to: u,
      typeId: conn.typeId,
      weight,
      originalDirection: conn.direction,
    };

    // Undirected projection always allows traversal both ways
    undirectedEdges.get(u)!.push(fwd);
    if (u !== v) {
      undirectedEdges.get(v)!.push(rev);
    }

    // Traversable out/in edges respect `directed` and `conn.direction`
    const allowReverse = !directed || conn.direction === 'bidirectional';

    outEdges.get(u)!.push(fwd);
    inEdges.get(v)!.push(fwd);

    if (allowReverse && u !== v) {
      outEdges.get(v)!.push(rev);
      inEdges.get(u)!.push(rev);
    }
  }

  // Deterministic edge ordering by (to, weight, connectionId)
  const sortEdges = (list: TraversableEdge[]) => {
    list.sort((a, b) => {
      if (a.weight !== b.weight) return a.weight - b.weight;
      if (a.to !== b.to) return a.to.localeCompare(b.to);
      return a.connectionId.localeCompare(b.connectionId);
    });
  };
  for (const list of outEdges.values()) sortEdges(list);
  for (const list of inEdges.values()) sortEdges(list);
  for (const list of undirectedEdges.values()) sortEdges(list);

  return {
    nodeIds,
    nodeSet,
    filteredConnections,
    outEdges,
    inEdges,
    undirectedEdges,
  };
}

/**
 * Extracts an N-hop Ego-Network centered on `centerPersonId`.
 */
export function extractEgoNetwork(
  people: Person[],
  connections: Connection[],
  centerPersonId: string,
  maxHops: number,
  direction: EgoDirection = 'all',
  allowedTypeIds?: string[],
): EgoNetworkResult | null {
  const adj = buildGraphAdjacency(people, connections, {
    directed: direction !== 'all',
    allowedTypeIds,
  });

  if (!adj.nodeSet.has(centerPersonId)) return null;

  const hopsLimit = Math.max(0, Math.min(10, Math.floor(maxHops)));
  const distances: Record<string, number> = { [centerPersonId]: 0 };
  const queue: string[] = [centerPersonId];
  let head = 0;

  while (head < queue.length) {
    const curr = queue[head++]!;
    const currDist = distances[curr]!;
    if (currDist >= hopsLimit) continue;

    const edges =
      direction === 'all'
        ? adj.undirectedEdges.get(curr) ?? []
        : direction === 'outgoing'
          ? adj.outEdges.get(curr) ?? []
          : adj.inEdges.get(curr) ?? [];

    for (const edge of edges) {
      const next = direction === 'incoming' ? edge.from : edge.to;
      if (distances[next] === undefined) {
        distances[next] = currDist + 1;
        queue.push(next);
      }
    }
  }

  const egoNodeSet = new Set(Object.keys(distances));
  const includedEdgeIds = new Set<string>();

  for (const conn of adj.filteredConnections) {
    const u = conn.sourcePersonId;
    const v = conn.targetPersonId;
    if (!egoNodeSet.has(u) || !egoNodeSet.has(v)) continue;

    if (direction === 'all') {
      includedEdgeIds.add(conn.id);
    } else if (direction === 'outgoing') {
      const du = distances[u]!;
      const dv = distances[v]!;
      const fwdValid = du < hopsLimit;
      const revValid = conn.direction === 'bidirectional' && dv < hopsLimit;
      if (fwdValid || revValid) {
        includedEdgeIds.add(conn.id);
      }
    } else {
      // incoming
      const du = distances[u]!;
      const dv = distances[v]!;
      const inToTarget = dv < hopsLimit;
      const inToSource = conn.direction === 'bidirectional' && du < hopsLimit;
      if (inToTarget || inToSource) {
        includedEdgeIds.add(conn.id);
      }
    }
  }

  return {
    centerPersonId,
    maxHops: hopsLimit,
    direction,
    distances,
    nodeIds: Array.from(egoNodeSet),
    edgeIds: Array.from(includedEdgeIds),
  };
}
