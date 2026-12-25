import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { ZodError } from 'zod';
import {
  type AuthUser,
  type ClientToServerEvents,
  type CollaboratorPresence,
  type GraphRole,
  type GraphSnapshot,
  type LinkAccess,
  type Notification,
  type ServerToClientEvents,
  type SocketAck,
  batchPositionsSchema,
  canEditGraph,
  createCommentSchema,
  createConnectionSchema,
  createConnectionTypeSchema,
  createPersonPropertyDefSchema,
  createPersonSchema,
  createThreadSchema,
  deleteConnectionTypeOptionsSchema,
  historyUndoRedoSchema,
  updateCommentSchema,
  updateConnectionSchema,
  updateConnectionTypeSchema,
  updateGraphSchema,
  updatePersonPropertyDefSchema,
  updatePersonSchema,
  updateThreadSchema,
} from '@connections/shared';
import type { GraphService } from '../services/graphService.js';
import type { HistoryService, UndoRedoBroadcast } from '../services/historyService.js';
import type { CommentService } from '../services/commentService.js';
import type { MutationActor } from '../services/eventRecorder.js';
import {
  type AuthService,
  SESSION_COOKIE_NAME,
  parseCookieHeader,
} from '../services/authService.js';
import type { PermissionService } from '../services/permissionService.js';
import { AppError } from '../services/errors.js';

interface SocketData {
  user: AuthUser | null;
  sessionId: string | null;
}

export type TypedSocketServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

type TypedServerSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

function roomName(graphId: string): string {
  return `graph:${graphId}`;
}

function userRoomName(userId: string): string {
  return `user:${userId}`;
}

