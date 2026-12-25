import type {
  CollaboratorIdentity,
  CollaboratorPresence,
  Connection,
  ConnectionType,
  GraphRole,
  GraphSnapshot,
  LinkAccess,
  NodePositionUpdate,
  Person,
  PersonPropertyDef,
} from '../types/domain.js';
import type { GraphEventEntry, UndoRedoAckData } from '../types/history.js';
import type { Comment, CommentThread, Notification } from '../types/comments.js';
import type {
  CreateCommentInput,
  CreateThreadInput,
  UpdateCommentInput,
  UpdateThreadInput,
} from '../schemas/comments.js';
import type {
  CreateConnectionInput,
  CreateConnectionTypeInput,
  CreatePersonInput,
  CreatePersonPropertyDefInput,
  DeleteConnectionTypeOptions,
  UpdateConnectionInput,
  UpdateConnectionTypeInput,
  UpdateGraphInput,
  UpdatePersonInput,
  UpdatePersonPropertyDefInput,
} from '../schemas/domain.js';

export type SocketAck<T = undefined> =
  | { ok: true; revision: number; data: T; event?: GraphEventEntry }
  | { ok: false; error: string; details?: Array<{ key?: string; message: string }> };

export type SimpleSocketAck<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string; details?: Array<{ key?: string; message: string }> };

export interface ClientToServerEvents {
  'room:join': (
    payload: { graphId: string; collaborator: CollaboratorIdentity },
    ack: (
      res:
        | { ok: true; snapshot: GraphSnapshot; roster: CollaboratorPresence[] }
        | { ok: false; error: string; code?: 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' },
    ) => void,
  ) => void;
  'room:leave': (payload: { graphId: string }) => void;

  'graph:update': (
    payload: { graphId: string; patch: UpdateGraphInput },
    ack: (res: SocketAck<{ name: string; description: string; updatedAt: string }>) => void,
  ) => void;

  'person:create': (
    payload: { graphId: string; data: CreatePersonInput },
    ack: (res: SocketAck<Person>) => void,
  ) => void;
  'person:update': (
    payload: { graphId: string; personId: string; patch: UpdatePersonInput },
    ack: (res: SocketAck<Person>) => void,
  ) => void;
  'person:delete': (
    payload: { graphId: string; personId: string },
    ack: (res: SocketAck<{ personId: string; deletedConnectionIds: string[] }>) => void,
  ) => void;
  'nodes:commit_positions': (
    payload: { graphId: string; positions: NodePositionUpdate[] },
    ack: (res: SocketAck<{ positions: NodePositionUpdate[] }>) => void,
  ) => void;

  'connection:create': (
    payload: { graphId: string; data: CreateConnectionInput },
    ack: (res: SocketAck<Connection>) => void,
  ) => void;
  'connection:update': (
    payload: { graphId: string; connectionId: string; patch: UpdateConnectionInput },
    ack: (res: SocketAck<Connection>) => void,
  ) => void;
  'connection:delete': (
    payload: { graphId: string; connectionId: string },
    ack: (res: SocketAck<{ connectionId: string }>) => void,
  ) => void;

  'connection_type:create': (
    payload: { graphId: string; data: CreateConnectionTypeInput },
    ack: (res: SocketAck<ConnectionType>) => void,
  ) => void;
  'connection_type:update': (
    payload: { graphId: string; typeId: string; patch: UpdateConnectionTypeInput },
    ack: (res: SocketAck<ConnectionType>) => void,
  ) => void;
  'connection_type:delete': (
    payload: { graphId: string; typeId: string; options?: DeleteConnectionTypeOptions },
    ack: (res: SocketAck<{ typeId: string; reassignedToTypeId?: string; deletedConnectionIds: string[] }>) => void,
  ) => void;

  'person_property_def:create': (
    payload: { graphId: string; data: CreatePersonPropertyDefInput },
    ack: (res: SocketAck<PersonPropertyDef>) => void,
  ) => void;
  'person_property_def:update': (
    payload: { graphId: string; defId: string; patch: UpdatePersonPropertyDefInput },
    ack: (res: SocketAck<PersonPropertyDef>) => void,
  ) => void;
  'person_property_def:delete': (
    payload: { graphId: string; defId: string },
    ack: (res: SocketAck<{ defId: string }>) => void,
  ) => void;

  // Collaborative Undo / Redo
  'history:undo': (
    payload: { graphId: string; eventId: string },
    ack: (res: SocketAck<UndoRedoAckData>) => void,
  ) => void;
  'history:redo': (
    payload: { graphId: string; eventId: string },
    ack: (res: SocketAck<UndoRedoAckData>) => void,
  ) => void;

  // Comments & Threads
  'thread:create': (
    payload: { graphId: string; data: CreateThreadInput },
    ack: (res: SimpleSocketAck<CommentThread>) => void,
  ) => void;
  'thread:update': (
    payload: { graphId: string; threadId: string; patch: UpdateThreadInput },
    ack: (res: SimpleSocketAck<CommentThread>) => void,
  ) => void;
  'thread:delete': (
    payload: { graphId: string; threadId: string },
    ack: (res: SimpleSocketAck<{ threadId: string }>) => void,
  ) => void;
  'comment:create': (
    payload: { graphId: string; threadId: string; data: CreateCommentInput },
    ack: (res: SimpleSocketAck<Comment>) => void,
  ) => void;
  'comment:update': (
    payload: { graphId: string; commentId: string; patch: UpdateCommentInput },
    ack: (res: SimpleSocketAck<Comment>) => void,
  ) => void;
  'comment:delete': (
    payload: { graphId: string; commentId: string },
    ack: (
      res: SimpleSocketAck<{ commentId: string; threadId: string; threadDeleted: boolean }>,
    ) => void,
  ) => void;

  // Ephemeral presence events
  'presence:cursor': (payload: { graphId: string; cursor: { x: number; y: number } | null }) => void;
  'presence:selection': (payload: {
    graphId: string;
    selectedPersonIds: string[];
    selectedConnectionIds: string[];
    draggingPersonId: string | null;
  }) => void;
  'presence:nodes_moving': (payload: {
    graphId: string;
    positions: Array<{ id: string; x: number; y: number }>;
  }) => void;
  'presence:update_identity': (payload: { graphId: string; collaborator: CollaboratorIdentity }) => void;
}

export interface ServerToClientEvents {
  'graph:updated': (payload: { revision: number; name: string; description: string; updatedAt: string }) => void;

