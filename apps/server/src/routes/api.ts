import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import {
  batchPositionsSchema,
  branchGraphSchema,
  createCommentSchema,
  createConnectionSchema,
  createConnectionTypeSchema,
  createGraphSchema,
  createPersonPropertyDefSchema,
  createPersonSchema,
  createSnapshotSchema,
  createThreadSchema,
  deleteConnectionTypeOptionsSchema,
  diffQuerySchema,
  historyQuerySchema,
  importGraphSchema,
  inviteGraphMemberSchema,
  listThreadsQuerySchema,
  markNotificationsReadSchema,
  restoreGraphSchema,
  revisionParamSchema,
  updateCommentSchema,
  updateConnectionSchema,
  updateConnectionTypeSchema,
  updateGraphAccessSchema,
  updateGraphMemberRoleSchema,
  updateGraphSchema,
  updatePersonPropertyDefSchema,
  updatePersonSchema,
  updateSnapshotSchema,
  updateThreadSchema,
} from '@connections/shared';
import type { GraphService } from '../services/graphService.js';
import type { HistoryService } from '../services/historyService.js';
import type { CommentService } from '../services/commentService.js';
import type { NotificationService } from '../services/notificationService.js';
import type { MutationActor } from '../services/eventRecorder.js';
import type { PermissionService } from '../services/permissionService.js';
import type { WorkspaceService } from '../services/workspaceService.js';
import type { RealtimeGateway } from '../realtime/socketServer.js';
import { AppError } from '../services/errors.js';
import { requireAuthUser } from './auth.js';

function getRequestActor(request: FastifyRequest): MutationActor {
  const user = request.authUser;
  const headerName = request.headers['x-actor-name'];
  const headerColor = request.headers['x-actor-color'];
  const headerClientId = request.headers['x-client-id'];
  return {
    userId: user?.id ?? null,
    name:
      user?.displayName ??
      (typeof headerName === 'string' && headerName.trim() ? headerName.trim().slice(0, 60) : 'Guest'),
    color:
      user?.color ??
      (typeof headerColor === 'string' && headerColor.trim() ? headerColor.trim() : '#6366f1'),
    clientId: typeof headerClientId === 'string' ? headerClientId.trim() : '',
  };
}

