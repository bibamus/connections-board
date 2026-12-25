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
  updateConnectionSchema,
  updateConnectionTypeSchema,
  updateGraphSchema,
  updatePersonPropertyDefSchema,
  updatePersonSchema,
} from '@connections/shared';
import type { GraphService } from '../services/graphService.js';
import type { RealtimeGateway } from '../realtime/socketServer.js';
import { AppError } from '../services/errors.js';

export function registerApiRoutes(
  fastify: FastifyInstance,
  graphService: GraphService,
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

  fastify.get('/api/graphs', async () => {
    const list = await graphService.listGraphs();
    return { graphs: list };
  });

  fastify.post('/api/graphs', async (request, reply) => {
    const input = createGraphSchema.parse(request.body);
    const snapshot = await graphService.createGraph(input);
    return reply.status(201).send(snapshot);
  });

  fastify.get<{ Params: { slug: string } }>('/api/graphs/by-slug/:slug', async (request) => {
    return graphService.getGraphBySlug(request.params.slug);
  });

  fastify.get<{ Params: { graphId: string } }>('/api/graphs/:graphId', async (request) => {
    return graphService.getGraphById(request.params.graphId);
  });

  fastify.patch<{ Params: { graphId: string } }>('/api/graphs/:graphId', async (request) => {
    const patch = updateGraphSchema.parse(request.body);
    const result = await graphService.updateGraph(request.params.graphId, patch);
    realtime.broadcastToGraph(request.params.graphId, 'graph:updated', result);
    return result;
  });

  fastify.delete<{ Params: { graphId: string } }>('/api/graphs/:graphId', async (request) => {
    return graphService.deleteGraph(request.params.graphId);
  });

  fastify.post<{ Params: { graphId: string } }>('/api/graphs/:graphId/import', async (request) => {
    const payload = importGraphSchema.parse(request.body);
    const snapshot = await graphService.importGraph(request.params.graphId, payload);
    realtime.broadcastToGraph(request.params.graphId, 'graph:imported', { snapshot });
    return snapshot;
  });

  // ==================== People ====================

  fastify.post<{ Params: { graphId: string } }>('/api/graphs/:graphId/people', async (request, reply) => {
    const input = createPersonSchema.parse(request.body);
    const result = await graphService.createPerson(request.params.graphId, input);
    realtime.broadcastToGraph(request.params.graphId, 'person:created', result);
    return reply.status(201).send(result);
  });

  fastify.patch<{ Params: { graphId: string; personId: string } }>(
    '/api/graphs/:graphId/people/:personId',
    async (request) => {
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
      const input = createConnectionTypeSchema.parse(request.body);
      const result = await graphService.createConnectionType(request.params.graphId, input);
      realtime.broadcastToGraph(request.params.graphId, 'connection_type:created', result);
      return reply.status(201).send(result);
    },
  );

  fastify.patch<{ Params: { graphId: string; typeId: string } }>(
    '/api/graphs/:graphId/connection-types/:typeId',
    async (request) => {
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
      const input = createConnectionSchema.parse(request.body);
      const result = await graphService.createConnection(request.params.graphId, input);
      realtime.broadcastToGraph(request.params.graphId, 'connection:created', result);
      return reply.status(201).send(result);
    },
  );

  fastify.patch<{ Params: { graphId: string; connectionId: string } }>(
    '/api/graphs/:graphId/connections/:connectionId',
    async (request) => {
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
      const input = createPersonPropertyDefSchema.parse(request.body);
      const result = await graphService.createPersonPropertyDef(request.params.graphId, input);
      realtime.broadcastToGraph(request.params.graphId, 'person_property_def:created', result);
      return reply.status(201).send(result);
    },
  );

  fastify.patch<{ Params: { graphId: string; defId: string } }>(
    '/api/graphs/:graphId/person-properties/:defId',
    async (request) => {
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
      const result = await graphService.deletePersonPropertyDef(
        request.params.graphId,
        request.params.defId,
      );
      realtime.broadcastToGraph(request.params.graphId, 'person_property_def:deleted', result);
      return result;
    },
  );
}
