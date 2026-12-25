import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import {
  type Comment,
  type CommentThread,
  type CreateCommentInput,
  type CreateThreadInput,
  type GraphRole,
  type Notification,
  type UpdateCommentInput,
  type UpdateThreadInput,
  commentBodyToPlainText,
  extractStructuredMentions,
} from '@connections/shared';
import type { AppDatabase } from '../db/index.js';
import {
  commentThreads,
  comments,
  connections,
  graphMembers,
  graphs,
  people,
  users,
  workspaceMembers,
} from '../db/schema.js';
import type { MutationActor } from './eventRecorder.js';
import type { NotificationService } from './notificationService.js';
import { AppError } from './errors.js';

function toIso(d: Date | string): string {
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function mapComment(row: typeof comments.$inferSelect): Comment {
  return {
    id: row.id,
    threadId: row.threadId,
    graphId: row.graphId,
    authorUserId: row.authorUserId,
    authorName: row.authorName,
    authorColor: row.authorColor,
    body: row.body,
    mentionedUserIds: Array.isArray(row.mentionedUserIds) ? row.mentionedUserIds : [],
    mentionedPersonIds: Array.isArray(row.mentionedPersonIds) ? row.mentionedPersonIds : [],
    reactions: row.reactions && typeof row.reactions === 'object' ? row.reactions : {},
    editedAt: row.editedAt ? toIso(row.editedAt) : null,
    createdAt: toIso(row.createdAt),
  };
}

function mapThread(
  row: typeof commentThreads.$inferSelect,
  threadComments: Comment[],
): CommentThread {
  return {
    id: row.id,
    graphId: row.graphId,
    anchorType: row.anchorType,
    personId: row.personId,
    connectionId: row.connectionId,
    x: row.x,
    y: row.y,
    status: row.status,
    resolvedByUserId: row.resolvedByUserId,
    resolvedAt: row.resolvedAt ? toIso(row.resolvedAt) : null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    comments: threadComments,
  };
}

function getReactionActorKey(actor: MutationActor): string {
  if (actor.userId) return `user:${actor.userId}`;
  if (actor.clientId) return `client:${actor.clientId}`;
  return `guest:${actor.name}`;
}

export class CommentService {
  constructor(
    private readonly db: AppDatabase,
    private readonly notificationService: NotificationService,
  ) {}

  private async getGraphOrThrow(graphId: string) {
    const [graph] = await this.db.select().from(graphs).where(eq(graphs.id, graphId));
    if (!graph) {
      throw new AppError(404, 'Graph not found');
    }
    return graph;
  }

  /**
   * Collects users who have explicit access to the graph (owner, direct members, workspace members)
   * or any user when the graph allows link access, so server-side `@mention` verification
   * only notifies real users authorized to view the graph.
   */
  private async resolveVerifiedMentions(
    graph: typeof graphs.$inferSelect,
    body: string,
  ): Promise<{ mentionedUserIds: string[]; mentionedPersonIds: string[] }> {
    const extracted = extractStructuredMentions(body);

    // 1. Gather graph-authorized member users (owner + direct members + workspace members)
    const candidateUserIds = new Set<string>();
    if (graph.ownerId) candidateUserIds.add(graph.ownerId);

    const [directRows, wsRows] = await Promise.all([
      this.db
        .select({ userId: graphMembers.userId })
        .from(graphMembers)
        .where(eq(graphMembers.graphId, graph.id)),
      graph.workspaceId
        ? this.db
            .select({ userId: workspaceMembers.userId })
            .from(workspaceMembers)
            .where(eq(workspaceMembers.workspaceId, graph.workspaceId))
        : Promise.resolve([]),
    ]);

    for (const r of directRows) candidateUserIds.add(r.userId);
    for (const r of wsRows) candidateUserIds.add(r.userId);

    // If link access is non-private, any explicitly referenced real user ID can also view the graph
    const lookupIds = new Set<string>(candidateUserIds);
    if (graph.linkAccess !== 'private') {
      for (const uid of extracted.userIds) {
        lookupIds.add(uid);
      }
    }

    const userRows =
      lookupIds.size > 0
        ? await this.db
            .select({
              id: users.id,
              displayName: users.displayName,
              email: users.email,
            })
            .from(users)
            .where(inArray(users.id, Array.from(lookupIds)))
        : [];

    const verifiedUserMap = new Map(userRows.map((u) => [u.id.toLowerCase(), u]));
    const verifiedUserIds = new Set<string>();

    // Add structured @[Name](user:uuid) mentions that correspond to verified users
    for (const uid of extracted.userIds) {
      const u = verifiedUserMap.get(uid.toLowerCase());
      if (u && (graph.linkAccess !== 'private' || candidateUserIds.has(u.id))) {
        verifiedUserIds.add(u.id);
      }
    }

    // Also match plain `@email` or `@handle` against known graph member users (outside structured tokens)
    const strippedStructured = body.replace(/@\[[^\]]+\]\(user:[0-9a-fA-F-]{36}\)/g, ' ');
    const plainMatches = Array.from(strippedStructured.matchAll(/(?:^|[\s(])@([A-Za-z0-9._%+-]+(?:@[A-Za-z0-9.-]+\.[A-Za-z]{2,})?)/g));
    if (plainMatches.length > 0 && userRows.length > 0) {
      for (const m of plainMatches) {
        const token = (m[1] ?? '').toLowerCase();
        if (!token) continue;
        for (const u of userRows) {
          if (!candidateUserIds.has(u.id)) continue;
          const emailLower = u.email.toLowerCase();
          const emailLocal = emailLower.split('@')[0] ?? '';
          const displayCompact = u.displayName.toLowerCase().replace(/\s+/g, '');
          const firstName = u.displayName.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
          if (
            token === emailLower ||
            token === emailLocal ||
            token === displayCompact ||
            (firstName.length >= 2 && token === firstName)
          ) {
            verifiedUserIds.add(u.id);
          }
        }
      }
    }

    // 2. Verify #person entity links exist in this graph
    let verifiedPersonIds: string[] = [];
    if (extracted.personIds.length > 0) {
      const personRows = await this.db
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.graphId, graph.id), inArray(people.id, extracted.personIds)));
      verifiedPersonIds = personRows.map((p) => p.id);
    }

    return {
      mentionedUserIds: Array.from(verifiedUserIds),
      mentionedPersonIds: verifiedPersonIds,
    };
  }

  async listThreads(
    graphId: string,
    status: 'open' | 'resolved' | 'all' = 'all',
  ): Promise<CommentThread[]> {
    await this.getGraphOrThrow(graphId);

    const whereClause =
      status === 'all'
        ? eq(commentThreads.graphId, graphId)
        : and(eq(commentThreads.graphId, graphId), eq(commentThreads.status, status));

    const threadRows = await this.db
      .select()
      .from(commentThreads)
      .where(whereClause)
      .orderBy(desc(commentThreads.updatedAt));

    if (threadRows.length === 0) return [];

    const threadIds = threadRows.map((t) => t.id);
    const commentRows = await this.db
      .select()
      .from(comments)
      .where(inArray(comments.threadId, threadIds))
      .orderBy(asc(comments.createdAt));

    const commentsByThread = new Map<string, Comment[]>();
    for (const row of commentRows) {
      const mapped = mapComment(row);
      const list = commentsByThread.get(row.threadId);
      if (list) list.push(mapped);
      else commentsByThread.set(row.threadId, [mapped]);
    }

    return threadRows.map((t) => mapThread(t, commentsByThread.get(t.id) ?? []));
  }

  async createThread(
    graphId: string,
    input: CreateThreadInput,
    actor: MutationActor,
  ): Promise<{ thread: CommentThread; notifications: Notification[] }> {
    const graph = await this.getGraphOrThrow(graphId);

    // Verify anchor entity exists in this graph
    if (input.anchorType === 'person') {
      const [person] = await this.db
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.id, input.personId!), eq(people.graphId, graphId)));
      if (!person) {
        throw new AppError(404, 'Target person not found in this graph');
      }
    } else if (input.anchorType === 'connection') {
      const [conn] = await this.db
        .select({ id: connections.id })
        .from(connections)
        .where(and(eq(connections.id, input.connectionId!), eq(connections.graphId, graphId)));
      if (!conn) {
        throw new AppError(404, 'Target connection not found in this graph');
      }
    }

    const { mentionedUserIds, mentionedPersonIds } = await this.resolveVerifiedMentions(
      graph,
      input.body,
    );

    const now = new Date();
    const [createdThread] = await this.db
      .insert(commentThreads)
      .values({
        graphId,
        anchorType: input.anchorType,
        personId: input.anchorType === 'person' ? input.personId! : null,
        connectionId: input.anchorType === 'connection' ? input.connectionId! : null,
        x: input.anchorType === 'canvas' ? input.x! : null,
        y: input.anchorType === 'canvas' ? input.y! : null,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!createdThread) {
      throw new AppError(500, 'Failed to create comment thread');
    }

    const [createdComment] = await this.db
      .insert(comments)
      .values({
        threadId: createdThread.id,
        graphId,
        authorUserId: actor.userId,
        authorName: actor.name || 'Guest',
        authorColor: actor.color || '#6366f1',
        body: input.body,
        mentionedUserIds,
        mentionedPersonIds,
        reactions: {},
        createdAt: now,
      })
      .returning();

    if (!createdComment) {
      throw new AppError(500, 'Failed to create comment');
    }

    const snippet = commentBodyToPlainText(input.body, 140);
    const notifInputs = mentionedUserIds
      .filter((uid) => uid !== actor.userId)
      .map((userId) => ({
        userId,
        graphId,
        kind: 'mention' as const,
        payload: {
          graphSlug: graph.slug,
          graphName: graph.name,
          threadId: createdThread.id,
          commentId: createdComment.id,
          actorName: actor.name || 'Guest',
          actorColor: actor.color,
          snippet,
        },
      }));

    const createdNotifications = await this.notificationService.createManyNotifications(notifInputs);

    return {
      thread: mapThread(createdThread, [mapComment(createdComment)]),
      notifications: createdNotifications,
    };
  }

  async addComment(
    graphId: string,
    threadId: string,
    input: CreateCommentInput,
    actor: MutationActor,
  ): Promise<{ comment: Comment; thread: CommentThread; notifications: Notification[] }> {
    const graph = await this.getGraphOrThrow(graphId);

    const [threadRow] = await this.db
      .select()
      .from(commentThreads)
      .where(and(eq(commentThreads.id, threadId), eq(commentThreads.graphId, graphId)));
    if (!threadRow) {
      throw new AppError(404, 'Comment thread not found');
    }

    const existingComments = await this.db
      .select()
      .from(comments)
      .where(eq(comments.threadId, threadId))
      .orderBy(asc(comments.createdAt));

    const { mentionedUserIds, mentionedPersonIds } = await this.resolveVerifiedMentions(
      graph,
      input.body,
    );

    const now = new Date();
    const [createdComment] = await this.db
      .insert(comments)
      .values({
        threadId,
        graphId,
        authorUserId: actor.userId,
        authorName: actor.name || 'Guest',
        authorColor: actor.color || '#6366f1',
        body: input.body,
        mentionedUserIds,
        mentionedPersonIds,
        reactions: {},
        createdAt: now,
      })
      .returning();

    if (!createdComment) {
      throw new AppError(500, 'Failed to add comment');
    }

    const [updatedThreadRow] = await this.db
      .update(commentThreads)
      .set({ updatedAt: now })
      .where(eq(commentThreads.id, threadId))
      .returning();

    const snippet = commentBodyToPlainText(input.body, 140);
    const mentionedSet = new Set(mentionedUserIds.filter((uid) => uid !== actor.userId));
    const replyParticipantIds = new Set<string>();
    for (const c of existingComments) {
      if (c.authorUserId && c.authorUserId !== actor.userId && !mentionedSet.has(c.authorUserId)) {
        replyParticipantIds.add(c.authorUserId);
      }
    }

    const notifInputs = [
      ...Array.from(mentionedSet).map((userId) => ({
        userId,
        graphId,
        kind: 'mention' as const,
        payload: {
          graphSlug: graph.slug,
          graphName: graph.name,
          threadId,
          commentId: createdComment.id,
          actorName: actor.name || 'Guest',
          actorColor: actor.color,
          snippet,
        },
      })),
      ...Array.from(replyParticipantIds).map((userId) => ({
        userId,
        graphId,
        kind: 'thread_reply' as const,
        payload: {
          graphSlug: graph.slug,
          graphName: graph.name,
          threadId,
          commentId: createdComment.id,
          actorName: actor.name || 'Guest',
          actorColor: actor.color,
          snippet,
        },
      })),
    ];

    const createdNotifications = await this.notificationService.createManyNotifications(notifInputs);
    const mappedComment = mapComment(createdComment);
    const allComments = [...existingComments.map(mapComment), mappedComment];

    return {
      comment: mappedComment,
      thread: mapThread(updatedThreadRow ?? threadRow, allComments),
      notifications: createdNotifications,
    };
  }

  async updateComment(
    graphId: string,
    commentId: string,
    patch: UpdateCommentInput,
    actor: MutationActor,
    actorRole: GraphRole,
  ): Promise<{ comment: Comment; notifications: Notification[] }> {
    const graph = await this.getGraphOrThrow(graphId);

    const [existing] = await this.db
      .select()
      .from(comments)
      .where(and(eq(comments.id, commentId), eq(comments.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Comment not found');
    }

    let nextBody = existing.body;
    let nextMentionedUserIds = existing.mentionedUserIds ?? [];
    let nextMentionedPersonIds = existing.mentionedPersonIds ?? [];
    let nextEditedAt = existing.editedAt;
    let createdNotifications: Notification[] = [];

    if (patch.body !== undefined) {
      const isAuthor =
        existing.authorUserId !== null
          ? existing.authorUserId === actor.userId
          : !actor.userId && existing.authorName === actor.name;
      if (!isAuthor && actorRole !== 'owner') {
        throw new AppError(403, 'You can only edit your own comments');
      }

      const prevMentioned = new Set(existing.mentionedUserIds ?? []);
      const resolved = await this.resolveVerifiedMentions(graph, patch.body);
      nextBody = patch.body;
      nextMentionedUserIds = resolved.mentionedUserIds;
      nextMentionedPersonIds = resolved.mentionedPersonIds;
      nextEditedAt = new Date();

      const newlyMentioned = resolved.mentionedUserIds.filter(
        (uid) => uid !== actor.userId && !prevMentioned.has(uid),
      );
      if (newlyMentioned.length > 0) {
        const snippet = commentBodyToPlainText(patch.body, 140);
        createdNotifications = await this.notificationService.createManyNotifications(
          newlyMentioned.map((userId) => ({
            userId,
            graphId,
            kind: 'mention' as const,
            payload: {
              graphSlug: graph.slug,
              graphName: graph.name,
              threadId: existing.threadId,
              commentId: existing.id,
              actorName: actor.name || 'Guest',
              actorColor: actor.color,
              snippet,
            },
          })),
        );
      }
    }

    const nextReactions: Record<string, string[]> = { ...(existing.reactions ?? {}) };
    if (patch.toggleReaction !== undefined) {
      const emoji = patch.toggleReaction;
      const actorKey = getReactionActorKey(actor);
      const currentList = Array.isArray(nextReactions[emoji]) ? [...nextReactions[emoji]!] : [];
      const idx = currentList.indexOf(actorKey);
      if (idx >= 0) {
        currentList.splice(idx, 1);
      } else {
        currentList.push(actorKey);
      }
      if (currentList.length === 0) {
        delete nextReactions[emoji];
      } else {
        nextReactions[emoji] = currentList;
      }
    }

    const [updated] = await this.db
      .update(comments)
      .set({
        body: nextBody,
        mentionedUserIds: nextMentionedUserIds,
        mentionedPersonIds: nextMentionedPersonIds,
        reactions: nextReactions,
        editedAt: nextEditedAt,
      })
      .where(and(eq(comments.id, commentId), eq(comments.graphId, graphId)))
      .returning();

    if (!updated) {
      throw new AppError(404, 'Comment not found');
    }

    await this.db
      .update(commentThreads)
      .set({ updatedAt: new Date() })
      .where(eq(commentThreads.id, existing.threadId));

    return {
      comment: mapComment(updated),
      notifications: createdNotifications,
    };
  }

  async deleteComment(
    graphId: string,
    commentId: string,
    actor: MutationActor,
    actorRole: GraphRole,
  ): Promise<{ commentId: string; threadId: string; threadDeleted: boolean }> {
    const [existing] = await this.db
      .select()
      .from(comments)
      .where(and(eq(comments.id, commentId), eq(comments.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Comment not found');
    }

    const isAuthor =
      existing.authorUserId !== null
        ? existing.authorUserId === actor.userId
        : !actor.userId && existing.authorName === actor.name;
    if (!isAuthor && actorRole !== 'owner') {
      throw new AppError(403, 'You can only delete your own comments (or be the graph owner)');
    }

    await this.db
      .delete(comments)
      .where(and(eq(comments.id, commentId), eq(comments.graphId, graphId)));

    const remaining = await this.db
      .select({ id: comments.id })
      .from(comments)
      .where(eq(comments.threadId, existing.threadId))
      .limit(1);

    let threadDeleted = false;
    if (remaining.length === 0) {
      await this.db
        .delete(commentThreads)
        .where(and(eq(commentThreads.id, existing.threadId), eq(commentThreads.graphId, graphId)));
      threadDeleted = true;
    } else {
      await this.db
        .update(commentThreads)
        .set({ updatedAt: new Date() })
        .where(eq(commentThreads.id, existing.threadId));
    }

    return {
      commentId: existing.id,
      threadId: existing.threadId,
      threadDeleted,
    };
  }

  async updateThread(
    graphId: string,
    threadId: string,
    patch: UpdateThreadInput,
    actor: MutationActor,
  ): Promise<{ thread: CommentThread }> {
    const [existing] = await this.db
      .select()
      .from(commentThreads)
      .where(and(eq(commentThreads.id, threadId), eq(commentThreads.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Comment thread not found');
    }

    const now = new Date();
    const updateValues: Partial<typeof commentThreads.$inferInsert> = {
      updatedAt: now,
    };

    if (patch.status !== undefined) {
      updateValues.status = patch.status;
      if (patch.status === 'resolved') {
        updateValues.resolvedByUserId = actor.userId;
        updateValues.resolvedAt = now;
      } else {
        updateValues.resolvedByUserId = null;
        updateValues.resolvedAt = null;
      }
    }

    if (patch.x !== undefined || patch.y !== undefined) {
      if (existing.anchorType !== 'canvas') {
        throw new AppError(400, 'Only canvas-pinned threads can be repositioned manually');
      }
      if (patch.x !== undefined) updateValues.x = patch.x;
      if (patch.y !== undefined) updateValues.y = patch.y;
    }

    const [updated] = await this.db
      .update(commentThreads)
      .set(updateValues)
      .where(and(eq(commentThreads.id, threadId), eq(commentThreads.graphId, graphId)))
      .returning();

    if (!updated) {
      throw new AppError(404, 'Comment thread not found');
    }

    const threadComments = await this.db
      .select()
      .from(comments)
      .where(eq(comments.threadId, threadId))
      .orderBy(asc(comments.createdAt));

    return {
      thread: mapThread(updated, threadComments.map(mapComment)),
    };
  }

  async deleteThread(
    graphId: string,
    threadId: string,
    actor: MutationActor,
    actorRole: GraphRole,
  ): Promise<{ threadId: string }> {
    const [existing] = await this.db
      .select()
      .from(commentThreads)
      .where(and(eq(commentThreads.id, threadId), eq(commentThreads.graphId, graphId)));
    if (!existing) {
      throw new AppError(404, 'Comment thread not found');
    }

    if (actorRole !== 'owner') {
      const [firstComment] = await this.db
        .select()
        .from(comments)
        .where(eq(comments.threadId, threadId))
        .orderBy(asc(comments.createdAt))
        .limit(1);
      const isCreator =
        firstComment &&
        (firstComment.authorUserId !== null
          ? firstComment.authorUserId === actor.userId
          : !actor.userId && firstComment.authorName === actor.name);
      if (!isCreator) {
        throw new AppError(403, 'Only the thread author or graph owner can delete a thread');
      }
    }

    await this.db
      .delete(commentThreads)
      .where(and(eq(commentThreads.id, threadId), eq(commentThreads.graphId, graphId)));

    return { threadId };
  }
}
