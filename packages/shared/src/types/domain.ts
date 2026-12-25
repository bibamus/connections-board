export type PropertyFieldType =
  | 'text'
  | 'longtext'
  | 'number'
  | 'boolean'
  | 'date'
  | 'select'
  | 'multiselect'
  | 'url';

export type ConnectionDirection = 'unidirectional' | 'bidirectional';

export type LineStyle = 'solid' | 'dashed' | 'dotted';

export type LayoutMode =
  | 'force'
  | 'hierarchical'
  | 'radial'
  | 'circular'
  | 'grid'
  | 'clustered';

export type PropertyValue =
  | string
  | number
  | boolean
  | string[]
  | null
  | undefined;

export type PropertyBag = Record<string, PropertyValue>;

export interface PropertyDefinition {
  id: string;
  key: string;
  label: string;
  fieldType: PropertyFieldType;
  options?: string[];
  required: boolean;
  defaultValue?: PropertyValue;
  sortOrder: number;
}

export interface PersonPropertyDef extends PropertyDefinition {
  graphId: string;
}

export interface GraphSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  revision: number;
  peopleCount: number;
  connectionsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Person {
  id: string;
  graphId: string;
  name: string;
  description: string;
  avatarColor: string;
  avatarUrl: string | null;
  tags: string[];
  properties: PropertyBag;
  x: number;
  y: number;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionType {
  id: string;
  graphId: string;
  name: string;
  description: string;
  color: string;
  lineStyle: LineStyle;
  defaultDirection: ConnectionDirection;
  propertySchema: PropertyDefinition[];
  createdAt: string;
  updatedAt: string;
}

export interface Connection {
  id: string;
  graphId: string;
  sourcePersonId: string;
  targetPersonId: string;
  typeId: string;
  direction: ConnectionDirection;
  description: string;
  properties: PropertyBag;
  createdAt: string;
  updatedAt: string;
}

export interface GraphSnapshot {
  id: string;
  slug: string;
  name: string;
  description: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  people: Person[];
  connections: Connection[];
  connectionTypes: ConnectionType[];
  personPropertyDefs: PersonPropertyDef[];
}

export interface CollaboratorIdentity {
  clientId: string;
  name: string;
  color: string;
}

export interface CollaboratorPresence extends CollaboratorIdentity {
  socketId: string;
  cursor: { x: number; y: number } | null;
  selectedPersonIds: string[];
  selectedConnectionIds: string[];
  draggingPersonId: string | null;
}

export interface NodePositionUpdate {
  id: string;
  x: number;
  y: number;
  pinned?: boolean;
}
