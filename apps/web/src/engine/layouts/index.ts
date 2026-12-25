import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { Connection, ConnectionType, LayoutMode, Person } from '@connections/shared';

export interface LayoutComputeInput {
  mode: LayoutMode;
  people: Person[];
  connections: Connection[];
  connectionTypes: ConnectionType[];
  selectedPersonId?: string | null;
  sortBy?: string; // 'name' | 'degree' | 'createdAt' | 'prop:<key>'
  hierarchicalDirection?: 'DOWN' | 'RIGHT';
  clusterBy?: string; // 'tag' | 'dominantType' | 'community' | 'prop:<key>'
  communityLabelsByPersonId?: Record<string, string>;
}

export interface ClusterBadge {
  label: string;
  x: number;
  y: number;
  radius: number;
}

export interface LayoutComputeResult {
  positions: Array<{ id: string; x: number; y: number }>;
  clusters?: ClusterBadge[];
}

function computeDegrees(people: Person[], connections: Connection[]): Map<string, number> {
  const deg = new Map<string, number>();
  for (const p of people) deg.set(p.id, 0);
  for (const c of connections) {
    deg.set(c.sourcePersonId, (deg.get(c.sourcePersonId) ?? 0) + 1);
    deg.set(c.targetPersonId, (deg.get(c.targetPersonId) ?? 0) + 1);
  }
  return deg;
}

function sortPeople(
  people: Person[],
  connections: Connection[],
  sortBy = 'name',
): Person[] {
  const degrees = computeDegrees(people, connections);
  const copy = [...people];

  copy.sort((a, b) => {
    if (sortBy === 'degree') {
      const diff = (degrees.get(b.id) ?? 0) - (degrees.get(a.id) ?? 0);
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    }
    if (sortBy === 'createdAt') {
      return a.createdAt.localeCompare(b.createdAt);
    }
    if (sortBy.startsWith('prop:')) {
      const key = sortBy.slice(5);
      const av = a.properties?.[key];
      const bv = b.properties?.[key];
      if (typeof av === 'number' && typeof bv === 'number') {
        return av - bv;
      }
      const as = String(av ?? '\uffff');
      const bs = String(bv ?? '\uffff');
      const cmp = as.localeCompare(bs);
      return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
    }
    return a.name.localeCompare(b.name);
  });

  return copy;
}

function centerPositions(
  positions: Array<{ id: string; x: number; y: number }>,
): Array<{ id: string; x: number; y: number }> {
  if (positions.length === 0) return positions;
  let sumX = 0;
  let sumY = 0;
  for (const p of positions) {
    sumX += p.x;
    sumY += p.y;
  }
  const cx = sumX / positions.length;
  const cy = sumY / positions.length;
  return positions.map((p) => ({
    id: p.id,
    x: Number((p.x - cx).toFixed(2)),
    y: Number((p.y - cy).toFixed(2)),
  }));
}

function runForceLayout(people: Person[], connections: Connection[]): LayoutComputeResult {
  interface SimNode extends SimulationNodeDatum {
    id: string;
  }
  const nodes: SimNode[] = people.map((p, idx) => {
    const angle = idx * 2.39996;
    const r = 60 + Math.sqrt(idx) * 55;
    return {
      id: p.id,
      x: Number.isFinite(p.x) && (p.x !== 0 || p.y !== 0) ? p.x : Math.cos(angle) * r,
      y: Number.isFinite(p.y) && (p.x !== 0 || p.y !== 0) ? p.y : Math.sin(angle) * r,
    };
  });

  const nodeSet = new Set(nodes.map((n) => n.id));
  const links: Array<SimulationLinkDatum<SimNode>> = connections
    .filter((c) => nodeSet.has(c.sourcePersonId) && nodeSet.has(c.targetPersonId))
    .map((c) => ({
      source: c.sourcePersonId,
      target: c.targetPersonId,
    }));

  const sim = forceSimulation(nodes)
    .force(
      'link',
      forceLink<SimNode, SimulationLinkDatum<SimNode>>(links)
        .id((d) => d.id)
        .distance(175)
        .strength(0.55),
    )
    .force('charge', forceManyBody().strength(-420))
    .force('collide', forceCollide(52))
    .force('center', forceCenter(0, 0))
    .stop();

  const ticks = Math.min(260, Math.max(120, people.length * 8));
  for (let i = 0; i < ticks; i++) {
    sim.tick();
  }

  return {
    positions: centerPositions(
      nodes.map((n) => ({
        id: n.id,
        x: Number.isFinite(n.x) ? n.x! : 0,
        y: Number.isFinite(n.y) ? n.y! : 0,
      })),
    ),
  };
}

