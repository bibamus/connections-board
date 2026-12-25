import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { createDatabase, type DatabaseHandle } from './db/index.js';
import { GraphService } from './services/graphService.js';
import { HistoryService } from './services/historyService.js';
import { NotificationService } from './services/notificationService.js';
import { CommentService } from './services/commentService.js';
import { EmailService, type EmailTransport } from './services/emailService.js';
import { AuthService } from './services/authService.js';
import { PermissionService, type PermissionConfig } from './services/permissionService.js';
import { WorkspaceService } from './services/workspaceService.js';
import { RealtimeGateway } from './realtime/socketServer.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerApiRoutes } from './routes/api.js';

export interface CreateAppOptions {
  databaseUrl?: string;
  clientOrigin?: string;
  appUrl?: string;
  logger?: boolean;
  authRequired?: boolean;
  allowGuestGraphs?: boolean;
  cookieSecure?: boolean;
  exposeDevMagicLink?: boolean;
  emailTransport?: EmailTransport;
  rateLimitMaxPerEmail?: number;
  rateLimitMaxPerIp?: number;
}

export interface AppInstance {
  fastify: FastifyInstance;
  realtime: RealtimeGateway;
  graphService: GraphService;
  historyService: HistoryService;
  commentService: CommentService;
  notificationService: NotificationService;
  authService: AuthService;
  permissionService: PermissionService;
  workspaceService: WorkspaceService;
  emailService: EmailService;
  dbHandle: DatabaseHandle;
  close: () => Promise<void>;
}

function parseBoolEnv(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined) return fallback;
  return val.toLowerCase() === 'true' || val === '1';
}

export async function createApp(options: CreateAppOptions = {}): Promise<AppInstance> {
  const clientOrigin = options.clientOrigin ?? process.env.CLIENT_ORIGIN ?? '*';
  const defaultAppUrl =
    options.appUrl ??
    process.env.APP_URL ??
    (clientOrigin !== '*' ? clientOrigin.split(',')[0]?.trim() : undefined) ??
    'http://localhost:5173';

  const authRequired = options.authRequired ?? parseBoolEnv(process.env.AUTH_REQUIRED, false);
  const allowGuestGraphs =
    options.allowGuestGraphs ?? parseBoolEnv(process.env.ALLOW_GUEST_GRAPHS, !authRequired);
  const cookieSecure =
    options.cookieSecure ?? parseBoolEnv(process.env.COOKIE_SECURE, process.env.NODE_ENV === 'production');

  const permissionConfig: PermissionConfig = {
    authRequired,
    allowGuestGraphs,
    appUrl: defaultAppUrl,
  };

  const dbHandle = await createDatabase(options.databaseUrl);
  const emailService = new EmailService(options.emailTransport);
  const authService = new AuthService(dbHandle.db, emailService, {
    appUrl: defaultAppUrl,
    exposeDevMagicLink: options.exposeDevMagicLink,
    rateLimitMaxPerEmail: options.rateLimitMaxPerEmail,
    rateLimitMaxPerIp: options.rateLimitMaxPerIp,
  });
  const permissionService = new PermissionService(dbHandle.db, emailService, permissionConfig);
  const workspaceService = new WorkspaceService(dbHandle.db);
  const graphService = new GraphService(dbHandle.db);
  const historyService = new HistoryService(dbHandle.db, graphService);
  const notificationService = new NotificationService(dbHandle.db);
  const commentService = new CommentService(dbHandle.db, notificationService);

  const fastify = Fastify({
    logger: options.logger ?? false,
  });

  await fastify.register(cors, {
    origin: clientOrigin === '*' ? true : clientOrigin.split(',').map((s) => s.trim()),
    credentials: true,
  });

  const realtime = new RealtimeGateway(
    fastify.server,
    graphService,
    historyService,
    commentService,
    authService,
    permissionService,
    clientOrigin,
  );

  registerAuthRoutes(fastify, authService, workspaceService, permissionConfig, {
    clientOrigin,
    cookieSecure,
  });
  registerApiRoutes(
    fastify,
    graphService,
    historyService,
    commentService,
    notificationService,
    permissionService,
    workspaceService,
    realtime,
  );

  return {
    fastify,
    realtime,
    graphService,
    historyService,
    commentService,
    notificationService,
    authService,
    permissionService,
    workspaceService,
    emailService,
    dbHandle,
    close: async () => {
      await realtime.io.close();
      await fastify.close();
      await dbHandle.close();
    },
  };
}
