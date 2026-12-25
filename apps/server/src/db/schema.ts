import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  CommentAnchorType,
  CommentThreadStatus,
  ConnectionDirection,
  GraphEventPayload,
  GraphEventType,
  GraphRole,
  GraphSnapshotData,
  InviteRole,
  LineStyle,
  LinkAccess,
  NotificationKind,
  NotificationPayload,
  PropertyBag,
  PropertyDefinition,
  PropertyFieldType,
  PropertyValue,
  WorkspaceRole,
} from '@connections/shared';

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  avatarUrl: text('avatar_url'),
  color: text('color').notNull().default('#6366f1'),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const magicLinkTokens = pgTable(
  'magic_link_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    redirectTo: text('redirect_to'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    requestedIp: text('requested_ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('magic_link_tokens_email_idx').on(table.email),
    index('magic_link_tokens_expires_idx').on(table.expiresAt),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    userAgent: text('user_agent').notNull().default(''),
    ipAddress: text('ip_address').notNull().default(''),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sessions_user_idx').on(table.userId),
    index('sessions_expires_idx').on(table.expiresAt),
  ],
);

export const workspaces = pgTable('workspaces', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<WorkspaceRole>().notNull().default('member'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('workspace_members_ws_user_idx').on(table.workspaceId, table.userId),
    index('workspace_members_user_idx').on(table.userId),
  ],
);

export const graphs = pgTable('graphs', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  revision: bigint('revision', { mode: 'number' }).notNull().default(0),
  ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
  workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
  linkAccess: text('link_access').$type<LinkAccess>().notNull().default('edit'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const graphMembers = pgTable(
  'graph_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<GraphRole>().notNull().default('viewer'),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('graph_members_graph_user_idx').on(table.graphId, table.userId),
    index('graph_members_user_idx').on(table.userId),
  ],
);

export const graphInvites = pgTable(
  'graph_invites',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    email: text('email'),
    tokenHash: text('token_hash').notNull().unique(),
    role: text('role').$type<InviteRole>().notNull().default('viewer'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    maxUses: integer('max_uses'),
    useCount: integer('use_count').notNull().default(0),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('graph_invites_graph_idx').on(table.graphId)],
);

export const personPropertyDefs = pgTable(
  'person_property_defs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    label: text('label').notNull(),
    fieldType: text('field_type').$type<PropertyFieldType>().notNull(),
    options: jsonb('options').$type<string[] | null>().default(null),
    required: boolean('required').notNull().default(false),
    defaultValue: jsonb('default_value').$type<PropertyValue>().default(null),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    uniqueIndex('person_property_defs_graph_key_idx').on(table.graphId, table.key),
    index('person_property_defs_graph_idx').on(table.graphId),
  ],
);

export const people = pgTable(
  'people',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    avatarColor: text('avatar_color').notNull().default('#3b82f6'),
    avatarUrl: text('avatar_url'),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    properties: jsonb('properties').$type<PropertyBag>().notNull().default({}),
    x: doublePrecision('x').notNull().default(0),
    y: doublePrecision('y').notNull().default(0),
    pinned: boolean('pinned').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('people_graph_idx').on(table.graphId)],
);

export const connectionTypes = pgTable(
  'connection_types',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    color: text('color').notNull().default('#3b82f6'),
    lineStyle: text('line_style').$type<LineStyle>().notNull().default('solid'),
    defaultDirection: text('default_direction')
      .$type<ConnectionDirection>()
      .notNull()
      .default('bidirectional'),
    propertySchema: jsonb('property_schema').$type<PropertyDefinition[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('connection_types_graph_name_idx').on(table.graphId, table.name),
    index('connection_types_graph_idx').on(table.graphId),
  ],
);

export const connections = pgTable(
  'connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    sourcePersonId: uuid('source_person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    targetPersonId: uuid('target_person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    typeId: uuid('type_id')
      .notNull()
      .references(() => connectionTypes.id, { onDelete: 'restrict' }),
    direction: text('direction').$type<ConnectionDirection>().notNull().default('bidirectional'),
    description: text('description').notNull().default(''),
    properties: jsonb('properties').$type<PropertyBag>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('connections_graph_idx').on(table.graphId),
    index('connections_source_idx').on(table.sourcePersonId),
    index('connections_target_idx').on(table.targetPersonId),
    index('connections_type_idx').on(table.typeId),
  ],
);

export const graphEvents = pgTable(
  'graph_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    revision: bigint('revision', { mode: 'number' }).notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorName: text('actor_name').notNull().default('Anonymous'),
    actorColor: text('actor_color').notNull().default('#6366f1'),
    clientId: text('client_id').notNull().default(''),
    eventType: text('event_type').$type<GraphEventType>().notNull(),
    summary: text('summary').notNull(),
    forwardPayload: jsonb('forward_payload').$type<GraphEventPayload>().notNull(),
    inversePayload: jsonb('inverse_payload').$type<GraphEventPayload>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('graph_events_graph_revision_idx').on(table.graphId, table.revision),
    index('graph_events_graph_created_idx').on(table.graphId, table.createdAt),
  ],
);

export const graphSnapshots = pgTable(
  'graph_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    revision: bigint('revision', { mode: 'number' }).notNull(),
    label: text('label'),
    description: text('description').notNull().default(''),
    isAutomatic: boolean('is_automatic').notNull().default(false),
    snapshotData: jsonb('snapshot_data').$type<GraphSnapshotData>().notNull(),
    createdByName: text('created_by_name').notNull().default('System'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('graph_snapshots_graph_revision_idx').on(table.graphId, table.revision)],
);

export const commentThreads = pgTable(
  'comment_threads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    anchorType: text('anchor_type').$type<CommentAnchorType>().notNull(),
    personId: uuid('person_id').references(() => people.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id').references(() => connections.id, { onDelete: 'cascade' }),
    x: doublePrecision('x'),
    y: doublePrecision('y'),
    status: text('status').$type<CommentThreadStatus>().notNull().default('open'),
    resolvedByUserId: uuid('resolved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('comment_threads_graph_status_idx').on(table.graphId, table.status),
    index('comment_threads_person_idx').on(table.personId),
    index('comment_threads_connection_idx').on(table.connectionId),
  ],
);

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => commentThreads.id, { onDelete: 'cascade' }),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorName: text('author_name').notNull(),
    authorColor: text('author_color').notNull().default('#6366f1'),
    body: text('body').notNull(),
    mentionedUserIds: jsonb('mentioned_user_ids').$type<string[]>().notNull().default([]),
    mentionedPersonIds: jsonb('mentioned_person_ids').$type<string[]>().notNull().default([]),
    reactions: jsonb('reactions').$type<Record<string, string[]>>().notNull().default({}),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('comments_thread_created_idx').on(table.threadId, table.createdAt),
    index('comments_graph_created_idx').on(table.graphId, table.createdAt),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    graphId: uuid('graph_id')
      .notNull()
      .references(() => graphs.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<NotificationKind>().notNull(),
    payload: jsonb('payload').$type<NotificationPayload>().notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('notifications_user_created_idx').on(table.userId, table.createdAt)],
);