async function runHierarchicalLayout(
  people: Person[],
  connections: Connection[],
  direction: 'DOWN' | 'RIGHT' = 'DOWN',
): Promise<LayoutComputeResult> {
  const elk = new ELK();
  const nodeIds = new Set(people.map((p) => p.id));

  // Prioritize unidirectional edges first so hierarchies flow cleanly
  const sortedEdges = [...connections]
    .filter((c) => nodeIds.has(c.sourcePersonId) && nodeIds.has(c.targetPersonId))
    .sort((a, b) => {
      if (a.direction === b.direction) return 0;
      return a.direction === 'unidirectional' ? -1 : 1;
    });

  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.spacing.nodeNode': '70',
      'elk.layered.spacing.nodeNodeBetweenLayers': '115',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
    },
    children: people.map((p) => ({
      id: p.id,
      width: 72,
      height: 72,
    })),
    edges: sortedEdges.map((c) => ({
      id: c.id,
      sources: [c.sourcePersonId],
      targets: [c.targetPersonId],
    })),
  };

  const laidOut = await elk.layout(graph);
  const positions = (laidOut.children ?? []).map((child) => ({
    id: child.id,
    x: (child.x ?? 0) + (child.width ?? 72) / 2,
    y: (child.y ?? 0) + (child.height ?? 72) / 2,
  }));

  return { positions: centerPositions(positions) };
}

function runRadialLayout(
  people: Person[],
  connections: Connection[],
  selectedPersonId?: string | null,
): LayoutComputeResult {
  if (people.length === 0) return { positions: [] };
  const degrees = computeDegrees(people, connections);

  let focalId =
    selectedPersonId && people.some((p) => p.id === selectedPersonId) ? selectedPersonId : null;
  if (!focalId) {
    let bestDeg = -1;
    for (const p of people) {
      const d = degrees.get(p.id) ?? 0;
      if (d > bestDeg) {
        bestDeg = d;
        focalId = p.id;
      }
    }
  }
  focalId = focalId ?? people[0]!.id;

  // Build undirected adjacency for BFS degrees of separation
  const adj = new Map<string, Set<string>>();
  for (const p of people) adj.set(p.id, new Set());
  for (const c of connections) {
    adj.get(c.sourcePersonId)?.add(c.targetPersonId);
    adj.get(c.targetPersonId)?.add(c.sourcePersonId);
  }

  const distMap = new Map<string, number>([[focalId, 0]]);
  const queue: string[] = [focalId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const currDist = distMap.get(curr) ?? 0;
    for (const nb of adj.get(curr) ?? []) {
      if (!distMap.has(nb)) {
        distMap.set(nb, currDist + 1);
        queue.push(nb);
      }
    }
  }

  let maxConnectedRing = 0;
  for (const d of distMap.values()) {
    if (d > maxConnectedRing) maxConnectedRing = d;
  }

  const rings = new Map<number, Person[]>();
  for (const p of people) {
    const ring = distMap.has(p.id) ? distMap.get(p.id)! : maxConnectedRing + 1;
    const list = rings.get(ring);
    if (list) list.push(p);
    else rings.set(ring, [p]);
  }

  const positions: Array<{ id: string; x: number; y: number }> = [];
  const ringSpacing = 175;

  for (const [ringIndex, members] of Array.from(rings.entries()).sort((a, b) => a[0] - b[0])) {
    members.sort((a, b) => a.name.localeCompare(b.name));
    if (ringIndex === 0 && members.length === 1) {
      positions.push({ id: members[0]!.id, x: 0, y: 0 });
      continue;
    }
    const minRadiusForCircumference = (members.length * 105) / (2 * Math.PI);
    const radius = Math.max(ringIndex * ringSpacing, minRadiusForCircumference);
    members.forEach((p, idx) => {
      const angle = (idx / members.length) * Math.PI * 2 - Math.PI / 2;
      positions.push({
        id: p.id,
        x: Number((Math.cos(angle) * radius).toFixed(2)),
        y: Number((Math.sin(angle) * radius).toFixed(2)),
      });
    });
  }

  return { positions };
}

function runCircularLayout(
  people: Person[],
  connections: Connection[],
  sortBy?: string,
): LayoutComputeResult {
  if (people.length === 0) return { positions: [] };
  if (people.length === 1) return { positions: [{ id: people[0]!.id, x: 0, y: 0 }] };

  const ordered = sortPeople(people, connections, sortBy);
  const radius = Math.max(150, (ordered.length * 115) / (2 * Math.PI));

  const positions = ordered.map((p, idx) => {
    const angle = (idx / ordered.length) * Math.PI * 2 - Math.PI / 2;
    return {
      id: p.id,
      x: Number((Math.cos(angle) * radius).toFixed(2)),
      y: Number((Math.sin(angle) * radius).toFixed(2)),
    };
  });

  return { positions };
}

