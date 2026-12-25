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
  ConnectionDirection,
  GraphRole,
  InviteRole,
  LineStyle,
  LinkAccess,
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
