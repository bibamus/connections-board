import { io, type Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  CollaboratorIdentity,
  Comment,
  CommentThread,
  Connection,
  ConnectionType,
  CreateCommentInput,
  CreateConnectionInput,
  CreateConnectionTypeInput,
  CreatePersonInput,
  CreatePersonPropertyDefInput,
  CreateThreadInput,
  DeleteConnectionTypeOptions,
  NodePositionUpdate,
  Person,
  PersonPropertyDef,
  ServerToClientEvents,
  SimpleSocketAck,
  SocketAck,
  UndoRedoAckData,
  UpdateCommentInput,
  UpdateConnectionInput,
  UpdateConnectionTypeInput,
  UpdateGraphInput,
  UpdatePersonInput,
  UpdatePersonPropertyDefInput,
  UpdateThreadInput,
} from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { useHistoryStore } from '../store/historyStore.js';
import { useCommentsStore } from '../store/commentsStore.js';

type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

class RealtimeClient {
  private socket: TypedClientSocket | null = null;
  private activeGraphId: string | null = null;
  private lastCursorEmit = 0;
  private lastMovingEmit = 0;

  private ensureSocket(): TypedClientSocket {
    if (this.socket) return this.socket;

    const socket: TypedClientSocket = io(window.location.origin, {
      transports: ['websocket', 'polling'],
      withCredentials: true,
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 4000,
    });

    socket.on('connect', () => {
      const store = useGraphStore.getState();
      store.setMySocketId(socket.id ?? null);
      store.setConnectionStatus('connected');

      if (this.activeGraphId) {
        this.emitRoomJoin(this.activeGraphId);
      }
    });

    socket.on('disconnect', () => {
      const store = useGraphStore.getState();
      store.setConnectionStatus('disconnected');
    });

    socket.io.on('reconnect_attempt', () => {
      useGraphStore.getState().setConnectionStatus('reconnecting');
    });

    // Persisted Graph Events
    socket.on('graph:updated', (payload) => {
      useGraphStore.getState().applyGraphUpdated(payload);
    });
    socket.on('graph:imported', ({ snapshot }) => {
      useGraphStore.getState().setSnapshot(snapshot);
      useHistoryStore.getState().exitPreview();
      useGraphStore.getState().pushToast('info', 'Graph data updated from import');
    });

    socket.on('graph:restored', ({ snapshot, restoredFromRevision, actorName }) => {
      useGraphStore.getState().setSnapshot(snapshot);
      useHistoryStore.getState().exitPreview();
      useGraphStore
        .getState()
        .pushToast('info', `${actorName} restored revision #${restoredFromRevision}`);
    });

    socket.on('history:event_recorded', ({ event }) => {
      useHistoryStore.getState().prependLiveEvent(event);
    });

    // Comments & Personal Notifications
    socket.on('thread:created', ({ graphId, thread }) => {
      useCommentsStore.getState().applyThreadCreated(graphId, thread);
    });
    socket.on('thread:updated', ({ graphId, thread }) => {
      useCommentsStore.getState().applyThreadUpdated(graphId, thread);
    });
    socket.on('thread:deleted', ({ graphId, threadId }) => {
      useCommentsStore.getState().applyThreadDeleted(graphId, threadId);
    });
    socket.on('comment:created', ({ graphId, threadId, comment }) => {
      useCommentsStore.getState().applyCommentCreated(graphId, threadId, comment);
    });
    socket.on('comment:updated', ({ graphId, threadId, comment }) => {
      useCommentsStore.getState().applyCommentUpdated(graphId, threadId, comment);
    });
    socket.on('comment:deleted', ({ graphId, threadId, commentId, threadDeleted }) => {
      useCommentsStore
        .getState()
        .applyCommentDeleted(graphId, threadId, commentId, threadDeleted);
    });
    socket.on('notification:new', ({ notification }) => {
      useCommentsStore.getState().prependNotification(notification);
      const label =
        notification.kind === 'mention'
          ? `${notification.payload.actorName} mentioned you: "${notification.payload.snippet}"`
          : notification.kind === 'thread_reply'
            ? `${notification.payload.actorName} replied: "${notification.payload.snippet}"`
            : `${notification.payload.actorName}: ${notification.payload.snippet}`;
      useGraphStore.getState().pushToast('info', label);
    });

    socket.on('access:role_changed', ({ graphId, role, linkAccess, reason }) => {
      const store = useGraphStore.getState();
      if (store.graph?.id !== graphId && this.activeGraphId !== graphId) return;
      if (role === null) {
        this.activeGraphId = null;
      }
      store.applyRoleChanged(role, linkAccess, reason);
      store.pushToast(
        role === null ? 'error' : 'info',
        reason ?? (role ? `Your access level is now ${role}` : 'Your access to this graph was removed'),
      );
    });

    socket.on('access:link_updated', ({ graphId, linkAccess }) => {
      const store = useGraphStore.getState();
      if (store.graph?.id !== graphId) return;
      store.applyLinkAccessUpdated(linkAccess);
    });

    socket.on('person:created', (payload) => {
      useGraphStore.getState().applyPersonCreated(payload);
    });
    socket.on('person:updated', (payload) => {
      useGraphStore.getState().applyPersonUpdated(payload);
    });
    socket.on('person:deleted', (payload) => {
      useGraphStore.getState().applyPersonDeleted(payload);
    });
    socket.on('nodes:positions_committed', (payload) => {
      useGraphStore.getState().applyPositionsCommitted(payload);
    });

    socket.on('connection:created', (payload) => {
      useGraphStore.getState().applyConnectionCreated(payload);
    });
    socket.on('connection:updated', (payload) => {
      useGraphStore.getState().applyConnectionUpdated(payload);
    });
    socket.on('connection:deleted', (payload) => {
      useGraphStore.getState().applyConnectionDeleted(payload);
    });

    socket.on('connection_type:created', (payload) => {
      useGraphStore.getState().applyConnectionTypeCreated(payload);
    });
    socket.on('connection_type:updated', (payload) => {
      useGraphStore.getState().applyConnectionTypeUpdated(payload);
    });
    socket.on('connection_type:deleted', (payload) => {
      useGraphStore.getState().applyConnectionTypeDeleted(payload);
    });

    socket.on('person_property_def:created', (payload) => {
      useGraphStore.getState().applyPersonPropertyDefCreated(payload);
    });
    socket.on('person_property_def:updated', (payload) => {
      useGraphStore.getState().applyPersonPropertyDefUpdated(payload);
    });
    socket.on('person_property_def:deleted', (payload) => {
      useGraphStore.getState().applyPersonPropertyDefDeleted(payload);
    });

    // Presence Events
    socket.on('presence:roster', ({ roster }) => {
      useGraphStore.getState().setRoster(roster);
    });
    socket.on('presence:cursor', ({ socketId, cursor }) => {
      useGraphStore.getState().updateRemoteCursor(socketId, cursor);
    });
    socket.on('presence:selection', ({ socketId, selectedPersonIds, selectedConnectionIds, draggingPersonId }) => {
      useGraphStore
        .getState()
        .updateRemoteSelection(socketId, selectedPersonIds, selectedConnectionIds, draggingPersonId);
    });
    socket.on('presence:nodes_moving', ({ positions }) => {
      useGraphStore.getState().setEphemeralPositions(positions);
    });

    this.socket = socket;
    return socket;
  }