function runGridLayout(
  people: Person[],
  connections: Connection[],
  sortBy?: string,
): LayoutComputeResult {
  if (people.length === 0) return { positions: [] };
  const ordered = sortPeople(people, connections, sortBy);
  const cols = Math.max(1, Math.ceil(Math.sqrt(ordered.length)));
  const cellW = 165;
  const cellH = 145;

  const positions = ordered.map((p, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    return {
      id: p.id,
      x: col * cellW,
      y: row * cellH,
    };
  });

  return { positions: centerPositions(positions) };
}

function runClusteredLayout(
  people: Person[],
  connections: Connection[],
  connectionTypes: ConnectionType[],
  clusterBy = 'tag',
  communityLabelsByPersonId?: Record<string, string>,
): LayoutComputeResult {
  if (people.length === 0) return { positions: [] };

  const typeNames = new Map(connectionTypes.map((t) => [t.id, t.name]));
  const groups = new Map<string, Person[]>();

  for (const p of people) {
    let key = 'Ungrouped';
    if (clusterBy === 'community') {
      key = communityLabelsByPersonId?.[p.id] ?? 'Community';
    } else if (clusterBy === 'tag') {
      key = p.tags[0] ?? 'Untagged';
    } else if (clusterBy === 'dominantType') {
      const counts = new Map<string, number>();
      for (const c of connections) {
        if (c.sourcePersonId === p.id || c.targetPersonId === p.id) {
          counts.set(c.typeId, (counts.get(c.typeId) ?? 0) + 1);
        }
      }
      let bestType: string | null = null;
      let bestCount = 0;
      for (const [tid, count] of counts.entries()) {
        if (count > bestCount) {
          bestCount = count;
          bestType = tid;
        }
      }
      key = bestType ? (typeNames.get(bestType) ?? 'Other') : 'No Connections';
    } else if (clusterBy.startsWith('prop:')) {
      const propKey = clusterBy.slice(5);
      const val = p.properties?.[propKey];
      if (Array.isArray(val) && val.length > 0) key = String(val[0]);
      else if (val !== null && val !== undefined && String(val).trim() !== '') key = String(val);
      else key = 'Unset';
    }

    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }

  const clusterEntries = Array.from(groups.entries()).sort((a, b) => b[1].length - a[1].length);
  const clusterCount = clusterEntries.length;

  const positions: Array<{ id: string; x: number; y: number }> = [];
  const clusters: ClusterBadge[] = [];

  // Place clusters in a balanced grid/circle depending on count
  const cols = Math.max(1, Math.ceil(Math.sqrt(clusterCount)));
  const clusterRadii = clusterEntries.map(([, members]) =>
    members.length <= 1 ? 65 : Math.max(95, (members.length * 85) / (2 * Math.PI) + 45),
  );
  const maxRadius = Math.max(...clusterRadii, 95);
  const spacing = maxRadius * 2 + 110;

  clusterEntries.forEach(([label, members], idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cx = col * spacing;
    const cy = row * spacing;
    const localRadius = clusterRadii[idx]!;

    clusters.push({ label, x: cx, y: cy, radius: localRadius });

    members.sort((a, b) => a.name.localeCompare(b.name));
    if (members.length === 1) {
      positions.push({ id: members[0]!.id, x: cx, y: cy });
    } else {
      const innerR = Math.max(55, localRadius - 42);
      members.forEach((p, mIdx) => {
        const angle = (mIdx / members.length) * Math.PI * 2 - Math.PI / 2;
        positions.push({
          id: p.id,
          x: cx + Math.cos(angle) * innerR,
          y: cy + Math.sin(angle) * innerR,
        });
      });
    }
  });

  // Center both positions and cluster badges around origin
  let avgX = 0;
  let avgY = 0;
  for (const p of positions) {
    avgX += p.x;
    avgY += p.y;
  }
  avgX /= positions.length;
  avgY /= positions.length;

  return {
    positions: positions.map((p) => ({
      id: p.id,
      x: Number((p.x - avgX).toFixed(2)),
      y: Number((p.y - avgY).toFixed(2)),
    })),
    clusters: clusters.map((c) => ({
      ...c,
      x: Number((c.x - avgX).toFixed(2)),
      y: Number((c.y - avgY).toFixed(2)),
    })),
  };
}

export async function computeAutoLayout(input: LayoutComputeInput): Promise<LayoutComputeResult> {
  if (input.people.length === 0) return { positions: [] };

  switch (input.mode) {
    case 'force':
      return runForceLayout(input.people, input.connections);
    case 'hierarchical':
      return runHierarchicalLayout(
        input.people,
        input.connections,
        input.hierarchicalDirection ?? 'DOWN',
      );
    case 'radial':
      return runRadialLayout(input.people, input.connections, input.selectedPersonId);
    case 'circular':
      return runCircularLayout(input.people, input.connections, input.sortBy);
    case 'grid':
      return runGridLayout(input.people, input.connections, input.sortBy);
    case 'clustered':
      return runClusteredLayout(
        input.people,
        input.connections,
        input.connectionTypes,
        input.clusterBy,
        input.communityLabelsByPersonId,
      );
  }
}
