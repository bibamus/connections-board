import { and, asc, eq, sql } from 'drizzle-orm';
import {
  type AuthUser,
  type GraphInvite,
  type GraphInvitePreview,
  type GraphMember,
  type GraphRole,
  type InviteGraphMemberInput,
  type LinkAccess,
  LINK_ACCESS_TO_ROLE,
  hasMinimumRole,
  maxGraphRole,
} from '@connections/shared';
import type { AppDatabase } from '../db/index.js';
import {
  graphInvites,
  graphMembers,
  graphs,
  users,
  workspaceMembers,
} from '../db/schema.js';
import { generateOpaqueToken, sha256Hex } from './authService.js';
import type { EmailService } from './emailService.js';
import { AppError } from './errors.js';

function toIso(d: Date | string): string {
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

export interface PermissionConfig {
  authRequired: boolean;
  allowGuestGraphs: boolean;
  appUrl: string;
}

export class PermissionService {
  constructor(
    private readonly db: AppDatabase,
    private readonly emailService: EmailService,
    public readonly config: PermissionConfig,
  ) {}

  async resolveRoleFromGraphRow(
    graph: typeof graphs.$inferSelect,
    userId: string | null,
  ): Promise<GraphRole | null> {
    let bestRole: GraphRole | null = null;

    // 1. Graph owner column
    if (userId && graph.ownerId && graph.ownerId === userId) {
      bestRole = 'owner';
    }

    // 2. Direct graph membership
    if (userId) {
      const [direct] = await this.db
        .select({ role: graphMembers.role })
        .from(graphMembers)
        .where(and(eq(graphMembers.graphId, graph.id), eq(graphMembers.userId, userId)))
        .limit(1);
      if (direct) {
        bestRole = maxGraphRole(bestRole, direct.role);
      }
    }

    // 3. Workspace inherited membership
    if (userId && graph.workspaceId) {
      const [wsMember] = await this.db
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, graph.workspaceId),
            eq(workspaceMembers.userId, userId),
          ),
        )
        .limit(1);
      if (wsMember) {
        const inherited: GraphRole = wsMember.role === 'owner' ? 'owner' : 'editor';
        bestRole = maxGraphRole(bestRole, inherited);
      }
    }

    // 4. Link access level
    const linkRole = LINK_ACCESS_TO_ROLE[graph.linkAccess] ?? null;
    if (linkRole) {
      // Legacy/unowned local-dev graphs stay fully manageable when authRequired is false
      if (!graph.ownerId && graph.linkAccess === 'edit' && !this.config.authRequired) {
        bestRole = maxGraphRole(bestRole, 'owner');
      } else {
        bestRole = maxGraphRole(bestRole, linkRole);
      }
    }

    return bestRole;
  }

  async resolveRole(
    graphId: string,
    userId: string | null,
  ): Promise<{ role: GraphRole | null; graph: typeof graphs.$inferSelect }> {
    const [graph] = await this.db.select().from(graphs).where(eq(graphs.id, graphId));
    if (!graph) {
      throw new AppError(404, 'Graph not found');
    }
    const role = await this.resolveRoleFromGraphRow(graph, userId);
    return { role, graph };
  }

  async resolveRoleBySlug(
    slug: string,
    userId: string | null,
  ): Promise<{ role: GraphRole | null; graph: typeof graphs.$inferSelect }> {
    const [graph] = await this.db.select().from(graphs).where(eq(graphs.slug, slug));
    if (!graph) {
      throw new AppError(404, `Graph "${slug}" not found`);
    }
    const role = await this.resolveRoleFromGraphRow(graph, userId);
    return { role, graph };
  }

  async requireRole(
    graphId: string,
    userId: string | null,
    minimumRole: GraphRole,
  ): Promise<{ role: GraphRole; graph: typeof graphs.$inferSelect }> {
    const { role, graph } = await this.resolveRole(graphId, userId);
    if (!role) {
      throw new AppError(
        userId ? 403 : 401,
        userId
          ? 'You do not have permission to access this graph'
          : 'Sign in required to access this private graph',
      );
    }
    if (!hasMinimumRole(role, minimumRole)) {
      throw new AppError(403, `This action requires ${minimumRole} permission`);
    }
    return { role, graph };
  }

  async requireRoleBySlug(
    slug: string,
    userId: string | null,
    minimumRole: GraphRole,
  ): Promise<{ role: GraphRole; graph: typeof graphs.$inferSelect }> {
    const { role, graph } = await this.resolveRoleBySlug(slug, userId);
    if (!role) {
      throw new AppError(
        userId ? 403 : 401,
        userId
          ? 'You do not have permission to access this graph'
          : 'Sign in required to access this private graph',
      );
    }
    if (!hasMinimumRole(role, minimumRole)) {
      throw new AppError(403, `This action requires ${minimumRole} permission`);
    }
    return { role, graph };
  }

  async listGraphAccess(
    graphId: string,
    actorUserId: string | null,
  ): Promise<{
    graphId: string;
    linkAccess: LinkAccess;
    currentUserRole: GraphRole;
    members: GraphMember[];
    invites: GraphInvite[];
  }> {
    const { role, graph } = await this.requireRole(graphId, actorUserId, 'viewer');

    const memberRows = await this.db
      .select({
        id: graphMembers.id,
        graphId: graphMembers.graphId,
        userId: graphMembers.userId,
        role: graphMembers.role,
        invitedBy: graphMembers.invitedBy,
        createdAt: graphMembers.createdAt,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        color: users.color,
      })
      .from(graphMembers)
      .innerJoin(users, eq(graphMembers.userId, users.id))
      .where(eq(graphMembers.graphId, graphId))
      .orderBy(asc(graphMembers.createdAt));

    const members: GraphMember[] = memberRows.map((m) => ({
      id: m.id,
      graphId: m.graphId,
      userId: m.userId,
      email: m.email,
      displayName: m.displayName,
      avatarUrl: m.avatarUrl,
      color: m.color,
      role: m.role,
      invitedBy: m.invitedBy,
      createdAt: toIso(m.createdAt),
    }));

    let invites: GraphInvite[] = [];
    if (role === 'owner') {
      const inviteRows = await this.db
        .select()
        .from(graphInvites)
        .where(eq(graphInvites.graphId, graphId))
        .orderBy(asc(graphInvites.createdAt));

      invites = inviteRows.map((inv) => ({
        id: inv.id,
        graphId: inv.graphId,
        email: inv.email,
        role: inv.role,
        expiresAt: inv.expiresAt ? toIso(inv.expiresAt) : null,
        maxUses: inv.maxUses,
        useCount: inv.useCount,
        createdBy: inv.createdBy,
        createdAt: toIso(inv.createdAt),
      }));
    }

    return {
      graphId: graph.id,
      linkAccess: graph.linkAccess,
      currentUserRole: role,
      members,
      invites,
    };
  }

  async updateLinkAccess(
    graphId: string,
    actorUserId: string | null,
    linkAccess: LinkAccess,
  ): Promise<{ graphId: string; linkAccess: LinkAccess }> {
    await this.requireRole(graphId, actorUserId, 'owner');
    const [updated] = await this.db
      .update(graphs)
      .set({ linkAccess, updatedAt: new Date() })
      .where(eq(graphs.id, graphId))
      .returning({ id: graphs.id, linkAccess: graphs.linkAccess });

    if (!updated) throw new AppError(404, 'Graph not found');
    return { graphId: updated.id, linkAccess: updated.linkAccess };
  }

  async inviteToGraph(
    graphId: string,
    actor: AuthUser,
    input: InviteGraphMemberInput,
  ): Promise<{
    member: GraphMember | null;
    invite: GraphInvite | null;
    inviteUrl: string | null;
    affectedUserId: string | null;
  }> {
    const { graph } = await this.requireRole(graphId, actor.id, 'owner');

    const normalizedEmail = input.email?.trim().toLowerCase() ?? null;

    // If inviting by email and the user already has an account, add/update membership directly
    if (normalizedEmail) {
      const [existingUser] = await this.db
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail));

      if (existingUser) {
        const [existingMember] = await this.db
          .select()
          .from(graphMembers)
          .where(
            and(eq(graphMembers.graphId, graphId), eq(graphMembers.userId, existingUser.id)),
          );

        let memberRow = existingMember;
        if (!existingMember) {
          const [inserted] = await this.db
            .insert(graphMembers)
            .values({
              graphId,
              userId: existingUser.id,
              role: input.role,
              invitedBy: actor.id,
            })
            .returning();
          memberRow = inserted;
        } else if (existingMember.role !== 'owner') {
          const [updated] = await this.db
            .update(graphMembers)
            .set({ role: input.role })
            .where(eq(graphMembers.id, existingMember.id))
            .returning();
          memberRow = updated;
        }

        if (!memberRow) throw new AppError(500, 'Failed to add member');

        const graphUrl = `${this.config.appUrl.replace(/\/+$/, '')}/g/${encodeURIComponent(graph.slug)}`;
        await this.emailService.sendGraphInviteEmail({
          to: existingUser.email,
          graphName: graph.name,
          inviterName: actor.displayName,
          role: memberRow.role,
          inviteUrl: graphUrl,
        });

        return {
          member: {
            id: memberRow.id,
            graphId: memberRow.graphId,
            userId: existingUser.id,
            email: existingUser.email,
            displayName: existingUser.displayName,
            avatarUrl: existingUser.avatarUrl,
            color: existingUser.color,
            role: memberRow.role,
            invitedBy: memberRow.invitedBy,
            createdAt: toIso(memberRow.createdAt),
          },
          invite: null,
          inviteUrl: null,
          affectedUserId: existingUser.id,
        };
      }
    }

    // Create revocable invite token (either email-locked or shareable link)
    const rawToken = generateOpaqueToken(24);
    const tokenHash = sha256Hex(rawToken);
    const expiresAt =
      input.expiresInHours != null
        ? new Date(Date.now() + input.expiresInHours * 60 * 60 * 1000)
        : null;
    const maxUses = normalizedEmail ? 1 : (input.maxUses ?? null);

    const [created] = await this.db
      .insert(graphInvites)
      .values({
        graphId,
        email: normalizedEmail,
        tokenHash,
        role: input.role,
        expiresAt,
        maxUses,
        createdBy: actor.id,
      })
      .returning();

    if (!created) throw new AppError(500, 'Failed to create invitation');

    const inviteUrl = `${this.config.appUrl.replace(/\/+$/, '')}/invite/${encodeURIComponent(rawToken)}`;

    if (normalizedEmail) {
      await this.emailService.sendGraphInviteEmail({
        to: normalizedEmail,
        graphName: graph.name,
        inviterName: actor.displayName,
        role: input.role,
        inviteUrl,
      });
    }

    return {
      member: null,
      invite: {
        id: created.id,
        graphId: created.graphId,
        email: created.email,
        role: created.role,
        expiresAt: created.expiresAt ? toIso(created.expiresAt) : null,
        maxUses: created.maxUses,
        useCount: created.useCount,
        createdBy: created.createdBy,
        createdAt: toIso(created.createdAt),
      },
      inviteUrl,
      affectedUserId: null,
    };
  }

  async updateMemberRole(
    graphId: string,
    actorUserId: string,
    memberId: string,
    newRole: GraphRole,
  ): Promise<{ member: GraphMember; affectedUserId: string }> {
    const { graph } = await this.requireRole(graphId, actorUserId, 'owner');

    const [target] = await this.db
      .select()
      .from(graphMembers)
      .where(and(eq(graphMembers.id, memberId), eq(graphMembers.graphId, graphId)));
    if (!target) {
      throw new AppError(404, 'Member not found');
    }

    // Last Owner Protection
    if (target.role === 'owner' && newRole !== 'owner') {
      const owners = await this.db
        .select({ id: graphMembers.id, userId: graphMembers.userId })
        .from(graphMembers)
        .where(and(eq(graphMembers.graphId, graphId), eq(graphMembers.role, 'owner')));
      const otherOwners = owners.filter((o) => o.id !== target.id);
      if (otherOwners.length === 0) {
        throw new AppError(
          400,
          'Cannot demote the last owner of this graph. Promote another owner first.',
        );
      }
      if (graph.ownerId === target.userId && otherOwners[0]) {
        await this.db
          .update(graphs)
          .set({ ownerId: otherOwners[0].userId, updatedAt: new Date() })
          .where(eq(graphs.id, graphId));
      }
    }

    const [updated] = await this.db
      .update(graphMembers)
      .set({ role: newRole })
      .where(eq(graphMembers.id, target.id))
      .returning();

    const [userRow] = await this.db.select().from(users).where(eq(users.id, target.userId));
    if (!updated || !userRow) throw new AppError(404, 'Member not found');

    return {
      affectedUserId: userRow.id,
      member: {
        id: updated.id,
        graphId: updated.graphId,
        userId: userRow.id,
        email: userRow.email,
        displayName: userRow.displayName,
        avatarUrl: userRow.avatarUrl,
        color: userRow.color,
        role: updated.role,
        invitedBy: updated.invitedBy,
        createdAt: toIso(updated.createdAt),
      },
    };
  }

  async removeMember(
    graphId: string,
    actorUserId: string,
    memberId: string,
  ): Promise<{ memberId: string; affectedUserId: string }> {
    const { graph } = await this.requireRole(graphId, actorUserId, 'owner');

    const [target] = await this.db
      .select()
      .from(graphMembers)
      .where(and(eq(graphMembers.id, memberId), eq(graphMembers.graphId, graphId)));
    if (!target) {
      throw new AppError(404, 'Member not found');
    }

    // Last Owner Protection
    if (target.role === 'owner') {
      const owners = await this.db
        .select({ id: graphMembers.id, userId: graphMembers.userId })
        .from(graphMembers)
        .where(and(eq(graphMembers.graphId, graphId), eq(graphMembers.role, 'owner')));
      const otherOwners = owners.filter((o) => o.id !== target.id);
      if (otherOwners.length === 0) {
        throw new AppError(
          400,
          'Cannot remove the last owner of this graph. Transfer ownership first.',
        );
      }
      if (graph.ownerId === target.userId && otherOwners[0]) {
        await this.db
          .update(graphs)
          .set({ ownerId: otherOwners[0].userId, updatedAt: new Date() })
          .where(eq(graphs.id, graphId));
      }
    }

    await this.db.delete(graphMembers).where(eq(graphMembers.id, target.id));
    return { memberId: target.id, affectedUserId: target.userId };
  }

  async revokeInvite(
    graphId: string,
    actorUserId: string,
    inviteId: string,
  ): Promise<{ inviteId: string }> {
    await this.requireRole(graphId, actorUserId, 'owner');
    const [deleted] = await this.db
      .delete(graphInvites)
      .where(and(eq(graphInvites.id, inviteId), eq(graphInvites.graphId, graphId)))
      .returning({ id: graphInvites.id });
    if (!deleted) {
      throw new AppError(404, 'Invite not found');
    }
    return { inviteId: deleted.id };
  }

  async getInvitePreview(rawToken: string): Promise<GraphInvitePreview> {
    const tokenHash = sha256Hex(rawToken.trim());
    const rows = await this.db
      .select({
        invite: graphInvites,
        graphName: graphs.name,
        graphSlug: graphs.slug,
      })
      .from(graphInvites)
      .innerJoin(graphs, eq(graphInvites.graphId, graphs.id))
      .where(eq(graphInvites.tokenHash, tokenHash))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new AppError(404, 'Invite link not found or has been revoked');
    }

    const now = Date.now();
    const expired = row.invite.expiresAt ? new Date(row.invite.expiresAt).getTime() <= now : false;
    const exhausted =
      row.invite.maxUses !== null ? row.invite.useCount >= row.invite.maxUses : false;

    return {
      graphId: row.invite.graphId,
      graphName: row.graphName,
      graphSlug: row.graphSlug,
      role: row.invite.role,
      email: row.invite.email,
      expired,
      exhausted,
    };
  }

  async acceptInvite(
    rawToken: string,
    user: AuthUser,
  ): Promise<{ graphId: string; slug: string; role: GraphRole }> {
    const tokenHash = sha256Hex(rawToken.trim());
    const rows = await this.db
      .select({
        invite: graphInvites,
        graphSlug: graphs.slug,
      })
      .from(graphInvites)
      .innerJoin(graphs, eq(graphInvites.graphId, graphs.id))
      .where(eq(graphInvites.tokenHash, tokenHash))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new AppError(404, 'Invite link not found or has been revoked');
    }

    const { invite, graphSlug } = row;
    if (invite.expiresAt && new Date(invite.expiresAt).getTime() <= Date.now()) {
      throw new AppError(400, 'This invite link has expired');
    }
    if (invite.maxUses !== null && invite.useCount >= invite.maxUses) {
      throw new AppError(400, 'This invite link has reached its maximum number of uses');
    }
    if (invite.email && invite.email.toLowerCase() !== user.email.toLowerCase()) {
      throw new AppError(
        403,
        `This invitation was sent to ${invite.email}. Sign in with that email address to accept it.`,
      );
    }

    const [existingMember] = await this.db
      .select()
      .from(graphMembers)
      .where(and(eq(graphMembers.graphId, invite.graphId), eq(graphMembers.userId, user.id)));

    let finalRole: GraphRole = invite.role;
    if (!existingMember) {
      await this.db.insert(graphMembers).values({
        graphId: invite.graphId,
        userId: user.id,
        role: invite.role,
        invitedBy: invite.createdBy,
      });
    } else {
      finalRole = maxGraphRole(existingMember.role, invite.role) ?? invite.role;
      if (finalRole !== existingMember.role) {
        await this.db
          .update(graphMembers)
          .set({ role: finalRole })
          .where(eq(graphMembers.id, existingMember.id));
      }
    }

    await this.db
      .update(graphInvites)
      .set({ useCount: sql`${graphInvites.useCount} + 1` })
      .where(eq(graphInvites.id, invite.id));

    return {
      graphId: invite.graphId,
      slug: graphSlug,
      role: finalRole,
    };
  }
}
