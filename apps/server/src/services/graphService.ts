import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import {
  type Connection,
  type ConnectionFieldPatch,
  type ConnectionType,
  type ConnectionTypeFieldPatch,
  type CreateConnectionInput,
  type CreateConnectionTypeInput,
  type CreateGraphInput,
  type CreatePersonInput,
  type CreatePersonPropertyDefInput,
  type DeleteConnectionTypeOptions,
  type GraphEventEntry,
  type GraphRole,
  type GraphSnapshot,
  type GraphSummary,
  type ImportGraphInput,
  type LinkAccess,
  type NodePositionUpdate,
  type Person,
  type PersonFieldPatch,
  type PersonPropertyDef,
  type PersonPropertyDefFieldPatch,
  type PropertyBag,
  type UpdateConnectionInput,
  type UpdateConnectionTypeInput,
  type UpdateGraphInput,
  type UpdatePersonInput,
  type UpdatePersonPropertyDefInput,
  GRAPH_ROLE_RANK,
  computePropertyDeltas,
  extractSnapshotData,
  validatePropertiesAgainstSchema,
} from '@connections/shared';
import type { AppDatabase } from '../db/index.js';
import {
  commentThreads,
  connectionTypes,
  connections,
  graphMembers,
  graphs,
  people,
  personPropertyDefs,
  workspaceMembers,
} from '../db/schema.js';
import { seedGraphStarterTypesAndProps } from '../db/seed.js';
import { AppError, isPgUniqueViolation } from './errors.js';
import {
  type MutationActor,
  insertGraphEvent,
  normalizeActor,
  saveAutomaticKeyframe,
  shouldSaveAutomaticKeyframe,
  toIso,
} from './eventRecorder.js';

const AVATAR_PALETTE = [
  '#6366f1',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
  '#ef4444',
  '#14b8a6',
  '#f97316',
  '#3b82f6',
];

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'graph';
}

function stableJsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function mapPerson(row: typeof people.$inferSelect): Person {
  return {
    id: row.id,
    graphId: row.graphId,
    name: row.name,
    description: row.description,
    avatarColor: row.avatarColor,
    avatarUrl: row.avatarUrl,
    tags: row.tags ?? [],
    properties: row.properties ?? {},
    x: row.x,
    y: row.y,
    pinned: row.pinned,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export function mapConnectionType(row: typeof connectionTypes.$inferSelect): ConnectionType {
  return {
    id: row.id,
    graphId: row.graphId,
    name: row.name,
    description: row.description,
    color: row.color,
    lineStyle: row.lineStyle,
    defaultDirection: row.defaultDirection,
    propertySchema: row.propertySchema ?? [],
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export function mapConnection(row: typeof connections.$inferSelect): Connection {
  return {
    id: row.id,
    graphId: row.graphId,
    sourcePersonId: row.sourcePersonId,
    targetPersonId: row.targetPersonId,
    typeId: row.typeId,
    direction: row.direction,
    description: row.description,
    properties: row.properties ?? {},
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export function mapPersonPropDef(row: typeof personPropertyDefs.$inferSelect): PersonPropertyDef {
  return {
    id: row.id,
    graphId: row.graphId,
    key: row.key,
    label: row.label,
    fieldType: row.fieldType,
    options: row.options ?? undefined,
    required: row.required,
    defaultValue: row.defaultValue ?? undefined,
    sortOrder: row.sortOrder,
  };
}

export class GraphService {
  constructor(private readonly db: AppDatabase) {}

  async bumpRevision(graphId: string): Promise<number> {
    const [updated] = await this.db
      .update(graphs)
      .set({
        revision: sql`${graphs.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(graphs.id, graphId))
      .returning({ revision: graphs.revision });

    if (!updated) {
      throw new AppError(404, 'Graph not found');
    }
    return Number(updated.revision);
  }

  private async maybeRecordKeyframe(
    graphId: string,
    revision: number,
    actor?: MutationActor,
    force = false,
  ): Promise<void> {
    if (!force && !shouldSaveAutomaticKeyframe(revision)) return;
    const snap = await this.getGraphById(graphId, 'owner');
    const normalized = normalizeActor(actor);
    await saveAutomaticKeyframe(
      this.db,
      graphId,
      revision,
      extractSnapshotData(snap),
      normalized.actorName,
    );
  }

  private async ensureGraphExists(graphId: string): Promise<typeof graphs.$inferSelect> {
    const [row] = await this.db.select().from(graphs).where(eq(graphs.id, graphId));
    if (!row) {
      throw new AppError(404, 'Graph not found');
    }
    return row;
  }

  async ensureDefaultGraph(): Promise<void> {
    const existing = await this.db.select({ id: graphs.id }).from(graphs).limit(1);
    if (existing.length > 0) return;

    await this.createGraph({
      name: 'Studio North Network',
      description: 'Sample collaborative people network — add people, custom connection types, and try auto-sort or physics mode.',
      slug: 'studio-north',
      seedStarterData: true,
    });
  }

  async listGraphs(options?: {
    userId?: string | null;
    scope?: 'all' | 'mine' | 'shared' | 'workspace';
    workspaceId?: string | null;
    authRequired?: boolean;
  }): Promise<GraphSummary[]> {
    const userId = options?.userId ?? null;
    const scope = options?.scope ?? 'all';
    const workspaceId = options?.workspaceId ?? null;
    const authRequired = options?.authRequired ?? false;

    const graphRows = await this.db.select().from(graphs).orderBy(desc(graphs.updatedAt));
    const peopleCounts = await this.db
      .select({ graphId: people.graphId, count: sql<number>`count(*)::int` })
      .from(people)
      .groupBy(people.graphId);
    const connCounts = await this.db
      .select({ graphId: connections.graphId, count: sql<number>`count(*)::int` })
      .from(connections)
      .groupBy(connections.graphId);

    const pMap = new Map(peopleCounts.map((r) => [r.graphId, Number(r.count)]));
    const cMap = new Map(connCounts.map((r) => [r.graphId, Number(r.count)]));

    const directRoleMap = new Map<string, GraphRole>();
    const wsRoleMap = new Map<string, GraphRole>();

    if (userId) {
      const directRows = await this.db
        .select({ graphId: graphMembers.graphId, role: graphMembers.role })
        .from(graphMembers)
        .where(eq(graphMembers.userId, userId));
      for (const r of directRows) {
        directRoleMap.set(r.graphId, r.role);
      }

      const wsRows = await this.db
        .select({ workspaceId: workspaceMembers.workspaceId, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, userId));
      for (const r of wsRows) {
        wsRoleMap.set(r.workspaceId, r.role === 'owner' ? 'owner' : 'editor');
      }
    }

    const results: GraphSummary[] = [];

    for (const g of graphRows) {
      const isOwner = Boolean(userId && g.ownerId === userId);
      const directRole = directRoleMap.get(g.id) ?? null;
      const wsRole = g.workspaceId ? (wsRoleMap.get(g.workspaceId) ?? null) : null;
      const isLegacyUnowned = !g.ownerId && g.linkAccess === 'edit' && !authRequired;

      let effectiveRole: GraphRole | null = null;
      if (isOwner) effectiveRole = 'owner';
      if (directRole && (!effectiveRole || GRAPH_ROLE_RANK[directRole] > GRAPH_ROLE_RANK[effectiveRole])) {
        effectiveRole = directRole;
      }
      if (wsRole && (!effectiveRole || GRAPH_ROLE_RANK[wsRole] > GRAPH_ROLE_RANK[effectiveRole])) {
        effectiveRole = wsRole;
      }
      if (!effectiveRole && isLegacyUnowned) {
        effectiveRole = 'owner';
      }

      // Only list graphs the user has an explicit relationship with, or legacy unowned graphs in local dev
      if (!effectiveRole) continue;

      if (scope === 'mine') {
        if (!isOwner && !(isLegacyUnowned && !userId)) continue;
      } else if (scope === 'shared') {
        if (!userId || isOwner || (!directRole && !wsRole)) continue;
      } else if (scope === 'workspace') {
        if (!workspaceId || g.workspaceId !== workspaceId) continue;
      }

      results.push({
        id: g.id,
        slug: g.slug,
        name: g.name,
        description: g.description,
        revision: Number(g.revision),
        ownerId: g.ownerId,
        workspaceId: g.workspaceId,
        linkAccess: g.linkAccess,
        currentUserRole: effectiveRole,
        peopleCount: pMap.get(g.id) ?? 0,
        connectionsCount: cMap.get(g.id) ?? 0,
        createdAt: toIso(g.createdAt),
        updatedAt: toIso(g.updatedAt),
      });
    }

    return results;
  }

  async createGraph(
    input: CreateGraphInput,
    options?: { ownerId?: string | null; skipSeed?: boolean },
  ): Promise<GraphSnapshot> {
    let slug = input.slug ? slugify(input.slug) : slugify(input.name);
    const existingSlug = await this.db
      .select({ id: graphs.id })
      .from(graphs)
      .where(eq(graphs.slug, slug));

    if (existingSlug.length > 0) {
      slug = `${slug}-${crypto.randomBytes(3).toString('hex')}`;
    }

    const ownerId = options?.ownerId ?? null;
    const linkAccess: LinkAccess = input.linkAccess ?? (ownerId ? 'private' : 'edit');

    const [created] = await this.db
      .insert(graphs)
      .values({
        name: input.name,
        description: input.description ?? '',
        slug,
        revision: 1,
        ownerId,
        workspaceId: input.workspaceId ?? null,
        linkAccess,
      })
      .returning();

    if (!created) {
      throw new AppError(500, 'Failed to create graph');
    }

    if (ownerId) {
      await this.db.insert(graphMembers).values({
        graphId: created.id,
        userId: ownerId,
        role: 'owner',
        invitedBy: ownerId,
      });
    }

    if (!options?.skipSeed) {
      await seedGraphStarterTypesAndProps(this.db, created.id, input.seedStarterData ?? true);
    }

    const snapshot = await this.getGraphById(created.id, 'owner');
    if (!options?.skipSeed) {
      await saveAutomaticKeyframe(
        this.db,
        created.id,
        snapshot.revision,
        extractSnapshotData(snapshot),
        'System',
      );
    }
    return snapshot;
  }

  async getGraphBySlug(slug: string, currentUserRole: GraphRole = 'owner'): Promise<GraphSnapshot> {
    const [graph] = await this.db.select().from(graphs).where(eq(graphs.slug, slug));
    if (!graph) {
      throw new AppError(404, `Graph "${slug}" not found`);
    }
    return this.assembleSnapshot(graph, currentUserRole);
  }

  async getGraphById(graphId: string, currentUserRole: GraphRole = 'owner'): Promise<GraphSnapshot> {
    const graph = await this.ensureGraphExists(graphId);
    return this.assembleSnapshot(graph, currentUserRole);
  }

  private async assembleSnapshot(
    graph: typeof graphs.$inferSelect,
    currentUserRole: GraphRole,
  ): Promise<GraphSnapshot> {
    const [peopleRows, connRows, typeRows, propDefRows] = await Promise.all([
      this.db.select().from(people).where(eq(people.graphId, graph.id)).orderBy(asc(people.createdAt)),
      this.db
        .select()
        .from(connections)
        .where(eq(connections.graphId, graph.id))
        .orderBy(asc(connections.createdAt)),
      this.db
        .select()
        .from(connectionTypes)
        .where(eq(connectionTypes.graphId, graph.id))
        .orderBy(asc(connectionTypes.createdAt)),
      this.db
        .select()
        .from(personPropertyDefs)
        .where(eq(personPropertyDefs.graphId, graph.id))
        .orderBy(asc(personPropertyDefs.sortOrder), asc(personPropertyDefs.key)),
    ]);

    return {
      id: graph.id,
      slug: graph.slug,
      name: graph.name,
      description: graph.description,
      revision: Number(graph.revision),
      ownerId: graph.ownerId,
      workspaceId: graph.workspaceId,
      linkAccess: graph.linkAccess,
      currentUserRole,
      createdAt: toIso(graph.createdAt),
      updatedAt: toIso(graph.updatedAt),
      people: peopleRows.map(mapPerson),
      connections: connRows.map(mapConnection),
      connectionTypes: typeRows.map(mapConnectionType),
      personPropertyDefs: propDefRows.map(mapPersonPropDef),
    };
  }

  async updateGraph(
    graphId: string,
    patch: UpdateGraphInput,
    actor?: MutationActor,
  ): Promise<{
    revision: number;
    name: string;
    description: string;
    updatedAt: string;
    event: GraphEventEntry;
  }> {
    const existing = await this.ensureGraphExists(graphId);
    const now = new Date();
    const [updated] = await this.db
      .update(graphs)
      .set({
        name: patch.name ?? existing.name,
        description: patch.description ?? existing.description,
        workspaceId: patch.workspaceId !== undefined ? patch.workspaceId : existing.workspaceId,
        revision: sql`${graphs.revision} + 1`,
        updatedAt: now,
      })
      .where(eq(graphs.id, graphId))
      .returning();

    if (!updated) throw new AppError(404, 'Graph not found');

    const revision = Number(updated.revision);
    const updatedAtIso = toIso(updated.updatedAt);
    const summary =
      patch.name !== undefined && patch.name !== existing.name
        ? `Renamed graph to "${updated.name}"`
        : 'Updated graph details';

    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'graph.update',
      summary,
      forwardPayload: {
        op: 'graph.update',
        name: updated.name,
        description: updated.description,
        workspaceId: updated.workspaceId,
        updatedAt: updatedAtIso,
      },
      inversePayload: {
        op: 'graph.update',
        name: existing.name,
        description: existing.description,
        workspaceId: existing.workspaceId,
        updatedAt: toIso(existing.updatedAt),
      },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return {
      revision,
      name: updated.name,
      description: updated.description,
      updatedAt: updatedAtIso,
      event,
    };
  }

  async deleteGraph(graphId: string): Promise<{ graphId: string }> {
    const [deleted] = await this.db
      .delete(graphs)
      .where(eq(graphs.id, graphId))
      .returning({ id: graphs.id });
    if (!deleted) {
      throw new AppError(404, 'Graph not found');
    }
    return { graphId: deleted.id };
  }

  async importGraph(
    graphId: string,
    payload: ImportGraphInput,
    actor?: MutationActor,
  ): Promise<GraphSnapshot> {
    const { snapshot } = await this.importGraphWithEvent(graphId, payload, actor);
    return snapshot;
  }

  async importGraphWithEvent(
    graphId: string,
    payload: ImportGraphInput,
    actor?: MutationActor,
  ): Promise<{ snapshot: GraphSnapshot; event: GraphEventEntry }> {
    const beforeSnapshot = await this.getGraphById(graphId, 'owner');
    const beforeData = extractSnapshotData(beforeSnapshot);

    // Clear existing entities for this graph
    await this.db.delete(connections).where(eq(connections.graphId, graphId));
    await this.db.delete(people).where(eq(people.graphId, graphId));
    await this.db.delete(connectionTypes).where(eq(connectionTypes.graphId, graphId));
    await this.db.delete(personPropertyDefs).where(eq(personPropertyDefs.graphId, graphId));

    if (payload.name || payload.description !== undefined) {
      await this.db
        .update(graphs)
        .set({
          ...(payload.name ? { name: payload.name } : {}),
          ...(payload.description !== undefined ? { description: payload.description } : {}),
        })
        .where(eq(graphs.id, graphId));
    }

    if (payload.personPropertyDefs.length > 0) {
      await this.db.insert(personPropertyDefs).values(
        payload.personPropertyDefs.map((def, idx) => ({
          graphId,
          key: def.key,
          label: def.label,
          fieldType: def.fieldType,
          options: def.options ?? null,
          required: def.required,
          defaultValue: def.defaultValue ?? null,
          sortOrder: def.sortOrder ?? idx,
        })),
      );
    }

    const typeIdMap = new Map<string, string>();
    for (const ct of payload.connectionTypes) {
      const [inserted] = await this.db
        .insert(connectionTypes)
        .values({
          graphId,
          name: ct.name,
          description: ct.description,
          color: ct.color,
          lineStyle: ct.lineStyle,
          defaultDirection: ct.defaultDirection,
          propertySchema: ct.propertySchema,
        })
        .returning({ id: connectionTypes.id });
      if (inserted) {
        typeIdMap.set(ct.id, inserted.id);
      }
    }

    const personIdMap = new Map<string, string>();
    for (const p of payload.people) {
      const [inserted] = await this.db
        .insert(people)
        .values({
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
        })
        .returning({ id: people.id });
      if (inserted) {
        personIdMap.set(p.id, inserted.id);
      }
    }

    for (const c of payload.connections) {
      const src = personIdMap.get(c.sourcePersonId);
      const tgt = personIdMap.get(c.targetPersonId);
      const tid = typeIdMap.get(c.typeId);
      if (!src || !tgt || !tid || src === tgt) continue;
      await this.db.insert(connections).values({
        graphId,
        sourcePersonId: src,
        targetPersonId: tgt,
        typeId: tid,
        direction: c.direction,
        description: c.description,
        properties: c.properties,
      });
    }

    const revision = await this.bumpRevision(graphId);
    const afterSnapshot = await this.getGraphById(graphId, 'owner');
    const afterData = extractSnapshotData(afterSnapshot);

    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'graph.import',
      summary: `Imported JSON (${afterSnapshot.people.length} people, ${afterSnapshot.connections.length} connections)`,
      forwardPayload: { op: 'graph.replace', snapshot: afterData },
      inversePayload: { op: 'graph.replace', snapshot: beforeData },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor, true);

    return { snapshot: afterSnapshot, event };
  }

  // ==================== People ====================

  async createPerson(
    graphId: string,
    input: CreatePersonInput,
    actor?: MutationActor,
  ): Promise<{ revision: number; person: Person; event: GraphEventEntry }> {
    await this.ensureGraphExists(graphId);

    const defs = await this.db
      .select()
      .from(personPropertyDefs)
      .where(eq(personPropertyDefs.graphId, graphId));

    const validation = validatePropertiesAgainstSchema(
      input.properties,
      defs.map(mapPersonPropDef),
      { applyDefaults: true },
    );
    if (!validation.valid) {
      throw new AppError(400, 'Invalid person properties', validation.errors);
    }

    const existingCountRes = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(people)
      .where(eq(people.graphId, graphId));
    const count = Number(existingCountRes[0]?.count ?? 0);

    // Golden-angle spiral fallback position when coordinates are not provided
    const angle = count * 2.39996;
    const radius = 80 + Math.sqrt(count) * 75;
    const defaultX = count === 0 ? 0 : Math.cos(angle) * radius;
    const defaultY = count === 0 ? 0 : Math.sin(angle) * radius;

    const color =
      input.avatarColor ?? AVATAR_PALETTE[count % AVATAR_PALETTE.length] ?? '#3b82f6';

    const [created] = await this.db
      .insert(people)
      .values({
        graphId,
        name: input.name,
        description: input.description ?? '',
        avatarColor: color,
        avatarUrl: input.avatarUrl ?? null,
        tags: input.tags ?? [],
        properties: validation.sanitized,
        x: input.x ?? defaultX,
        y: input.y ?? defaultY,
        pinned: input.pinned ?? false,
      })
      .returning();

    if (!created) throw new AppError(500, 'Failed to create person');

    const person = mapPerson(created);
    const revision = await this.bumpRevision(graphId);
    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'person.create',
      summary: `Added person "${person.name}"`,
      forwardPayload: { op: 'person.create', person },
      inversePayload: { op: 'person.delete', personId: person.id, deletedConnectionIds: [] },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return { revision, person, event };
  }

  async updatePerson(
    graphId: string,
    personId: string,
    patch: UpdatePersonInput,
    actor?: MutationActor,
  ): Promise<{ revision: number; person: Person; event: GraphEventEntry }> {
    const [existing] = await this.db
      .select()
      .from(people)
      .where(and(eq(people.id, personId), eq(people.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Person not found');
    }

    const beforePerson = mapPerson(existing);

    let nextProperties: PropertyBag = existing.properties ?? {};
    if (patch.properties !== undefined) {
      const merged: PropertyBag = { ...nextProperties };
      for (const [k, v] of Object.entries(patch.properties)) {
        if (v === undefined) {
          delete merged[k];
        } else {
          merged[k] = v;
        }
      }

      const defs = await this.db
        .select()
        .from(personPropertyDefs)
        .where(eq(personPropertyDefs.graphId, graphId));

      const validation = validatePropertiesAgainstSchema(merged, defs.map(mapPersonPropDef));
      if (!validation.valid) {
        throw new AppError(400, 'Invalid person properties', validation.errors);
      }
      nextProperties = validation.sanitized;
    }

    const [updated] = await this.db
      .update(people)
      .set({
        name: patch.name ?? existing.name,
        description: patch.description ?? existing.description,
        avatarColor: patch.avatarColor ?? existing.avatarColor,
        avatarUrl: patch.avatarUrl !== undefined ? patch.avatarUrl : existing.avatarUrl,
        tags: patch.tags ?? existing.tags,
        properties: nextProperties,
        x: patch.x ?? existing.x,
        y: patch.y ?? existing.y,
        pinned: patch.pinned ?? existing.pinned,
        updatedAt: new Date(),
      })
      .where(and(eq(people.id, personId), eq(people.graphId, graphId)))
      .returning();

    if (!updated) throw new AppError(404, 'Person not found');

    const afterPerson = mapPerson(updated);
    const forwardPatch: PersonFieldPatch = { updatedAt: afterPerson.updatedAt };
    const inversePatch: PersonFieldPatch = { updatedAt: beforePerson.updatedAt };

    if (beforePerson.name !== afterPerson.name) {
      forwardPatch.name = afterPerson.name;
      inversePatch.name = beforePerson.name;
    }
    if (beforePerson.description !== afterPerson.description) {
      forwardPatch.description = afterPerson.description;
      inversePatch.description = beforePerson.description;
    }
    if (beforePerson.avatarColor !== afterPerson.avatarColor) {
      forwardPatch.avatarColor = afterPerson.avatarColor;
      inversePatch.avatarColor = beforePerson.avatarColor;
    }
    if (beforePerson.avatarUrl !== afterPerson.avatarUrl) {
      forwardPatch.avatarUrl = afterPerson.avatarUrl;
      inversePatch.avatarUrl = beforePerson.avatarUrl;
    }
    if (!stableJsonEqual(beforePerson.tags, afterPerson.tags)) {
      forwardPatch.tags = afterPerson.tags;
      inversePatch.tags = beforePerson.tags;
    }
    const propDelta = computePropertyDeltas(beforePerson.properties, afterPerson.properties);
    if (propDelta.changed) {
      forwardPatch.propertyChanges = propDelta.forward;
      inversePatch.propertyChanges = propDelta.inverse;
    }
    if (beforePerson.x !== afterPerson.x) {
      forwardPatch.x = afterPerson.x;
      inversePatch.x = beforePerson.x;
    }
    if (beforePerson.y !== afterPerson.y) {
      forwardPatch.y = afterPerson.y;
      inversePatch.y = beforePerson.y;
    }
    if (beforePerson.pinned !== afterPerson.pinned) {
      forwardPatch.pinned = afterPerson.pinned;
      inversePatch.pinned = beforePerson.pinned;
    }

    let summary = `Updated "${afterPerson.name}"`;
    if (forwardPatch.name && Object.keys(forwardPatch).length === 2) {
      summary = `Renamed "${beforePerson.name}" to "${afterPerson.name}"`;
    } else if (forwardPatch.pinned !== undefined && Object.keys(forwardPatch).length === 2) {
      summary = forwardPatch.pinned
        ? `Pinned "${afterPerson.name}"`
        : `Unpinned "${afterPerson.name}"`;
    } else if (forwardPatch.tags && Object.keys(forwardPatch).length === 2) {
      summary = `Updated tags on "${afterPerson.name}"`;
    }

    const revision = await this.bumpRevision(graphId);
    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'person.update',
      summary,
      forwardPayload: { op: 'person.update', personId, patch: forwardPatch },
      inversePayload: { op: 'person.update', personId, patch: inversePatch },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return { revision, person: afterPerson, event };
  }

  async deletePerson(
    graphId: string,
    personId: string,
    actor?: MutationActor,
  ): Promise<{
    revision: number;
    personId: string;
    deletedConnectionIds: string[];
    deletedThreadIds: string[];
    event: GraphEventEntry;
  }> {
    const [existingRow] = await this.db
      .select()
      .from(people)
      .where(and(eq(people.id, personId), eq(people.graphId, graphId)));
    if (!existingRow) {
      throw new AppError(404, 'Person not found');
    }

    const relatedRows = await this.db
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.graphId, graphId),
          or(
            eq(connections.sourcePersonId, personId),
            eq(connections.targetPersonId, personId),
          ),
        ),
      );

    const existingPerson = mapPerson(existingRow);
    const relatedConnections = relatedRows.map(mapConnection);
    const deletedConnectionIds = relatedConnections.map((c) => c.id);

    const cascadedThreads = await this.db
      .select({ id: commentThreads.id })
      .from(commentThreads)
      .where(
        and(
          eq(commentThreads.graphId, graphId),
          deletedConnectionIds.length > 0
            ? or(
                eq(commentThreads.personId, personId),
                inArray(commentThreads.connectionId, deletedConnectionIds),
              )
            : eq(commentThreads.personId, personId),
        ),
      );
    const deletedThreadIds = cascadedThreads.map((t) => t.id);

    const [deleted] = await this.db
      .delete(people)
      .where(and(eq(people.id, personId), eq(people.graphId, graphId)))
      .returning({ id: people.id });

    if (!deleted) {
      throw new AppError(404, 'Person not found');
    }

    const revision = await this.bumpRevision(graphId);
    const summary =
      deletedConnectionIds.length > 0
        ? `Deleted person "${existingPerson.name}" and ${deletedConnectionIds.length} ${deletedConnectionIds.length === 1 ? 'connection' : 'connections'}`
        : `Deleted person "${existingPerson.name}"`;

    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'person.delete',
      summary,
      forwardPayload: {
        op: 'person.delete',
        personId: deleted.id,
        deletedConnectionIds,
      },
      inversePayload: {
        op: 'person.restore',
        person: existingPerson,
        connections: relatedConnections,
      },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return {
      revision,
      personId: deleted.id,
      deletedConnectionIds,
      deletedThreadIds,
      event,
    };
  }

  async commitNodePositions(
    graphId: string,
    positions: NodePositionUpdate[],
    actor?: MutationActor,
  ): Promise<{ revision: number; positions: NodePositionUpdate[]; event: GraphEventEntry }> {
    await this.ensureGraphExists(graphId);
    const now = new Date();
    const nowIso = now.toISOString();

    const targetIds = Array.from(new Set(positions.map((p) => p.id)));
    const existingRows =
      targetIds.length > 0
        ? await this.db
            .select({
              id: people.id,
              name: people.name,
              x: people.x,
              y: people.y,
              pinned: people.pinned,
              updatedAt: people.updatedAt,
            })
            .from(people)
            .where(and(eq(people.graphId, graphId), inArray(people.id, targetIds)))
        : [];
    const existingMap = new Map(existingRows.map((r) => [r.id, r]));

    const committed: NodePositionUpdate[] = [];
    const previousPositions: NodePositionUpdate[] = [];

    for (const pos of positions) {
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
        previousPositions.push({
          id: prev.id,
          x: prev.x,
          y: prev.y,
          pinned: prev.pinned,
        });
      }
    }

    const revision = await this.bumpRevision(graphId);
    const prevUpdatedAt = existingRows[0] ? toIso(existingRows[0].updatedAt) : nowIso;
    const summary =
      committed.length === 1
        ? `Moved "${existingMap.get(committed[0]!.id)?.name ?? 'person'}"`
        : `Moved ${committed.length} people`;

    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'nodes.positions',
      summary,
      forwardPayload: { op: 'nodes.positions', positions: committed, updatedAt: nowIso },
      inversePayload: {
        op: 'nodes.positions',
        positions: previousPositions,
        updatedAt: prevUpdatedAt,
      },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return { revision, positions: committed, event };
  }

  // ==================== Connection Types ====================

  async createConnectionType(
    graphId: string,
    input: CreateConnectionTypeInput,
    actor?: MutationActor,
  ): Promise<{ revision: number; connectionType: ConnectionType; event: GraphEventEntry }> {
    await this.ensureGraphExists(graphId);
    this.assertUniquePropertyKeys(input.propertySchema);

    try {
      const [created] = await this.db
        .insert(connectionTypes)
        .values({
          graphId,
          name: input.name,
          description: input.description ?? '',
          color: input.color,
          lineStyle: input.lineStyle,
          defaultDirection: input.defaultDirection,
          propertySchema: input.propertySchema,
        })
        .returning();

      if (!created) throw new AppError(500, 'Failed to create connection type');

      const ct = mapConnectionType(created);
      const revision = await this.bumpRevision(graphId);
      const event = await insertGraphEvent(this.db, {
        graphId,
        revision,
        actor,
        eventType: 'connection_type.create',
        summary: `Created connection type "${ct.name}"`,
        forwardPayload: { op: 'connection_type.create', connectionType: ct },
        inversePayload: {
          op: 'connection_type.delete',
          typeId: ct.id,
          deletedConnectionIds: [],
        },
      });
      await this.maybeRecordKeyframe(graphId, revision, actor);

      return { revision, connectionType: ct, event };
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(409, `Connection type "${input.name}" already exists in this graph`);
      }
      throw err;
    }
  }

  async updateConnectionType(
    graphId: string,
    typeId: string,
    patch: UpdateConnectionTypeInput,
    actor?: MutationActor,
  ): Promise<{ revision: number; connectionType: ConnectionType; event: GraphEventEntry }> {
    const [existing] = await this.db
      .select()
      .from(connectionTypes)
      .where(and(eq(connectionTypes.id, typeId), eq(connectionTypes.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Connection type not found');
    }

    if (patch.propertySchema) {
      this.assertUniquePropertyKeys(patch.propertySchema);
    }

    const beforeType = mapConnectionType(existing);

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
          updatedAt: new Date(),
        })
        .where(and(eq(connectionTypes.id, typeId), eq(connectionTypes.graphId, graphId)))
        .returning();

      if (!updated) throw new AppError(404, 'Connection type not found');

      const afterType = mapConnectionType(updated);
      const forwardPatch: ConnectionTypeFieldPatch = { updatedAt: afterType.updatedAt };
      const inversePatch: ConnectionTypeFieldPatch = { updatedAt: beforeType.updatedAt };

      if (beforeType.name !== afterType.name) {
        forwardPatch.name = afterType.name;
        inversePatch.name = beforeType.name;
      }
      if (beforeType.description !== afterType.description) {
        forwardPatch.description = afterType.description;
        inversePatch.description = beforeType.description;
      }
      if (beforeType.color !== afterType.color) {
        forwardPatch.color = afterType.color;
        inversePatch.color = beforeType.color;
      }
      if (beforeType.lineStyle !== afterType.lineStyle) {
        forwardPatch.lineStyle = afterType.lineStyle;
        inversePatch.lineStyle = beforeType.lineStyle;
      }
      if (beforeType.defaultDirection !== afterType.defaultDirection) {
        forwardPatch.defaultDirection = afterType.defaultDirection;
        inversePatch.defaultDirection = beforeType.defaultDirection;
      }
      if (!stableJsonEqual(beforeType.propertySchema, afterType.propertySchema)) {
        forwardPatch.propertySchema = afterType.propertySchema;
        inversePatch.propertySchema = beforeType.propertySchema;
      }

      const revision = await this.bumpRevision(graphId);
      const event = await insertGraphEvent(this.db, {
        graphId,
        revision,
        actor,
        eventType: 'connection_type.update',
        summary: `Updated connection type "${afterType.name}"`,
        forwardPayload: { op: 'connection_type.update', typeId, patch: forwardPatch },
        inversePayload: { op: 'connection_type.update', typeId, patch: inversePatch },
      });
      await this.maybeRecordKeyframe(graphId, revision, actor);

      return { revision, connectionType: afterType, event };
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(409, `Connection type "${patch.name}" already exists in this graph`);
      }
      throw err;
    }
  }

  async deleteConnectionType(
    graphId: string,
    typeId: string,
    options?: DeleteConnectionTypeOptions,
    actor?: MutationActor,
  ): Promise<{
    revision: number;
    typeId: string;
    reassignedToTypeId?: string;
    deletedConnectionIds: string[];
    deletedThreadIds: string[];
    event: GraphEventEntry;
  }> {
    const [existing] = await this.db
      .select()
      .from(connectionTypes)
      .where(and(eq(connectionTypes.id, typeId), eq(connectionTypes.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Connection type not found');
    }

    const existingType = mapConnectionType(existing);
    const dependentRows = await this.db
      .select()
      .from(connections)
      .where(and(eq(connections.graphId, graphId), eq(connections.typeId, typeId)));
    const dependentMapped = dependentRows.map(mapConnection);

    let deletedConnectionIds: string[] = [];
    let deletedThreadIds: string[] = [];
    let restoredConnections: Connection[] = [];
    let reassignedConnectionIds: string[] = [];
    let reassignedToTypeId: string | undefined;

    if (dependentMapped.length > 0) {
      if (options?.reassignToTypeId) {
        if (options.reassignToTypeId === typeId) {
          throw new AppError(400, 'Cannot reassign connections to the same type being deleted');
        }
        const [targetType] = await this.db
          .select({ id: connectionTypes.id })
          .from(connectionTypes)
          .where(
            and(
              eq(connectionTypes.id, options.reassignToTypeId),
              eq(connectionTypes.graphId, graphId),
            ),
          );
        if (!targetType) {
          throw new AppError(404, 'Target reassignment connection type not found');
        }

        await this.db
          .update(connections)
          .set({ typeId: options.reassignToTypeId, updatedAt: new Date() })
          .where(and(eq(connections.graphId, graphId), eq(connections.typeId, typeId)));
        reassignedToTypeId = options.reassignToTypeId;
        reassignedConnectionIds = dependentMapped.map((c) => c.id);
      } else if (options?.deleteConnections) {
        const dependentIds = dependentMapped.map((c) => c.id);
        const cascadedThreads =
          dependentIds.length > 0
            ? await this.db
                .select({ id: commentThreads.id })
                .from(commentThreads)
                .where(
                  and(
                    eq(commentThreads.graphId, graphId),
                    inArray(commentThreads.connectionId, dependentIds),
                  ),
                )
            : [];
        deletedThreadIds = cascadedThreads.map((t) => t.id);

        const removed = await this.db
          .delete(connections)
          .where(and(eq(connections.graphId, graphId), eq(connections.typeId, typeId)))
          .returning({ id: connections.id });
        deletedConnectionIds = removed.map((r) => r.id);
        restoredConnections = dependentMapped;
      } else {
        throw new AppError(
          409,
          `This type is used by ${dependentMapped.length} connection(s). Reassign them or delete them along with the type.`,
        );
      }
    }

    await this.db
      .delete(connectionTypes)
      .where(and(eq(connectionTypes.id, typeId), eq(connectionTypes.graphId, graphId)));

    const revision = await this.bumpRevision(graphId);
    let summary = `Deleted connection type "${existingType.name}"`;
    if (reassignedConnectionIds.length > 0) {
      summary += ` (reassigned ${reassignedConnectionIds.length} ${reassignedConnectionIds.length === 1 ? 'connection' : 'connections'})`;
    } else if (deletedConnectionIds.length > 0) {
      summary += ` and ${deletedConnectionIds.length} ${deletedConnectionIds.length === 1 ? 'connection' : 'connections'}`;
    }

    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'connection_type.delete',
      summary,
      forwardPayload: {
        op: 'connection_type.delete',
        typeId,
        reassignedToTypeId,
        deletedConnectionIds,
      },
      inversePayload: {
        op: 'connection_type.restore',
        connectionType: existingType,
        restoredConnections,
        reassignedConnectionIds,
      },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return {
      revision,
      typeId,
      reassignedToTypeId,
      deletedConnectionIds,
      deletedThreadIds,
      event,
    };
  }

  private assertUniquePropertyKeys(defs: Array<{ key: string }>): void {
    const seen = new Set<string>();
    for (const def of defs) {
      const normalized = def.key.toLowerCase();
      if (seen.has(normalized)) {
        throw new AppError(400, `Duplicate property key "${def.key}"`);
      }
      seen.add(normalized);
    }
  }

  // ==================== Connections ====================

  async createConnection(
    graphId: string,
    input: CreateConnectionInput,
    actor?: MutationActor,
  ): Promise<{ revision: number; connection: Connection; event: GraphEventEntry }> {
    await this.ensureGraphExists(graphId);

    const [source] = await this.db
      .select({ id: people.id, name: people.name })
      .from(people)
      .where(and(eq(people.id, input.sourcePersonId), eq(people.graphId, graphId)));
    const [target] = await this.db
      .select({ id: people.id, name: people.name })
      .from(people)
      .where(and(eq(people.id, input.targetPersonId), eq(people.graphId, graphId)));
    if (!source || !target) {
      throw new AppError(404, 'Source or target person not found in this graph');
    }

    const [connType] = await this.db
      .select()
      .from(connectionTypes)
      .where(and(eq(connectionTypes.id, input.typeId), eq(connectionTypes.graphId, graphId)));
    if (!connType) {
      throw new AppError(404, 'Connection type not found in this graph');
    }

    const validation = validatePropertiesAgainstSchema(
      input.properties,
      connType.propertySchema ?? [],
      { applyDefaults: true },
    );
    if (!validation.valid) {
      throw new AppError(400, 'Invalid connection properties', validation.errors);
    }

    const [created] = await this.db
      .insert(connections)
      .values({
        graphId,
        sourcePersonId: input.sourcePersonId,
        targetPersonId: input.targetPersonId,
        typeId: input.typeId,
        direction: input.direction ?? connType.defaultDirection,
        description: input.description ?? '',
        properties: validation.sanitized,
      })
      .returning();

    if (!created) throw new AppError(500, 'Failed to create connection');

    const conn = mapConnection(created);
    const revision = await this.bumpRevision(graphId);
    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'connection.create',
      summary: `Connected "${source.name}" and "${target.name}" (${connType.name})`,
      forwardPayload: { op: 'connection.create', connection: conn },
      inversePayload: { op: 'connection.delete', connectionId: conn.id },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return { revision, connection: conn, event };
  }

  async updateConnection(
    graphId: string,
    connectionId: string,
    patch: UpdateConnectionInput,
    actor?: MutationActor,
  ): Promise<{ revision: number; connection: Connection; event: GraphEventEntry }> {
    const [existing] = await this.db
      .select()
      .from(connections)
      .where(and(eq(connections.id, connectionId), eq(connections.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Connection not found');
    }

    const beforeConn = mapConnection(existing);
    const nextSource = patch.sourcePersonId ?? existing.sourcePersonId;
    const nextTarget = patch.targetPersonId ?? existing.targetPersonId;
    if (nextSource === nextTarget) {
      throw new AppError(400, 'A person cannot be connected to themselves');
    }

    const nextTypeId = patch.typeId ?? existing.typeId;
    const [connType] = await this.db
      .select()
      .from(connectionTypes)
      .where(and(eq(connectionTypes.id, nextTypeId), eq(connectionTypes.graphId, graphId)));
    if (!connType) {
      throw new AppError(404, 'Connection type not found');
    }

    let nextProperties: PropertyBag = existing.properties ?? {};
    if (patch.properties !== undefined || patch.typeId !== undefined) {
      const merged: PropertyBag = { ...nextProperties };
      if (patch.properties) {
        for (const [k, v] of Object.entries(patch.properties)) {
          if (v === undefined) {
            delete merged[k];
          } else {
            merged[k] = v;
          }
        }
      }
      const validation = validatePropertiesAgainstSchema(
        merged,
        connType.propertySchema ?? [],
        { applyDefaults: patch.typeId !== undefined },
      );
      if (!validation.valid) {
        throw new AppError(400, 'Invalid connection properties', validation.errors);
      }
      nextProperties = validation.sanitized;
    }

    const [updated] = await this.db
      .update(connections)
      .set({
        sourcePersonId: nextSource,
        targetPersonId: nextTarget,
        typeId: nextTypeId,
        direction: patch.direction ?? existing.direction,
        description: patch.description ?? existing.description,
        properties: nextProperties,
        updatedAt: new Date(),
      })
      .where(and(eq(connections.id, connectionId), eq(connections.graphId, graphId)))
      .returning();

    if (!updated) throw new AppError(404, 'Connection not found');

    const afterConn = mapConnection(updated);
    const forwardPatch: ConnectionFieldPatch = { updatedAt: afterConn.updatedAt };
    const inversePatch: ConnectionFieldPatch = { updatedAt: beforeConn.updatedAt };

    if (beforeConn.sourcePersonId !== afterConn.sourcePersonId) {
      forwardPatch.sourcePersonId = afterConn.sourcePersonId;
      inversePatch.sourcePersonId = beforeConn.sourcePersonId;
    }
    if (beforeConn.targetPersonId !== afterConn.targetPersonId) {
      forwardPatch.targetPersonId = afterConn.targetPersonId;
      inversePatch.targetPersonId = beforeConn.targetPersonId;
    }
    if (beforeConn.typeId !== afterConn.typeId) {
      forwardPatch.typeId = afterConn.typeId;
      inversePatch.typeId = beforeConn.typeId;
    }
    if (beforeConn.direction !== afterConn.direction) {
      forwardPatch.direction = afterConn.direction;
      inversePatch.direction = beforeConn.direction;
    }
    if (beforeConn.description !== afterConn.description) {
      forwardPatch.description = afterConn.description;
      inversePatch.description = beforeConn.description;
    }
    const propDelta = computePropertyDeltas(beforeConn.properties, afterConn.properties);
    if (propDelta.changed) {
      forwardPatch.propertyChanges = propDelta.forward;
      inversePatch.propertyChanges = propDelta.inverse;
    }

    const revision = await this.bumpRevision(graphId);
    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'connection.update',
      summary: `Updated "${connType.name}" connection`,
      forwardPayload: { op: 'connection.update', connectionId, patch: forwardPatch },
      inversePayload: { op: 'connection.update', connectionId, patch: inversePatch },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return { revision, connection: afterConn, event };
  }

  async deleteConnection(
    graphId: string,
    connectionId: string,
    actor?: MutationActor,
  ): Promise<{
    revision: number;
    connectionId: string;
    deletedThreadIds: string[];
    event: GraphEventEntry;
  }> {
    const [existing] = await this.db
      .select()
      .from(connections)
      .where(and(eq(connections.id, connectionId), eq(connections.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Connection not found');
    }

    const existingConn = mapConnection(existing);
    const endpointRows = await this.db
      .select({ id: people.id, name: people.name })
      .from(people)
      .where(
        and(
          eq(people.graphId, graphId),
          inArray(people.id, [existing.sourcePersonId, existing.targetPersonId]),
        ),
      );
    const nameMap = new Map(endpointRows.map((p) => [p.id, p.name]));
    const srcName = nameMap.get(existing.sourcePersonId);
    const tgtName = nameMap.get(existing.targetPersonId);

    const cascadedThreads = await this.db
      .select({ id: commentThreads.id })
      .from(commentThreads)
      .where(and(eq(commentThreads.graphId, graphId), eq(commentThreads.connectionId, connectionId)));
    const deletedThreadIds = cascadedThreads.map((t) => t.id);

    const [deleted] = await this.db
      .delete(connections)
      .where(and(eq(connections.id, connectionId), eq(connections.graphId, graphId)))
      .returning({ id: connections.id });

    if (!deleted) {
      throw new AppError(404, 'Connection not found');
    }

    const revision = await this.bumpRevision(graphId);
    const summary =
      srcName && tgtName
        ? `Removed connection between "${srcName}" and "${tgtName}"`
        : 'Removed connection';

    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'connection.delete',
      summary,
      forwardPayload: { op: 'connection.delete', connectionId: deleted.id },
      inversePayload: { op: 'connection.create', connection: existingConn },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return { revision, connectionId: deleted.id, deletedThreadIds, event };
  }

  // ==================== Person Property Definitions ====================

  async createPersonPropertyDef(
    graphId: string,
    input: CreatePersonPropertyDefInput,
    actor?: MutationActor,
  ): Promise<{ revision: number; def: PersonPropertyDef; event: GraphEventEntry }> {
    await this.ensureGraphExists(graphId);
    try {
      const [created] = await this.db
        .insert(personPropertyDefs)
        .values({
          graphId,
          key: input.key,
          label: input.label,
          fieldType: input.fieldType,
          options: input.options ?? null,
          required: input.required ?? false,
          defaultValue: input.defaultValue ?? null,
          sortOrder: input.sortOrder ?? 0,
        })
        .returning();

      if (!created) throw new AppError(500, 'Failed to create person property definition');

      const def = mapPersonPropDef(created);
      const revision = await this.bumpRevision(graphId);
      const event = await insertGraphEvent(this.db, {
        graphId,
        revision,
        actor,
        eventType: 'person_property_def.create',
        summary: `Added person property "${def.label}"`,
        forwardPayload: { op: 'person_property_def.create', def },
        inversePayload: { op: 'person_property_def.delete', defId: def.id },
      });
      await this.maybeRecordKeyframe(graphId, revision, actor);

      return { revision, def, event };
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(409, `Person property key "${input.key}" already exists`);
      }
      throw err;
    }
  }

  async updatePersonPropertyDef(
    graphId: string,
    defId: string,
    patch: UpdatePersonPropertyDefInput,
    actor?: MutationActor,
  ): Promise<{ revision: number; def: PersonPropertyDef; event: GraphEventEntry }> {
    const [existing] = await this.db
      .select()
      .from(personPropertyDefs)
      .where(and(eq(personPropertyDefs.id, defId), eq(personPropertyDefs.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Person property definition not found');
    }

    const beforeDef = mapPersonPropDef(existing);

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
      .where(and(eq(personPropertyDefs.id, defId), eq(personPropertyDefs.graphId, graphId)))
      .returning();

    if (!updated) throw new AppError(404, 'Person property definition not found');

    const afterDef = mapPersonPropDef(updated);
    const forwardPatch: PersonPropertyDefFieldPatch = {};
    const inversePatch: PersonPropertyDefFieldPatch = {};

    if (beforeDef.label !== afterDef.label) {
      forwardPatch.label = afterDef.label;
      inversePatch.label = beforeDef.label;
    }
    if (beforeDef.fieldType !== afterDef.fieldType) {
      forwardPatch.fieldType = afterDef.fieldType;
      inversePatch.fieldType = beforeDef.fieldType;
    }
    if (!stableJsonEqual(beforeDef.options ?? null, afterDef.options ?? null)) {
      forwardPatch.options = afterDef.options ?? null;
      inversePatch.options = beforeDef.options ?? null;
    }
    if (beforeDef.required !== afterDef.required) {
      forwardPatch.required = afterDef.required;
      inversePatch.required = beforeDef.required;
    }
    if (!stableJsonEqual(beforeDef.defaultValue ?? null, afterDef.defaultValue ?? null)) {
      forwardPatch.defaultValue = afterDef.defaultValue ?? null;
      inversePatch.defaultValue = beforeDef.defaultValue ?? null;
    }
    if (beforeDef.sortOrder !== afterDef.sortOrder) {
      forwardPatch.sortOrder = afterDef.sortOrder;
      inversePatch.sortOrder = beforeDef.sortOrder;
    }

    const revision = await this.bumpRevision(graphId);
    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'person_property_def.update',
      summary: `Updated person property "${afterDef.label}"`,
      forwardPayload: { op: 'person_property_def.update', defId, patch: forwardPatch },
      inversePayload: { op: 'person_property_def.update', defId, patch: inversePatch },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return { revision, def: afterDef, event };
  }

  async deletePersonPropertyDef(
    graphId: string,
    defId: string,
    actor?: MutationActor,
  ): Promise<{ revision: number; defId: string; event: GraphEventEntry }> {
    const [existing] = await this.db
      .select()
      .from(personPropertyDefs)
      .where(and(eq(personPropertyDefs.id, defId), eq(personPropertyDefs.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Person property definition not found');
    }

    const existingDef = mapPersonPropDef(existing);

    const [deleted] = await this.db
      .delete(personPropertyDefs)
      .where(and(eq(personPropertyDefs.id, defId), eq(personPropertyDefs.graphId, graphId)))
      .returning({ id: personPropertyDefs.id });

    if (!deleted) {
      throw new AppError(404, 'Person property definition not found');
    }

    const revision = await this.bumpRevision(graphId);
    const event = await insertGraphEvent(this.db, {
      graphId,
      revision,
      actor,
      eventType: 'person_property_def.delete',
      summary: `Deleted person property "${existingDef.label}"`,
      forwardPayload: { op: 'person_property_def.delete', defId: deleted.id },
      inversePayload: { op: 'person_property_def.create', def: existingDef },
    });
    await this.maybeRecordKeyframe(graphId, revision, actor);

    return { revision, defId: deleted.id, event };
  }
}
