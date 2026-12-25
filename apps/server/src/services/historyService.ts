import { and, asc, desc, eq, gt, inArray, lt, lte, or, sql } from 'drizzle-orm';
import {
  type BranchGraphInput,
  type Connection,
  type ConnectionType,
  type CreateSnapshotInput,
  type GraphDiff,
  type GraphEventEntry,
  type GraphEventPayload,
  type GraphHistoryResponse,
  type GraphRole,
  type GraphSnapshot,
  type GraphSnapshotData,
  type GraphSnapshotSummary,
  type NodePositionUpdate,
  type Person,
  type PersonPropertyDef,
  type UpdateSnapshotInput,
  applyEventToSnapshot,
  applyPropertyDeltas,
  computeGraphDiff,
  extractSnapshotData,
} from '@connections/shared';
import type { AppDatabase } from '../db/index.js';
import {
  connectionTypes,
  connections,
  graphEvents,
  graphSnapshots,
  graphs,
  people,
  personPropertyDefs,
} from '../db/schema.js';
import { AppError, isPgUniqueViolation } from './errors.js';
import {
  type MutationActor,
  insertGraphEvent,
  mapGraphEvent,
  mapGraphSnapshotSummary,
  normalizeActor,
  saveAutomaticKeyframe,
  shouldSaveAutomaticKeyframe,
  toIso,
} from './eventRecorder.js';
import {
  type GraphService,
  mapConnection,
  mapConnectionType,
  mapPerson,
  mapPersonPropDef,
} from './graphService.js';

export type UndoRedoBroadcast =
  | {
      event: 'graph:updated';
      payload: { revision: number; name: string; description: string; updatedAt: string };
    }
  | { event: 'person:created'; payload: { revision: number; person: Person } }
  | { event: 'person:updated'; payload: { revision: number; person: Person } }
  | {
      event: 'person:deleted';
      payload: { revision: number; personId: string; deletedConnectionIds: string[] };
    }
  | {
      event: 'nodes:positions_committed';
      payload: { revision: number; positions: NodePositionUpdate[] };
    }
  | { event: 'connection:created'; payload: { revision: number; connection: Connection } }
  | { event: 'connection:updated'; payload: { revision: number; connection: Connection } }
  | { event: 'connection:deleted'; payload: { revision: number; connectionId: string } }
  | {
      event: 'connection_type:created';
      payload: { revision: number; connectionType: ConnectionType };
    }
  | {
      event: 'connection_type:updated';
      payload: { revision: number; connectionType: ConnectionType };
    }
  | {
      event: 'connection_type:deleted';
      payload: {
        revision: number;
        typeId: string;
        reassignedToTypeId?: string;
        deletedConnectionIds: string[];
      };
    }
  | {
      event: 'person_property_def:created';
      payload: { revision: number; def: PersonPropertyDef };
    }
  | {
      event: 'person_property_def:updated';
      payload: { revision: number; def: PersonPropertyDef };
    }
  | { event: 'person_property_def:deleted'; payload: { revision: number; defId: string } }
  | {
      event: 'graph:restored';
      payload: { snapshot: GraphSnapshot; restoredFromRevision: number; actorName: string };
    };

export interface UndoRedoExecutionResult {
  revision: number;
  event: GraphEventEntry;
  broadcasts: UndoRedoBroadcast[];
  warning?: string;
}

export class HistoryService {
  constructor(
    private readonly db: AppDatabase,
    private readonly graphService: GraphService,
  ) {}

  async listHistory(
    graphId: string,
    options: { cursor?: number; limit?: number; snapshotsOnly?: boolean } = {},
  ): Promise<GraphHistoryResponse> {
    const [graph] = await this.db.select().from(graphs).where(eq(graphs.id, graphId));
    if (!graph) {
      throw new AppError(404, 'Graph not found');
    }

    const limit = Math.min(200, Math.max(1, options.limit ?? 50));

    const snapshotRows = await this.db
      .select()
      .from(graphSnapshots)
      .where(and(eq(graphSnapshots.graphId, graphId), eq(graphSnapshots.isAutomatic, false)))
      .orderBy(desc(graphSnapshots.revision), desc(graphSnapshots.createdAt));

    const snapshots = snapshotRows.map(mapGraphSnapshotSummary);

    if (options.snapshotsOnly) {
      return {
        currentRevision: Number(graph.revision),
        events: [],
        snapshots,
        nextCursor: null,
      };
    }

    const whereCond =
      options.cursor !== undefined
        ? and(eq(graphEvents.graphId, graphId), lt(graphEvents.revision, options.cursor))
        : eq(graphEvents.graphId, graphId);

    const rows = await this.db
      .select()
      .from(graphEvents)
      .where(whereCond)
      .orderBy(desc(graphEvents.revision))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const events = sliced.map(mapGraphEvent);
    const nextCursor = hasMore ? events[events.length - 1]!.revision : null;

    return {
      currentRevision: Number(graph.revision),
      events,
      snapshots,
      nextCursor,
    };
  }

