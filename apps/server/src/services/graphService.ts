import crypto from 'node:crypto';
import { and, asc, desc, eq, or, sql } from 'drizzle-orm';
import {
  type Connection,
  type ConnectionType,
  type CreateConnectionInput,
  type CreateConnectionTypeInput,
  type CreateGraphInput,
  type CreatePersonInput,
  type CreatePersonPropertyDefInput,
  type DeleteConnectionTypeOptions,
  type GraphRole,
  type GraphSnapshot,
  type GraphSummary,
  type ImportGraphInput,
  type LinkAccess,
  type NodePositionUpdate,
  type Person,
  type PersonPropertyDef,
  type PropertyBag,
  type UpdateConnectionInput,
  type UpdateConnectionTypeInput,
  type UpdateGraphInput,
  type UpdatePersonInput,
  type UpdatePersonPropertyDefInput,
  GRAPH_ROLE_RANK,
  validatePropertiesAgainstSchema,
} from '@connections/shared';
import type { AppDatabase } from '../db/index.js';
import {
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

function toIso(d: Date | string): string {
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function mapPerson(row: typeof people.$inferSelect): Person {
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

function mapConnectionType(row: typeof connectionTypes.$inferSelect): ConnectionType {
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

function mapConnection(row: typeof connections.$inferSelect): Connection {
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

function mapPersonPropDef(row: typeof personPropertyDefs.$inferSelect): PersonPropertyDef {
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

  private async bumpRevision(graphId: string): Promise<number> {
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
    options?: { ownerId?: string | null },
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

    await seedGraphStarterTypesAndProps(this.db, created.id, input.seedStarterData ?? true);
    return this.getGraphById(created.id, 'owner');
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
  ): Promise<{ revision: number; name: string; description: string; updatedAt: string }> {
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

    return {
      revision: Number(updated.revision),
      name: updated.name,
      description: updated.description,
      updatedAt: toIso(updated.updatedAt),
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

  async importGraph(graphId: string, payload: ImportGraphInput): Promise<GraphSnapshot> {
    await this.ensureGraphExists(graphId);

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

    await this.bumpRevision(graphId);
    return this.getGraphById(graphId);
  }

  // ==================== People ====================

  async createPerson(
    graphId: string,
    input: CreatePersonInput,
  ): Promise<{ revision: number; person: Person }> {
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

    const revision = await this.bumpRevision(graphId);
    return { revision, person: mapPerson(created) };
  }

  async updatePerson(
    graphId: string,
    personId: string,
    patch: UpdatePersonInput,
  ): Promise<{ revision: number; person: Person }> {
    const [existing] = await this.db
      .select()
      .from(people)
      .where(and(eq(people.id, personId), eq(people.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Person not found');
    }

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

    const revision = await this.bumpRevision(graphId);
    return { revision, person: mapPerson(updated) };
  }

  async deletePerson(
    graphId: string,
    personId: string,
  ): Promise<{ revision: number; personId: string; deletedConnectionIds: string[] }> {
    const related = await this.db
      .select({ id: connections.id })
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

    const [deleted] = await this.db
      .delete(people)
      .where(and(eq(people.id, personId), eq(people.graphId, graphId)))
      .returning({ id: people.id });

    if (!deleted) {
      throw new AppError(404, 'Person not found');
    }

    const revision = await this.bumpRevision(graphId);
    return {
      revision,
      personId: deleted.id,
      deletedConnectionIds: related.map((r) => r.id),
    };
  }

  async commitNodePositions(
    graphId: string,
    positions: NodePositionUpdate[],
  ): Promise<{ revision: number; positions: NodePositionUpdate[] }> {
    await this.ensureGraphExists(graphId);
    const now = new Date();
    const committed: NodePositionUpdate[] = [];

    for (const pos of positions) {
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
      }
    }

    const revision = await this.bumpRevision(graphId);
    return { revision, positions: committed };
  }

  // ==================== Connection Types ====================

  async createConnectionType(
    graphId: string,
    input: CreateConnectionTypeInput,
  ): Promise<{ revision: number; connectionType: ConnectionType }> {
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

      const revision = await this.bumpRevision(graphId);
      return { revision, connectionType: mapConnectionType(created) };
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
  ): Promise<{ revision: number; connectionType: ConnectionType }> {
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

      const revision = await this.bumpRevision(graphId);
      return { revision, connectionType: mapConnectionType(updated) };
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
  ): Promise<{
    revision: number;
    typeId: string;
    reassignedToTypeId?: string;
    deletedConnectionIds: string[];
  }> {
    const [existing] = await this.db
      .select()
      .from(connectionTypes)
      .where(and(eq(connectionTypes.id, typeId), eq(connectionTypes.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Connection type not found');
    }

    const dependentConnections = await this.db
      .select({ id: connections.id })
      .from(connections)
      .where(and(eq(connections.graphId, graphId), eq(connections.typeId, typeId)));

    let deletedConnectionIds: string[] = [];
    let reassignedToTypeId: string | undefined;

    if (dependentConnections.length > 0) {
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
      } else if (options?.deleteConnections) {
        const removed = await this.db
          .delete(connections)
          .where(and(eq(connections.graphId, graphId), eq(connections.typeId, typeId)))
          .returning({ id: connections.id });
        deletedConnectionIds = removed.map((r) => r.id);
      } else {
        throw new AppError(
          409,
          `This type is used by ${dependentConnections.length} connection(s). Reassign them or delete them along with the type.`,
        );
      }
    }

    await this.db
      .delete(connectionTypes)
      .where(and(eq(connectionTypes.id, typeId), eq(connectionTypes.graphId, graphId)));

    const revision = await this.bumpRevision(graphId);
    return { revision, typeId, reassignedToTypeId, deletedConnectionIds };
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
  ): Promise<{ revision: number; connection: Connection }> {
    await this.ensureGraphExists(graphId);

    const [source] = await this.db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.id, input.sourcePersonId), eq(people.graphId, graphId)));
    const [target] = await this.db
      .select({ id: people.id })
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

    const revision = await this.bumpRevision(graphId);
    return { revision, connection: mapConnection(created) };
  }

  async updateConnection(
    graphId: string,
    connectionId: string,
    patch: UpdateConnectionInput,
  ): Promise<{ revision: number; connection: Connection }> {
    const [existing] = await this.db
      .select()
      .from(connections)
      .where(and(eq(connections.id, connectionId), eq(connections.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Connection not found');
    }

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

    const revision = await this.bumpRevision(graphId);
    return { revision, connection: mapConnection(updated) };
  }

  async deleteConnection(
    graphId: string,
    connectionId: string,
  ): Promise<{ revision: number; connectionId: string }> {
    const [deleted] = await this.db
      .delete(connections)
      .where(and(eq(connections.id, connectionId), eq(connections.graphId, graphId)))
      .returning({ id: connections.id });

    if (!deleted) {
      throw new AppError(404, 'Connection not found');
    }

    const revision = await this.bumpRevision(graphId);
    return { revision, connectionId: deleted.id };
  }

  // ==================== Person Property Definitions ====================

  async createPersonPropertyDef(
    graphId: string,
    input: CreatePersonPropertyDefInput,
  ): Promise<{ revision: number; def: PersonPropertyDef }> {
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

      const revision = await this.bumpRevision(graphId);
      return { revision, def: mapPersonPropDef(created) };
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
  ): Promise<{ revision: number; def: PersonPropertyDef }> {
    const [existing] = await this.db
      .select()
      .from(personPropertyDefs)
      .where(and(eq(personPropertyDefs.id, defId), eq(personPropertyDefs.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Person property definition not found');
    }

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

    const revision = await this.bumpRevision(graphId);
    return { revision, def: mapPersonPropDef(updated) };
  }

  async deletePersonPropertyDef(
    graphId: string,
    defId: string,
  ): Promise<{ revision: number; defId: string }> {
    const [deleted] = await this.db
      .delete(personPropertyDefs)
      .where(and(eq(personPropertyDefs.id, defId), eq(personPropertyDefs.graphId, graphId)))
      .returning({ id: personPropertyDefs.id });

    if (!deleted) {
      throw new AppError(404, 'Person property definition not found');
    }

    const revision = await this.bumpRevision(graphId);
    return { revision, defId: deleted.id };
  }
}