export function registerApiRoutes(
  fastify: FastifyInstance,
  graphService: GraphService,
  historyService: HistoryService,
  commentService: CommentService,
  notificationService: NotificationService,
  permissionService: PermissionService,
  workspaceService: WorkspaceService,
  realtime: RealtimeGateway,
): void {
  fastify.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: error.message,
        details: error.details,
      });
    }
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: 'Validation failed',
        details: error.errors.map((e) => ({
          key: e.path.join('.'),
          message: e.message,
        })),
      });
    }
    fastify.log.error(error);
    return reply.status(500).send({ error: 'Internal server error' });
  });

  fastify.get('/api/health', async () => ({ ok: true }));

  // ==================== Graphs ====================

  fastify.get<{
    Querystring: { scope?: 'all' | 'mine' | 'shared' | 'workspace'; workspaceId?: string };
  }>('/api/graphs', async (request) => {
    const scope = request.query.scope ?? 'all';
    const list = await graphService.listGraphs({
      userId: request.authUser?.id ?? null,
      scope,
      workspaceId: request.query.workspaceId ?? null,
      authRequired: permissionService.config.authRequired,
    });
    return { graphs: list };
  });

  fastify.post('/api/graphs', async (request, reply) => {
    const user = request.authUser;
    if (!user && (permissionService.config.authRequired || !permissionService.config.allowGuestGraphs)) {
      throw new AppError(401, 'Sign in required to create a graph');
    }

    const input = createGraphSchema.parse(request.body);
    if (input.workspaceId) {
      if (!user) {
        throw new AppError(401, 'Sign in required to create a graph inside a workspace');
      }
      await workspaceService.assertUserInWorkspace(input.workspaceId, user.id);
    }

    const snapshot = await graphService.createGraph(input, { ownerId: user?.id ?? null });
    return reply.status(201).send(snapshot);
  });

  fastify.get<{ Params: { slug: string } }>('/api/graphs/by-slug/:slug', async (request) => {
    const { role } = await permissionService.requireRoleBySlug(
      request.params.slug,
      request.authUser?.id ?? null,
      'viewer',
    );
    return graphService.getGraphBySlug(request.params.slug, role);
  });

  fastify.get<{ Params: { graphId: string } }>('/api/graphs/:graphId', async (request) => {
    const { role } = await permissionService.requireRole(
      request.params.graphId,
      request.authUser?.id ?? null,
      'viewer',
    );
    return graphService.getGraphById(request.params.graphId, role);
  });

  fastify.patch<{ Params: { graphId: string } }>('/api/graphs/:graphId', async (request) => {
    await permissionService.requireRole(
      request.params.graphId,
      request.authUser?.id ?? null,
      'editor',
    );
    const patch = updateGraphSchema.parse(request.body);
    if (patch.workspaceId) {
      const user = requireAuthUser(request);
      await workspaceService.assertUserInWorkspace(patch.workspaceId, user.id);
    }
    const result = await graphService.updateGraph(
      request.params.graphId,
      patch,
      getRequestActor(request),
    );
    realtime.broadcastToGraph(request.params.graphId, 'graph:updated', {
      revision: result.revision,
      name: result.name,
      description: result.description,
      updatedAt: result.updatedAt,
    });
    realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
      event: result.event,
    });
    return result;
  });

  fastify.delete<{ Params: { graphId: string } }>('/api/graphs/:graphId', async (request) => {
    await permissionService.requireRole(
      request.params.graphId,
      request.authUser?.id ?? null,
      'owner',
    );
    await realtime.evictGraphRoom(request.params.graphId, 'This graph was deleted');
    return graphService.deleteGraph(request.params.graphId);
  });

  fastify.post<{ Params: { graphId: string } }>('/api/graphs/:graphId/import', async (request) => {
    await permissionService.requireRole(
      request.params.graphId,
      request.authUser?.id ?? null,
      'owner',
    );
    const payload = importGraphSchema.parse(request.body);
    const { snapshot, event } = await graphService.importGraphWithEvent(
      request.params.graphId,
      payload,
      getRequestActor(request),
    );
    await realtime.broadcastImportedSnapshot(request.params.graphId, snapshot);
    realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', { event });
    return snapshot;
  });

  // ==================== Version History, Diffs, Snapshots, Restore & Branch ====================

  fastify.get<{
    Params: { graphId: string };
    Querystring: { cursor?: string; limit?: string; snapshotsOnly?: string };
  }>('/api/graphs/:graphId/history', async (request) => {
    await permissionService.requireRole(
      request.params.graphId,
      request.authUser?.id ?? null,
      'viewer',
    );
    const query = historyQuerySchema.parse(request.query);
    return historyService.listHistory(request.params.graphId, query);
  });

  fastify.get<{ Params: { graphId: string; revision: string } }>(
    '/api/graphs/:graphId/revisions/:revision',
    async (request) => {
      const { role } = await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'viewer',
      );
      const { revision } = revisionParamSchema.parse(request.params);
      return historyService.reconstructRevision(request.params.graphId, revision, role);
    },
  );

  fastify.get<{
    Params: { graphId: string };
    Querystring: { from?: string; to?: string };
  }>('/api/graphs/:graphId/diff', async (request) => {
    const { role } = await permissionService.requireRole(
      request.params.graphId,
      request.authUser?.id ?? null,
      'viewer',
    );
    const { from, to } = diffQuerySchema.parse(request.query);
    return historyService.computeDiff(request.params.graphId, from, to, role);
  });

  fastify.post<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/snapshots',
    async (request, reply) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const input = createSnapshotSchema.parse(request.body);
      const snapshot = await historyService.createNamedSnapshot(
        request.params.graphId,
        input,
        getRequestActor(request),
      );
      return reply.status(201).send(snapshot);
    },
  );

  fastify.patch<{ Params: { graphId: string; snapshotId: string } }>(
    '/api/graphs/:graphId/snapshots/:snapshotId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const patch = updateSnapshotSchema.parse(request.body);
      return historyService.updateNamedSnapshot(
        request.params.graphId,
        request.params.snapshotId,
        patch,
      );
    },
  );

  fastify.delete<{ Params: { graphId: string; snapshotId: string } }>(
    '/api/graphs/:graphId/snapshots/:snapshotId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      return historyService.deleteNamedSnapshot(request.params.graphId, request.params.snapshotId);
    },
  );

  fastify.post<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/restore',
    async (request) => {
      const { role } = await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const { revision } = restoreGraphSchema.parse(request.body);
      const actor = getRequestActor(request);
      const result = await historyService.restoreRevision(
        request.params.graphId,
        revision,
        actor,
        role,
      );
      await realtime.broadcastRestoredSnapshot(
        request.params.graphId,
        result.snapshot,
        result.restoredFromRevision,
        result.event.actorName,
      );
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  fastify.post<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/branch',
    async (request, reply) => {
      const user = request.authUser;
      if (!user && (permissionService.config.authRequired || !permissionService.config.allowGuestGraphs)) {
        throw new AppError(401, 'Sign in required to branch a graph');
      }
      await permissionService.requireRole(
        request.params.graphId,
        user?.id ?? null,
        'viewer',
      );
      const input = branchGraphSchema.parse(request.body);
      const branched = await historyService.branchFromRevision(request.params.graphId, input, {
        ownerId: user?.id ?? null,
      });
      return reply.status(201).send(branched);
    },
  );

  // ==================== Graph Access, Members & Invites ====================

  fastify.get<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/members',
    async (request) => {
      return permissionService.listGraphAccess(
        request.params.graphId,
        request.authUser?.id ?? null,
      );
    },
  );

  fastify.patch<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/access',
    async (request) => {
      const { linkAccess } = updateGraphAccessSchema.parse(request.body);
      const result = await permissionService.updateLinkAccess(
        request.params.graphId,
        request.authUser?.id ?? null,
        linkAccess,
      );
      await realtime.notifyGraphAccessChanged(request.params.graphId, linkAccess);
      return result;
    },
  );

  fastify.post<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/members',
    async (request, reply) => {
      const actor = requireAuthUser(request);
      const input = inviteGraphMemberSchema.parse(request.body);
      const result = await permissionService.inviteToGraph(request.params.graphId, actor, input);
      if (result.affectedUserId) {
        await realtime.notifyUserAccessChanged(request.params.graphId, result.affectedUserId);
        if (result.affectedUserId !== actor.id) {
          const { graph } = await permissionService.resolveRole(request.params.graphId, actor.id);
          const notif = await notificationService.createNotification({
            userId: result.affectedUserId,
            graphId: request.params.graphId,
            kind: 'invite',
            payload: {
              graphSlug: graph.slug,
              graphName: graph.name,
              actorName: actor.displayName,
              actorColor: actor.color,
              role: result.member?.role ?? input.role,
              snippet: `Added you to "${graph.name}" as ${result.member?.role ?? input.role}`,
            },
          });
          realtime.emitNotification(notif);
        }
      }
      return reply.status(201).send({
        member: result.member,
        invite: result.invite,
        inviteUrl: result.inviteUrl,
      });
    },
  );

  fastify.patch<{ Params: { graphId: string; memberId: string } }>(
    '/api/graphs/:graphId/members/:memberId',
    async (request) => {
      const actor = requireAuthUser(request);
      const { role } = updateGraphMemberRoleSchema.parse(request.body);
      const result = await permissionService.updateMemberRole(
        request.params.graphId,
        actor.id,
        request.params.memberId,
        role,
      );
      await realtime.notifyUserAccessChanged(request.params.graphId, result.affectedUserId);
      if (result.affectedUserId !== actor.id) {
        const { graph } = await permissionService.resolveRole(request.params.graphId, actor.id);
        const notif = await notificationService.createNotification({
          userId: result.affectedUserId,
          graphId: request.params.graphId,
          kind: 'role_changed',
          payload: {
            graphSlug: graph.slug,
            graphName: graph.name,
            actorName: actor.displayName,
            actorColor: actor.color,
            role,
            snippet: `Changed your role on "${graph.name}" to ${role}`,
          },
        });
        realtime.emitNotification(notif);
      }
      return { member: result.member };
    },
  );

  fastify.delete<{ Params: { graphId: string; memberId: string } }>(
    '/api/graphs/:graphId/members/:memberId',
    async (request) => {
      const actor = requireAuthUser(request);
      const result = await permissionService.removeMember(
        request.params.graphId,
        actor.id,
        request.params.memberId,
      );
      await realtime.notifyUserAccessChanged(request.params.graphId, result.affectedUserId);
      return { memberId: result.memberId };
    },
  );

  fastify.delete<{ Params: { graphId: string; inviteId: string } }>(
    '/api/graphs/:graphId/invites/:inviteId',
    async (request) => {
      const actor = requireAuthUser(request);
      return permissionService.revokeInvite(
        request.params.graphId,
        actor.id,
        request.params.inviteId,
      );
    },
  );

  fastify.get<{ Params: { token: string } }>('/api/invites/:token', async (request) => {
    return permissionService.getInvitePreview(request.params.token);
  });

  fastify.post<{ Params: { token: string } }>('/api/invites/:token/accept', async (request) => {
    const user = requireAuthUser(request);
    const result = await permissionService.acceptInvite(request.params.token, user);
    await realtime.notifyUserAccessChanged(result.graphId, user.id);
    return result;
  });

  // ==================== People ====================

  fastify.post<{ Params: { graphId: string } }>('/api/graphs/:graphId/people', async (request, reply) => {
    await permissionService.requireRole(
      request.params.graphId,
      request.authUser?.id ?? null,
      'editor',
    );
    const input = createPersonSchema.parse(request.body);
    const result = await graphService.createPerson(
      request.params.graphId,
      input,
      getRequestActor(request),
    );
    realtime.broadcastToGraph(request.params.graphId, 'person:created', {
      revision: result.revision,
      person: result.person,
    });
    realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
      event: result.event,
    });
    return reply.status(201).send(result);
  });

  fastify.patch<{ Params: { graphId: string; personId: string } }>(
    '/api/graphs/:graphId/people/:personId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const patch = updatePersonSchema.parse(request.body);
      const result = await graphService.updatePerson(
        request.params.graphId,
        request.params.personId,
        patch,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'person:updated', {
        revision: result.revision,
        person: result.person,
      });
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  fastify.delete<{ Params: { graphId: string; personId: string } }>(
    '/api/graphs/:graphId/people/:personId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const result = await graphService.deletePerson(
        request.params.graphId,
        request.params.personId,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'person:deleted', {
        revision: result.revision,
        personId: result.personId,
        deletedConnectionIds: result.deletedConnectionIds,
      });
      realtime.emitDeletedThreads(request.params.graphId, result.deletedThreadIds);
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  fastify.post<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/positions',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const { positions } = batchPositionsSchema.parse(request.body);
      const result = await graphService.commitNodePositions(
        request.params.graphId,
        positions,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'nodes:positions_committed', {
        revision: result.revision,
        positions: result.positions,
      });
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  // ==================== Connection Types ====================

  fastify.post<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/connection-types',
    async (request, reply) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const input = createConnectionTypeSchema.parse(request.body);
      const result = await graphService.createConnectionType(
        request.params.graphId,
        input,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection_type:created', {
        revision: result.revision,
        connectionType: result.connectionType,
      });
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return reply.status(201).send(result);
    },
  );

  fastify.patch<{ Params: { graphId: string; typeId: string } }>(
    '/api/graphs/:graphId/connection-types/:typeId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const patch = updateConnectionTypeSchema.parse(request.body);
      const result = await graphService.updateConnectionType(
        request.params.graphId,
        request.params.typeId,
        patch,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection_type:updated', {
        revision: result.revision,
        connectionType: result.connectionType,
      });
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  fastify.delete<{ Params: { graphId: string; typeId: string } }>(
    '/api/graphs/:graphId/connection-types/:typeId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const options = deleteConnectionTypeOptionsSchema.parse(request.body ?? {});
      const result = await graphService.deleteConnectionType(
        request.params.graphId,
        request.params.typeId,
        options,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection_type:deleted', {
        revision: result.revision,
        typeId: result.typeId,
        reassignedToTypeId: result.reassignedToTypeId,
        deletedConnectionIds: result.deletedConnectionIds,
      });
      realtime.emitDeletedThreads(request.params.graphId, result.deletedThreadIds);
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  // ==================== Connections ====================

  fastify.post<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/connections',
    async (request, reply) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const input = createConnectionSchema.parse(request.body);
      const result = await graphService.createConnection(
        request.params.graphId,
        input,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection:created', {
        revision: result.revision,
        connection: result.connection,
      });
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return reply.status(201).send(result);
    },
  );

  fastify.patch<{ Params: { graphId: string; connectionId: string } }>(
    '/api/graphs/:graphId/connections/:connectionId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const patch = updateConnectionSchema.parse(request.body);
      const result = await graphService.updateConnection(
        request.params.graphId,
        request.params.connectionId,
        patch,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection:updated', {
        revision: result.revision,
        connection: result.connection,
      });
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  fastify.delete<{ Params: { graphId: string; connectionId: string } }>(
    '/api/graphs/:graphId/connections/:connectionId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const result = await graphService.deleteConnection(
        request.params.graphId,
        request.params.connectionId,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection:deleted', {
        revision: result.revision,
        connectionId: result.connectionId,
      });
      realtime.emitDeletedThreads(request.params.graphId, result.deletedThreadIds);
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  // ==================== Person Property Definitions ====================

  fastify.post<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/person-properties',
    async (request, reply) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const input = createPersonPropertyDefSchema.parse(request.body);
      const result = await graphService.createPersonPropertyDef(
        request.params.graphId,
        input,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'person_property_def:created', {
        revision: result.revision,
        def: result.def,
      });
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return reply.status(201).send(result);
    },
  );

  fastify.patch<{ Params: { graphId: string; defId: string } }>(
    '/api/graphs/:graphId/person-properties/:defId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const patch = updatePersonPropertyDefSchema.parse(request.body);
      const result = await graphService.updatePersonPropertyDef(
        request.params.graphId,
        request.params.defId,
        patch,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'person_property_def:updated', {
        revision: result.revision,
        def: result.def,
      });
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  fastify.delete<{ Params: { graphId: string; defId: string } }>(
    '/api/graphs/:graphId/person-properties/:defId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'editor',
      );
      const result = await graphService.deletePersonPropertyDef(
        request.params.graphId,
        request.params.defId,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'person_property_def:deleted', {
        revision: result.revision,
        defId: result.defId,
      });
      realtime.broadcastToGraph(request.params.graphId, 'history:event_recorded', {
        event: result.event,
      });
      return result;
    },
  );

  // ==================== Comments, Threads & Notifications ====================

  fastify.get<{
    Params: { graphId: string };
    Querystring: { status?: string };
  }>('/api/graphs/:graphId/threads', async (request) => {
    await permissionService.requireRole(
      request.params.graphId,
      request.authUser?.id ?? null,
      'viewer',
    );
    const { status } = listThreadsQuerySchema.parse(request.query);
    const threads = await commentService.listThreads(request.params.graphId, status);
    return { threads };
  });

  fastify.post<{ Params: { graphId: string } }>(
    '/api/graphs/:graphId/threads',
    async (request, reply) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'commenter',
      );
      const input = createThreadSchema.parse(request.body);
      const result = await commentService.createThread(
        request.params.graphId,
        input,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'thread:created', {
        graphId: request.params.graphId,
        thread: result.thread,
      });
      realtime.emitNotifications(result.notifications);
      return reply.status(201).send(result.thread);
    },
  );

  fastify.patch<{ Params: { graphId: string; threadId: string } }>(
    '/api/graphs/:graphId/threads/:threadId',
    async (request) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'commenter',
      );
      const patch = updateThreadSchema.parse(request.body);
      const result = await commentService.updateThread(
        request.params.graphId,
        request.params.threadId,
        patch,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'thread:updated', {
        graphId: request.params.graphId,
        thread: result.thread,
      });
      return result.thread;
    },
  );

  fastify.delete<{ Params: { graphId: string; threadId: string } }>(
    '/api/graphs/:graphId/threads/:threadId',
    async (request) => {
      const { role } = await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'commenter',
      );
      const result = await commentService.deleteThread(
        request.params.graphId,
        request.params.threadId,
        getRequestActor(request),
        role,
      );
      realtime.broadcastToGraph(request.params.graphId, 'thread:deleted', {
        graphId: request.params.graphId,
        threadId: result.threadId,
      });
      return result;
    },
  );

  fastify.post<{ Params: { graphId: string; threadId: string } }>(
    '/api/graphs/:graphId/threads/:threadId/comments',
    async (request, reply) => {
      await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'commenter',
      );
      const input = createCommentSchema.parse(request.body);
      const result = await commentService.addComment(
        request.params.graphId,
        request.params.threadId,
        input,
        getRequestActor(request),
      );
      realtime.broadcastToGraph(request.params.graphId, 'comment:created', {
        graphId: request.params.graphId,
        threadId: request.params.threadId,
        comment: result.comment,
      });
      realtime.emitNotifications(result.notifications);
      return reply.status(201).send(result.comment);
    },
  );

  fastify.patch<{ Params: { graphId: string; commentId: string } }>(
    '/api/graphs/:graphId/comments/:commentId',
    async (request) => {
      const { role } = await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'commenter',
      );
      const patch = updateCommentSchema.parse(request.body);
      const result = await commentService.updateComment(
        request.params.graphId,
        request.params.commentId,
        patch,
        getRequestActor(request),
        role,
      );
      realtime.broadcastToGraph(request.params.graphId, 'comment:updated', {
        graphId: request.params.graphId,
        threadId: result.comment.threadId,
        comment: result.comment,
      });
      realtime.emitNotifications(result.notifications);
      return result.comment;
    },
  );

  fastify.delete<{ Params: { graphId: string; commentId: string } }>(
    '/api/graphs/:graphId/comments/:commentId',
    async (request) => {
      const { role } = await permissionService.requireRole(
        request.params.graphId,
        request.authUser?.id ?? null,
        'commenter',
      );
      const result = await commentService.deleteComment(
        request.params.graphId,
        request.params.commentId,
        getRequestActor(request),
        role,
      );
      realtime.broadcastToGraph(request.params.graphId, 'comment:deleted', {
        graphId: request.params.graphId,
        threadId: result.threadId,
        commentId: result.commentId,
        threadDeleted: result.threadDeleted,
      });
      if (result.threadDeleted) {
        realtime.broadcastToGraph(request.params.graphId, 'thread:deleted', {
          graphId: request.params.graphId,
          threadId: result.threadId,
        });
      }
      return result;
    },
  );

  fastify.get<{ Querystring: { limit?: string; unreadOnly?: string } }>(
    '/api/notifications',
    async (request) => {
      const user = requireAuthUser(request);
      const limit = request.query.limit ? Number(request.query.limit) : undefined;
      const unreadOnly = request.query.unreadOnly === 'true';
      return notificationService.listNotifications(user.id, {
        limit: Number.isFinite(limit) ? limit : undefined,
        unreadOnly,
      });
    },
  );

  fastify.post('/api/notifications/mark-read', async (request) => {
    const user = requireAuthUser(request);
    const input = markNotificationsReadSchema.parse(request.body ?? {});
    return notificationService.markRead(user.id, input);
  });
}