  async reconstructRevision(
    graphId: string,
    targetRevision: number,
    currentUserRole: GraphRole = 'owner',
  ): Promise<GraphSnapshot> {
    const [graph] = await this.db.select().from(graphs).where(eq(graphs.id, graphId));
    if (!graph) {
      throw new AppError(404, 'Graph not found');
    }

    const currentRev = Number(graph.revision);
    if (targetRevision < 1 || targetRevision > currentRev) {
      throw new AppError(404, `Revision ${targetRevision} does not exist (current: ${currentRev})`);
    }

    if (targetRevision === currentRev) {
      return this.graphService.getGraphById(graphId, currentUserRole);
    }

    // Find the nearest prior keyframe (automatic or named snapshot) at or before targetRevision
    const [keyframe] = await this.db
      .select()
      .from(graphSnapshots)
      .where(
        and(eq(graphSnapshots.graphId, graphId), lte(graphSnapshots.revision, targetRevision)),
      )
      .orderBy(desc(graphSnapshots.revision), desc(graphSnapshots.createdAt))
      .limit(1);

    if (keyframe) {
      const kfRev = Number(keyframe.revision);
      const data = keyframe.snapshotData;
      let snapshot: GraphSnapshot = {
        id: graph.id,
        slug: graph.slug,
        name: data.name,
        description: data.description,
        revision: kfRev,
        ownerId: graph.ownerId,
        workspaceId: graph.workspaceId,
        linkAccess: graph.linkAccess,
        currentUserRole,
        createdAt: toIso(graph.createdAt),
        updatedAt: toIso(keyframe.createdAt),
        people: JSON.parse(JSON.stringify(data.people ?? [])) as Person[],
        connections: JSON.parse(JSON.stringify(data.connections ?? [])) as Connection[],
        connectionTypes: JSON.parse(JSON.stringify(data.connectionTypes ?? [])) as ConnectionType[],
        personPropertyDefs: JSON.parse(
          JSON.stringify(data.personPropertyDefs ?? []),
        ) as PersonPropertyDef[],
      };

      if (kfRev < targetRevision) {
        const events = await this.db
          .select()
          .from(graphEvents)
          .where(
            and(
              eq(graphEvents.graphId, graphId),
              gt(graphEvents.revision, kfRev),
              lte(graphEvents.revision, targetRevision),
            ),
          )
          .orderBy(asc(graphEvents.revision));

        for (const ev of events) {
          snapshot = applyEventToSnapshot(snapshot, ev.forwardPayload, Number(ev.revision));
          snapshot.updatedAt = toIso(ev.createdAt);
        }
      }

      return snapshot;
    }

    // Fallback for legacy graphs created before FEAT-02: replay inverses backward from current state
    let snapshot = await this.graphService.getGraphById(graphId, currentUserRole);
    const reverseEvents = await this.db
      .select()
      .from(graphEvents)
      .where(
        and(
          eq(graphEvents.graphId, graphId),
          gt(graphEvents.revision, targetRevision),
          lte(graphEvents.revision, currentRev),
        ),
      )
      .orderBy(desc(graphEvents.revision));

    for (const ev of reverseEvents) {
      snapshot = applyEventToSnapshot(snapshot, ev.inversePayload, Number(ev.revision) - 1);
    }
    snapshot.revision = targetRevision;
    return snapshot;
  }

  async computeDiff(
    graphId: string,
    fromRevision: number,
    toRevision: number,
    currentUserRole: GraphRole = 'owner',
  ): Promise<GraphDiff> {
    const [fromSnap, toSnap] = await Promise.all([
      this.reconstructRevision(graphId, fromRevision, currentUserRole),
      this.reconstructRevision(graphId, toRevision, currentUserRole),
    ]);
    return computeGraphDiff(fromSnap, toSnap);
  }

  async createNamedSnapshot(
    graphId: string,
    input: CreateSnapshotInput,
    actor?: MutationActor,
  ): Promise<GraphSnapshotSummary> {
    const snapshot = await this.graphService.getGraphById(graphId, 'owner');
    const normalized = normalizeActor(actor);

    const [created] = await this.db
      .insert(graphSnapshots)
      .values({
        graphId,
        revision: snapshot.revision,
        label: input.label,
        description: input.description ?? '',
        isAutomatic: false,
        snapshotData: extractSnapshotData(snapshot),
        createdByName: normalized.actorName,
      })
      .returning();

    if (!created) throw new AppError(500, 'Failed to create snapshot');
    return mapGraphSnapshotSummary(created);
  }

  async updateNamedSnapshot(
    graphId: string,
    snapshotId: string,
    patch: UpdateSnapshotInput,
  ): Promise<GraphSnapshotSummary> {
    const [existing] = await this.db
      .select()
      .from(graphSnapshots)
      .where(
        and(
          eq(graphSnapshots.id, snapshotId),
          eq(graphSnapshots.graphId, graphId),
          eq(graphSnapshots.isAutomatic, false),
        ),
      );
    if (!existing) {
      throw new AppError(404, 'Named snapshot not found');
    }

    const [updated] = await this.db
      .update(graphSnapshots)
      .set({
        label: patch.label ?? existing.label,
        description: patch.description ?? existing.description,
      })
      .where(eq(graphSnapshots.id, snapshotId))
      .returning();

    if (!updated) throw new AppError(404, 'Named snapshot not found');
    return mapGraphSnapshotSummary(updated);
  }

  async deleteNamedSnapshot(
    graphId: string,
    snapshotId: string,
  ): Promise<{ snapshotId: string }> {
    const [deleted] = await this.db
      .delete(graphSnapshots)
      .where(
        and(
          eq(graphSnapshots.id, snapshotId),
          eq(graphSnapshots.graphId, graphId),
          eq(graphSnapshots.isAutomatic, false),
        ),
      )
      .returning({ id: graphSnapshots.id });

    if (!deleted) {
      throw new AppError(404, 'Named snapshot not found');
    }
    return { snapshotId: deleted.id };
  }

  /**
   * Atomically replaces all graph entities with a target GraphSnapshotData, preserving exact IDs.
   */
  private async replaceGraphContentsInPlace(
    graphId: string,
    data: GraphSnapshotData,
  ): Promise<void> {
    await this.db.delete(connections).where(eq(connections.graphId, graphId));
    await this.db.delete(people).where(eq(people.graphId, graphId));
    await this.db.delete(connectionTypes).where(eq(connectionTypes.graphId, graphId));
    await this.db.delete(personPropertyDefs).where(eq(personPropertyDefs.graphId, graphId));

    await this.db
      .update(graphs)
      .set({
        name: data.name,
        description: data.description,
        updatedAt: new Date(),
      })
      .where(eq(graphs.id, graphId));

    if (data.personPropertyDefs.length > 0) {
      await this.db.insert(personPropertyDefs).values(
        data.personPropertyDefs.map((def) => ({
          id: def.id,
          graphId,
          key: def.key,
          label: def.label,
          fieldType: def.fieldType,
          options: def.options ?? null,
          required: def.required,
          defaultValue: def.defaultValue ?? null,
          sortOrder: def.sortOrder,
        })),
      );
    }

    if (data.connectionTypes.length > 0) {
      await this.db.insert(connectionTypes).values(
        data.connectionTypes.map((ct) => ({
          id: ct.id,
          graphId,
          name: ct.name,
          description: ct.description,
          color: ct.color,
          lineStyle: ct.lineStyle,
          defaultDirection: ct.defaultDirection,
          propertySchema: ct.propertySchema,
          createdAt: new Date(ct.createdAt),
          updatedAt: new Date(ct.updatedAt),
        })),
      );
    }

    if (data.people.length > 0) {
      await this.db.insert(people).values(
        data.people.map((p) => ({
          id: p.id,
          graphId,
          name: p.name,
          description: p.description,
          avatarColor: p.avatarColor,
          avatarUrl: p.avatarUrl,
          tags: p.tags,
          properties: p.properties,
          x: p.x,
          y: p.y,
          pinned: p.pinned,
          createdAt: new Date(p.createdAt),
          updatedAt: new Date(p.updatedAt),
        })),
      );
    }

    const personIds = new Set(data.people.map((p) => p.id));
    const typeIds = new Set(data.connectionTypes.map((t) => t.id));
    const validConns = data.connections.filter(
      (c) =>
        c.sourcePersonId !== c.targetPersonId &&
        personIds.has(c.sourcePersonId) &&
        personIds.has(c.targetPersonId) &&
        typeIds.has(c.typeId),
    );
    if (validConns.length > 0) {
      await this.db.insert(connections).values(
        validConns.map((c) => ({
          id: c.id,
          graphId,
          sourcePersonId: c.sourcePersonId,
          targetPersonId: c.targetPersonId,
          typeId: c.typeId,
          direction: c.direction,
          description: c.description,
          properties: c.properties,
          createdAt: new Date(c.createdAt),
          updatedAt: new Date(c.updatedAt),
        })),
      );
    }
  }

