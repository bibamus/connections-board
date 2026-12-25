import { describe, expect, it } from 'vitest';
import type { Connection, ConnectionDirection, GraphSnapshot, Person } from '@connections/shared';
import {
  computeCentrality,
  computeConvexHull,
  computeGraphHealth,
  computePaddedHullPolygon,
  detectCommunitiesLouvain,
  extractEgoNetwork,
  findArticulationPointsAndBridges,
  findConnectedComponents,
  findDuplicatePeople,
  findKShortestPaths,
  findShortestPathBFS,
  findShortestPathDijkstra,
  getScaledNodeRadius,
} from './index.js';
import { computeEdgeGeometries } from '../geometry.js';
import { computeAutoLayout } from '../layouts/index.js';
import { useAnalyticsStore } from '../../store/analyticsStore.js';

function makePerson(
  id: string,
  name = id,
  opts: Partial<Person> = {},
): Person {
  return {
    id,
    graphId: 'g1',
    name,
    description: '',
    avatarColor: '#6366f1',
    avatarUrl: null,
    tags: [],
    properties: {},
    x: 0,
    y: 0,
    pinned: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...opts,
  };
}

function makeConn(
  id: string,
  sourcePersonId: string,
  targetPersonId: string,
  opts: {
    typeId?: string;
    direction?: ConnectionDirection;
    properties?: Record<string, string | number | boolean | string[] | null>;
  } = {},
): Connection {
  return {
    id,
    graphId: 'g1',
    sourcePersonId,
    targetPersonId,
    typeId: opts.typeId ?? 't1',
    direction: opts.direction ?? 'bidirectional',
    description: '',
    properties: opts.properties ?? {},
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

// Classic Zachary's Karate Club (34 vertices, 78 undirected edges, 1-indexed)
const KARATE_CLUB_EDGES: Array<[number, number]> = [
  [2, 1], [3, 1], [3, 2], [4, 1], [4, 2], [4, 3], [5, 1], [6, 1], [7, 1], [7, 5],
  [7, 6], [8, 1], [8, 2], [8, 3], [8, 4], [9, 1], [9, 3], [10, 3], [11, 1], [11, 5],
  [11, 6], [12, 1], [13, 1], [13, 4], [14, 1], [14, 2], [14, 3], [14, 4], [17, 6], [17, 7],
  [18, 1], [18, 2], [20, 1], [20, 2], [22, 1], [22, 2], [26, 24], [26, 25], [28, 3], [28, 24],
  [28, 25], [29, 3], [30, 24], [30, 27], [31, 2], [31, 9], [32, 1], [32, 25], [32, 26], [32, 29],
  [33, 3], [33, 9], [33, 15], [33, 16], [33, 19], [33, 21], [33, 23], [33, 24], [33, 30], [33, 31],
  [33, 32], [34, 9], [34, 10], [34, 14], [34, 15], [34, 16], [34, 19], [34, 20], [34, 21], [34, 23],
  [34, 24], [34, 27], [34, 28], [34, 29], [34, 30], [34, 31], [34, 32], [34, 33],
];

describe('FEAT-03: Graph Analytics, Pathfinding & Network Insights', () => {
  describe('Barbell Graph (two K5 cliques joined by a single bridge person)', () => {
    const cliqueA = ['a1', 'a2', 'a3', 'a4', 'a5'];
    const cliqueB = ['b1', 'b2', 'b3', 'b4', 'b5'];
    const bridgeId = 'bridge';
    const people = [...cliqueA, bridgeId, ...cliqueB].map((id) => makePerson(id));
    const connections: Connection[] = [];
    let cid = 1;

    for (let i = 0; i < cliqueA.length; i++) {
      for (let j = i + 1; j < cliqueA.length; j++) {
        connections.push(makeConn(`ca-${cid++}`, cliqueA[i]!, cliqueA[j]!));
      }
    }
    for (let i = 0; i < cliqueB.length; i++) {
      for (let j = i + 1; j < cliqueB.length; j++) {
        connections.push(makeConn(`cb-${cid++}`, cliqueB[i]!, cliqueB[j]!));
      }
    }
    connections.push(makeConn('bridge-a', 'a1', bridgeId));
    connections.push(makeConn('bridge-b', bridgeId, 'b1'));

    it('ranks the bridge person #1 in Betweenness Centrality', () => {
      const result = computeCentrality(people, connections);
      const ranked = [...people].sort(
        (x, y) => result.scores[y.id]!.betweenness - result.scores[x.id]!.betweenness,
      );
      expect(ranked[0]!.id).toBe(bridgeId);
      expect(result.scores[bridgeId]!.betweenness).toBeGreaterThan(
        result.scores['a1']!.betweenness,
      );
      expect(result.normalized.betweenness[bridgeId]).toBe(1);
    });

    it('identifies the bridge person as an articulation point and both spans as bridges', () => {
      const { articulationPointIds, bridges } = findArticulationPointsAndBridges(
        people,
        connections,
      );
      expect(articulationPointIds).toContain(bridgeId);
      expect(articulationPointIds).toContain('a1');
      expect(articulationPointIds).toContain('b1');
      const bridgeConnIds = bridges.map((b) => b.connectionId);
      expect(bridgeConnIds).toContain('bridge-a');
      expect(bridgeConnIds).toContain('bridge-b');
      expect(bridges).toHaveLength(2);
    });

    it('cleanly separates the two cliques via Louvain community detection', () => {
      const res = detectCommunitiesLouvain(people, connections);
      expect(res.modularity).toBeGreaterThan(0.35);

      // Every node inside clique A shares the same community
      const commA = res.nodeCommunityMap['a2']!;
      for (const id of cliqueA) {
        expect(res.nodeCommunityMap[id]).toBe(commA);
      }

      // Every node inside clique B shares the same community, distinct from clique A
      const commB = res.nodeCommunityMap['b2']!;
      for (const id of cliqueB) {
        expect(res.nodeCommunityMap[id]).toBe(commB);
      }
      expect(commA).not.toBe(commB);
    });
  });

  describe("Zachary's Karate Club Benchmark (34 nodes, 78 edges)", () => {
    const people = Array.from({ length: 34 }, (_, i) => makePerson(`k${i + 1}`, `Member ${i + 1}`));
    const connections = KARATE_CLUB_EDGES.map(([u, v], idx) =>
      makeConn(`e${idx + 1}`, `k${u}`, `k${v}`),
    );

    it('ranks Mr. Hi (k1) and Officer (k34) as top hubs and betweenness brokers', () => {
      const centrality = computeCentrality(people, connections);
      expect(centrality.scores['k1']!.degree).toBe(16);
      expect(centrality.scores['k34']!.degree).toBe(17);

      const topBetweenness = [...people]
        .sort((a, b) => centrality.scores[b.id]!.betweenness - centrality.scores[a.id]!.betweenness)
        .slice(0, 2)
        .map((p) => p.id);
      expect(topBetweenness).toContain('k1');
      expect(topBetweenness).toContain('k34');

      // PageRank sums to 1.0 across all nodes
      const prSum = people.reduce((acc, p) => acc + centrality.scores[p.id]!.pagerank, 0);
      expect(prSum).toBeCloseTo(1, 3);
    });

    it('detects communities with high modularity and separates Mr. Hi from Officer', () => {
      const comm = detectCommunitiesLouvain(people, connections);
      expect(comm.modularity).toBeGreaterThan(0.35);
      expect(comm.communities.length).toBeGreaterThanOrEqual(2);
      expect(comm.communities.length).toBeLessThanOrEqual(6);
      expect(comm.nodeCommunityMap['k1']).not.toBe(comm.nodeCommunityMap['k34']);

      // Total member count equals 34
      const totalMembers = comm.communities.reduce((sum, c) => sum + c.nodeIds.length, 0);
      expect(totalMembers).toBe(34);
    });
  });

  describe('Star Graph (1 hub + 6 leaves)', () => {
    const people = ['hub', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6'].map((id) => makePerson(id));
    const connections = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'].map((leaf, i) =>
      makeConn(`s${i + 1}`, 'hub', leaf),
    );

    it('computes exact degree, closeness=1, betweenness=1, and health metrics', () => {
      const centrality = computeCentrality(people, connections);
      expect(centrality.scores['hub']!.degree).toBe(6);
      expect(centrality.scores['hub']!.closeness).toBeCloseTo(1, 5);
      expect(centrality.scores['hub']!.betweenness).toBeCloseTo(1, 5);
      expect(centrality.scores['l1']!.betweenness).toBe(0);
      expect(centrality.scores['l1']!.closeness).toBeCloseTo((1 + 5 * 0.5) / 6, 5);

      const health = computeGraphHealth(people, connections);
      expect(health.connectedComponents).toBe(1);
      expect(health.diameter).toBe(2);
      expect(health.articulationPointIds).toEqual(['hub']);
      expect(health.bridges).toHaveLength(6);
      expect(health.leafPersonIds).toHaveLength(6);
      expect(health.isolatedPersonIds).toHaveLength(0);
    });
  });

  describe('Directed DAG & Unidirectional vs Bidirectional Semantics', () => {
    const people = ['A', 'B', 'C', 'D'].map((id) => makePerson(id));
    const connections = [
      makeConn('e1', 'A', 'B', { direction: 'unidirectional' }),
      makeConn('e2', 'B', 'C', { direction: 'unidirectional' }),
      makeConn('e3', 'A', 'D', { direction: 'unidirectional' }),
      makeConn('e4', 'D', 'C', { direction: 'unidirectional' }),
    ];

    it('respects arrow direction when directed=true and ignores arrows when directed=false', () => {
      const forward = findShortestPathBFS(people, connections, {
        sourceId: 'A',
        targetId: 'C',
        directed: true,
      });
      expect(forward).not.toBeNull();
      expect(forward!.hops).toBe(2);

      const reverseStrict = findShortestPathBFS(people, connections, {
        sourceId: 'C',
        targetId: 'A',
        directed: true,
      });
      expect(reverseStrict).toBeNull();

      const reverseUndirected = findShortestPathBFS(people, connections, {
        sourceId: 'C',
        targetId: 'A',
        directed: false,
      });
      expect(reverseUndirected).not.toBeNull();
      expect(reverseUndirected!.hops).toBe(2);
    });

    it('tracks inDegree, outDegree, and PageRank favoring sink node C', () => {
      const centrality = computeCentrality(people, connections, { directed: true });
      expect(centrality.scores['A']!.outDegree).toBe(2);
      expect(centrality.scores['A']!.inDegree).toBe(0);
      expect(centrality.scores['C']!.inDegree).toBe(2);
      expect(centrality.scores['C']!.outDegree).toBe(0);
      expect(centrality.scores['C']!.pagerank).toBeGreaterThan(centrality.scores['A']!.pagerank);
      expect(centrality.scores['C']!.pagerank).toBeGreaterThan(centrality.scores['B']!.pagerank);
    });
  });

  describe('Disconnected Components & Isolated People', () => {
    const people = ['p1', 'p2', 'p3', 'orphan'].map((id) => makePerson(id));
    const connections = [makeConn('c1', 'p1', 'p2')];

    it('produces finite harmonic closeness scores (0 for isolated nodes) and accurate component counts', () => {
      const centrality = computeCentrality(people, connections);
      expect(Number.isFinite(centrality.scores['orphan']!.closeness)).toBe(true);
      expect(centrality.scores['orphan']!.closeness).toBe(0);
      expect(centrality.scores['p1']!.closeness).toBeCloseTo(1 / 3, 5);

      const components = findConnectedComponents(people, connections);
      expect(components).toHaveLength(3);
      expect(components[0]).toHaveLength(2);

      const health = computeGraphHealth(people, connections);
      expect(health.connectedComponents).toBe(3);
      expect(health.isolatedPersonIds).toContain('orphan');
      expect(health.isolatedPersonIds).toContain('p3');
      expect(health.averagePathLength).toBe(1);
      expect(health.diameter).toBe(1);
    });
  });

  describe('Parallel Multi-Edges, Weighted Dijkstra & Yen K-Shortest Paths', () => {
    const people = ['A', 'B', 'C'].map((id) => makePerson(id));
    const connections = [
      makeConn('c-slow', 'A', 'B', {
        typeId: 'colleague',
        direction: 'bidirectional',
        properties: { cost: 10 },
      }),
      makeConn('c-fast', 'A', 'B', {
        typeId: 'friend',
        direction: 'bidirectional',
        properties: { cost: 2 },
      }),
      makeConn('c-ac', 'A', 'C', {
        typeId: 'colleague',
        direction: 'bidirectional',
        properties: { cost: 3 },
      }),
      makeConn('c-cb', 'C', 'B', {
        typeId: 'colleague',
        direction: 'bidirectional',
        properties: { cost: 3 },
      }),
    ];

    it('selects the lowest-weight parallel edge ID with Dijkstra and respects allowedTypeIds', () => {
      const weighted = findShortestPathDijkstra(people, connections, {
        sourceId: 'A',
        targetId: 'B',
        directed: false,
        weightPropertyKey: 'cost',
      });
      expect(weighted).not.toBeNull();
      expect(weighted!.edgeIds).toEqual(['c-fast']);
      expect(weighted!.totalWeight).toBe(2);

      // Restrict to only "colleague": A->C->B (cost 6) beats direct A->B colleague (cost 10)
      const filtered = findShortestPathDijkstra(people, connections, {
        sourceId: 'A',
        targetId: 'B',
        directed: false,
        allowedTypeIds: ['colleague'],
        weightPropertyKey: 'cost',
      });
      expect(filtered).not.toBeNull();
      expect(filtered!.nodeIds).toEqual(['A', 'C', 'B']);
      expect(filtered!.edgeIds).toEqual(['c-ac', 'c-cb']);
      expect(filtered!.totalWeight).toBe(6);
    });

    it('finds all distinct parallel and multi-hop routes in sorted order via Yen K-Shortest Paths', () => {
      const paths = findKShortestPaths(people, connections, {
        sourceId: 'A',
        targetId: 'B',
        directed: false,
        weightPropertyKey: 'cost',
        maxPaths: 5,
      });
      expect(paths).toHaveLength(3);
      expect(paths[0]!.edgeIds).toEqual(['c-fast']);
      expect(paths[0]!.totalWeight).toBe(2);
      expect(paths[1]!.edgeIds).toEqual(['c-ac', 'c-cb']);
      expect(paths[1]!.totalWeight).toBe(6);
      expect(paths[2]!.edgeIds).toEqual(['c-slow']);
      expect(paths[2]!.totalWeight).toBe(10);
    });

    it('does not falsely mark parallel edges between the same two nodes as bridges', () => {
      const twoPeople = [makePerson('A'), makePerson('B')];
      const parallelOnly = [
        makeConn('p1', 'A', 'B'),
        makeConn('p2', 'A', 'B'),
      ];
      const { bridges, articulationPointIds } = findArticulationPointsAndBridges(
        twoPeople,
        parallelOnly,
      );
      expect(bridges).toHaveLength(0);
      expect(articulationPointIds).toHaveLength(0);
    });
  });

  describe('Ego-Network Extraction (1–3 hops & directionality)', () => {
    const people = ['A', 'B', 'C', 'D', 'X'].map((id) => makePerson(id));
    const connections = [
      makeConn('e1', 'A', 'B', { direction: 'unidirectional' }),
      makeConn('e2', 'B', 'C', { direction: 'unidirectional' }),
      makeConn('e3', 'C', 'D', { direction: 'unidirectional' }),
      makeConn('e4', 'X', 'A', { direction: 'unidirectional' }),
    ];

    it('extracts accurate hop distances and respects incoming vs outgoing vs all', () => {
      const out2 = extractEgoNetwork(people, connections, 'A', 2, 'outgoing');
      expect(out2).not.toBeNull();
      expect(out2!.distances).toEqual({ A: 0, B: 1, C: 2 });
      expect(out2!.nodeIds).not.toContain('X');
      expect(out2!.nodeIds).not.toContain('D');

      const in1 = extractEgoNetwork(people, connections, 'A', 1, 'incoming');
      expect(in1).not.toBeNull();
      expect(in1!.distances).toEqual({ A: 0, X: 1 });
      expect(in1!.edgeIds).toEqual(['e4']);

      const all1 = extractEgoNetwork(people, connections, 'A', 1, 'all');
      expect(all1).not.toBeNull();
      expect(all1!.distances).toEqual({ A: 0, B: 1, X: 1 });
    });
  });

  describe('Duplicate Person Detection', () => {
    it('flags exact, typo, reordered, initial, and shared-email duplicates without false positives', () => {
      const people = [
        makePerson('p1', 'Maya Lin', { properties: { email: 'maya@example.com' } }),
        makePerson('p2', 'Maya Linn'),
        makePerson('p3', 'Lin, Maya'),
        makePerson('p4', 'M. Lin'),
        makePerson('p5', 'Carlos Rivera', { properties: { email: 'maya@example.com' } }),
        makePerson('p6', 'Priya Patel'),
      ];

      const dups = findDuplicatePeople(people);
      const pairKeys = dups.map((d) => [d.personAId, d.personBId].sort().join('|'));

      expect(pairKeys).toContain('p1|p2');
      expect(pairKeys).toContain('p1|p3');
      expect(pairKeys).toContain('p1|p4');
      expect(pairKeys).toContain('p1|p5'); // shared email
      expect(pairKeys).not.toContain('p1|p6');
      expect(pairKeys).not.toContain('p5|p6');
    });
  });

  describe('Convex Hull, Variable Node Radii & Community Layout Integration', () => {
    it('computes accurate convex hull and padded hull polygons for 1, 2, and 5+ points', () => {
      const pts = [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
        { x: 50, y: 50 }, // interior point
      ];
      const hull = computeConvexHull(pts);
      expect(hull).toHaveLength(4);
      expect(hull.some((p) => p.x === 50 && p.y === 50)).toBe(false);

      expect(computePaddedHullPolygon([{ x: 10, y: 20 }], 30).length).toBeGreaterThanOrEqual(8);
      expect(
        computePaddedHullPolygon([{ x: 0, y: 0 }, { x: 100, y: 0 }], 30).length,
      ).toBeGreaterThanOrEqual(8);
      expect(computePaddedHullPolygon(pts, 30)).toHaveLength(4);
    });

    it('trims edge endpoints accurately to variable node radii without overlapping arrowheads', () => {
      const smallR = getScaledNodeRadius(0); // ~20.8px
      const largeR = getScaledNodeRadius(1); // ~48.1px
      expect(largeR).toBeGreaterThan(smallR * 2);

      const posMap = new Map([
        ['small', { x: 0, y: 0 }],
        ['large', { x: 250, y: 0 }],
      ]);
      const radiiMap = new Map([
        ['small', smallR],
        ['large', largeR],
      ]);

      const conn = makeConn('c1', 'small', 'large', { direction: 'unidirectional' });
      const geoms = computeEdgeGeometries([conn], posMap, radiiMap);
      expect(geoms).toHaveLength(1);
      const g = geoms[0]!;

      // Start should be trimmed at smallR + 3 from (0, 0)
      expect(g.start.x).toBeCloseTo(smallR + 3, 2);
      expect(g.start.y).toBeCloseTo(0, 2);

      // End should be trimmed at largeR + 4 from (250, 0)
      expect(250 - g.end.x).toBeCloseTo(largeR + 4, 2);
      expect(g.end.y).toBeCloseTo(0, 2);
    });

    it('supports clustered layout grouped by detected community labels', async () => {
      const people = [makePerson('a1'), makePerson('a2'), makePerson('b1'), makePerson('b2')];
      const connections = [makeConn('c1', 'a1', 'a2'), makeConn('c2', 'b1', 'b2')];
      const layout = await computeAutoLayout({
        mode: 'clustered',
        people,
        connections,
        connectionTypes: [],
        clusterBy: 'community',
        communityLabelsByPersonId: {
          a1: 'Community 1',
          a2: 'Community 1',
          b1: 'Community 2',
          b2: 'Community 2',
        },
      });
      expect(layout.positions).toHaveLength(4);
      expect(layout.clusters).toHaveLength(2);
    });

    it('memoizes analytics in analyticsStore and invalidates cleanly on graph revision change', () => {
      const store = useAnalyticsStore.getState();
      store.resetForGraph();

      const snapshot: GraphSnapshot = {
        id: 'g-store',
        slug: 'store-test',
        name: 'Store Test',
        description: '',
        revision: 1,
        ownerId: null,
        workspaceId: null,
        linkAccess: 'edit',
        currentUserRole: 'owner',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        people: [makePerson('p1', 'Alice'), makePerson('p2', 'Bob'), makePerson('p3', 'Cara')],
        connections: [makeConn('c1', 'p1', 'p2'), makeConn('c2', 'p2', 'p3')],
        connectionTypes: [],
        personPropertyDefs: [],
      };

      // Lazy: nothing computed while panel is closed and no visual encoding is active
      store.ensureComputed(snapshot);
      expect(useAnalyticsStore.getState().centrality).toBeNull();

      // Open panel -> computes and caches
      store.openPanel('overview');
      store.ensureComputed(snapshot);
      const firstCentrality = useAnalyticsStore.getState().centrality;
      expect(firstCentrality).not.toBeNull();
      expect(firstCentrality!.scores['p2']!.betweenness).toBeCloseTo(1, 5);

      // Same revision -> returns exact cached object reference
      store.ensureComputed(snapshot);
      expect(useAnalyticsStore.getState().centrality).toBe(firstCentrality);

      // New revision -> invalidates and recomputes
      const nextSnapshot: GraphSnapshot = { ...snapshot, revision: 2 };
      store.ensureComputed(nextSnapshot);
      expect(useAnalyticsStore.getState().centrality).not.toBe(firstCentrality);

      // Clean up global store state
      store.closePanel();
      store.resetForGraph();
    });
  });
});
