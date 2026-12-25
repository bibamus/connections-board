import { describe, expect, it } from 'vitest';
import type {
  Connection,
  ConnectionType,
  GraphSnapshot,
  Person,
  PersonPropertyDef,
} from '../types/domain.js';
import {
  applyEventToSnapshot,
  computeGraphDiff,
  computePropertyDeltas,
  extractSnapshotData,
} from './index.js';

function makeBaseSnapshot(): GraphSnapshot {
  const ct1: ConnectionType = {
    id: 'type-1',
    graphId: 'graph-1',
    name: 'Friend',
    description: 'Friends',
    color: '#3b82f6',
    lineStyle: 'solid',
    defaultDirection: 'bidirectional',
    propertySchema: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const ct2: ConnectionType = {
    id: 'type-2',
    graphId: 'graph-1',
    name: 'Manager',
    description: 'Reports to',
    color: '#ef4444',
    lineStyle: 'dashed',
    defaultDirection: 'unidirectional',
    propertySchema: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const p1: Person = {
    id: 'p-1',
    graphId: 'graph-1',
    name: 'Alice',
    description: 'Engineer',
    avatarColor: '#6366f1',
    avatarUrl: null,
    tags: ['core'],
    properties: { role: 'SWE', level: 5 },
    x: 100,
    y: 200,
    pinned: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const p2: Person = {
    id: 'p-2',
    graphId: 'graph-1',
    name: 'Bob',
    description: 'Designer',
    avatarColor: '#10b981',
    avatarUrl: null,
    tags: ['design'],
    properties: { role: 'PD' },
    x: 300,
    y: 200,
    pinned: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const c1: Connection = {
    id: 'c-1',
    graphId: 'graph-1',
    sourcePersonId: 'p-1',
    targetPersonId: 'p-2',
    typeId: 'type-1',
    direction: 'bidirectional',
    description: 'Collaborates closely',
    properties: { strength: 9 },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const def1: PersonPropertyDef = {
    id: 'def-1',
    graphId: 'graph-1',
    key: 'role',
    label: 'Role',
    fieldType: 'text',
    required: false,
    sortOrder: 0,
  };

  return {
    id: 'graph-1',
    slug: 'test-graph',
    name: 'Test Graph',
    description: 'Initial',
    revision: 1,
    ownerId: null,
    workspaceId: null,
    linkAccess: 'edit',
    currentUserRole: 'owner',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    people: [p1, p2],
    connections: [c1],
    connectionTypes: [ct1, ct2],
    personPropertyDefs: [def1],
  };
}

describe('FEAT-02 Shared History Utilities', () => {
  it('replays person delete and cascade restore deterministically', () => {
    const base = makeBaseSnapshot();
    const deletedPerson = base.people[0]!;
    const deletedConn = base.connections[0]!;

    const afterDelete = applyEventToSnapshot(
      base,
      { op: 'person.delete', personId: deletedPerson.id, deletedConnectionIds: [deletedConn.id] },
      2,
    );
    expect(afterDelete.revision).toBe(2);
    expect(afterDelete.people.map((p) => p.id)).toEqual(['p-2']);
    expect(afterDelete.connections).toHaveLength(0);

    // Original base snapshot must remain unmutated
    expect(base.people).toHaveLength(2);
    expect(base.connections).toHaveLength(1);

    const afterRestore = applyEventToSnapshot(
      afterDelete,
      { op: 'person.restore', person: deletedPerson, connections: [deletedConn] },
      3,
    );
    expect(afterRestore.people).toHaveLength(2);
    expect(afterRestore.people.find((p) => p.id === 'p-1')).toEqual(deletedPerson);
    expect(afterRestore.connections).toEqual([deletedConn]);
  });

  it('replays connection type delete with reassignment and restores cleanly', () => {
    const base = makeBaseSnapshot();
    const type1 = base.connectionTypes[0]!;

    const afterDelete = applyEventToSnapshot(
      base,
      {
        op: 'connection_type.delete',
        typeId: 'type-1',
        reassignedToTypeId: 'type-2',
        deletedConnectionIds: [],
      },
      2,
    );
    expect(afterDelete.connectionTypes.map((t) => t.id)).toEqual(['type-2']);
    expect(afterDelete.connections[0]?.typeId).toBe('type-2');

    const afterRestore = applyEventToSnapshot(
      afterDelete,
      {
        op: 'connection_type.restore',
        connectionType: type1,
        restoredConnections: [],
        reassignedConnectionIds: ['c-1'],
      },
      3,
    );
    expect(afterRestore.connectionTypes).toHaveLength(2);
    expect(afterRestore.connections[0]?.typeId).toBe('type-1');
  });

  it('replays field-level property deltas without clobbering sibling keys', () => {
    const base = makeBaseSnapshot();
    const { forward, inverse, changed } = computePropertyDeltas(
      { role: 'SWE', level: 5 },
      { role: 'Staff SWE', team: 'Core' },
    );
    expect(changed).toBe(true);

    const updated = applyEventToSnapshot(
      base,
      {
        op: 'person.update',
        personId: 'p-1',
        patch: { name: 'Alice Chen', propertyChanges: forward },
      },
      2,
    );
    expect(updated.people[0]?.name).toBe('Alice Chen');
    expect(updated.people[0]?.properties).toEqual({ role: 'Staff SWE', team: 'Core' });

    // Suppose another user adds an unrelated property key `location`
    const concurrent = applyEventToSnapshot(
      updated,
      {
        op: 'person.update',
        personId: 'p-1',
        patch: { propertyChanges: { location: { present: true, value: 'NYC' } } },
      },
      3,
    );

    // Undo the first user's edit -> restores role/level & removes team, keeps location!
    const undone = applyEventToSnapshot(
      concurrent,
      {
        op: 'person.update',
        personId: 'p-1',
        patch: { name: 'Alice', propertyChanges: inverse },
      },
      4,
    );
    expect(undone.people[0]?.name).toBe('Alice');
    expect(undone.people[0]?.properties).toEqual({ role: 'SWE', level: 5, location: 'NYC' });
  });

  it('replays batch node positions and graph.replace cleanly', () => {
    const base = makeBaseSnapshot();
    const moved = applyEventToSnapshot(
      base,
      {
        op: 'nodes.positions',
        positions: [
          { id: 'p-1', x: -50, y: 75, pinned: true },
          { id: 'p-2', x: 500, y: -120 },
        ],
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
      2,
    );
    expect(moved.people[0]).toMatchObject({ x: -50, y: 75, pinned: true });
    expect(moved.people[1]).toMatchObject({ x: 500, y: -120, pinned: true });

    const replaced = applyEventToSnapshot(
      moved,
      { op: 'graph.replace', snapshot: extractSnapshotData(base) },
      3,
    );
    expect(replaced.people).toEqual(base.people);
    expect(replaced.connections).toEqual(base.connections);
  });

  it('computes accurate GraphDiff for added, removed, and modified people and connections', () => {
    const rev1 = makeBaseSnapshot();
    const p3: Person = {
      id: 'p-3',
      graphId: 'graph-1',
      name: 'Charlie',
      description: 'PM',
      avatarColor: '#f59e0b',
      avatarUrl: null,
      tags: ['product'],
      properties: {},
      x: 50,
      y: -50,
      pinned: false,
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    };
    const c2: Connection = {
      id: 'c-2',
      graphId: 'graph-1',
      sourcePersonId: 'p-1',
      targetPersonId: 'p-3',
      typeId: 'type-2',
      direction: 'unidirectional',
      description: 'Leads',
      properties: {},
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    };

    let rev4 = applyEventToSnapshot(rev1, { op: 'person.create', person: p3 }, 2);
    rev4 = applyEventToSnapshot(
      rev4,
      { op: 'person.update', personId: 'p-1', patch: { name: 'Alice Updated', x: 150 } },
      3,
    );
    rev4 = applyEventToSnapshot(
      rev4,
      { op: 'person.delete', personId: 'p-2', deletedConnectionIds: ['c-1'] },
      4,
    );
    rev4 = applyEventToSnapshot(rev4, { op: 'connection.create', connection: c2 }, 5);

    const diff = computeGraphDiff(rev1, rev4);
    expect(diff.fromRevision).toBe(1);
    expect(diff.toRevision).toBe(5);
    expect(diff.addedPeople.map((p) => p.id)).toEqual(['p-3']);
    expect(diff.removedPeople.map((p) => p.id)).toEqual(['p-2']);
    expect(diff.modifiedPeople).toHaveLength(1);
    expect(diff.modifiedPeople[0]?.after.id).toBe('p-1');
    expect(diff.modifiedPeople[0]?.changedFields).toEqual(expect.arrayContaining(['name', 'position']));
    expect(diff.addedConnections.map((c) => c.id)).toEqual(['c-2']);
    expect(diff.removedConnections.map((c) => c.id)).toEqual(['c-1']);
    expect(diff.summary).toEqual({
      addedPeopleCount: 1,
      removedPeopleCount: 1,
      modifiedPeopleCount: 1,
      addedConnectionsCount: 1,
      removedConnectionsCount: 1,
      modifiedConnectionsCount: 0,
    });
  });
});