  async restoreRevision(
    graphId: string,
    targetRevision: number,
    actor?: MutationActor,
    currentUserRole: GraphRole = 'owner',
  ): Promise<{ snapshot: GraphSnapshot; event: GraphEventEntry; restoredFromRevision: number }> {
    const beforeSnapshot = await this.graphService.getGraphById(graphId, currentUserRole);
    const targetSnapshot = await this.reconstructRevision(graphId, targetRevision, currentUserRole);

    const beforeData = extractSnapshotData(beforeSnapshot);
    const targetData = extractSnapshotData(targetSnapshot);

    await this.replaceGraphContentsInPlace(graphId, targetData);
    const newRevision = await this.graphService.bumpRevision(graphId);
    const restoredSnapshot = await this.graphService.getGraphById(graphId, currentUserRole);

    const normalized = normalizeActor(actor);
    const event = await insertGraphEvent(this.db, {
      graphId,
      revision: newRevision,
      actor,
      eventType: 'graph.restore',
      summary: `Restored revision #${targetRevision}`,
      forwardPayload: {
        op: 'graph.replace',
        snapshot: extractSnapshotData(restoredSnapshot),
        restoredFromRevision: targetRevision,
      },
      inversePayload: {
        op: 'graph.replace',
        snapshot: beforeData,
      },
    });

    await saveAutomaticKeyframe(
      this.db,
      graphId,
      newRevision,
      extractSnapshotData(restoredSnapshot),
      normalized.actorName,
    );

    return {
      snapshot: restoredSnapshot,
      event,
      restoredFromRevision: targetRevision,
    };
  }

  async branchFromRevision(
    graphId: string,
    input: BranchGraphInput,
    options?: { ownerId?: string | null; workspaceId?: string | null },
  ): Promise<GraphSnapshot> {
    const sourceSnap = await this.reconstructRevision(graphId, input.revision, 'owner');
    const created = await this.graphService.createGraph(
      {
        name: input.name,
        description:
          input.description ??
          (sourceSnap.description
            ? `${sourceSnap.description} (branched from revision #${input.revision})`
            : `Branched from "${sourceSnap.name}" at revision #${input.revision}`),
        seedStarterData: false,
        workspaceId: options?.workspaceId ?? null,
      },
      { ownerId: options?.ownerId ?? null, skipSeed: true },
    );

    const newGraphId = created.id;

    if (sourceSnap.personPropertyDefs.length > 0) {
      await this.db.insert(personPropertyDefs).values(
        sourceSnap.personPropertyDefs.map((def) => ({
          graphId: newGraphId,
          key: def.key,
          label: def.label,
          fieldType: def.fieldType,
          options: def.options ?? null,
          required: def.required,
          defaultValue: def.defaultValue ?? null,
          sortOrder: def.sortOrder,
        })),
      );
    }

    const typeIdMap = new Map<string, string>();
    for (const ct of sourceSnap.connectionTypes) {
      const [inserted] = await this.db
        .insert(connectionTypes)
        .values({
          graphId: newGraphId,
          name: ct.name,
          description: ct.description,
          color: ct.color,
          lineStyle: ct.lineStyle,
          defaultDirection: ct.defaultDirection,
          propertySchema: ct.propertySchema,
        })
        .returning({ id: connectionTypes.id });
      if (inserted) typeIdMap.set(ct.id, inserted.id);
    }

    const personIdMap = new Map<string, string>();
    for (const p of sourceSnap.people) {
      const [inserted] = await this.db
        .insert(people)
        .values({
          graphId: newGraphId,
          name: p.name,
          description: p.description,
          avatarColor: p.avatarColor,
          avatarUrl: p.avatarUrl,
          tags: p.tags,
          properties: p.properties,
          x: p.x,
          y: p.y,
          pinned: p.pinned,
        })
        .returning({ id: people.id });
      if (inserted) personIdMap.set(p.id, inserted.id);
    }

    for (const c of sourceSnap.connections) {
      const src = personIdMap.get(c.sourcePersonId);
      const tgt = personIdMap.get(c.targetPersonId);
      const tid = typeIdMap.get(c.typeId);
      if (!src || !tgt || !tid || src === tgt) continue;
      await this.db.insert(connections).values({
        graphId: newGraphId,
        sourcePersonId: src,
        targetPersonId: tgt,
        typeId: tid,
        direction: c.direction,
        description: c.description,
        properties: c.properties,
      });
    }

    const fullNew = await this.graphService.getGraphById(newGraphId, 'owner');
    await saveAutomaticKeyframe(
      this.db,
      newGraphId,
      fullNew.revision,
      extractSnapshotData(fullNew),
      'System',
    );
    return fullNew;
  }

  // ==================== Collaborative Undo / Redo ====================

  async executeUndo(
    graphId: string,
    eventId: string,
    actor?: MutationActor,
  ): Promise<UndoRedoExecutionResult> {
    return this.executeDirectionalReplay(graphId, eventId, 'undo', actor);
  }

  async executeRedo(
    graphId: string,
    eventId: string,
    actor?: MutationActor,
  ): Promise<UndoRedoExecutionResult> {
    return this.executeDirectionalReplay(graphId, eventId, 'redo', actor);
  }

