import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { createDatabase, type DatabaseHandle } from './db/index.js';
import { GraphService } from './services/graphService.js';
import { RealtimeGateway } from './realtime/socketServer.js';
import { registerApiRoutes } from './routes/api.js';

export interface CreateAppOptions {
  databaseUrl?: string;
  clientOrigin?: string;
  logger?: boolean;
}

export interface AppInstance {
  fastify: FastifyInstance;
  realtime: RealtimeGateway;
  graphService: GraphService;
  dbHandle: DatabaseHandle;
  close: () => Promise<void>;
}

export async function createApp(options: CreateAppOptions = {}): Promise<AppInstance> {
  const clientOrigin = options.clientOrigin ?? process.env.CLIENT_ORIGIN ?? '*';
  const dbHandle = await createDatabase(options.databaseUrl);
  const graphService = new GraphService(dbHandle.db);

  const fastify = Fastify({
    logger: options.logger ?? false,
  });

  await fastify.register(cors, {
    origin: clientOrigin === '*' ? true : clientOrigin.split(',').map((s) => s.trim()),
    credentials: true,
  });

  const realtime = new RealtimeGateway(fastify.server, graphService, clientOrigin);
  registerApiRoutes(fastify, graphService, realtime);

  return {
    fastify,
    realtime,
    graphService,
    dbHandle,
    close: async () => {
      await realtime.io.close();
      await fastify.close();
      await dbHandle.close();
    },
  };
}
