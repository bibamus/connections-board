import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  type AuthUser,
  addWorkspaceMemberSchema,
  createWorkspaceSchema,
  requestMagicLinkSchema,
  updateProfileSchema,
  verifyMagicLinkSchema,
} from '@connections/shared';
import {
  type AuthService,
  SESSION_COOKIE_NAME,
  buildClearSessionCookie,
  buildSessionCookie,
  parseCookieHeader,
} from '../services/authService.js';
import type { PermissionConfig } from '../services/permissionService.js';
import type { WorkspaceService } from '../services/workspaceService.js';
import { AppError } from '../services/errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthUser | null;
    authSessionId: string | null;
    authSessionToken: string | null;
  }
}

export function requireAuthUser(request: FastifyRequest): AuthUser {
  if (!request.authUser) {
    throw new AppError(401, 'Authentication required. Please sign in with your email.');
  }
  return request.authUser;
}

export function registerAuthRoutes(
  fastify: FastifyInstance,
  authService: AuthService,
  workspaceService: WorkspaceService,
  permissionConfig: PermissionConfig,
  options: { clientOrigin: string; cookieSecure: boolean },
): void {
  fastify.decorateRequest('authUser', null);
  fastify.decorateRequest('authSessionId', null);
  fastify.decorateRequest('authSessionToken', null);

  const allowedOrigins =
    options.clientOrigin === '*'
      ? null
      : new Set(
          options.clientOrigin
            .split(',')
            .map((s) => s.trim().replace(/\/+$/, ''))
            .filter(Boolean),
        );

  fastify.addHook('onRequest', async (request) => {
    const cookies = parseCookieHeader(request.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) return;

    request.authSessionToken = token;
    const session = await authService.getSessionUser(token);
    if (session) {
      request.authUser = session.user;
      request.authSessionId = session.sessionId;
    }
  });

  // Basic CSRF origin check for cookie-authenticated state-changing requests
  fastify.addHook('preHandler', async (request) => {
    const method = request.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    if (!request.authUser) return;

    const originHeader = request.headers.origin;
    if (originHeader && allowedOrigins) {
      const normalizedOrigin = originHeader.replace(/\/+$/, '');
      const hostOrigin = request.headers.host
        ? `${request.protocol}://${request.headers.host}`
        : null;
      if (!allowedOrigins.has(normalizedOrigin) && normalizedOrigin !== hostOrigin) {
        throw new AppError(403, 'Cross-origin request rejected');
      }
    }
  });

  // ==================== Magic Link Auth ====================

  fastify.post('/api/auth/magic-link', async (request) => {
    const input = requestMagicLinkSchema.parse(request.body);
    return authService.requestMagicLink({
      email: input.email,
      redirectTo: input.redirectTo,
      ipAddress: request.ip,
    });
  });

  fastify.post('/api/auth/magic-link/verify', async (request, reply) => {
    const input = verifyMagicLinkSchema.parse(request.body);
    const result = await authService.verifyMagicLink({
      token: input.token,
      userAgent: typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : '',
      ipAddress: request.ip,
    });

    reply.header(
      'Set-Cookie',
      buildSessionCookie(result.sessionToken, { secure: options.cookieSecure }),
    );

    return {
      user: result.user,
      expiresAt: result.expiresAt.toISOString(),
      redirectTo: result.redirectTo,
    };
  });

  fastify.post('/api/auth/logout', async (request, reply) => {
    await authService.revokeSessionByToken(request.authSessionToken ?? undefined);
    reply.header('Set-Cookie', buildClearSessionCookie({ secure: options.cookieSecure }));
    return { ok: true };
  });

  fastify.get('/api/auth/me', async (request) => {
    return {
      user: request.authUser,
      authRequired: permissionConfig.authRequired,
      allowGuestGraphs: permissionConfig.allowGuestGraphs,
    };
  });

  fastify.patch('/api/auth/me', async (request) => {
    const user = requireAuthUser(request);
    const patch = updateProfileSchema.parse(request.body);
    const updated = await authService.updateProfile(user.id, patch);
    return { user: updated };
  });

  // ==================== Active 30-Day Sessions ====================

  fastify.get('/api/auth/sessions', async (request) => {
    const user = requireAuthUser(request);
    const list = await authService.listUserSessions(user.id, request.authSessionId);
    return { sessions: list };
  });

  fastify.delete<{ Params: { sessionId: string } }>(
    '/api/auth/sessions/:sessionId',
    async (request, reply) => {
      const user = requireAuthUser(request);
      await authService.revokeSessionById(user.id, request.params.sessionId);
      if (request.params.sessionId === request.authSessionId) {
        reply.header('Set-Cookie', buildClearSessionCookie({ secure: options.cookieSecure }));
      }
      return { ok: true };
    },
  );

  fastify.post('/api/auth/sessions/revoke-others', async (request) => {
    const user = requireAuthUser(request);
    if (!request.authSessionId) {
      return { revokedCount: 0 };
    }
    const revokedCount = await authService.revokeOtherSessions(user.id, request.authSessionId);
    return { revokedCount };
  });

  // ==================== Workspaces ====================

  fastify.get('/api/workspaces', async (request) => {
    const user = requireAuthUser(request);
    const list = await workspaceService.listWorkspaces(user.id);
    return { workspaces: list };
  });

  fastify.post('/api/workspaces', async (request, reply) => {
    const user = requireAuthUser(request);
    const input = createWorkspaceSchema.parse(request.body);
    const workspace = await workspaceService.createWorkspace(user.id, input);
    return reply.status(201).send(workspace);
  });

  fastify.get<{ Params: { workspaceId: string } }>(
    '/api/workspaces/:workspaceId/members',
    async (request) => {
      const user = requireAuthUser(request);
      const members = await workspaceService.listMembers(request.params.workspaceId, user.id);
      return { members };
    },
  );

  fastify.post<{ Params: { workspaceId: string } }>(
    '/api/workspaces/:workspaceId/members',
    async (request, reply) => {
      const user = requireAuthUser(request);
      const input = addWorkspaceMemberSchema.parse(request.body);
      const member = await workspaceService.addMember(request.params.workspaceId, user.id, input);
      return reply.status(201).send({ member });
    },
  );

  fastify.delete<{ Params: { workspaceId: string; memberId: string } }>(
    '/api/workspaces/:workspaceId/members/:memberId',
    async (request) => {
      const user = requireAuthUser(request);
      await workspaceService.removeMember(
        request.params.workspaceId,
        user.id,
        request.params.memberId,
      );
      return { ok: true };
    },
  );

  fastify.delete<{ Params: { workspaceId: string } }>(
    '/api/workspaces/:workspaceId',
    async (request) => {
      const user = requireAuthUser(request);
      await workspaceService.deleteWorkspace(request.params.workspaceId, user.id);
      return { ok: true };
    },
  );
}