  private async executeDirectionalReplay(
    graphId: string,
    eventId: string,
    direction: 'undo' | 'redo',
    actor?: MutationActor,
  ): Promise<UndoRedoExecutionResult> {
    const [targetEvent] = await this.db
      .select()
      .from(graphEvents)
      .where(and(eq(graphEvents.id, eventId), eq(graphEvents.graphId, graphId)));
    if (!targetEvent) {
      throw new AppError(404, 'History event not found');
    }

    const payloadToApply =
      direction === 'undo' ? targetEvent.inversePayload : targetEvent.forwardPayload;
    const verb = direction === 'undo' ? 'undo' : 'redo';
    const prefix = direction === 'undo' ? 'Undo' : 'Redo';
    const normalized = normalizeActor(actor);

    const applied = await this.applyPayloadToDb(
      graphId,
      payloadToApply,
      verb,
      normalized.actorName,
      Number(targetEvent.revision),
    );

    const summary = `${prefix}: ${targetEvent.summary}`;
    const recordedEvent = await insertGraphEvent(this.db, {
      graphId,
      revision: applied.revision,
      actor,
      eventType: targetEvent.eventType,
      summary,
      forwardPayload: applied.actualForwardPayload,
      inversePayload: applied.actualInversePayload,
    });

    if (shouldSaveAutomaticKeyframe(applied.revision) || payloadToApply.op === 'graph.replace') {
      const snap = await this.graphService.getGraphById(graphId, 'owner');
      await saveAutomaticKeyframe(
        this.db,
        graphId,
        applied.revision,
        extractSnapshotData(snap),
        normalized.actorName,
      );
    }

    return {
      revision: applied.revision,
      event: recordedEvent,
      broadcasts: applied.broadcasts,
      warning: applied.warning,
    };
  }

  private async applyPayloadToDb(
    graphId: string,
    payload: GraphEventPayload,
    verb: 'undo' | 'redo',
    actorName: string,
    sourceRevision: number,
  ): Promise<{
    revision: number;
    actualForwardPayload: GraphEventPayload;
    actualInversePayload: GraphEventPayload;
    broadcasts: UndoRedoBroadcast[];
    warning?: string;
  }> {
    const now = new Date();
    const nowIso = now.toISOString();

    switch (payload.op) {
      case 'graph.update': {
        const [existing] = await this.db.select().from(graphs).where(eq(graphs.id, graphId));
        if (!existing) throw new AppError(404, 'Graph not found');

        const [updated] = await this.db
          .update(graphs)
          .set({
            name: payload.name,
            description: payload.description,
            ...(payload.workspaceId !== undefined ? { workspaceId: payload.workspaceId } : {}),
            revision: sql`${graphs.revision} + 1`,
            updatedAt: now,
          })
          .where(eq(graphs.id, graphId))
          .returning();
        if (!updated) throw new AppError(404, 'Graph not found');

        const revision = Number(updated.revision);
        return {
          revision,
          actualForwardPayload: {
            op: 'graph.update',
            name: updated.name,
            description: updated.description,
            workspaceId: updated.workspaceId,
            updatedAt: toIso(updated.updatedAt),
          },
          actualInversePayload: {
            op: 'graph.update',
            name: existing.name,
            description: existing.description,
            workspaceId: existing.workspaceId,
            updatedAt: toIso(existing.updatedAt),
          },
          broadcasts: [
            {
              event: 'graph:updated',
              payload: {
                revision,
                name: updated.name,
                description: updated.description,
                updatedAt: toIso(updated.updatedAt),
              },
            },
          ],
        };
      }

      case 'graph.replace': {
        const beforeSnap = await this.graphService.getGraphById(graphId, 'owner');
        const beforeData = extractSnapshotData(beforeSnap);
        await this.replaceGraphContentsInPlace(graphId, payload.snapshot);
        const revision = await this.graphService.bumpRevision(graphId);
        const afterSnap = await this.graphService.getGraphById(graphId, 'owner');
        const restoredFrom = payload.restoredFromRevision ?? Math.max(1, sourceRevision - 1);

        return {
          revision,
          actualForwardPayload: {
            op: 'graph.replace',
            snapshot: extractSnapshotData(afterSnap),
            restoredFromRevision: restoredFrom,
          },
          actualInversePayload: {
            op: 'graph.replace',
            snapshot: beforeData,
          },
          broadcasts: [
            {
              event: 'graph:restored',
              payload: {
                snapshot: afterSnap,
                restoredFromRevision: restoredFrom,
                actorName,
              },
            },
          ],
        };
      }

      case 'person.create': {
        const [exists] = await this.db
          .select({ id: people.id })
          .from(people)
          .where(and(eq(people.id, payload.person.id), eq(people.graphId, graphId)));
        if (exists) {
          throw new AppError(409, `Cannot ${verb}: "${payload.person.name}" already exists`);
        }

        const p = payload.person;
        const [inserted] = await this.db
          .insert(people)
          .values({
            id: p.id,
            graphId,
            name: p.name,
            description: p.description,
            avatarColor: p.avatarColor,
            avatarUrl: p.avatarUrl,
            tags: p.tags,
            properties: p.properties,
            x: p.x,
            y: p.y,
            pinned: p.pinned,
            createdAt: new Date(p.createdAt),
            updatedAt: now,
          })
          .returning();
        if (!inserted) throw new AppError(500, `Failed to ${verb} person creation`);

        const created = mapPerson(inserted);
        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: { op: 'person.create', person: created },
          actualInversePayload: {
            op: 'person.delete',
            personId: created.id,
            deletedConnectionIds: [],
          },
          broadcasts: [{ event: 'person:created', payload: { revision, person: created } }],
        };
      }

      case 'person.update': {
        const [existing] = await this.db
          .select()
          .from(people)
          .where(and(eq(people.id, payload.personId), eq(people.graphId, graphId)));
        if (!existing) {
          throw new AppError(409, `Cannot ${verb}: this person was deleted`);
        }

        const before = mapPerson(existing);
        const patch = payload.patch;
        const nextProps = applyPropertyDeltas(before.properties, patch.propertyChanges);

        const [updated] = await this.db
          .update(people)
          .set({
            name: patch.name !== undefined ? patch.name : existing.name,
            description: patch.description !== undefined ? patch.description : existing.description,
            avatarColor: patch.avatarColor !== undefined ? patch.avatarColor : existing.avatarColor,
            avatarUrl: patch.avatarUrl !== undefined ? patch.avatarUrl : existing.avatarUrl,
            tags: patch.tags !== undefined ? patch.tags : existing.tags,
            properties: nextProps,
            x: patch.x !== undefined ? patch.x : existing.x,
            y: patch.y !== undefined ? patch.y : existing.y,
            pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
            updatedAt: now,
          })
          .where(and(eq(people.id, payload.personId), eq(people.graphId, graphId)))
          .returning();
        if (!updated) throw new AppError(409, `Cannot ${verb}: this person was deleted`);

        const after = mapPerson(updated);
        const inversePatch: typeof patch = { updatedAt: before.updatedAt };
        if (patch.name !== undefined) inversePatch.name = before.name;
        if (patch.description !== undefined) inversePatch.description = before.description;
        if (patch.avatarColor !== undefined) inversePatch.avatarColor = before.avatarColor;
        if (patch.avatarUrl !== undefined) inversePatch.avatarUrl = before.avatarUrl;
        if (patch.tags !== undefined) inversePatch.tags = before.tags;
        if (patch.x !== undefined) inversePatch.x = before.x;
        if (patch.y !== undefined) inversePatch.y = before.y;
        if (patch.pinned !== undefined) inversePatch.pinned = before.pinned;
        if (patch.propertyChanges) {
          const invProps: NonNullable<typeof patch.propertyChanges> = {};
          for (const key of Object.keys(patch.propertyChanges)) {
            const had = Object.prototype.hasOwnProperty.call(before.properties, key) && before.properties[key] !== undefined;
            invProps[key] = had ? { present: true, value: before.properties[key] } : { present: false };
          }
          inversePatch.propertyChanges = invProps;
        }

        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: {
            op: 'person.update',
            personId: payload.personId,
            patch: { ...patch, updatedAt: after.updatedAt },
          },
          actualInversePayload: {
            op: 'person.update',
            personId: payload.personId,
            patch: inversePatch,
          },
          broadcasts: [{ event: 'person:updated', payload: { revision, person: after } }],
        };
      }

