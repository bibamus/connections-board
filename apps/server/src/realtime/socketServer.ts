import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { ZodError } from 'zod';
import {
  type ClientToServerEvents,
  type CollaboratorPresence,
  type ServerToClientEvents,
  type SocketAck,
  batchPositionsSchema,
  createConnectionSchema,
  createConnectionTypeSchema,
  createPersonPropertyDefSchema,
  createPersonSchema,
  deleteConnectionTypeOptionsSchema,
  updateConnectionSchema,
  updateConnectionTypeSchema,
  updateGraphSchema,
  updatePersonPropertyDefSchema,
  updatePersonSchema,
} from '@connections/shared';
import type { GraphService } from '../services/graphService.js';
import { AppError } from '../services/errors.js';

export type TypedSocketServer = SocketIOServer<ClientToServerEvents, ServerToClientEvents>;

function roomName(graphId: string): string {
  return `graph:${graphId}`;
}

function formatError(err: unknown): { ok: false; error: string; details?: Array<{ key?: string; message: string }> } {
  if (err instanceof AppError) {
    return { ok: false, error: err.message, details: err.details };
  }
  if (err instanceof ZodError) {
    return {
      ok: false,
      error: err.errors[0]?.message ?? 'Validation failed',
      details: err.errors.map((e) => ({ key: e.path.join('.'), message: e.message })),
    };
  }
  const msg = err instanceof Error ? err.message : 'Unexpected server error';
  return { ok: false, error: msg };
}

export class RealtimeGateway {
  public readonly io: TypedSocketServer;
  private readonly roomPresence = new Map<string, Map<string, CollaboratorPresence>>();
  private readonly socketRooms = new Map<string, Set<string>>();