  private emitRoomJoin(graphId: string): void {
    const socket = this.ensureSocket();
    const { identity } = useGraphStore.getState();
    socket.emit('room:join', { graphId, collaborator: identity }, (res) => {
      if (res.ok) {
        useGraphStore.getState().setSnapshot(res.snapshot);
        useGraphStore.getState().setRoster(res.roster);
        useGraphStore.getState().setConnectionStatus('connected');
      } else {
        useGraphStore.getState().pushToast('error', res.error);
      }
    });
  }

  joinGraph(graphId: string): void {
    const socket = this.ensureSocket();
    if (this.activeGraphId && this.activeGraphId !== graphId) {
      socket.emit('room:leave', { graphId: this.activeGraphId });
    }
    this.activeGraphId = graphId;
    useGraphStore.getState().setConnectionStatus(socket.connected ? 'connected' : 'connecting');
    if (socket.connected) {
      this.emitRoomJoin(graphId);
    }
  }

  leaveGraph(): void {
    if (this.socket && this.activeGraphId) {
      this.socket.emit('room:leave', { graphId: this.activeGraphId });
    }
    this.activeGraphId = null;
    useGraphStore.getState().clearGraph();
  }

  reconnectWithFreshAuth(): void {
    if (!this.socket) return;
    this.socket.disconnect();
    this.socket.connect();
  }

