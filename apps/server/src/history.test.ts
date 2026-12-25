import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { io as createClient, type Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  GraphDiff,
  GraphHistoryResponse,
  GraphSnapshot,
  GraphSnapshotSummary,
  ServerToClientEvents,
  SocketAck,
  UndoRedoAckData,
} from '@connections/shared';
import { createApp, type AppInstance } from './app.js';

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

describe('FEAT-02: Version History, Collaborative Undo/Redo & Snapshots', () => {
  let app: AppInstance;
  let baseUrl: string;
  const openSockets: TestSocket[] = [];

  beforeEach(async () => {
    app = await createApp({ databaseUrl: 'pglite://memory', logger: false });
    const address = await app.fastify.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = address;
  });

  afterEach(async () => {
    for (const s of openSockets) {
      s.disconnect();
    }
    openSockets.length = 0;
    await app.close();
  });

  function connectClient(): Promise<TestSocket> {
    return new Promise((resolve, reject) => {
      const socket: TestSocket = createClient(baseUrl, {
        transports: ['websocket'],
        forceNew: true,
      });
      openSockets.push(socket);
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });
  }

  function joinRoom(
    socket: TestSocket,
    graphId: string,
    collaborator: { clientId: string; name: string; color: string },
  ) {
    return new Promise<{ ok: boolean; snapshot?: GraphSnapshot }>((resolve) => {
      socket.emit('room:join', { graphId, collaborator }, resolve);
    });
  }

  it('undoes and redoes person deletion with cascading connections, coordinates, and properties intact across clients', async () => {
    const graph = await app.graphService.createGraph({
      name: 'Cascade Undo Graph',
      description: '',
      seedStarterData: false,
    });
    const friendType = graph.connectionTypes[0]!;

    const clientA = await connectClient();
    const clientB = await connectClient();
    await joinRoom(clientA, graph.id, { clientId: 'a', name: 'Alice', color: '#6366f1' });
    await joinRoom(clientB, graph.id, { clientId: 'b', name: 'Bob', color: '#10b981' });

    // Create Maya + 2 peers + 2 connections attached to Maya
    const maya = (
      await app.graphService.createPerson(graph.id, {
        name: 'Maya Lin',
        description: 'Architect',
        tags: ['design', 'lead'],
        properties: { role: 'Principal' },
        avatarUrl: null,
        x: 142.5,
        y: -88.25,
        pinned: true,
      })
    ).person;
    const peer1 = (
      await app.graphService.createPerson(graph.id, {
        name: 'Peer 1',
        description: '',
        tags: [],
        properties: {},
        avatarUrl: null,
        x: 0,
        y: 0,
        pinned: false,
      })
    ).person;
    const peer2 = (
      await app.graphService.createPerson(graph.id, {
        name: 'Peer 2',
        description: '',
        tags: [],
        properties: {},
        avatarUrl: null,
        x: 200,
        y: 0,
        pinned: false,
      })
    ).person;

    const c1 = (
      await app.graphService.createConnection(graph.id, {
        sourcePersonId: maya.id,
        targetPersonId: peer1.id,
        typeId: friendType.id,
        description: 'Mentor',
        properties: {},
      })
    ).connection;
    const c2 = (
      await app.graphService.createConnection(graph.id, {
        sourcePersonId: peer2.id,
        targetPersonId: maya.id,
        typeId: friendType.id,
        description: 'Collaborator',
        properties: {},
      })
    ).connection;

    // Delete Maya via Socket.IO -> cascades both connections
    const deleteAck = await new Promise<
      SocketAck<{ personId: string; deletedConnectionIds: string[] }>
    >((resolve) => {
      clientA.emit('person:delete', { graphId: graph.id, personId: maya.id }, resolve);
    });
    expect(deleteAck.ok).toBe(true);
    if (!deleteAck.ok) return;
    expect(deleteAck.data.deletedConnectionIds).toHaveLength(2);
    expect(deleteAck.event).toBeDefined();

    // Listen on Client B for person:created and connection:created when Client A presses Undo
    const restoredOnB: string[] = [];
    const personRestoredB = new Promise<string>((resolve) => {
      clientB.once('person:created', (p) => resolve(p.person.id));
    });
    clientB.on('connection:created', (c) => {
      restoredOnB.push(c.connection.id);
    });

    const undoAck = await new Promise<SocketAck<UndoRedoAckData>>((resolve) => {
      clientA.emit(
        'history:undo',
        { graphId: graph.id, eventId: deleteAck.event!.id },
        resolve,
      );
    });
    expect(undoAck.ok).toBe(true);
    expect(await personRestoredB).toBe(maya.id);

    const afterUndo = await app.graphService.getGraphById(graph.id);
    const restoredMaya = afterUndo.people.find((p) => p.id === maya.id);
    expect(restoredMaya).toBeDefined();
    expect(restoredMaya).toMatchObject({
      id: maya.id,
      name: 'Maya Lin',
      description: 'Architect',
      tags: ['design', 'lead'],
      properties: { role: 'Principal' },
      x: 142.5,
      y: -88.25,
      pinned: true,
    });
    expect(afterUndo.connections.map((c) => c.id).sort()).toEqual([c1.id, c2.id].sort());
    expect(restoredOnB.sort()).toEqual([c1.id, c2.id].sort());

    // Redo deletes Maya & connections again
    const redoAck = await new Promise<SocketAck<UndoRedoAckData>>((resolve) => {
      clientA.emit(
        'history:redo',
        { graphId: graph.id, eventId: deleteAck.event!.id },
        resolve,
      );
    });
    expect(redoAck.ok).toBe(true);
    const afterRedo = await app.graphService.getGraphById(graph.id);
    expect(afterRedo.people.find((p) => p.id === maya.id)).toBeUndefined();
    expect(afterRedo.connections).toHaveLength(0);
  });

  it('undoes batch Auto-Sort positions and connection type deletion (reassign & delete modes)', async () => {
    const graph = await app.graphService.createGraph({
      name: 'Batch & Type Undo Graph',
      description: '',
      seedStarterData: false,
    });
    const baseType = graph.connectionTypes[0]!;
    const customType = (
      await app.graphService.createConnectionType(graph.id, {
        name: 'Custom Rel',
        description: 'Special',
        color: '#ec4899',
        lineStyle: 'dotted',
        defaultDirection: 'unidirectional',
        propertySchema: [],
      })
    ).connectionType;

    const p1 = (
      await app.graphService.createPerson(graph.id, {
        name: 'P1',
        description: '',
        tags: [],
        properties: {},
        avatarUrl: null,
        x: 10,
        y: 20,
        pinned: false,
      })
    ).person;
    const p2 = (
      await app.graphService.createPerson(graph.id, {
        name: 'P2',
        description: '',
        tags: [],
        properties: {},
        avatarUrl: null,
        x: 30,
        y: 40,
        pinned: true,
      })
    ).person;

    const conn = (
      await app.graphService.createConnection(graph.id, {
        sourcePersonId: p1.id,
        targetPersonId: p2.id,
        typeId: customType.id,
        description: '',
        properties: {},
      })
    ).connection;

    // 1. Batch Auto-Sort positions -> Undo restores all nodes in a single step
    const posResult = await app.graphService.commitNodePositions(graph.id, [
      { id: p1.id, x: 500, y: 600 },
      { id: p2.id, x: -300, y: -400 },
    ]);
    await app.historyService.executeUndo(graph.id, posResult.event.id);
    const afterPosUndo = await app.graphService.getGraphById(graph.id);
    expect(afterPosUndo.people.find((p) => p.id === p1.id)).toMatchObject({ x: 10, y: 20 });
    expect(afterPosUndo.people.find((p) => p.id === p2.id)).toMatchObject({
      x: 30,
      y: 40,
      pinned: true,
    });

    // 2. Delete connection type with reassignment -> Undo restores type AND reassigns connection back
    const delTypeRes = await app.graphService.deleteConnectionType(graph.id, customType.id, {
      reassignToTypeId: baseType.id,
      deleteConnections: false,
    });
    const afterReassign = await app.graphService.getGraphById(graph.id);
    expect(afterReassign.connections.find((c) => c.id === conn.id)?.typeId).toBe(baseType.id);

    await app.historyService.executeUndo(graph.id, delTypeRes.event.id);
    const afterTypeUndo = await app.graphService.getGraphById(graph.id);
    expect(afterTypeUndo.connectionTypes.find((t) => t.id === customType.id)).toBeDefined();
    expect(afterTypeUndo.connections.find((c) => c.id === conn.id)?.typeId).toBe(customType.id);
  });

  it('reconstructs exact graph snapshots across keyframe boundaries (revisions 1..105)', async () => {
    const initial = await app.graphService.createGraph({
      name: 'Keyframe Replay Graph',
      description: 'v1',
      seedStarterData: false,
    });

    const groundTruth = new Map<number, GraphSnapshot>();
    const normalize = (snap: GraphSnapshot) => ({
      name: snap.name,
      description: snap.description,
      people: [...snap.people]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          x: p.x,
          y: p.y,
          pinned: p.pinned,
          tags: p.tags,
          properties: p.properties,
        })),
      connections: [...snap.connections]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((c) => ({
          id: c.id,
          sourcePersonId: c.sourcePersonId,
          targetPersonId: c.targetPersonId,
          typeId: c.typeId,
          direction: c.direction,
          description: c.description,
        })),
    });

    groundTruth.set(initial.revision, initial);

    const createdPeopleIds: string[] = [];
    const typeId = initial.connectionTypes[0]!.id;

    // Perform 104 mutations -> reaches revision 105 (crossing keyframes at rev 1, 50, 100)
    for (let i = 1; i <= 104; i++) {
      if (i <= 20) {
        const res = await app.graphService.createPerson(initial.id, {
          name: `Person ${i}`,
          description: `Bio ${i}`,
          tags: [`t${i % 3}`],
          properties: { role: `Role ${i}` },
          avatarUrl: null,
          x: i * 10,
          y: i * -5,
          pinned: false,
        });
        createdPeopleIds.push(res.person.id);
      } else if (i <= 35) {
        const src = createdPeopleIds[(i - 21) % createdPeopleIds.length]!;
        const tgt = createdPeopleIds[(i - 18) % createdPeopleIds.length]!;
        if (src !== tgt) {
          await app.graphService.createConnection(initial.id, {
            sourcePersonId: src,
            targetPersonId: tgt,
            typeId,
            description: `Edge ${i}`,
            properties: {},
          });
        } else {
          await app.graphService.updateGraph(initial.id, { description: `Rev ${i}` });
        }
      } else if (i === 52) {
        const removedId = createdPeopleIds.pop()!;
        await app.graphService.deletePerson(initial.id, removedId);
      } else if (i % 7 === 0) {
        const pid = createdPeopleIds[i % createdPeopleIds.length]!;
        await app.graphService.commitNodePositions(initial.id, [
          { id: pid, x: i * 3, y: i * 2, pinned: i % 14 === 0 },
        ]);
      } else {
        const pid = createdPeopleIds[i % createdPeopleIds.length]!;
        await app.graphService.updatePerson(initial.id, pid, {
          description: `Updated at step ${i}`,
          properties: { step: i },
        });
      }

      const rev = i + 1;
      if ([2, 25, 49, 50, 51, 53, 75, 99, 100, 101, 105].includes(rev)) {
        groundTruth.set(rev, await app.graphService.getGraphById(initial.id));
      }
    }

    for (const [rev, expected] of groundTruth.entries()) {
      const start = performance.now();
      const reconstructed = await app.historyService.reconstructRevision(initial.id, rev);
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(200);
      expect(reconstructed.revision).toBe(rev);
      expect(normalize(reconstructed)).toEqual(normalize(expected));
    }
  });

  it('supports named snapshots CRUD, diff endpoint, non-destructive restore (undoable), and branching', async () => {
    const graph = await app.graphService.createGraph({
      name: 'Org Chart',
      description: 'Initial',
      seedStarterData: false,
    });

    const p1 = (
      await app.graphService.createPerson(graph.id, {
        name: 'Alice',
        description: 'CEO',
        tags: [],
        properties: {},
        avatarUrl: null,
        x: 0,
        y: 0,
        pinned: false,
      })
    ).person;

    // Create named snapshot at rev 2
    const snapRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/snapshots`,
      payload: { label: 'Q1 Baseline', description: 'Approved baseline' },
    });
    expect(snapRes.statusCode).toBe(201);
    const snapshotSummary = snapRes.json() as GraphSnapshotSummary;
    expect(snapshotSummary.revision).toBe(2);
    expect(snapshotSummary.label).toBe('Q1 Baseline');

    // Rename snapshot
    const patchSnapRes = await app.fastify.inject({
      method: 'PATCH',
      url: `/api/graphs/${graph.id}/snapshots/${snapshotSummary.id}`,
      payload: { label: 'Q1 Org Chart Baseline' },
    });
    expect(patchSnapRes.statusCode).toBe(200);
    expect(patchSnapRes.json().label).toBe('Q1 Org Chart Baseline');

    // Make further changes: add Bob, modify Alice
    const p2 = (
      await app.graphService.createPerson(graph.id, {
        name: 'Bob',
        description: 'CTO',
        tags: [],
        properties: {},
        avatarUrl: null,
        x: 100,
        y: 100,
        pinned: false,
      })
    ).person;
    await app.graphService.updatePerson(graph.id, p1.id, { name: 'Alice Chen' });

    // Query history with snapshotsOnly=true
    const histSnapsRes = await app.fastify.inject({
      method: 'GET',
      url: `/api/graphs/${graph.id}/history?snapshotsOnly=true`,
    });
    expect(histSnapsRes.statusCode).toBe(200);
    const histSnaps = histSnapsRes.json() as GraphHistoryResponse;
    expect(histSnaps.events).toHaveLength(0);
    expect(histSnaps.snapshots).toHaveLength(1);

    // Query diff from rev 2 to rev 4
    const diffRes = await app.fastify.inject({
      method: 'GET',
      url: `/api/graphs/${graph.id}/diff?from=2&to=4`,
    });
    expect(diffRes.statusCode).toBe(200);
    const diff = diffRes.json() as GraphDiff;
    expect(diff.addedPeople.map((p) => p.id)).toEqual([p2.id]);
    expect(diff.modifiedPeople).toHaveLength(1);
    expect(diff.modifiedPeople[0]?.after.name).toBe('Alice Chen');

    // Branch rev 2 into a new graph
    const branchRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/branch`,
      payload: { revision: 2, name: 'Org Chart Q1 Fork' },
    });
    expect(branchRes.statusCode).toBe(201);
    const branched = branchRes.json() as GraphSnapshot;
    expect(branched.id).not.toBe(graph.id);
    expect(branched.people.map((p) => p.name)).toEqual(['Alice']);

    // Restore rev 2 -> appends new revision #5 (does not truncate history)
    const restoreRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/restore`,
      payload: { revision: 2 },
    });
    expect(restoreRes.statusCode).toBe(200);
    const restoreBody = restoreRes.json() as {
      snapshot: GraphSnapshot;
      event: { id: string; revision: number };
      restoredFromRevision: number;
    };
    expect(restoreBody.snapshot.revision).toBe(5);
    expect(restoreBody.snapshot.people.map((p) => p.name)).toEqual(['Alice']);

    // Undo the restore itself -> returns to rev 4's state (Alice Chen + Bob) as rev 6!
    await app.historyService.executeUndo(graph.id, restoreBody.event.id);
    const afterUndoRestore = await app.graphService.getGraphById(graph.id);
    expect(afterUndoRestore.revision).toBe(6);
    expect(afterUndoRestore.people.map((p) => p.name).sort()).toEqual(['Alice Chen', 'Bob']);

    // Delete named snapshot
    const delSnapRes = await app.fastify.inject({
      method: 'DELETE',
      url: `/api/graphs/${graph.id}/snapshots/${snapshotSummary.id}`,
    });
    expect(delSnapRes.statusCode).toBe(200);
  });

  it('supports collaborative per-user undo without clobbering teammates and handles conflicts cleanly', async () => {
    const graph = await app.graphService.createGraph({
      name: 'Collab Undo Graph',
      description: '',
      seedStarterData: false,
    });
    const person1 = (
      await app.graphService.createPerson(graph.id, {
        name: 'Person One',
        description: 'Original 1',
        tags: [],
        properties: {},
        avatarUrl: null,
        x: 0,
        y: 0,
        pinned: false,
      })
    ).person;
    const person2 = (
      await app.graphService.createPerson(graph.id, {
        name: 'Person Two',
        description: 'Original 2',
        tags: [],
        properties: {},
        avatarUrl: null,
        x: 100,
        y: 0,
        pinned: false,
      })
    ).person;

    const userA = await connectClient();
    const userB = await connectClient();
    await joinRoom(userA, graph.id, { clientId: 'user-a', name: 'User A', color: '#6366f1' });
    await joinRoom(userB, graph.id, { clientId: 'user-b', name: 'User B', color: '#10b981' });

    // User A edits Person 1
    const editA = await new Promise<SocketAck<{ id: string }>>((resolve) => {
      userA.emit(
        'person:update',
        { graphId: graph.id, personId: person1.id, patch: { description: 'Edited by A' } },
        resolve,
      );
    });
    expect(editA.ok).toBe(true);
    if (!editA.ok) return;

    // User B edits Person 2
    const editB = await new Promise<SocketAck<{ id: string }>>((resolve) => {
      userB.emit(
        'person:update',
        { graphId: graph.id, personId: person2.id, patch: { description: 'Edited by B' } },
        resolve,
      );
    });
    expect(editB.ok).toBe(true);

    // User A presses Undo -> Person 1 reverts while Person 2's edit by User B remains intact!
    const undoA = await new Promise<SocketAck<UndoRedoAckData>>((resolve) => {
      userA.emit('history:undo', { graphId: graph.id, eventId: editA.event!.id }, resolve);
    });
    expect(undoA.ok).toBe(true);

    const afterCollabUndo = await app.graphService.getGraphById(graph.id);
    expect(afterCollabUndo.people.find((p) => p.id === person1.id)?.description).toBe('Original 1');
    expect(afterCollabUndo.people.find((p) => p.id === person2.id)?.description).toBe('Edited by B');

    // Conflict scenario: User A edits Person 1, User B deletes Person 1, User A tries to Undo
    const editA2 = await new Promise<SocketAck<{ id: string }>>((resolve) => {
      userA.emit(
        'person:update',
        { graphId: graph.id, personId: person1.id, patch: { description: 'Before B deletes' } },
        resolve,
      );
    });
    expect(editA2.ok).toBe(true);
    if (!editA2.ok) return;

    const delB = await new Promise<SocketAck<{ personId: string; deletedConnectionIds: string[] }>>(
      (resolve) => {
        userB.emit('person:delete', { graphId: graph.id, personId: person1.id }, resolve);
      },
    );
    expect(delB.ok).toBe(true);

    const conflictUndo = await new Promise<SocketAck<UndoRedoAckData>>((resolve) => {
      userA.emit('history:undo', { graphId: graph.id, eventId: editA2.event!.id }, resolve);
    });
    expect(conflictUndo.ok).toBe(false);
    if (!conflictUndo.ok) {
      expect(conflictUndo.error.toLowerCase()).toContain('deleted');
    }
  });
});
