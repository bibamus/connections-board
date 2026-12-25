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

export type GraphRole = 'owner' | 'editor' | 'commenter' | 'viewer';

export type InviteRole = Exclude<GraphRole, 'owner'>;

export type LinkAccess = 'private' | 'view' | 'comment' | 'edit';

export type WorkspaceRole = 'owner' | 'admin' | 'member';

export const GRAPH_ROLE_RANK: Record<GraphRole, number> = {
  viewer: 1,
  commenter: 2,
  editor: 3,
  owner: 4,
};

export const LINK_ACCESS_TO_ROLE: Record<LinkAccess, GraphRole | null> = {
  private: null,
  view: 'viewer',
  comment: 'commenter',
  edit: 'editor',
};

export function hasMinimumRole(
  role: GraphRole | null | undefined,
  minimum: GraphRole,
): boolean {
  if (!role) return false;
  return GRAPH_ROLE_RANK[role] >= GRAPH_ROLE_RANK[minimum];
}

export function canEditGraph(role: GraphRole | null | undefined): boolean {
  return hasMinimumRole(role, 'editor');
}

export function canCommentOnGraph(role: GraphRole | null | undefined): boolean {
  return hasMinimumRole(role, 'commenter');
}

export function canManageGraphAccess(role: GraphRole | null | undefined): boolean {
  return role === 'owner';
}

export function maxGraphRole(a: GraphRole | null, b: GraphRole | null): GraphRole | null {
  if (!a) return b;
  if (!b) return a;
  return GRAPH_ROLE_RANK[a] >= GRAPH_ROLE_RANK[b] ? a : b;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  color: string;
  emailVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserSession {
  id: string;
  userAgent: string;
  ipAddress: string;
  expiresAt: string;
  createdAt: string;
  isCurrent: boolean;
}

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  ownerId: string;
  role: WorkspaceRole;
  memberCount: number;
  graphCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMember {
  id: string;
  workspaceId: string;
  userId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  color: string;
  role: WorkspaceRole;
  createdAt: string;
}

export interface GraphMember {
  id: string;
  graphId: string;
  userId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  color: string;
  role: GraphRole;
  invitedBy: string | null;
  createdAt: string;
}

export interface GraphInvite {
  id: string;
  graphId: string;
  email: string | null;
  role: InviteRole;
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
  createdBy: string;
  createdAt: string;
}

export interface GraphInvitePreview {
  graphId: string;
  graphName: string;
  graphSlug: string;
  role: InviteRole;
  email: string | null;
  expired: boolean;
  exhausted: boolean;
}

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
  ownerId: string | null;
  workspaceId: string | null;
  linkAccess: LinkAccess;
  currentUserRole: GraphRole;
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
  ownerId: string | null;
  workspaceId: string | null;
  linkAccess: LinkAccess;
  currentUserRole: GraphRole;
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
  userId?: string | null;
  avatarUrl?: string | null;
  role?: GraphRole;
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
