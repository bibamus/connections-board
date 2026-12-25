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
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  color TEXT NOT NULL DEFAULT '#6366f1',
  email_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS magic_link_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  redirect_to TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  requested_ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS magic_link_tokens_email_idx ON magic_link_tokens(email);
CREATE INDEX IF NOT EXISTS magic_link_tokens_expires_idx ON magic_link_tokens(expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workspace_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_members_ws_user_idx ON workspace_members(workspace_id, user_id);
CREATE INDEX IF NOT EXISTS workspace_members_user_idx ON workspace_members(user_id);

CREATE TABLE IF NOT EXISTS graphs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  revision BIGINT NOT NULL DEFAULT 0,
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
  link_access TEXT NOT NULL DEFAULT 'edit',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE graphs ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE graphs ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE graphs ADD COLUMN IF NOT EXISTS link_access TEXT NOT NULL DEFAULT 'edit';

CREATE TABLE IF NOT EXISTS graph_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'viewer',
  invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS graph_members_graph_user_idx ON graph_members(graph_id, user_id);
CREATE INDEX IF NOT EXISTS graph_members_user_idx ON graph_members(user_id);

CREATE TABLE IF NOT EXISTS graph_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  email TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'viewer',
  expires_at TIMESTAMPTZ,
  max_uses INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS graph_invites_graph_idx ON graph_invites(graph_id);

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

CREATE TABLE IF NOT EXISTS graph_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT 'Anonymous',
  actor_color TEXT NOT NULL DEFAULT '#6366f1',
  client_id TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  forward_payload JSONB NOT NULL,
  inverse_payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS graph_events_graph_revision_idx ON graph_events(graph_id, revision);
CREATE INDEX IF NOT EXISTS graph_events_graph_created_idx ON graph_events(graph_id, created_at DESC);

CREATE TABLE IF NOT EXISTS graph_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL,
  label TEXT,
  description TEXT NOT NULL DEFAULT '',
  is_automatic BOOLEAN NOT NULL DEFAULT FALSE,
  snapshot_data JSONB NOT NULL,
  created_by_name TEXT NOT NULL DEFAULT 'System',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS graph_snapshots_graph_revision_idx ON graph_snapshots(graph_id, revision DESC);

CREATE TABLE IF NOT EXISTS comment_threads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  anchor_type TEXT NOT NULL,
  person_id UUID REFERENCES people(id) ON DELETE CASCADE,
  connection_id UUID REFERENCES connections(id) ON DELETE CASCADE,
  x DOUBLE PRECISION,
  y DOUBLE PRECISION,
  status TEXT NOT NULL DEFAULT 'open',
  resolved_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS comment_threads_graph_status_idx ON comment_threads(graph_id, status);
CREATE INDEX IF NOT EXISTS comment_threads_person_idx ON comment_threads(person_id);
CREATE INDEX IF NOT EXISTS comment_threads_connection_idx ON comment_threads(connection_id);

CREATE TABLE IF NOT EXISTS comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id UUID NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  author_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  author_color TEXT NOT NULL DEFAULT '#6366f1',
  body TEXT NOT NULL,
  mentioned_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  mentioned_person_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  reactions JSONB NOT NULL DEFAULT '{}'::jsonb,
  edited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS comments_thread_created_idx ON comments(thread_id, created_at ASC);
CREATE INDEX IF NOT EXISTS comments_graph_created_idx ON comments(graph_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  graph_id UUID NOT NULL REFERENCES graphs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS notifications_user_created_idx ON notifications(user_id, created_at DESC);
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