      case 'person.delete': {
        const [existing] = await this.db
          .select()
          .from(people)
          .where(and(eq(people.id, payload.personId), eq(people.graphId, graphId)));
        if (!existing) {
          throw new AppError(409, `Cannot ${verb}: this person was already deleted`);
        }

        const relatedRows = await this.db
          .select()
          .from(connections)
          .where(
            and(
              eq(connections.graphId, graphId),
              or(
                eq(connections.sourcePersonId, payload.personId),
                eq(connections.targetPersonId, payload.personId),
              ),
            ),
          );
        const beforePerson = mapPerson(existing);
        const relatedConns = relatedRows.map(mapConnection);
        const deletedConnectionIds = relatedConns.map((c) => c.id);

        await this.db
          .delete(people)
          .where(and(eq(people.id, payload.personId), eq(people.graphId, graphId)));

        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: {
            op: 'person.delete',
            personId: payload.personId,
            deletedConnectionIds,
          },
          actualInversePayload: {
            op: 'person.restore',
            person: beforePerson,
            connections: relatedConns,
          },
          broadcasts: [
            {
              event: 'person:deleted',
              payload: { revision, personId: payload.personId, deletedConnectionIds },
            },
          ],
        };
      }

      case 'person.restore': {
        const p = payload.person;
        const [exists] = await this.db
          .select({ id: people.id })
          .from(people)
          .where(and(eq(people.id, p.id), eq(people.graphId, graphId)));
        if (exists) {
          throw new AppError(409, `Cannot ${verb}: "${p.name}" already exists`);
        }

        const [inserted] = await this.db
          .insert(people)
          .values({
            id: p.id,
            graphId,
            name: p.name,
            description: p.description,
            avatarColor: p.avatarColor,
            avatarUrl: p.avatarUrl,
            tags: p.tags,
            properties: p.properties,
            x: p.x,
            y: p.y,
            pinned: p.pinned,
            createdAt: new Date(p.createdAt),
            updatedAt: now,
          })
          .returning();
        if (!inserted) throw new AppError(500, 'Failed to restore person');

        const restoredPerson = mapPerson(inserted);
        const restoredConns: Connection[] = [];
        let skippedCount = 0;

        if (payload.connections.length > 0) {
          const allPeople = await this.db
            .select({ id: people.id })
            .from(people)
            .where(eq(people.graphId, graphId));
          const allTypes = await this.db
            .select({ id: connectionTypes.id })
            .from(connectionTypes)
            .where(eq(connectionTypes.graphId, graphId));
          const personIdSet = new Set(allPeople.map((r) => r.id));
          const typeIdSet = new Set(allTypes.map((r) => r.id));

          for (const c of payload.connections) {
            if (
              !personIdSet.has(c.sourcePersonId) ||
              !personIdSet.has(c.targetPersonId) ||
              !typeIdSet.has(c.typeId)
            ) {
              skippedCount++;
              continue;
            }
            const [cInserted] = await this.db
              .insert(connections)
              .values({
                id: c.id,
                graphId,
                sourcePersonId: c.sourcePersonId,
                targetPersonId: c.targetPersonId,
                typeId: c.typeId,
                direction: c.direction,
                description: c.description,
                properties: c.properties,
                createdAt: new Date(c.createdAt),
                updatedAt: now,
              })
              .onConflictDoNothing()
              .returning();
            if (cInserted) restoredConns.push(mapConnection(cInserted));
          }
        }

        const revision = await this.graphService.bumpRevision(graphId);
        const broadcasts: UndoRedoBroadcast[] = [
          { event: 'person:created', payload: { revision, person: restoredPerson } },
          ...restoredConns.map(
            (connection): UndoRedoBroadcast => ({
              event: 'connection:created',
              payload: { revision, connection },
            }),
          ),
        ];

        return {
          revision,
          actualForwardPayload: {
            op: 'person.restore',
            person: restoredPerson,
            connections: restoredConns,
          },
          actualInversePayload: {
            op: 'person.delete',
            personId: restoredPerson.id,
            deletedConnectionIds: restoredConns.map((c) => c.id),
          },
          broadcasts,
          warning:
            skippedCount > 0
              ? `Restored "${restoredPerson.name}", but ${skippedCount} connection(s) could not be restored because their endpoint or type was deleted`
              : undefined,
        };
      }

      case 'nodes.positions': {
        const ids = Array.from(new Set(payload.positions.map((p) => p.id)));
        const existingRows =
          ids.length > 0
            ? await this.db
                .select({
                  id: people.id,
                  x: people.x,
                  y: people.y,
                  pinned: people.pinned,
                })
                .from(people)
                .where(and(eq(people.graphId, graphId), inArray(people.id, ids)))
            : [];
        if (existingRows.length === 0) {
          throw new AppError(409, `Cannot ${verb}: affected people were deleted`);
        }

        const existingMap = new Map(existingRows.map((r) => [r.id, r]));
        const committed: NodePositionUpdate[] = [];
        const previous: NodePositionUpdate[] = [];

        for (const pos of payload.positions) {
          const prev = existingMap.get(pos.id);
          if (!prev) continue;
          const [updated] = await this.db
            .update(people)
            .set({
              x: pos.x,
              y: pos.y,
              ...(pos.pinned !== undefined ? { pinned: pos.pinned } : {}),
              updatedAt: now,
            })
            .where(and(eq(people.id, pos.id), eq(people.graphId, graphId)))
            .returning({ id: people.id, x: people.x, y: people.y, pinned: people.pinned });
          if (updated) {
            committed.push({
              id: updated.id,
              x: updated.x,
              y: updated.y,
              pinned: updated.pinned,
            });
            previous.push({
              id: prev.id,
              x: prev.x,
              y: prev.y,
              pinned: prev.pinned,
            });
          }
        }

        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: {
            op: 'nodes.positions',
            positions: committed,
            updatedAt: nowIso,
          },
          actualInversePayload: {
            op: 'nodes.positions',
            positions: previous,
            updatedAt: nowIso,
          },
          broadcasts: [
            { event: 'nodes:positions_committed', payload: { revision, positions: committed } },
          ],
        };
      }

      case 'connection.create': {
        const c = payload.connection;
        const [src] = await this.db
          .select({ id: people.id })
          .from(people)
          .where(and(eq(people.id, c.sourcePersonId), eq(people.graphId, graphId)));
        const [tgt] = await this.db
          .select({ id: people.id })
          .from(people)
          .where(and(eq(people.id, c.targetPersonId), eq(people.graphId, graphId)));
        const [ct] = await this.db
          .select({ id: connectionTypes.id })
          .from(connectionTypes)
          .where(and(eq(connectionTypes.id, c.typeId), eq(connectionTypes.graphId, graphId)));
        if (!src || !tgt || !ct) {
          throw new AppError(
            409,
            `Cannot ${verb}: one of the connected people or connection type was deleted`,
          );
        }

        const [exists] = await this.db
          .select({ id: connections.id })
          .from(connections)
          .where(and(eq(connections.id, c.id), eq(connections.graphId, graphId)));
        if (exists) {
          throw new AppError(409, `Cannot ${verb}: this connection already exists`);
        }

        const [inserted] = await this.db
          .insert(connections)
          .values({
            id: c.id,
            graphId,
            sourcePersonId: c.sourcePersonId,
            targetPersonId: c.targetPersonId,
            typeId: c.typeId,
            direction: c.direction,
            description: c.description,
            properties: c.properties,
            createdAt: new Date(c.createdAt),
            updatedAt: now,
          })
          .returning();
        if (!inserted) throw new AppError(500, 'Failed to restore connection');

        const created = mapConnection(inserted);
        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: { op: 'connection.create', connection: created },
          actualInversePayload: { op: 'connection.delete', connectionId: created.id },
          broadcasts: [{ event: 'connection:created', payload: { revision, connection: created } }],
        };
      }

      case 'connection.update': {
        const [existing] = await this.db
          .select()
          .from(connections)
          .where(and(eq(connections.id, payload.connectionId), eq(connections.graphId, graphId)));
        if (!existing) {
          throw new AppError(409, `Cannot ${verb}: this connection was deleted`);
        }

        const before = mapConnection(existing);
        const patch = payload.patch;
        const nextSource = patch.sourcePersonId ?? existing.sourcePersonId;
        const nextTarget = patch.targetPersonId ?? existing.targetPersonId;
        const nextTypeId = patch.typeId ?? existing.typeId;

        const [ct] = await this.db
          .select({ id: connectionTypes.id })
          .from(connectionTypes)
          .where(and(eq(connectionTypes.id, nextTypeId), eq(connectionTypes.graphId, graphId)));
        if (!ct) {
          throw new AppError(409, `Cannot ${verb}: the referenced connection type was deleted`);
        }

        const nextProps = applyPropertyDeltas(before.properties, patch.propertyChanges);
        const [updated] = await this.db
          .update(connections)
          .set({
            sourcePersonId: nextSource,
            targetPersonId: nextTarget,
            typeId: nextTypeId,
            direction: patch.direction ?? existing.direction,
            description: patch.description ?? existing.description,
            properties: nextProps,
            updatedAt: now,
          })
          .where(and(eq(connections.id, payload.connectionId), eq(connections.graphId, graphId)))
          .returning();
        if (!updated) throw new AppError(409, `Cannot ${verb}: this connection was deleted`);

        const after = mapConnection(updated);
        const inversePatch: typeof patch = { updatedAt: before.updatedAt };
        if (patch.sourcePersonId !== undefined) inversePatch.sourcePersonId = before.sourcePersonId;
        if (patch.targetPersonId !== undefined) inversePatch.targetPersonId = before.targetPersonId;
        if (patch.typeId !== undefined) inversePatch.typeId = before.typeId;
        if (patch.direction !== undefined) inversePatch.direction = before.direction;
        if (patch.description !== undefined) inversePatch.description = before.description;
        if (patch.propertyChanges) {
          const invProps: NonNullable<typeof patch.propertyChanges> = {};
          for (const key of Object.keys(patch.propertyChanges)) {
            const had = Object.prototype.hasOwnProperty.call(before.properties, key) && before.properties[key] !== undefined;
            invProps[key] = had ? { present: true, value: before.properties[key] } : { present: false };
          }
          inversePatch.propertyChanges = invProps;
        }

        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: {
            op: 'connection.update',
            connectionId: payload.connectionId,
            patch: { ...patch, updatedAt: after.updatedAt },
          },
          actualInversePayload: {
            op: 'connection.update',
            connectionId: payload.connectionId,
            patch: inversePatch,
          },
          broadcasts: [{ event: 'connection:updated', payload: { revision, connection: after } }],
        };
      }

      case 'connection.delete': {
        const [existing] = await this.db
          .select()
          .from(connections)
          .where(and(eq(connections.id, payload.connectionId), eq(connections.graphId, graphId)));
        if (!existing) {
          throw new AppError(409, `Cannot ${verb}: this connection was already deleted`);
        }

        const beforeConn = mapConnection(existing);
        await this.db
          .delete(connections)
          .where(and(eq(connections.id, payload.connectionId), eq(connections.graphId, graphId)));

        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: { op: 'connection.delete', connectionId: payload.connectionId },
          actualInversePayload: { op: 'connection.create', connection: beforeConn },
          broadcasts: [
            {
              event: 'connection:deleted',
              payload: { revision, connectionId: payload.connectionId },
            },
          ],
        };
      }

      case 'connection_type.create': {
        const ct = payload.connectionType;
        try {
          const [inserted] = await this.db
            .insert(connectionTypes)
            .values({
              id: ct.id,
              graphId,
              name: ct.name,
              description: ct.description,
              color: ct.color,
              lineStyle: ct.lineStyle,
              defaultDirection: ct.defaultDirection,
              propertySchema: ct.propertySchema,
              createdAt: new Date(ct.createdAt),
              updatedAt: now,
            })
            .returning();
          if (!inserted) throw new AppError(500, 'Failed to restore connection type');
          const created = mapConnectionType(inserted);
          const revision = await this.graphService.bumpRevision(graphId);
          return {
            revision,
            actualForwardPayload: { op: 'connection_type.create', connectionType: created },
            actualInversePayload: {
              op: 'connection_type.delete',
              typeId: created.id,
              deletedConnectionIds: [],
            },
            broadcasts: [
              { event: 'connection_type:created', payload: { revision, connectionType: created } },
            ],
          };
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw new AppError(
              409,
              `Cannot ${verb}: a connection type named "${ct.name}" already exists`,
            );
          }
          throw err;
        }
      }

      case 'connection_type.update': {
        const [existing] = await this.db
          .select()
          .from(connectionTypes)
          .where(and(eq(connectionTypes.id, payload.typeId), eq(connectionTypes.graphId, graphId)));
        if (!existing) {
          throw new AppError(409, `Cannot ${verb}: this connection type was deleted`);
        }
        const before = mapConnectionType(existing);
        const patch = payload.patch;

        try {
          const [updated] = await this.db
            .update(connectionTypes)
            .set({
              name: patch.name ?? existing.name,
              description: patch.description ?? existing.description,
              color: patch.color ?? existing.color,
              lineStyle: patch.lineStyle ?? existing.lineStyle,
              defaultDirection: patch.defaultDirection ?? existing.defaultDirection,
              propertySchema: patch.propertySchema ?? existing.propertySchema,
              updatedAt: now,
            })
            .where(and(eq(connectionTypes.id, payload.typeId), eq(connectionTypes.graphId, graphId)))
            .returning();
          if (!updated) throw new AppError(409, `Cannot ${verb}: this connection type was deleted`);

          const after = mapConnectionType(updated);
          const inversePatch: typeof patch = { updatedAt: before.updatedAt };
          if (patch.name !== undefined) inversePatch.name = before.name;
          if (patch.description !== undefined) inversePatch.description = before.description;
          if (patch.color !== undefined) inversePatch.color = before.color;
          if (patch.lineStyle !== undefined) inversePatch.lineStyle = before.lineStyle;
          if (patch.defaultDirection !== undefined) {
            inversePatch.defaultDirection = before.defaultDirection;
          }
          if (patch.propertySchema !== undefined) {
            inversePatch.propertySchema = before.propertySchema;
          }

          const revision = await this.graphService.bumpRevision(graphId);
          return {
            revision,
            actualForwardPayload: {
              op: 'connection_type.update',
              typeId: payload.typeId,
              patch: { ...patch, updatedAt: after.updatedAt },
            },
            actualInversePayload: {
              op: 'connection_type.update',
              typeId: payload.typeId,
              patch: inversePatch,
            },
            broadcasts: [
              { event: 'connection_type:updated', payload: { revision, connectionType: after } },
            ],
          };
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw new AppError(
              409,
              `Cannot ${verb}: a connection type named "${patch.name}" already exists`,
            );
          }
          throw err;
        }
      }

      case 'connection_type.delete': {
        const [existing] = await this.db
          .select()
          .from(connectionTypes)
          .where(and(eq(connectionTypes.id, payload.typeId), eq(connectionTypes.graphId, graphId)));
        if (!existing) {
          throw new AppError(409, `Cannot ${verb}: this connection type was already deleted`);
        }

        const existingType = mapConnectionType(existing);
        const dependentRows = await this.db
          .select()
          .from(connections)
          .where(and(eq(connections.graphId, graphId), eq(connections.typeId, payload.typeId)));
        const dependentMapped = dependentRows.map(mapConnection);

        let deletedConnectionIds: string[] = [];
        let restoredConnections: Connection[] = [];
        let reassignedConnectionIds: string[] = [];
        let reassignedToTypeId: string | undefined;

        if (dependentMapped.length > 0) {
          if (payload.reassignedToTypeId) {
            const [targetType] = await this.db
              .select({ id: connectionTypes.id })
              .from(connectionTypes)
              .where(
                and(
                  eq(connectionTypes.id, payload.reassignedToTypeId),
                  eq(connectionTypes.graphId, graphId),
                ),
              );
            if (!targetType) {
              throw new AppError(
                409,
                `Cannot ${verb}: target reassignment connection type was deleted`,
              );
            }
            await this.db
              .update(connections)
              .set({ typeId: payload.reassignedToTypeId, updatedAt: now })
              .where(and(eq(connections.graphId, graphId), eq(connections.typeId, payload.typeId)));
            reassignedToTypeId = payload.reassignedToTypeId;
            reassignedConnectionIds = dependentMapped.map((c) => c.id);
          } else {
            const removed = await this.db
              .delete(connections)
              .where(and(eq(connections.graphId, graphId), eq(connections.typeId, payload.typeId)))
              .returning({ id: connections.id });
            deletedConnectionIds = removed.map((r) => r.id);
            restoredConnections = dependentMapped;
          }
        }

        await this.db
          .delete(connectionTypes)
          .where(and(eq(connectionTypes.id, payload.typeId), eq(connectionTypes.graphId, graphId)));

        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: {
            op: 'connection_type.delete',
            typeId: payload.typeId,
            reassignedToTypeId,
            deletedConnectionIds,
          },
          actualInversePayload: {
            op: 'connection_type.restore',
            connectionType: existingType,
            restoredConnections,
            reassignedConnectionIds,
          },
          broadcasts: [
            {
              event: 'connection_type:deleted',
              payload: {
                revision,
                typeId: payload.typeId,
                reassignedToTypeId,
                deletedConnectionIds,
              },
            },
          ],
        };
      }

      case 'connection_type.restore': {
        const ct = payload.connectionType;
        try {
          const [inserted] = await this.db
            .insert(connectionTypes)
            .values({
              id: ct.id,
              graphId,
              name: ct.name,
              description: ct.description,
              color: ct.color,
              lineStyle: ct.lineStyle,
              defaultDirection: ct.defaultDirection,
              propertySchema: ct.propertySchema,
              createdAt: new Date(ct.createdAt),
              updatedAt: now,
            })
            .returning();
          if (!inserted) throw new AppError(500, 'Failed to restore connection type');

          const restoredType = mapConnectionType(inserted);
          const updatedConns: Connection[] = [];
          const restoredConns: Connection[] = [];
          let previousTypeForReassigned: string | undefined;

          if (payload.reassignedConnectionIds.length > 0) {
            const existingReassigned = await this.db
              .select()
              .from(connections)
              .where(
                and(
                  eq(connections.graphId, graphId),
                  inArray(connections.id, payload.reassignedConnectionIds),
                ),
              );
            previousTypeForReassigned = existingReassigned[0]?.typeId;
            for (const c of existingReassigned) {
              const [u] = await this.db
                .update(connections)
                .set({ typeId: restoredType.id, updatedAt: now })
                .where(eq(connections.id, c.id))
                .returning();
              if (u) updatedConns.push(mapConnection(u));
            }
          }

          if (payload.restoredConnections.length > 0) {
            const allPeople = await this.db
              .select({ id: people.id })
              .from(people)
              .where(eq(people.graphId, graphId));
            const personIds = new Set(allPeople.map((r) => r.id));

            for (const c of payload.restoredConnections) {
              if (!personIds.has(c.sourcePersonId) || !personIds.has(c.targetPersonId)) continue;
              const [ins] = await this.db
                .insert(connections)
                .values({
                  id: c.id,
                  graphId,
                  sourcePersonId: c.sourcePersonId,
                  targetPersonId: c.targetPersonId,
                  typeId: restoredType.id,
                  direction: c.direction,
                  description: c.description,
                  properties: c.properties,
                  createdAt: new Date(c.createdAt),
                  updatedAt: now,
                })
                .onConflictDoNothing()
                .returning();
              if (ins) restoredConns.push(mapConnection(ins));
            }
          }

          const revision = await this.graphService.bumpRevision(graphId);
          const broadcasts: UndoRedoBroadcast[] = [
            {
              event: 'connection_type:created',
              payload: { revision, connectionType: restoredType },
            },
            ...updatedConns.map(
              (connection): UndoRedoBroadcast => ({
                event: 'connection:updated',
                payload: { revision, connection },
              }),
            ),
            ...restoredConns.map(
              (connection): UndoRedoBroadcast => ({
                event: 'connection:created',
                payload: { revision, connection },
              }),
            ),
          ];

          return {
            revision,
            actualForwardPayload: {
              op: 'connection_type.restore',
              connectionType: restoredType,
              restoredConnections: restoredConns,
              reassignedConnectionIds: updatedConns.map((c) => c.id),
            },
            actualInversePayload: {
              op: 'connection_type.delete',
              typeId: restoredType.id,
              reassignedToTypeId:
                updatedConns.length > 0 ? previousTypeForReassigned : undefined,
              deletedConnectionIds: restoredConns.map((c) => c.id),
            },
            broadcasts,
          };
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw new AppError(
              409,
              `Cannot ${verb}: a connection type named "${ct.name}" already exists`,
            );
          }
          throw err;
        }
      }

      case 'person_property_def.create': {
        const d = payload.def;
        try {
          const [inserted] = await this.db
            .insert(personPropertyDefs)
            .values({
              id: d.id,
              graphId,
              key: d.key,
              label: d.label,
              fieldType: d.fieldType,
              options: d.options ?? null,
              required: d.required,
              defaultValue: d.defaultValue ?? null,
              sortOrder: d.sortOrder,
            })
            .returning();
          if (!inserted) throw new AppError(500, 'Failed to restore person property');
          const created = mapPersonPropDef(inserted);
          const revision = await this.graphService.bumpRevision(graphId);
          return {
            revision,
            actualForwardPayload: { op: 'person_property_def.create', def: created },
            actualInversePayload: { op: 'person_property_def.delete', defId: created.id },
            broadcasts: [
              { event: 'person_property_def:created', payload: { revision, def: created } },
            ],
          };
        } catch (err) {
          if (isPgUniqueViolation(err)) {
            throw new AppError(
              409,
              `Cannot ${verb}: property key "${d.key}" already exists`,
            );
          }
          throw err;
        }
      }

      case 'person_property_def.update': {
        const [existing] = await this.db
          .select()
          .from(personPropertyDefs)
          .where(and(eq(personPropertyDefs.id, payload.defId), eq(personPropertyDefs.graphId, graphId)));
        if (!existing) {
          throw new AppError(409, `Cannot ${verb}: this property definition was deleted`);
        }

        const before = mapPersonPropDef(existing);
        const patch = payload.patch;
        const [updated] = await this.db
          .update(personPropertyDefs)
          .set({
            label: patch.label ?? existing.label,
            fieldType: patch.fieldType ?? existing.fieldType,
            options: patch.options !== undefined ? patch.options : existing.options,
            required: patch.required ?? existing.required,
            defaultValue: patch.defaultValue !== undefined ? patch.defaultValue : existing.defaultValue,
            sortOrder: patch.sortOrder ?? existing.sortOrder,
          })
          .where(and(eq(personPropertyDefs.id, payload.defId), eq(personPropertyDefs.graphId, graphId)))
          .returning();
        if (!updated) {
          throw new AppError(409, `Cannot ${verb}: this property definition was deleted`);
        }

        const after = mapPersonPropDef(updated);
        const inversePatch: typeof patch = {};
        if (patch.label !== undefined) inversePatch.label = before.label;
        if (patch.fieldType !== undefined) inversePatch.fieldType = before.fieldType;
        if (patch.options !== undefined) inversePatch.options = before.options ?? null;
        if (patch.required !== undefined) inversePatch.required = before.required;
        if (patch.defaultValue !== undefined) inversePatch.defaultValue = before.defaultValue ?? null;
        if (patch.sortOrder !== undefined) inversePatch.sortOrder = before.sortOrder;

        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: {
            op: 'person_property_def.update',
            defId: payload.defId,
            patch,
          },
          actualInversePayload: {
            op: 'person_property_def.update',
            defId: payload.defId,
            patch: inversePatch,
          },
          broadcasts: [
            { event: 'person_property_def:updated', payload: { revision, def: after } },
          ],
        };
      }

      case 'person_property_def.delete': {
        const [existing] = await this.db
          .select()
          .from(personPropertyDefs)
          .where(and(eq(personPropertyDefs.id, payload.defId), eq(personPropertyDefs.graphId, graphId)));
        if (!existing) {
          throw new AppError(409, `Cannot ${verb}: this property definition was already deleted`);
        }

        const before = mapPersonPropDef(existing);
        await this.db
          .delete(personPropertyDefs)
          .where(and(eq(personPropertyDefs.id, payload.defId), eq(personPropertyDefs.graphId, graphId)));

        const revision = await this.graphService.bumpRevision(graphId);
        return {
          revision,
          actualForwardPayload: { op: 'person_property_def.delete', defId: payload.defId },
          actualInversePayload: { op: 'person_property_def.create', def: before },
          broadcasts: [
            { event: 'person_property_def:deleted', payload: { revision, defId: payload.defId } },
          ],
        };
      }
    }
  }
}