  connectForNotifications(): void {
    this.ensureSocket();
  }

  updateIdentity(collaborator: CollaboratorIdentity): void {
    if (!this.socket || !this.activeGraphId) return;
    this.socket.emit('presence:update_identity', { graphId: this.activeGraphId, collaborator });
  }

  emitCursor(cursor: { x: number; y: number } | null): void {
    if (!this.socket || !this.activeGraphId || !this.socket.connected) return;
    const now = performance.now();
    if (cursor !== null && now - this.lastCursorEmit < 40) return;
    this.lastCursorEmit = now;
    this.socket.emit('presence:cursor', { graphId: this.activeGraphId, cursor });
  }

  emitSelection(
    selectedPersonIds: string[],
    selectedConnectionIds: string[],
    draggingPersonId: string | null = null,
  ): void {
    if (!this.socket || !this.activeGraphId || !this.socket.connected) return;
    this.socket.emit('presence:selection', {
      graphId: this.activeGraphId,
      selectedPersonIds,
      selectedConnectionIds,
      draggingPersonId,
    });
  }

  emitNodesMoving(positions: Array<{ id: string; x: number; y: number }>): void {
    if (!this.socket || !this.activeGraphId || !this.socket.connected || positions.length === 0) {
      return;
    }
    const now = performance.now();
    if (now - this.lastMovingEmit < 36) return;
    this.lastMovingEmit = now;
    this.socket.emit('presence:nodes_moving', {
      graphId: this.activeGraphId,
      positions,
    });
  }

  private async emitWithAck<T>(
    executor: (socket: TypedClientSocket, graphId: string, resolve: (ack: SocketAck<T>) => void) => void,
    options?: { recordForUndo?: boolean },
  ): Promise<T | null> {
    const graphId = this.activeGraphId;
    if (!graphId) return null;
    const socket = this.ensureSocket();

    const ack = await new Promise<SocketAck<T>>((resolve) => {
      executor(socket, graphId, resolve);
    });

    if (!ack.ok) {
      const msg = ack.details?.[0]?.message ?? ack.error;
      useGraphStore.getState().pushToast('error', msg);
      return null;
    }
    if ((options?.recordForUndo ?? true) && ack.event) {
      useHistoryStore.getState().recordLocalEvent(ack.event);
    }
    return ack.data;
  }

  async undo(): Promise<boolean> {
    const graphId = this.activeGraphId;
    const history = useHistoryStore.getState();
    if (!graphId || history.undoRedoBusy || history.previewRevision !== null) return false;
    const entry = history.undoStack[history.undoStack.length - 1];
    if (!entry) return false;

    history.setUndoRedoBusy(true);
    try {
      const socket = this.ensureSocket();
      let lastWarning: string | undefined;
      for (const eventId of [...entry.eventIds].reverse()) {
        const ack = await new Promise<SocketAck<UndoRedoAckData>>((resolve) => {
          socket.emit('history:undo', { graphId, eventId }, resolve);
        });
        if (!ack.ok) {
          useHistoryStore.getState().dropTopUndo();
          useGraphStore.getState().pushToast('error', ack.error);
          return false;
        }
        if (ack.data.warning) lastWarning = ack.data.warning;
      }
      useHistoryStore.getState().commitUndoEntry(entry, true);
      useGraphStore
        .getState()
        .pushToast('info', lastWarning ?? `Undid: ${entry.label}`);
      return true;
    } finally {
      useHistoryStore.getState().setUndoRedoBusy(false);
    }
  }

