import { describe, expect, it } from 'vitest';
import type { Connection, ConnectionType, Person } from '@connections/shared';
import { computeAutoLayout } from './index.js';
import { computeEdgeGeometries } from '../geometry.js';

const samplePeople: Person[] = [
  {
    id: 'p1',
    graphId: 'g1',
    name: 'Zara',
    description: '',
    avatarColor: '#6366f1',
    avatarUrl: null,
    tags: ['Design'],
    properties: { level: 2 },
    x: 0,
    y: 0,
    pinned: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'p2',
    graphId: 'g1',
    name: 'Alex',
    description: '',
    avatarColor: '#10b981',
    avatarUrl: null,
    tags: ['Engineering'],
    properties: { level: 1 },
    x: 10,
    y: 10,
    pinned: false,
    createdAt: '2026-01-02T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
  },
  {
    id: 'p3',
    graphId: 'g1',
    name: 'Mina',
    description: '',
    avatarColor: '#f59e0b',
    avatarUrl: null,
    tags: ['Design'],
    properties: { level: 3 },
    x: -10,
    y: 20,
    pinned: false,
    createdAt: '2026-01-03T00:00:00Z',
    updatedAt: '2026-01-03T00:00:00Z',
  },
];

const sampleTypes: ConnectionType[] = [
  {
    id: 't1',
    graphId: 'g1',
    name: 'Mentors',
    description: '',
    color: '#8b5cf6',
    lineStyle: 'dashed',
    defaultDirection: 'unidirectional',
    propertySchema: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
];

const sampleConnections: Connection[] = [
  {
    id: 'c1',
    graphId: 'g1',
    sourcePersonId: 'p1',
    targetPersonId: 'p2',
    typeId: 't1',
    direction: 'unidirectional',
    description: 'Mentors Alex',
    properties: {},
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'c2',
    graphId: 'g1',
    sourcePersonId: 'p2',
    targetPersonId: 'p1',
    typeId: 't1',
    direction: 'bidirectional',
    description: 'Parallel edge',
    properties: {},
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
];

describe('Graph Engine Layouts & Geometry', () => {
  it('computes finite positions for all 6 auto-sort layout modes', async () => {
    const modes = ['force', 'hierarchical', 'radial', 'circular', 'grid', 'clustered'] as const;
    for (const mode of modes) {
      const res = await computeAutoLayout({
        mode,
        people: samplePeople,
        connections: sampleConnections,
        connectionTypes: sampleTypes,
        selectedPersonId: 'p1',
        sortBy: 'name',
        clusterBy: 'tag',
      });
      expect(res.positions).toHaveLength(3);
      for (const pos of res.positions) {
        expect(Number.isFinite(pos.x)).toBe(true);
        expect(Number.isFinite(pos.y)).toBe(true);
      }
      if (mode === 'clustered') {
        expect(res.clusters?.length).toBe(2);
      }
    }
  });

  it('separates parallel connections between the same pair of people with distinct curved control points', () => {
    const posMap = new Map([
      ['p1', { x: 0, y: 0 }],
      ['p2', { x: 200, y: 0 }],
    ]);
    const geoms = computeEdgeGeometries(sampleConnections, posMap);
    expect(geoms).toHaveLength(2);
    expect(geoms[0]!.isStraight).toBe(false);
    expect(geoms[1]!.isStraight).toBe(false);
    expect(geoms[0]!.control.y).toBeCloseTo(-geoms[1]!.control.y, 3);
  });
});