  constructor(httpServer: HttpServer, private readonly graphService: GraphService, clientOrigin: string) {
    this.io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
      cors: {
        origin: clientOrigin === '*' ? true : clientOrigin.split(',').map((s) => s.trim()),
        credentials: true,
      },
    });

    this.setupHandlers();
  }

  broadcastToGraph<E extends keyof ServerToClientEvents>(
    graphId: string,
    event: E,
    ...args: Parameters<ServerToClientEvents[E]>
  ): void {
    this.io.to(roomName(graphId)).emit(event, ...args);
  }

  private getRoster(graphId: string): CollaboratorPresence[] {
    const map = this.roomPresence.get(graphId);
    return map ? Array.from(map.values()) : [];
  }

  private leaveGraphRoom(socketId: string, graphId: string): void {
    const map = this.roomPresence.get(graphId);
    if (map && map.delete(socketId)) {
      if (map.size === 0) {
        this.roomPresence.delete(graphId);
      } else {
        this.io.to(roomName(graphId)).emit('presence:roster', { roster: Array.from(map.values()) });
      }
    }
    this.socketRooms.get(socketId)?.delete(graphId);
  }

  private setupHandlers(): void {
    this.io.on('connection', (socket) => {
      this.socketRooms.set(socket.id, new Set());

      socket.on('room:join', async ({ graphId, collaborator }, ack) => {
        try {
          const snapshot = await this.graphService.getGraphById(graphId);
          await socket.join(roomName(graphId));
          this.socketRooms.get(socket.id)?.add(graphId);

          let map = this.roomPresence.get(graphId);
          if (!map) {
            map = new Map();
            this.roomPresence.set(graphId, map);
          }

          const presence: CollaboratorPresence = {
            socketId: socket.id,
            clientId: collaborator.clientId,
            name: collaborator.name.trim().slice(0, 40) || 'Guest',
            color: collaborator.color || '#6366f1',
            cursor: null,
            selectedPersonIds: [],
            selectedConnectionIds: [],
            draggingPersonId: null,
          };
          map.set(socket.id, presence);

          const roster = Array.from(map.values());
          socket.to(roomName(graphId)).emit('presence:roster', { roster });

          ack({ ok: true, snapshot, roster });
        } catch (err) {
          ack({ ok: false, error: err instanceof Error ? err.message : 'Failed to join graph room' });
        }
      });

      socket.on('room:leave', ({ graphId }) => {
        void socket.leave(roomName(graphId));
        this.leaveGraphRoom(socket.id, graphId);
      });

      socket.on('disconnect', () => {
        const joined = this.socketRooms.get(socket.id);
        if (joined) {
          for (const graphId of joined) {
            this.leaveGraphRoom(socket.id, graphId);
          }
          this.socketRooms.delete(socket.id);
        }
      });

      // ==================== Persisted Graph Mutations ====================

      socket.on('graph:update', async ({ graphId, patch }, ack) => {
        try {
          const validated = updateGraphSchema.parse(patch);
          const result = await this.graphService.updateGraph(graphId, validated);
          this.io.to(roomName(graphId)).emit('graph:updated', result);
          ack({
            ok: true,
            revision: result.revision,
            data: { name: result.name, description: result.description, updatedAt: result.updatedAt },
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person:create', async ({ graphId, data }, ack) => {
        try {
          const validated = createPersonSchema.parse(data);
          const result = await this.graphService.createPerson(graphId, validated);
          this.io.to(roomName(graphId)).emit('person:created', result);
          ack({ ok: true, revision: result.revision, data: result.person });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person:update', async ({ graphId, personId, patch }, ack) => {
        try {
          const validated = updatePersonSchema.parse(patch);
          const result = await this.graphService.updatePerson(graphId, personId, validated);
          this.io.to(roomName(graphId)).emit('person:updated', result);
          ack({ ok: true, revision: result.revision, data: result.person });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person:delete', async ({ graphId, personId }, ack) => {
        try {
          const result = await this.graphService.deletePerson(graphId, personId);
          this.io.to(roomName(graphId)).emit('person:deleted', result);
          ack({
            ok: true,
            revision: result.revision,
            data: { personId: result.personId, deletedConnectionIds: result.deletedConnectionIds },
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('nodes:commit_positions', async ({ graphId, positions }, ack) => {
        try {
          const validated = batchPositionsSchema.parse({ positions });
          const result = await this.graphService.commitNodePositions(graphId, validated.positions);
          this.io.to(roomName(graphId)).emit('nodes:positions_committed', result);
          ack({ ok: true, revision: result.revision, data: { positions: result.positions } });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection:create', async ({ graphId, data }, ack) => {
        try {
          const validated = createConnectionSchema.parse(data);
          const result = await this.graphService.createConnection(graphId, validated);
          this.io.to(roomName(graphId)).emit('connection:created', result);
          ack({ ok: true, revision: result.revision, data: result.connection });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection:update', async ({ graphId, connectionId, patch }, ack) => {
        try {
          const validated = updateConnectionSchema.parse(patch);
          const result = await this.graphService.updateConnection(graphId, connectionId, validated);
          this.io.to(roomName(graphId)).emit('connection:updated', result);
          ack({ ok: true, revision: result.revision, data: result.connection });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection:delete', async ({ graphId, connectionId }, ack) => {
        try {
          const result = await this.graphService.deleteConnection(graphId, connectionId);
          this.io.to(roomName(graphId)).emit('connection:deleted', result);
          ack({ ok: true, revision: result.revision, data: { connectionId: result.connectionId } });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection_type:create', async ({ graphId, data }, ack) => {
        try {
          const validated = createConnectionTypeSchema.parse(data);
          const result = await this.graphService.createConnectionType(graphId, validated);
          this.io.to(roomName(graphId)).emit('connection_type:created', result);
          ack({ ok: true, revision: result.revision, data: result.connectionType });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection_type:update', async ({ graphId, typeId, patch }, ack) => {
        try {
          const validated = updateConnectionTypeSchema.parse(patch);
          const result = await this.graphService.updateConnectionType(graphId, typeId, validated);
          this.io.to(roomName(graphId)).emit('connection_type:updated', result);
          ack({ ok: true, revision: result.revision, data: result.connectionType });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection_type:delete', async ({ graphId, typeId, options }, ack) => {
        try {
          const validated = deleteConnectionTypeOptionsSchema.parse(options ?? {});
          const result = await this.graphService.deleteConnectionType(graphId, typeId, validated);
          this.io.to(roomName(graphId)).emit('connection_type:deleted', result);
          ack({
            ok: true,
            revision: result.revision,
            data: {
              typeId: result.typeId,
              reassignedToTypeId: result.reassignedToTypeId,
              deletedConnectionIds: result.deletedConnectionIds,
            },
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person_property_def:create', async ({ graphId, data }, ack) => {
        try {
          const validated = createPersonPropertyDefSchema.parse(data);
          const result = await this.graphService.createPersonPropertyDef(graphId, validated);
          this.io.to(roomName(graphId)).emit('person_property_def:created', result);
          ack({ ok: true, revision: result.revision, data: result.def });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person_property_def:update', async ({ graphId, defId, patch }, ack) => {
        try {
          const validated = updatePersonPropertyDefSchema.parse(patch);
          const result = await this.graphService.updatePersonPropertyDef(graphId, defId, validated);
          this.io.to(roomName(graphId)).emit('person_property_def:updated', result);
          ack({ ok: true, revision: result.revision, data: result.def });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person_property_def:delete', async ({ graphId, defId }, ack) => {
        try {
          const result = await this.graphService.deletePersonPropertyDef(graphId, defId);
          this.io.to(roomName(graphId)).emit('person_property_def:deleted', result);
          ack({ ok: true, revision: result.revision, data: { defId: result.defId } });
        } catch (err) {
          ack(formatError(err));
        }
      });

      // ==================== Ephemeral Presence ====================

      socket.on('presence:cursor', ({ graphId, cursor }) => {
        const entry = this.roomPresence.get(graphId)?.get(socket.id);
        if (entry) {
          entry.cursor = cursor;
        }
        socket.to(roomName(graphId)).emit('presence:cursor', {
          socketId: socket.id,
          cursor,
        });
      });

      socket.on('presence:selection', ({ graphId, selectedPersonIds, selectedConnectionIds, draggingPersonId }) => {
        const entry = this.roomPresence.get(graphId)?.get(socket.id);
        if (entry) {
          entry.selectedPersonIds = selectedPersonIds;
          entry.selectedConnectionIds = selectedConnectionIds;
          entry.draggingPersonId = draggingPersonId;
        }
        socket.to(roomName(graphId)).emit('presence:selection', {
          socketId: socket.id,
          selectedPersonIds,
          selectedConnectionIds,
          draggingPersonId,
        });
      });

      socket.on('presence:nodes_moving', ({ graphId, positions }) => {
        socket.to(roomName(graphId)).emit('presence:nodes_moving', {
          socketId: socket.id,
          positions,
        });
      });

      socket.on('presence:update_identity', ({ graphId, collaborator }) => {
        const map = this.roomPresence.get(graphId);
        const entry = map?.get(socket.id);
        if (entry && map) {
          entry.name = collaborator.name.trim().slice(0, 40) || 'Guest';
          entry.color = collaborator.color || entry.color;
          this.io.to(roomName(graphId)).emit('presence:roster', { roster: this.getRoster(graphId) });
        }
      });
    });
  }
}

export type { SocketAck };
