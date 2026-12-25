import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { io as createClient, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '@connections/shared';
import { createApp, type AppInstance } from './app.js';

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

describe('Connections Server REST & Real-Time Collaboration', () => {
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

  it('supports creating multiple graphs, custom connection types, dynamic properties, and uni/bi-directional connections', async () => {
    const createRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/graphs',
      payload: { name: 'Engineering Team', seedStarterData: false },
    });
    expect(createRes.statusCode).toBe(201);
    const graph = createRes.json();
    expect(graph.slug).toBe('engineering-team');
    expect(graph.connectionTypes.length).toBeGreaterThanOrEqual(4);

    // Create custom connection type with required property
    const typeRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/connection-types`,
      payload: {
        name: 'Reports To',
        description: 'Direct reporting line',
        color: '#ef4444',
        lineStyle: 'dashed',
        defaultDirection: 'unidirectional',
        propertySchema: [
          {
            id: 'prop-1',
            key: 'department',
            label: 'Department',
            fieldType: 'select',
            options: ['Platform', 'Product', 'Design'],
            required: true,
            sortOrder: 0,
          },
          {
            id: 'prop-2',
            key: 'sinceYear',
            label: 'Since Year',
            fieldType: 'number',
            required: false,
            defaultValue: 2025,
            sortOrder: 1,
          },
        ],
      },
    });
    expect(typeRes.statusCode).toBe(201);
    const { connectionType } = typeRes.json();

    // Add two people
    const p1Res = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/people`,
      payload: { name: 'Alice', description: 'Engineer', properties: { role: 'SWE' } },
    });
    const p2Res = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/people`,
      payload: { name: 'Bob', description: 'EM' },
    });
    const alice = p1Res.json().person;
    const bob = p2Res.json().person;

    // Creating a connection without required "department" should fail with 400
    const badConnRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/connections`,
      payload: {
        sourcePersonId: alice.id,
        targetPersonId: bob.id,
        typeId: connectionType.id,
        description: 'Direct manager',
        properties: {},
      },
    });
    expect(badConnRes.statusCode).toBe(400);

    // Creating with valid dynamic property succeeds, inherits defaultDirection & defaultValue
    const goodConnRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/connections`,
      payload: {
        sourcePersonId: alice.id,
        targetPersonId: bob.id,
        typeId: connectionType.id,
        description: 'Direct reporting relationship',
        properties: { department: 'Platform' },
      },
    });
    expect(goodConnRes.statusCode).toBe(201);
    const { connection } = goodConnRes.json();
    expect(connection.direction).toBe('unidirectional');
    expect(connection.description).toBe('Direct reporting relationship');
    expect(connection.properties).toEqual({ department: 'Platform', sinceYear: 2025 });

    // Deleting a type in use without reassign/deleteConnections returns 409
    const blockedDelete = await app.fastify.inject({
      method: 'DELETE',
      url: `/api/graphs/${graph.id}/connection-types/${connectionType.id}`,
      payload: {},
    });
    expect(blockedDelete.statusCode).toBe(409);

    // Reassigning connections to Friend type succeeds
    const friendType = graph.connectionTypes.find((t: { name: string }) => t.name === 'Friend');
    const reassignDelete = await app.fastify.inject({
      method: 'DELETE',
      url: `/api/graphs/${graph.id}/connection-types/${connectionType.id}`,
      payload: { reassignToTypeId: friendType.id },
    });
    expect(reassignDelete.statusCode).toBe(200);
    expect(reassignDelete.json().reassignedToTypeId).toBe(friendType.id);
  });

  it('broadcasts mutations and live drag/physics updates immediately between collaborators', async () => {
    const graph = await app.graphService.createGraph({
      name: 'Live Collab Graph',
      description: '',
      seedStarterData: false,
    });

    const clientA = await connectClient();
    const clientB = await connectClient();

    const joinA = await new Promise<{ ok: boolean }>((resolve) =>
      clientA.emit(
        'room:join',
        { graphId: graph.id, collaborator: { clientId: 'a', name: 'Alice', color: '#6366f1' } },
        resolve,
      ),
    );
    const joinB = await new Promise<{ ok: boolean; roster?: unknown[] }>((resolve) =>
      clientB.emit(
        'room:join',
        { graphId: graph.id, collaborator: { clientId: 'b', name: 'Bob', color: '#10b981' } },
        resolve,
      ),
    );
    expect(joinA.ok).toBe(true);
    expect(joinB.ok).toBe(true);
    expect(joinB.roster).toHaveLength(2);

    // Client A creates a person -> Client B receives person:created immediately
    const personReceivedByB = new Promise<{ person: { id: string; name: string } }>((resolve) => {
      clientB.once('person:created', resolve);
    });

    const createAck = await new Promise<{ ok: boolean; data?: { id: string } }>((resolve) => {
      clientA.emit(
        'person:create',
        { graphId: graph.id, data: { name: 'Charlie', description: 'Guest', tags: [], properties: {}, pinned: false, avatarUrl: null } },
        resolve,
      );
    });
    expect(createAck.ok).toBe(true);

    const broadcasted = await personReceivedByB;
    expect(broadcasted.person.name).toBe('Charlie');

    // Client A streams ephemeral physics/drag movement -> Client B receives presence:nodes_moving
    const movingReceivedByB = new Promise<{ positions: Array<{ id: string; x: number; y: number }> }>(
      (resolve) => {
        clientB.once('presence:nodes_moving', resolve);
      },
    );
    clientA.emit('presence:nodes_moving', {
      graphId: graph.id,
      positions: [{ id: broadcasted.person.id, x: 123.5, y: -45.25 }],
    });
    const movingPayload = await movingReceivedByB;
    expect(movingPayload.positions[0]).toEqual({
      id: broadcasted.person.id,
      x: 123.5,
      y: -45.25,
    });
  });
});
