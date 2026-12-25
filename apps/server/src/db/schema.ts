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
  LineStyle,
  PropertyBag,
  PropertyDefinition,
  PropertyFieldType,
  PropertyValue,
} from '@connections/shared';

export const graphs = pgTable('graphs', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  revision: bigint('revision', { mode: 'number' }).notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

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
