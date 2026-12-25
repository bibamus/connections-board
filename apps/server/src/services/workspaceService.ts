import crypto from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type {
  AddWorkspaceMemberInput,
  CreateWorkspaceInput,
  Workspace,
  WorkspaceMember,
} from '@connections/shared';
import type { AppDatabase } from '../db/index.js';
import { graphs, users, workspaceMembers, workspaces } from '../db/schema.js';
import { AppError } from './errors.js';

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'workspace';
}

function toIso(d: Date | string): string {
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

export class WorkspaceService {
  constructor(private readonly db: AppDatabase) {}

  async listWorkspaces(userId: string): Promise<Workspace[]> {
    const memberships = await this.db
      .select({
        workspace: workspaces,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(eq(workspaceMembers.userId, userId))
      .orderBy(asc(workspaces.name));

    if (memberships.length === 0) return [];
    const wsIds = memberships.map((m) => m.workspace.id);

    const memberCounts = await this.db
      .select({
        workspaceId: workspaceMembers.workspaceId,
        count: sql<number>`count(*)::int`,
      })
      .from(workspaceMembers)
      .where(inArray(workspaceMembers.workspaceId, wsIds))
      .groupBy(workspaceMembers.workspaceId);

    const graphCounts = await this.db
      .select({
        workspaceId: graphs.workspaceId,
        count: sql<number>`count(*)::int`,
      })
      .from(graphs)
      .where(inArray(graphs.workspaceId, wsIds))
      .groupBy(graphs.workspaceId);

    const mMap = new Map(memberCounts.map((r) => [r.workspaceId, Number(r.count)]));
    const gMap = new Map(
      graphCounts.filter((r) => r.workspaceId).map((r) => [r.workspaceId!, Number(r.count)]),
    );

    return memberships.map((m) => ({
      id: m.workspace.id,
      slug: m.workspace.slug,
      name: m.workspace.name,
      ownerId: m.workspace.ownerId,
      role: m.role,
      memberCount: mMap.get(m.workspace.id) ?? 1,
      graphCount: gMap.get(m.workspace.id) ?? 0,
      createdAt: toIso(m.workspace.createdAt),
      updatedAt: toIso(m.workspace.updatedAt),
    }));
  }

  async createWorkspace(userId: string, input: CreateWorkspaceInput): Promise<Workspace> {
    let slug = input.slug ? slugify(input.slug) : slugify(input.name);
    const existing = await this.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.slug, slug));
    if (existing.length > 0) {
      slug = `${slug}-${crypto.randomBytes(3).toString('hex')}`;
    }

    const [created] = await this.db
      .insert(workspaces)
      .values({
        name: input.name,
        slug,
        ownerId: userId,
      })
      .returning();

    if (!created) throw new AppError(500, 'Failed to create workspace');

    await this.db.insert(workspaceMembers).values({
      workspaceId: created.id,
      userId,
      role: 'owner',
    });

    return {
      id: created.id,
      slug: created.slug,
      name: created.name,
      ownerId: created.ownerId,
      role: 'owner',
      memberCount: 1,
      graphCount: 0,
      createdAt: toIso(created.createdAt),
      updatedAt: toIso(created.updatedAt),
    };
  }

  async listMembers(workspaceId: string, actorUserId: string): Promise<WorkspaceMember[]> {
    const [membership] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, actorUserId)),
      );
    if (!membership) {
      throw new AppError(403, 'You are not a member of this workspace');
    }

    const rows = await this.db
      .select({
        id: workspaceMembers.id,
        workspaceId: workspaceMembers.workspaceId,
        userId: workspaceMembers.userId,
        role: workspaceMembers.role,
        createdAt: workspaceMembers.createdAt,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        color: users.color,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(workspaceMembers.createdAt));

    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      userId: r.userId,
      email: r.email,
      displayName: r.displayName,
      avatarUrl: r.avatarUrl,
      color: r.color,
      role: r.role,
      createdAt: toIso(r.createdAt),
    }));
  }

  async addMember(
    workspaceId: string,
    actorUserId: string,
    input: AddWorkspaceMemberInput,
  ): Promise<WorkspaceMember> {
    const [actorMembership] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, actorUserId)),
      );
    if (!actorMembership || (actorMembership.role !== 'owner' && actorMembership.role !== 'admin')) {
      throw new AppError(403, 'Only workspace owners and admins can add members');
    }

    const email = input.email.trim().toLowerCase();
    const [targetUser] = await this.db.select().from(users).where(eq(users.email, email));
    if (!targetUser) {
      throw new AppError(404, `No account found for ${email}. Ask them to sign in first.`);
    }

    const [existing] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, targetUser.id)),
      );

    let row = existing;
    if (!existing) {
      const [inserted] = await this.db
        .insert(workspaceMembers)
        .values({ workspaceId, userId: targetUser.id, role: input.role })
        .returning();
      row = inserted;
    } else if (existing.role !== 'owner') {
      const [updated] = await this.db
        .update(workspaceMembers)
        .set({ role: input.role })
        .where(eq(workspaceMembers.id, existing.id))
        .returning();
      row = updated;
    }

    if (!row) throw new AppError(500, 'Failed to add workspace member');

    return {
      id: row.id,
      workspaceId: row.workspaceId,
      userId: targetUser.id,
      email: targetUser.email,
      displayName: targetUser.displayName,
      avatarUrl: targetUser.avatarUrl,
      color: targetUser.color,
      role: row.role,
      createdAt: toIso(row.createdAt),
    };
  }

  async removeMember(workspaceId: string, actorUserId: string, memberId: string): Promise<void> {
    const [actorMembership] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, actorUserId)),
      );
    if (!actorMembership || (actorMembership.role !== 'owner' && actorMembership.role !== 'admin')) {
      throw new AppError(403, 'Only workspace owners and admins can remove members');
    }

    const [target] = await this.db
      .select()
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.id, memberId), eq(workspaceMembers.workspaceId, workspaceId)));
    if (!target) {
      throw new AppError(404, 'Workspace member not found');
    }
    if (target.role === 'owner') {
      throw new AppError(400, 'Cannot remove the workspace owner');
    }

    await this.db.delete(workspaceMembers).where(eq(workspaceMembers.id, target.id));
  }

  async deleteWorkspace(workspaceId: string, actorUserId: string): Promise<void> {
    const [ws] = await this.db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    if (!ws) throw new AppError(404, 'Workspace not found');
    if (ws.ownerId !== actorUserId) {
      throw new AppError(403, 'Only the workspace owner can delete it');
    }
    await this.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  }

  async assertUserInWorkspace(workspaceId: string, userId: string): Promise<void> {
    const [member] = await this.db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
      .limit(1);
    if (!member) {
      throw new AppError(403, 'You do not have access to the selected workspace');
    }
  }
}