  async redo(): Promise<boolean> {
    const graphId = this.activeGraphId;
    const history = useHistoryStore.getState();
    if (!graphId || history.undoRedoBusy || history.previewRevision !== null) return false;
    const entry = history.redoStack[history.redoStack.length - 1];
    if (!entry) return false;

    history.setUndoRedoBusy(true);
    try {
      const socket = this.ensureSocket();
      let lastWarning: string | undefined;
      for (const eventId of entry.eventIds) {
        const ack = await new Promise<SocketAck<UndoRedoAckData>>((resolve) => {
          socket.emit('history:redo', { graphId, eventId }, resolve);
        });
        if (!ack.ok) {
          useHistoryStore.getState().dropTopRedo();
          useGraphStore.getState().pushToast('error', ack.error);
          return false;
        }
        if (ack.data.warning) lastWarning = ack.data.warning;
      }
      useHistoryStore.getState().commitRedoEntry(entry, true);
      useGraphStore
        .getState()
        .pushToast('info', lastWarning ?? `Redid: ${entry.label}`);
      return true;
    } finally {
      useHistoryStore.getState().setUndoRedoBusy(false);
    }
  }

  async updateGraph(patch: UpdateGraphInput) {
    return this.emitWithAck<{ name: string; description: string; updatedAt: string }>(
      (socket, graphId, resolve) => {
        socket.emit('graph:update', { graphId, patch }, resolve);
      },
    );
  }

  async createPerson(data: CreatePersonInput): Promise<Person | null> {
    return this.emitWithAck<Person>((socket, graphId, resolve) => {
      socket.emit('person:create', { graphId, data }, resolve);
    });
  }

  async updatePerson(personId: string, patch: UpdatePersonInput): Promise<Person | null> {
    return this.emitWithAck<Person>((socket, graphId, resolve) => {
      socket.emit('person:update', { graphId, personId, patch }, resolve);
    });
  }

  async deletePerson(personId: string) {
    return this.emitWithAck<{ personId: string; deletedConnectionIds: string[] }>(
      (socket, graphId, resolve) => {
        socket.emit('person:delete', { graphId, personId }, resolve);
      },
    );
  }

  async commitPositions(positions: NodePositionUpdate[]) {
    if (positions.length === 0) return null;
    return this.emitWithAck<{ positions: NodePositionUpdate[] }>((socket, graphId, resolve) => {
      socket.emit('nodes:commit_positions', { graphId, positions }, resolve);
    });
  }

  async createConnection(data: CreateConnectionInput): Promise<Connection | null> {
    return this.emitWithAck<Connection>((socket, graphId, resolve) => {
      socket.emit('connection:create', { graphId, data }, resolve);
    });
  }

  async updateConnection(connectionId: string, patch: UpdateConnectionInput): Promise<Connection | null> {
    return this.emitWithAck<Connection>((socket, graphId, resolve) => {
      socket.emit('connection:update', { graphId, connectionId, patch }, resolve);
    });
  }

  async deleteConnection(connectionId: string) {
    return this.emitWithAck<{ connectionId: string }>((socket, graphId, resolve) => {
      socket.emit('connection:delete', { graphId, connectionId }, resolve);
    });
  }

  async createConnectionType(data: CreateConnectionTypeInput): Promise<ConnectionType | null> {
    return this.emitWithAck<ConnectionType>((socket, graphId, resolve) => {
      socket.emit('connection_type:create', { graphId, data }, resolve);
    });
  }

