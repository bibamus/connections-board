import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import * as schema from './schema.js';

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
  db: AppDatabase;
  close: () => Promise<void>;
  driver: 'postgres' | 'pglite';
}

const INIT_DDL = `
CREATE TABLE IF NOT EXISTS graphs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  revision BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS person_property_defs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  field_type TEXT NOT NULL,
  options JSONB DEFAULT NULL,
  required BOOLEAN NOT NULL DEFAULT FALSE,
  default_value JSONB DEFAULT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS person_property_defs_graph_key_idx ON person_property_defs(graph_id, key);
CREATE INDEX IF NOT EXISTS person_property_defs_graph_idx ON person_property_defs(graph_id);

CREATE TABLE IF NOT EXISTS people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  avatar_color TEXT NOT NULL DEFAULT '#3b82f6',
  avatar_url TEXT,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  properties JSONB NOT NULL DEFAULT '{}'::jsonb,
  x DOUBLE PRECISION NOT NULL DEFAULT 0,
  y DOUBLE PRECISION NOT NULL DEFAULT 0,
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS people_graph_idx ON people(graph_id);

CREATE TABLE IF NOT EXISTS connection_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#3b82f6',
  line_style TEXT NOT NULL DEFAULT 'solid',
  default_direction TEXT NOT NULL DEFAULT 'bidirectional',
  property_schema JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS connection_types_graph_name_idx ON connection_types(graph_id, name);
CREATE INDEX IF NOT EXISTS connection_types_graph_idx ON connection_types(graph_id);

CREATE TABLE IF NOT EXISTS connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  source_person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  target_person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  type_id UUID NOT NULL REFERENCES connection_types(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL DEFAULT 'bidirectional',
  description TEXT NOT NULL DEFAULT '',
  properties JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connections_no_self_loop CHECK (source_person_id <> target_person_id)
);
CREATE INDEX IF NOT EXISTS connections_graph_idx ON connections(graph_id);
CREATE INDEX IF NOT EXISTS connections_source_idx ON connections(source_person_id);
CREATE INDEX IF NOT EXISTS connections_target_idx ON connections(target_person_id);
CREATE INDEX IF NOT EXISTS connections_type_idx ON connections(type_id);
`;

export async function createDatabase(databaseUrl?: string): Promise<DatabaseHandle> {
  const url = databaseUrl ?? process.env.DATABASE_URL ?? 'pglite://./data/pgdata';

  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    const pool = new pg.Pool({ connectionString: url });
    await pool.query(INIT_DDL);
    const db = drizzlePg(pool, { schema });
    return {
      db,
      driver: 'postgres',
      close: async () => {
        await pool.end();
      },
    };
  }

  const target = url.replace(/^pglite:\/\//, '');
  let client: PGlite;
  if (target === 'memory' || target === ':memory:') {
    client = new PGlite();
  } else {
    const resolved = path.resolve(target);
    fs.mkdirSync(resolved, { recursive: true });
    client = new PGlite(resolved);
  }

  await client.waitReady;
  await client.exec(INIT_DDL);
  const db = drizzlePglite(client, { schema }) as unknown as AppDatabase;
  // Smoke test query
  await db.execute(sql`SELECT 1`);

  return {
    db,
    driver: 'pglite',
    close: async () => {
      await client.close();
    },
  };
}