  'person:created': (payload: { revision: number; person: Person }) => void;
  'person:updated': (payload: { revision: number; person: Person }) => void;
  'person:deleted': (payload: { revision: number; personId: string; deletedConnectionIds: string[] }) => void;
  'nodes:positions_committed': (payload: { revision: number; positions: NodePositionUpdate[] }) => void;

  'connection:created': (payload: { revision: number; connection: Connection }) => void;
  'connection:updated': (payload: { revision: number; connection: Connection }) => void;
  'connection:deleted': (payload: { revision: number; connectionId: string }) => void;

  'connection_type:created': (payload: { revision: number; connectionType: ConnectionType }) => void;
  'connection_type:updated': (payload: { revision: number; connectionType: ConnectionType }) => void;
  'connection_type:deleted': (payload: {
    revision: number;
    typeId: string;
    reassignedToTypeId?: string;
    deletedConnectionIds: string[];
  }) => void;

  'person_property_def:created': (payload: { revision: number; def: PersonPropertyDef }) => void;
  'person_property_def:updated': (payload: { revision: number; def: PersonPropertyDef }) => void;
  'person_property_def:deleted': (payload: { revision: number; defId: string }) => void;

  'graph:imported': (payload: { snapshot: GraphSnapshot }) => void;
  'graph:restored': (payload: {
    snapshot: GraphSnapshot;
    restoredFromRevision: number;
    actorName: string;
  }) => void;
  'history:event_recorded': (payload: { event: GraphEventEntry }) => void;

  // Comments & Personal Notifications
  'thread:created': (payload: { graphId: string; thread: CommentThread }) => void;
  'thread:updated': (payload: { graphId: string; thread: CommentThread }) => void;
  'thread:deleted': (payload: { graphId: string; threadId: string }) => void;
  'comment:created': (payload: { graphId: string; threadId: string; comment: Comment }) => void;
  'comment:updated': (payload: { graphId: string; threadId: string; comment: Comment }) => void;
  'comment:deleted': (payload: {
    graphId: string;
    threadId: string;
    commentId: string;
    threadDeleted: boolean;
  }) => void;
  'notification:new': (payload: { notification: Notification }) => void;

  'access:role_changed': (payload: {
    graphId: string;
    role: GraphRole | null;
    linkAccess?: LinkAccess;
    reason?: string;
  }) => void;
  'access:link_updated': (payload: { graphId: string; linkAccess: LinkAccess }) => void;

  'presence:roster': (payload: { roster: CollaboratorPresence[] }) => void;
  'presence:cursor': (payload: { socketId: string; cursor: { x: number; y: number } | null }) => void;
  'presence:selection': (payload: {
    socketId: string;
    selectedPersonIds: string[];
    selectedConnectionIds: string[];
    draggingPersonId: string | null;
  }) => void;
  'presence:nodes_moving': (payload: {
    socketId: string;
    positions: Array<{ id: string; x: number; y: number }>;
  }) => void;
}
