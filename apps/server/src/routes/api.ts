import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import {
  batchPositionsSchema,
  createConnectionSchema,
  createConnectionTypeSchema,
  createGraphSchema,
  createPersonPropertyDefSchema,
  createPersonSchema,
  deleteConnectionTypeOptionsSchema,
  importGraphSchema,
  inviteGraphMemberSchema,
  updateConnectionSchema,
  updateConnectionTypeSchema,
  updateGraphAccessSchema,
  updateGraphMemberRoleSchema,
  updateGraphSchema,
  updatePersonPropertyDefSchema,
  updatePersonSchema,
} from '@connections/shared';
import type { GraphService } from '../services/graphService.js';
import type { PermissionService } from '../services/permissionService.js';
import type { WorkspaceService } from '../services/workspaceService.js';
import type { RealtimeGateway } from '../realtime/socketServer.js';
import { AppError } from '../services/errors.js';
import { requireAuthUser } from './auth.js';

export function registerApiRoutes(
  fastify: FastifyInstance,
  graphService: GraphService,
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
    const result = await graphService.updateGraph(request.params.graphId, patch);
    realtime.broadcastToGraph(request.params.graphId, 'graph:updated', result);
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
    const snapshot = await graphService.importGraph(request.params.graphId, payload);
    await realtime.broadcastImportedSnapshot(request.params.graphId, snapshot);
    return snapshot;
  });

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
    const result = await graphService.createPerson(request.params.graphId, input);
    realtime.broadcastToGraph(request.params.graphId, 'person:created', result);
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
      );
      realtime.broadcastToGraph(request.params.graphId, 'person:updated', result);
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
      );
      realtime.broadcastToGraph(request.params.graphId, 'person:deleted', result);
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
      const result = await graphService.commitNodePositions(request.params.graphId, positions);
      realtime.broadcastToGraph(request.params.graphId, 'nodes:positions_committed', result);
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
      const result = await graphService.createConnectionType(request.params.graphId, input);
      realtime.broadcastToGraph(request.params.graphId, 'connection_type:created', result);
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
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection_type:updated', result);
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
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection_type:deleted', result);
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
      const result = await graphService.createConnection(request.params.graphId, input);
      realtime.broadcastToGraph(request.params.graphId, 'connection:created', result);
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
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection:updated', result);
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
      );
      realtime.broadcastToGraph(request.params.graphId, 'connection:deleted', result);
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
      const result = await graphService.createPersonPropertyDef(request.params.graphId, input);
      realtime.broadcastToGraph(request.params.graphId, 'person_property_def:created', result);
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
      );
      realtime.broadcastToGraph(request.params.graphId, 'person_property_def:updated', result);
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
      );
      realtime.broadcastToGraph(request.params.graphId, 'person_property_def:deleted', result);
      return result;
    },
  );
}