function formatError(err: unknown): {
  ok: false;
  error: string;
  details?: Array<{ key?: string; message: string }>;
} {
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

  constructor(
    httpServer: HttpServer,
    private readonly graphService: GraphService,
    private readonly historyService: HistoryService,
    private readonly commentService: CommentService,
    private readonly authService: AuthService,
    private readonly permissionService: PermissionService,
    clientOrigin: string,
  ) {
    this.io = new SocketIOServer<
      ClientToServerEvents,
      ServerToClientEvents,
      Record<string, never>,
      SocketData
    >(httpServer, {
      cors: {
        origin: clientOrigin === '*' ? true : clientOrigin.split(',').map((s) => s.trim()),
        credentials: true,
      },
    });

    this.setupAuthMiddleware();
    this.setupHandlers();
  }

  private setupAuthMiddleware(): void {
    this.io.use(async (socket, next) => {
      try {
        const cookieHeader = socket.handshake.headers.cookie;
        const cookies = parseCookieHeader(cookieHeader);
        const token = cookies[SESSION_COOKIE_NAME];
        const session = await this.authService.getSessionUser(token);
        socket.data.user = session?.user ?? null;
        socket.data.sessionId = session?.sessionId ?? null;
        next();
      } catch {
        socket.data.user = null;
        socket.data.sessionId = null;
        next();
      }
    });
  }

  broadcastToGraph<E extends keyof ServerToClientEvents>(
    graphId: string,
    event: E,
    ...args: Parameters<ServerToClientEvents[E]>
  ): void {
    this.io.to(roomName(graphId)).emit(event, ...args);
  }

  emitNotification(notification: Notification): void {
    this.io.to(userRoomName(notification.userId)).emit('notification:new', { notification });
  }

  emitNotifications(notifications: Notification[]): void {
    for (const notification of notifications) {
      this.emitNotification(notification);
    }
  }

  emitDeletedThreads(graphId: string, threadIds: string[]): void {
    for (const threadId of threadIds) {
      this.io.to(roomName(graphId)).emit('thread:deleted', { graphId, threadId });
    }
  }

  async broadcastImportedSnapshot(graphId: string, snapshot: GraphSnapshot): Promise<void> {
    const sockets = await this.io.in(roomName(graphId)).fetchSockets();
    for (const s of sockets) {
      try {
        const { role } = await this.permissionService.resolveRole(graphId, s.data.user?.id ?? null);
        if (role) {
          s.emit('graph:imported', { snapshot: { ...snapshot, currentUserRole: role } });
        }
      } catch {
        // ignore disconnected socket
      }
    }
  }

  async broadcastRestoredSnapshot(
    graphId: string,
    snapshot: GraphSnapshot,
    restoredFromRevision: number,
    actorName: string,
  ): Promise<void> {
    const sockets = await this.io.in(roomName(graphId)).fetchSockets();
    for (const s of sockets) {
      try {
        const { role } = await this.permissionService.resolveRole(graphId, s.data.user?.id ?? null);
        if (role) {
          s.emit('graph:restored', {
            snapshot: { ...snapshot, currentUserRole: role },
            restoredFromRevision,
            actorName,
          });
        }
      } catch {
        // ignore disconnected socket
      }
    }
  }

  private async emitUndoRedoBroadcasts(
    graphId: string,
    broadcasts: UndoRedoBroadcast[],
  ): Promise<void> {
    for (const b of broadcasts) {
      if (b.event === 'graph:restored') {
        await this.broadcastRestoredSnapshot(
          graphId,
          b.payload.snapshot,
          b.payload.restoredFromRevision,
          b.payload.actorName,
        );
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.io.to(roomName(graphId)).emit(b.event, b.payload as any);
      }
    }
  }

  private getSocketActor(socket: TypedServerSocket, graphId: string): MutationActor {
    const presence = this.roomPresence.get(graphId)?.get(socket.id);
    const user = socket.data.user;
    return {
      userId: user?.id ?? null,
      name: user?.displayName ?? presence?.name ?? 'Guest',
      color: user?.color ?? presence?.color ?? '#6366f1',
      clientId: presence?.clientId ?? socket.id,
    };
  }

  async notifyUserAccessChanged(graphId: string, targetUserId: string): Promise<void> {
    const sockets = await this.io.in(roomName(graphId)).fetchSockets();
    const presenceMap = this.roomPresence.get(graphId);
    let rosterChanged = false;

    for (const s of sockets) {
      if (s.data.user?.id !== targetUserId) continue;

      const { role, graph } = await this.permissionService.resolveRole(graphId, targetUserId);
      s.emit('access:role_changed', {
        graphId,
        role,
        linkAccess: graph.linkAccess,
        reason: role
          ? `Your access level changed to ${role}`
          : 'Your access to this graph was revoked',
      });

      if (!role) {
        s.leave(roomName(graphId));
        this.socketRooms.get(s.id)?.delete(graphId);
        if (presenceMap?.delete(s.id)) {
          rosterChanged = true;
        }
      } else if (presenceMap) {
        const entry = presenceMap.get(s.id);
        if (entry) {
          entry.role = role;
          rosterChanged = true;
        }
      }
    }

    if (rosterChanged && presenceMap) {
      if (presenceMap.size === 0) {
        this.roomPresence.delete(graphId);
      } else {
        this.io.to(roomName(graphId)).emit('presence:roster', { roster: this.getRoster(graphId) });
      }
    }
  }

  async notifyGraphAccessChanged(graphId: string, linkAccess: LinkAccess): Promise<void> {
    const sockets = await this.io.in(roomName(graphId)).fetchSockets();
    const presenceMap = this.roomPresence.get(graphId);
    let rosterChanged = false;

    for (const s of sockets) {
      const userId = s.data.user?.id ?? null;
      const { role } = await this.permissionService.resolveRole(graphId, userId);

      if (!role) {
        s.emit('access:role_changed', {
          graphId,
          role: null,
          linkAccess,
          reason: 'This graph is now private',
        });
        s.leave(roomName(graphId));
        this.socketRooms.get(s.id)?.delete(graphId);
        if (presenceMap?.delete(s.id)) {
          rosterChanged = true;
        }
      } else {
        s.emit('access:link_updated', { graphId, linkAccess });
        const entry = presenceMap?.get(s.id);
        if (entry && entry.role !== role) {
          entry.role = role;
          rosterChanged = true;
          s.emit('access:role_changed', {
            graphId,
            role,
            linkAccess,
            reason: `Your access level changed to ${role}`,
          });
        }
      }
    }

    if (rosterChanged && presenceMap) {
      if (presenceMap.size === 0) {
        this.roomPresence.delete(graphId);
      } else {
        this.io.to(roomName(graphId)).emit('presence:roster', { roster: this.getRoster(graphId) });
      }
    }
  }

  async evictGraphRoom(graphId: string, reason: string): Promise<void> {
    const sockets = await this.io.in(roomName(graphId)).fetchSockets();
    for (const s of sockets) {
      s.emit('access:role_changed', { graphId, role: null, reason });
      s.leave(roomName(graphId));
      this.socketRooms.get(s.id)?.delete(graphId);
    }
    this.roomPresence.delete(graphId);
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

  private async requireEditor(socket: TypedServerSocket, graphId: string): Promise<void> {
    await this.permissionService.requireRole(graphId, socket.data.user?.id ?? null, 'editor');
  }

  private async requireCommenter(
    socket: TypedServerSocket,
    graphId: string,
  ): Promise<{ role: GraphRole }> {
    const { role } = await this.permissionService.requireRole(
      graphId,
      socket.data.user?.id ?? null,
      'commenter',
    );
    return { role };
  }

  private setupHandlers(): void {
    this.io.on('connection', (socket) => {
      this.socketRooms.set(socket.id, new Set());
      if (socket.data.user) {
        void socket.join(userRoomName(socket.data.user.id));
      }

      socket.on('room:join', async ({ graphId, collaborator }, ack) => {
        try {
          const authUser = socket.data.user;
          const { role } = await this.permissionService.resolveRole(graphId, authUser?.id ?? null);
          if (!role) {
            ack({
              ok: false,
              error: authUser
                ? 'You do not have permission to access this graph'
                : 'Sign in required to access this private graph',
              code: authUser ? 'FORBIDDEN' : 'UNAUTHORIZED',
            });
            return;
          }

          const snapshot = await this.graphService.getGraphById(graphId, role);
          await socket.join(roomName(graphId));
          this.socketRooms.get(socket.id)?.add(graphId);

          let map = this.roomPresence.get(graphId);
          if (!map) {
            map = new Map();
            this.roomPresence.set(graphId, map);
          }

          // Tie verified identity to authenticated users so presence cannot be spoofed
          const presence: CollaboratorPresence = {
            socketId: socket.id,
            clientId: collaborator.clientId,
            userId: authUser?.id ?? null,
            avatarUrl: authUser?.avatarUrl ?? null,
            role,
            name: authUser
              ? authUser.displayName
              : collaborator.name.trim().slice(0, 40) || 'Guest',
            color: authUser ? authUser.color : collaborator.color || '#6366f1',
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
          if (err instanceof AppError && err.statusCode === 404) {
            ack({ ok: false, error: err.message, code: 'NOT_FOUND' });
          } else {
            ack({
              ok: false,
              error: err instanceof Error ? err.message : 'Failed to join graph room',
            });
          }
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
          await this.requireEditor(socket, graphId);
          const validated = updateGraphSchema.parse(patch);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.updateGraph(graphId, validated, actor);
          this.io.to(roomName(graphId)).emit('graph:updated', {
            revision: result.revision,
            name: result.name,
            description: result.description,
            updatedAt: result.updatedAt,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: { name: result.name, description: result.description, updatedAt: result.updatedAt },
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person:create', async ({ graphId, data }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = createPersonSchema.parse(data);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.createPerson(graphId, validated, actor);
          this.io.to(roomName(graphId)).emit('person:created', {
            revision: result.revision,
            person: result.person,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({ ok: true, revision: result.revision, data: result.person, event: result.event });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person:update', async ({ graphId, personId, patch }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = updatePersonSchema.parse(patch);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.updatePerson(graphId, personId, validated, actor);
          this.io.to(roomName(graphId)).emit('person:updated', {
            revision: result.revision,
            person: result.person,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({ ok: true, revision: result.revision, data: result.person, event: result.event });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person:delete', async ({ graphId, personId }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.deletePerson(graphId, personId, actor);
          this.io.to(roomName(graphId)).emit('person:deleted', {
            revision: result.revision,
            personId: result.personId,
            deletedConnectionIds: result.deletedConnectionIds,
          });
          this.emitDeletedThreads(graphId, result.deletedThreadIds);
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: { personId: result.personId, deletedConnectionIds: result.deletedConnectionIds },
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('nodes:commit_positions', async ({ graphId, positions }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = batchPositionsSchema.parse({ positions });
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.commitNodePositions(
            graphId,
            validated.positions,
            actor,
          );
          this.io.to(roomName(graphId)).emit('nodes:positions_committed', {
            revision: result.revision,
            positions: result.positions,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: { positions: result.positions },
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection:create', async ({ graphId, data }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = createConnectionSchema.parse(data);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.createConnection(graphId, validated, actor);
          this.io.to(roomName(graphId)).emit('connection:created', {
            revision: result.revision,
            connection: result.connection,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({ ok: true, revision: result.revision, data: result.connection, event: result.event });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection:update', async ({ graphId, connectionId, patch }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = updateConnectionSchema.parse(patch);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.updateConnection(
            graphId,
            connectionId,
            validated,
            actor,
          );
          this.io.to(roomName(graphId)).emit('connection:updated', {
            revision: result.revision,
            connection: result.connection,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({ ok: true, revision: result.revision, data: result.connection, event: result.event });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection:delete', async ({ graphId, connectionId }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.deleteConnection(graphId, connectionId, actor);
          this.io.to(roomName(graphId)).emit('connection:deleted', {
            revision: result.revision,
            connectionId: result.connectionId,
          });
          this.emitDeletedThreads(graphId, result.deletedThreadIds);
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: { connectionId: result.connectionId },
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection_type:create', async ({ graphId, data }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = createConnectionTypeSchema.parse(data);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.createConnectionType(graphId, validated, actor);
          this.io.to(roomName(graphId)).emit('connection_type:created', {
            revision: result.revision,
            connectionType: result.connectionType,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: result.connectionType,
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection_type:update', async ({ graphId, typeId, patch }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = updateConnectionTypeSchema.parse(patch);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.updateConnectionType(
            graphId,
            typeId,
            validated,
            actor,
          );
          this.io.to(roomName(graphId)).emit('connection_type:updated', {
            revision: result.revision,
            connectionType: result.connectionType,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: result.connectionType,
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('connection_type:delete', async ({ graphId, typeId, options }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = deleteConnectionTypeOptionsSchema.parse(options ?? {});
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.deleteConnectionType(
            graphId,
            typeId,
            validated,
            actor,
          );
          this.io.to(roomName(graphId)).emit('connection_type:deleted', {
            revision: result.revision,
            typeId: result.typeId,
            reassignedToTypeId: result.reassignedToTypeId,
            deletedConnectionIds: result.deletedConnectionIds,
          });
          this.emitDeletedThreads(graphId, result.deletedThreadIds);
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: {
              typeId: result.typeId,
              reassignedToTypeId: result.reassignedToTypeId,
              deletedConnectionIds: result.deletedConnectionIds,
            },
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person_property_def:create', async ({ graphId, data }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = createPersonPropertyDefSchema.parse(data);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.createPersonPropertyDef(graphId, validated, actor);
          this.io.to(roomName(graphId)).emit('person_property_def:created', {
            revision: result.revision,
            def: result.def,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({ ok: true, revision: result.revision, data: result.def, event: result.event });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person_property_def:update', async ({ graphId, defId, patch }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const validated = updatePersonPropertyDefSchema.parse(patch);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.updatePersonPropertyDef(
            graphId,
            defId,
            validated,
            actor,
          );
          this.io.to(roomName(graphId)).emit('person_property_def:updated', {
            revision: result.revision,
            def: result.def,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({ ok: true, revision: result.revision, data: result.def, event: result.event });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('person_property_def:delete', async ({ graphId, defId }, ack) => {
        try {
          await this.requireEditor(socket, graphId);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.graphService.deletePersonPropertyDef(graphId, defId, actor);
          this.io.to(roomName(graphId)).emit('person_property_def:deleted', {
            revision: result.revision,
            defId: result.defId,
          });
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: { defId: result.defId },
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      // ==================== Collaborative Undo / Redo ====================

      socket.on('history:undo', async (payload, ack) => {
        try {
          const { graphId, eventId } = historyUndoRedoSchema.parse(payload);
          await this.requireEditor(socket, graphId);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.historyService.executeUndo(graphId, eventId, actor);
          await this.emitUndoRedoBroadcasts(graphId, result.broadcasts);
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: {
              targetEventId: eventId,
              newEventId: result.event.id,
              summary: result.event.summary,
              warning: result.warning,
            },
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('history:redo', async (payload, ack) => {
        try {
          const { graphId, eventId } = historyUndoRedoSchema.parse(payload);
          await this.requireEditor(socket, graphId);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.historyService.executeRedo(graphId, eventId, actor);
          await this.emitUndoRedoBroadcasts(graphId, result.broadcasts);
          this.io.to(roomName(graphId)).emit('history:event_recorded', { event: result.event });
          ack({
            ok: true,
            revision: result.revision,
            data: {
              targetEventId: eventId,
              newEventId: result.event.id,
              summary: result.event.summary,
              warning: result.warning,
            },
            event: result.event,
          });
        } catch (err) {
          ack(formatError(err));
        }
      });

      // ==================== Comments & Threads ====================

      socket.on('thread:create', async ({ graphId, data }, ack) => {
        try {
          await this.requireCommenter(socket, graphId);
          const validated = createThreadSchema.parse(data);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.commentService.createThread(graphId, validated, actor);
          this.io.to(roomName(graphId)).emit('thread:created', {
            graphId,
            thread: result.thread,
          });
          this.emitNotifications(result.notifications);
          ack({ ok: true, data: result.thread });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('thread:update', async ({ graphId, threadId, patch }, ack) => {
        try {
          await this.requireCommenter(socket, graphId);
          const validated = updateThreadSchema.parse(patch);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.commentService.updateThread(
            graphId,
            threadId,
            validated,
            actor,
          );
          this.io.to(roomName(graphId)).emit('thread:updated', {
            graphId,
            thread: result.thread,
          });
          ack({ ok: true, data: result.thread });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('thread:delete', async ({ graphId, threadId }, ack) => {
        try {
          const { role } = await this.requireCommenter(socket, graphId);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.commentService.deleteThread(graphId, threadId, actor, role);
          this.io.to(roomName(graphId)).emit('thread:deleted', {
            graphId,
            threadId: result.threadId,
          });
          ack({ ok: true, data: result });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('comment:create', async ({ graphId, threadId, data }, ack) => {
        try {
          await this.requireCommenter(socket, graphId);
          const validated = createCommentSchema.parse(data);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.commentService.addComment(graphId, threadId, validated, actor);
          this.io.to(roomName(graphId)).emit('comment:created', {
            graphId,
            threadId,
            comment: result.comment,
          });
          this.emitNotifications(result.notifications);
          ack({ ok: true, data: result.comment });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('comment:update', async ({ graphId, commentId, patch }, ack) => {
        try {
          const { role } = await this.requireCommenter(socket, graphId);
          const validated = updateCommentSchema.parse(patch);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.commentService.updateComment(
            graphId,
            commentId,
            validated,
            actor,
            role,
          );
          this.io.to(roomName(graphId)).emit('comment:updated', {
            graphId,
            threadId: result.comment.threadId,
            comment: result.comment,
          });
          this.emitNotifications(result.notifications);
          ack({ ok: true, data: result.comment });
        } catch (err) {
          ack(formatError(err));
        }
      });

      socket.on('comment:delete', async ({ graphId, commentId }, ack) => {
        try {
          const { role } = await this.requireCommenter(socket, graphId);
          const actor = this.getSocketActor(socket, graphId);
          const result = await this.commentService.deleteComment(graphId, commentId, actor, role);
          this.io.to(roomName(graphId)).emit('comment:deleted', {
            graphId,
            threadId: result.threadId,
            commentId: result.commentId,
            threadDeleted: result.threadDeleted,
          });
          if (result.threadDeleted) {
            this.io.to(roomName(graphId)).emit('thread:deleted', {
              graphId,
              threadId: result.threadId,
            });
          }
          ack({ ok: true, data: result });
        } catch (err) {
          ack(formatError(err));
        }
      });

      // ==================== Ephemeral Presence ====================

      socket.on('presence:cursor', ({ graphId, cursor }) => {
        const entry = this.roomPresence.get(graphId)?.get(socket.id);
        if (!entry) return;
        entry.cursor = cursor;
        socket.to(roomName(graphId)).emit('presence:cursor', {
          socketId: socket.id,
          cursor,
        });
      });

      socket.on('presence:selection', ({ graphId, selectedPersonIds, selectedConnectionIds, draggingPersonId }) => {
        const entry = this.roomPresence.get(graphId)?.get(socket.id);
        if (!entry) return;
        entry.selectedPersonIds = selectedPersonIds;
        entry.selectedConnectionIds = selectedConnectionIds;
        entry.draggingPersonId = canEditGraph(entry.role) ? draggingPersonId : null;
        socket.to(roomName(graphId)).emit('presence:selection', {
          socketId: socket.id,
          selectedPersonIds,
          selectedConnectionIds,
          draggingPersonId: entry.draggingPersonId,
        });
      });

      socket.on('presence:nodes_moving', ({ graphId, positions }) => {
        const entry = this.roomPresence.get(graphId)?.get(socket.id);
        if (!entry || !canEditGraph(entry.role)) return;
        socket.to(roomName(graphId)).emit('presence:nodes_moving', {
          socketId: socket.id,
          positions,
        });
      });

      socket.on('presence:update_identity', ({ graphId, collaborator }) => {
        const map = this.roomPresence.get(graphId);
        const entry = map?.get(socket.id);
        if (entry && map) {
          // Authenticated users update presence via their verified account profile, not spoofed payloads
          if (socket.data.user) return;
          entry.name = collaborator.name.trim().slice(0, 40) || 'Guest';
          entry.color = collaborator.color || entry.color;
          this.io.to(roomName(graphId)).emit('presence:roster', { roster: this.getRoster(graphId) });
        }
      });
    });
  }
}

export type { SocketAck };
