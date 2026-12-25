import type {
  Connection,
  ConnectionDirection,
  ConnectionType,
  GraphSnapshot,
  LineStyle,
  NodePositionUpdate,
  Person,
  PersonPropertyDef,
  PropertyBag,
  PropertyDefinition,
  PropertyFieldType,
  PropertyValue,
} from './domain.js';

export type GraphEventType =
  | 'graph.update'
  | 'graph.import'
  | 'graph.restore'
  | 'person.create'
  | 'person.update'
  | 'person.delete'
  | 'nodes.positions'
  | 'connection.create'
  | 'connection.update'
  | 'connection.delete'
  | 'connection_type.create'
  | 'connection_type.update'
  | 'connection_type.delete'
  | 'person_property_def.create'
  | 'person_property_def.update'
  | 'person_property_def.delete';

export interface GraphSnapshotData {
  name: string;
  description: string;
  people: Person[];
  connections: Connection[];
  connectionTypes: ConnectionType[];
  personPropertyDefs: PersonPropertyDef[];
}

export interface PropertyKeyDelta {
  present: boolean;
  value?: PropertyValue;
}

export type PropertyDeltaMap = Record<string, PropertyKeyDelta>;

export interface PersonFieldPatch {
  name?: string;
  description?: string;
  avatarColor?: string;
  avatarUrl?: string | null;
  tags?: string[];
  propertyChanges?: PropertyDeltaMap;
  x?: number;
  y?: number;
  pinned?: boolean;
  updatedAt?: string;
}

export interface ConnectionFieldPatch {
  sourcePersonId?: string;
  targetPersonId?: string;
  typeId?: string;
  direction?: ConnectionDirection;
  description?: string;
  propertyChanges?: PropertyDeltaMap;
  updatedAt?: string;
}

export interface ConnectionTypeFieldPatch {
  name?: string;
  description?: string;
  color?: string;
  lineStyle?: LineStyle;
  defaultDirection?: ConnectionDirection;
  propertySchema?: PropertyDefinition[];
  updatedAt?: string;
}

export interface PersonPropertyDefFieldPatch {
  label?: string;
  fieldType?: PropertyFieldType;
  options?: string[] | null;
  required?: boolean;
  defaultValue?: PropertyValue;
  sortOrder?: number;
}

export type GraphEventPayload =
  | {
      op: 'graph.update';
      name: string;
      description: string;
      workspaceId?: string | null;
      updatedAt: string;
    }
  | {
      op: 'graph.replace';
      snapshot: GraphSnapshotData;
      restoredFromRevision?: number;
    }
  | {
      op: 'person.create';
      person: Person;
    }
  | {
      op: 'person.update';
      personId: string;
      patch: PersonFieldPatch;
    }
  | {
      op: 'person.delete';
      personId: string;
      deletedConnectionIds: string[];
    }
  | {
      op: 'person.restore';
      person: Person;
      connections: Connection[];
    }
  | {
      op: 'nodes.positions';
      positions: NodePositionUpdate[];
      updatedAt: string;
    }
  | {
      op: 'connection.create';
      connection: Connection;
    }
  | {
      op: 'connection.update';
      connectionId: string;
      patch: ConnectionFieldPatch;
    }
  | {
      op: 'connection.delete';
      connectionId: string;
    }
  | {
      op: 'connection_type.create';
      connectionType: ConnectionType;
    }
  | {
      op: 'connection_type.update';
      typeId: string;
      patch: ConnectionTypeFieldPatch;
    }
  | {
      op: 'connection_type.delete';
      typeId: string;
      reassignedToTypeId?: string;
      deletedConnectionIds: string[];
    }
  | {
      op: 'connection_type.restore';
      connectionType: ConnectionType;
      restoredConnections: Connection[];
      reassignedConnectionIds: string[];
    }
  | {
      op: 'person_property_def.create';
      def: PersonPropertyDef;
    }
  | {
      op: 'person_property_def.update';
      defId: string;
      patch: PersonPropertyDefFieldPatch;
    }
  | {
      op: 'person_property_def.delete';
      defId: string;
    };

export interface GraphEventEntry {
  id: string;
  graphId: string;
  revision: number;
  actorUserId: string | null;
  actorName: string;
  actorColor: string;
  clientId: string;
  eventType: GraphEventType;
  summary: string;
  entityKey?: string;
  createdAt: string;
}

export interface GraphSnapshotSummary {
  id: string;
  graphId: string;
  revision: number;
  label: string | null;
  description: string;
  isAutomatic: boolean;
  createdByName: string;
  createdAt: string;
  peopleCount: number;
  connectionsCount: number;
}

export interface GraphHistoryResponse {
  currentRevision: number;
  events: GraphEventEntry[];
  snapshots: GraphSnapshotSummary[];
  nextCursor: number | null;
}

export interface ModifiedPersonDiff {
  before: Person;
  after: Person;
  changedFields: string[];
}

export interface ModifiedConnectionDiff {
  before: Connection;
  after: Connection;
  changedFields: string[];
}

export interface ModifiedConnectionTypeDiff {
  before: ConnectionType;
  after: ConnectionType;
  changedFields: string[];
}

export interface ModifiedPropertyDefDiff {
  before: PersonPropertyDef;
  after: PersonPropertyDef;
  changedFields: string[];
}

export interface GraphDiff {
  fromRevision: number;
  toRevision: number;
  addedPeople: Person[];
  removedPeople: Person[];
  modifiedPeople: ModifiedPersonDiff[];
  addedConnections: Connection[];
  removedConnections: Connection[];
  modifiedConnections: ModifiedConnectionDiff[];
  addedConnectionTypes: ConnectionType[];
  removedConnectionTypes: ConnectionType[];
  modifiedConnectionTypes: ModifiedConnectionTypeDiff[];
  addedPropertyDefs: PersonPropertyDef[];
  removedPropertyDefs: PersonPropertyDef[];
  modifiedPropertyDefs: ModifiedPropertyDefDiff[];
  summary: {
    addedPeopleCount: number;
    removedPeopleCount: number;
    modifiedPeopleCount: number;
    addedConnectionsCount: number;
    removedConnectionsCount: number;
    modifiedConnectionsCount: number;
  };
}

export interface GraphHistoryRestoreResult {
  snapshot: GraphSnapshot;
  event: GraphEventEntry;
  restoredFromRevision: number;
}

export interface UndoRedoAckData {
  targetEventId: string;
  newEventId: string;
  summary: string;
  warning?: string;
}