  async updateConnectionType(
    typeId: string,
    patch: UpdateConnectionTypeInput,
  ): Promise<ConnectionType | null> {
    return this.emitWithAck<ConnectionType>((socket, graphId, resolve) => {
      socket.emit('connection_type:update', { graphId, typeId, patch }, resolve);
    });
  }

  async deleteConnectionType(typeId: string, options?: DeleteConnectionTypeOptions) {
    return this.emitWithAck<{
      typeId: string;
      reassignedToTypeId?: string;
      deletedConnectionIds: string[];
    }>((socket, graphId, resolve) => {
      socket.emit('connection_type:delete', { graphId, typeId, options }, resolve);
    });
  }

  async createPersonPropertyDef(data: CreatePersonPropertyDefInput): Promise<PersonPropertyDef | null> {
    return this.emitWithAck<PersonPropertyDef>((socket, graphId, resolve) => {
      socket.emit('person_property_def:create', { graphId, data }, resolve);
    });
  }

  async updatePersonPropertyDef(
    defId: string,
    patch: UpdatePersonPropertyDefInput,
  ): Promise<PersonPropertyDef | null> {
    return this.emitWithAck<PersonPropertyDef>((socket, graphId, resolve) => {
      socket.emit('person_property_def:update', { graphId, defId, patch }, resolve);
    });
  }

  async deletePersonPropertyDef(defId: string) {
    return this.emitWithAck<{ defId: string }>((socket, graphId, resolve) => {
      socket.emit('person_property_def:delete', { graphId, defId }, resolve);
    });
  }

  // ==================== Comments & Threads ====================

  private async emitSimpleWithAck<T>(
    executor: (
      socket: TypedClientSocket,
      graphId: string,
      resolve: (ack: SimpleSocketAck<T>) => void,
    ) => void,
  ): Promise<T | null> {
    const graphId = this.activeGraphId;
    if (!graphId) return null;
    const socket = this.ensureSocket();

    const ack = await new Promise<SimpleSocketAck<T>>((resolve) => {
      executor(socket, graphId, resolve);
    });

    if (!ack.ok) {
      const msg = ack.details?.[0]?.message ?? ack.error;
      useGraphStore.getState().pushToast('error', msg);
      return null;
    }
    return ack.data;
  }

  async createThread(data: CreateThreadInput): Promise<CommentThread | null> {
    return this.emitSimpleWithAck<CommentThread>((socket, graphId, resolve) => {
      socket.emit('thread:create', { graphId, data }, resolve);
    });
  }

  async updateThread(threadId: string, patch: UpdateThreadInput): Promise<CommentThread | null> {
    return this.emitSimpleWithAck<CommentThread>((socket, graphId, resolve) => {
      socket.emit('thread:update', { graphId, threadId, patch }, resolve);
    });
  }

  async deleteThread(threadId: string): Promise<{ threadId: string } | null> {
    return this.emitSimpleWithAck<{ threadId: string }>((socket, graphId, resolve) => {
      socket.emit('thread:delete', { graphId, threadId }, resolve);
    });
  }

  async createComment(threadId: string, data: CreateCommentInput): Promise<Comment | null> {
    return this.emitSimpleWithAck<Comment>((socket, graphId, resolve) => {
      socket.emit('comment:create', { graphId, threadId, data }, resolve);
    });
  }

  async updateComment(commentId: string, patch: UpdateCommentInput): Promise<Comment | null> {
    return this.emitSimpleWithAck<Comment>((socket, graphId, resolve) => {
      socket.emit('comment:update', { graphId, commentId, patch }, resolve);
    });
  }

  async deleteComment(
    commentId: string,
  ): Promise<{ commentId: string; threadId: string; threadDeleted: boolean } | null> {
    return this.emitSimpleWithAck<{
      commentId: string;
      threadId: string;
      threadDeleted: boolean;
    }>((socket, graphId, resolve) => {
      socket.emit('comment:delete', { graphId, commentId }, resolve);
    });
  }
}

export const realtimeClient = new RealtimeClient();
