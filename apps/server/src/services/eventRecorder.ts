import {
  type GraphEventEntry,
  type GraphEventPayload,
  type GraphEventType,
  type GraphSnapshotData,
  type GraphSnapshotSummary,
} from '@connections/shared';
import type { AppDatabase } from '../db/index.js';
import { graphEvents, graphSnapshots } from '../db/schema.js';

export const KEYFRAME_INTERVAL = 50;

export interface MutationActor {
  userId?: string | null;
  name?: string;
  color?: string;
  clientId?: string;
}

export interface NormalizedActor {
  actorUserId: string | null;
  actorName: string;
  actorColor: string;
  clientId: string;
}

export function normalizeActor(actor?: MutationActor): NormalizedActor {
  return {
    actorUserId: actor?.userId ?? null,
    actorName: actor?.name?.trim() || 'Guest',
    actorColor: actor?.color?.trim() || '#6366f1',
    clientId: actor?.clientId?.trim() || '',
  };
}

export function toIso(d: Date | string): string {
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

export function deriveEntityKey(payload: GraphEventPayload): string | undefined {
  switch (payload.op) {
    case 'graph.update':
      return 'graph';
    case 'person.create':
      return `person:${payload.person.id}`;
    case 'person.update':
    case 'person.delete':
      return `person:${payload.personId}`;
    case 'person.restore':
      return `person:${payload.person.id}`;
    case 'nodes.positions':
      return payload.positions.length === 1 ? `pos:${payload.positions[0]!.id}` : 'pos:batch';
    case 'connection.create':
      return `connection:${payload.connection.id}`;
    case 'connection.update':
    case 'connection.delete':
      return `connection:${payload.connectionId}`;
    case 'connection_type.create':
      return `type:${payload.connectionType.id}`;
    case 'connection_type.update':
    case 'connection_type.delete':
      return `type:${payload.typeId}`;
    case 'connection_type.restore':
      return `type:${payload.connectionType.id}`;
    case 'person_property_def.create':
      return `propdef:${payload.def.id}`;
    case 'person_property_def.update':
    case 'person_property_def.delete':
      return `propdef:${payload.defId}`;
    case 'graph.replace':
      return 'graph:replace';
  }
}

export function mapGraphEvent(row: typeof graphEvents.$inferSelect): GraphEventEntry {
  return {
    id: row.id,
    graphId: row.graphId,
    revision: Number(row.revision),
    actorUserId: row.actorUserId ?? null,
    actorName: row.actorName,
    actorColor: row.actorColor,
    clientId: row.clientId,
    eventType: row.eventType,
    summary: row.summary,
    entityKey: deriveEntityKey(row.forwardPayload),
    createdAt: toIso(row.createdAt),
  };
}

export function mapGraphSnapshotSummary(
  row: typeof graphSnapshots.$inferSelect,
): GraphSnapshotSummary {
  const data = row.snapshotData;
  return {
    id: row.id,
    graphId: row.graphId,
    revision: Number(row.revision),
    label: row.label ?? null,
    description: row.description,
    isAutomatic: row.isAutomatic,
    createdByName: row.createdByName,
    createdAt: toIso(row.createdAt),
    peopleCount: data?.people?.length ?? 0,
    connectionsCount: data?.connections?.length ?? 0,
  };
}

export function shouldSaveAutomaticKeyframe(revision: number): boolean {
  return revision === 1 || revision % KEYFRAME_INTERVAL === 0;
}

export async function insertGraphEvent(
  db: AppDatabase,
  params: {
    graphId: string;
    revision: number;
    actor?: MutationActor;
    eventType: GraphEventType;
    summary: string;
    forwardPayload: GraphEventPayload;
    inversePayload: GraphEventPayload;
  },
): Promise<GraphEventEntry> {
  const actor = normalizeActor(params.actor);
  const [inserted] = await db
    .insert(graphEvents)
    .values({
      graphId: params.graphId,
      revision: params.revision,
      actorUserId: actor.actorUserId,
      actorName: actor.actorName,
      actorColor: actor.actorColor,
      clientId: actor.clientId,
      eventType: params.eventType,
      summary: params.summary,
      forwardPayload: params.forwardPayload,
      inversePayload: params.inversePayload,
    })
    .returning();

  if (!inserted) {
    throw new Error('Failed to record graph event');
  }
  return mapGraphEvent(inserted);
}

export async function saveAutomaticKeyframe(
  db: AppDatabase,
  graphId: string,
  revision: number,
  snapshotData: GraphSnapshotData,
  createdByName = 'System',
): Promise<void> {
  await db.insert(graphSnapshots).values({
    graphId,
    revision,
    label: null,
    description: '',
    isAutomatic: true,
    snapshotData,
    createdByName,
  });
}
