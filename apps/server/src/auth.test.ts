import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { io as createClient, type Socket } from 'socket.io-client';
import { eq } from 'drizzle-orm';
import type { ClientToServerEvents, GraphRole, ServerToClientEvents } from '@connections/shared';
import { createApp, type AppInstance } from './app.js';
import { ConsoleEmailTransport } from './services/emailService.js';
import { SESSION_COOKIE_NAME, SESSION_MAX_AGE_SECONDS } from './services/authService.js';
import { magicLinkTokens } from './db/schema.js';

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const match = list.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (!match) throw new Error('Expected session cookie to be set');
  return match.split(';')[0]!;
}

describe('FEAT-01: Magic-Link Auth, 30-Day Sessions, RBAC & Live Role Revocation', () => {
  let app: AppInstance;
  let emailTransport: ConsoleEmailTransport;
  let baseUrl: string;
  const openSockets: TestSocket[] = [];

  beforeEach(async () => {
    emailTransport = new ConsoleEmailTransport(true);
    app = await createApp({
      databaseUrl: 'pglite://memory',
      logger: false,
      emailTransport,
      exposeDevMagicLink: true,
      cookieSecure: false,
    });
    baseUrl = await app.fastify.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(async () => {
    for (const s of openSockets) {
      s.disconnect();
    }
    openSockets.length = 0;
    await app.close();
  });

  async function signInWithMagicLink(email: string, redirectTo?: string) {
    const reqRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/magic-link',
      payload: { email, redirectTo },
    });
    expect(reqRes.statusCode).toBe(200);
    const reqBody = reqRes.json() as { devMagicLink?: string };
    expect(reqBody.devMagicLink).toBeTruthy();

    const parsedUrl = new URL(reqBody.devMagicLink!);
    const token = parsedUrl.searchParams.get('token')!;
    expect(token.length).toBeGreaterThanOrEqual(20);

    const verifyRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/magic-link/verify',
      payload: { token },
    });
    expect(verifyRes.statusCode).toBe(200);

    const rawSetCookie = verifyRes.headers['set-cookie'];
    const cookie = extractSessionCookie(rawSetCookie);
    const body = verifyRes.json() as {
      user: { id: string; email: string; displayName: string; color: string };
      expiresAt: string;
      redirectTo: string | null;
    };

    return { cookie, rawSetCookie, token, ...body };
  }

  function connectClient(cookie?: string): Promise<TestSocket> {
    return new Promise((resolve, reject) => {
      const socket: TestSocket = createClient(baseUrl, {
        transports: ['websocket'],
        forceNew: true,
        ...(cookie ? { extraHeaders: { cookie } } : {}),
      });
      openSockets.push(socket);
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });
  }

  it('authenticates via single-use email magic link, sets a 30-day session cookie, and rejects reused or expired links', async () => {
    const login = await signInWithMagicLink('alice@example.com', '/g/my-graph');

    // Verify email was sent through the email transport
    expect(emailTransport.sentMessages).toHaveLength(1);
    expect(emailTransport.sentMessages[0]?.to).toBe('alice@example.com');
    expect(login.redirectTo).toBe('/g/my-graph');

    // Verify 30-day cookie attributes (HttpOnly, SameSite=Lax, Max-Age=2592000)
    const setCookieStr = Array.isArray(login.rawSetCookie)
      ? login.rawSetCookie.join('; ')
      : String(login.rawSetCookie);
    expect(setCookieStr).toContain('HttpOnly');
    expect(setCookieStr).toContain('SameSite=Lax');
    expect(setCookieStr).toContain(`Max-Age=${SESSION_MAX_AGE_SECONDS}`);

    // Verify DB session expires ~30 days from now
    const expiresDeltaDays =
      (new Date(login.expiresAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(expiresDeltaDays).toBeGreaterThan(29.9);
    expect(expiresDeltaDays).toBeLessThanOrEqual(30.1);

    // Session cookie authenticates /api/auth/me
    const meRes = await app.fastify.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: login.cookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.email).toBe('alice@example.com');

    // Reusing the same magic link token must fail
    const reuseRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/magic-link/verify',
      payload: { token: login.token },
    });
    expect(reuseRes.statusCode).toBe(400);

    // Expired magic link token must fail
    const req2 = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/magic-link',
      payload: { email: 'alice@example.com' },
    });
    const expiredToken = new URL(req2.json().devMagicLink).searchParams.get('token')!;
    await app.dbHandle.db
      .update(magicLinkTokens)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(magicLinkTokens.email, 'alice@example.com'));

    const expiredRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/magic-link/verify',
      payload: { token: expiredToken },
    });
    expect(expiredRes.statusCode).toBe(400);

    // Logout revokes session
    const logoutRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: login.cookie },
    });
    expect(logoutRes.statusCode).toBe(200);

    const meAfterLogout = await app.fastify.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: login.cookie },
    });
    expect(meAfterLogout.json().user).toBeNull();
  });

  it('rejects unauthenticated reads on private graphs and viewer writes on REST & Socket.IO', async () => {
    const owner = await signInWithMagicLink('owner@example.com');
    const viewer = await signInWithMagicLink('viewer@example.com');

    // Owner creates a private graph (default for authenticated users)
    const createRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/graphs',
      headers: { cookie: owner.cookie },
      payload: { name: 'Confidential Map', seedStarterData: false },
    });
    expect(createRes.statusCode).toBe(201);
    const graph = createRes.json();
    expect(graph.linkAccess).toBe('private');
    expect(graph.currentUserRole).toBe('owner');

    // Anonymous REST fetch -> 401
    const anonGet = await app.fastify.inject({
      method: 'GET',
      url: `/api/graphs/by-slug/${graph.slug}`,
    });
    expect(anonGet.statusCode).toBe(401);

    // Authenticated non-member REST fetch -> 403
    const outsiderGet = await app.fastify.inject({
      method: 'GET',
      url: `/api/graphs/by-slug/${graph.slug}`,
      headers: { cookie: viewer.cookie },
    });
    expect(outsiderGet.statusCode).toBe(403);

    // Anonymous Socket.IO room:join -> rejected with UNAUTHORIZED
    const anonSocket = await connectClient();
    const anonJoin = await new Promise<{ ok: boolean; code?: string }>((resolve) =>
      anonSocket.emit(
        'room:join',
        { graphId: graph.id, collaborator: { clientId: 'anon', name: 'Anon', color: '#000000' } },
        resolve,
      ),
    );
    expect(anonJoin.ok).toBe(false);
    expect(anonJoin.code).toBe('UNAUTHORIZED');

    // Owner generates a viewer invite link and viewer redeems it
    const inviteRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/members`,
      headers: { cookie: owner.cookie },
      payload: { role: 'viewer', maxUses: 2 },
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteUrl = new URL(inviteRes.json().inviteUrl);
    const inviteToken = inviteUrl.pathname.split('/').pop()!;

    const acceptRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/invites/${inviteToken}/accept`,
      headers: { cookie: viewer.cookie },
    });
    expect(acceptRes.statusCode).toBe(200);
    expect(acceptRes.json().role).toBe('viewer');

    // Viewer can read via REST
    const viewerGet = await app.fastify.inject({
      method: 'GET',
      url: `/api/graphs/${graph.id}`,
      headers: { cookie: viewer.cookie },
    });
    expect(viewerGet.statusCode).toBe(200);
    expect(viewerGet.json().currentUserRole).toBe('viewer');

    // Viewer REST write -> 403
    const viewerRestWrite = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/people`,
      headers: { cookie: viewer.cookie },
      payload: { name: 'Blocked Person' },
    });
    expect(viewerRestWrite.statusCode).toBe(403);

    // Viewer Socket.IO join succeeds with verified identity, but mutation is rejected
    const viewerSocket = await connectClient(viewer.cookie);
    const viewerJoin = await new Promise<{
      ok: boolean;
      snapshot?: { currentUserRole: GraphRole };
      roster?: Array<{ name: string; userId?: string | null; role?: GraphRole }>;
    }>((resolve) =>
      viewerSocket.emit(
        'room:join',
        { graphId: graph.id, collaborator: { clientId: 'v1', name: 'Spoofed Name', color: '#111111' } },
        resolve,
      ),
    );
    expect(viewerJoin.ok).toBe(true);
    expect(viewerJoin.snapshot?.currentUserRole).toBe('viewer');
    // Presence privacy: server enforces verified account displayName, ignoring spoofed payload
    expect(viewerJoin.roster?.[0]?.name).toBe(viewer.user.displayName);
    expect(viewerJoin.roster?.[0]?.userId).toBe(viewer.user.id);

    const viewerWsWrite = await new Promise<{ ok: boolean; error?: string }>((resolve) =>
      viewerSocket.emit(
        'person:create',
        {
          graphId: graph.id,
          data: { name: 'Should Fail', description: '', tags: [], properties: {}, pinned: false, avatarUrl: null },
        },
        resolve,
      ),
    );
    expect(viewerWsWrite.ok).toBe(false);
    expect(viewerWsWrite.error).toMatch(/editor/i);
  });

  it('immediately revokes Socket.IO write capability when an owner downgrades a connected editor to viewer', async () => {
    const owner = await signInWithMagicLink('owner2@example.com');
    const editor = await signInWithMagicLink('editor2@example.com');

    const createRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/graphs',
      headers: { cookie: owner.cookie },
      payload: { name: 'Live Downgrade Test', seedStarterData: false },
    });
    const graph = createRes.json();

    // Add editor2 as editor directly
    const addRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/members`,
      headers: { cookie: owner.cookie },
      payload: { email: editor.user.email, role: 'editor' },
    });
    expect(addRes.statusCode).toBe(201);
    const editorMemberId = addRes.json().member.id;

    // Editor connects via Socket.IO and successfully creates a person
    const editorSocket = await connectClient(editor.cookie);
    const joinRes = await new Promise<{ ok: boolean }>((resolve) =>
      editorSocket.emit(
        'room:join',
        { graphId: graph.id, collaborator: { clientId: 'e1', name: 'Ed', color: '#10b981' } },
        resolve,
      ),
    );
    expect(joinRes.ok).toBe(true);

    const writeBefore = await new Promise<{ ok: boolean }>((resolve) =>
      editorSocket.emit(
        'person:create',
        {
          graphId: graph.id,
          data: { name: 'Allowed Person', description: '', tags: [], properties: {}, pinned: false, avatarUrl: null },
        },
        resolve,
      ),
    );
    expect(writeBefore.ok).toBe(true);

    // Owner downgrades editor -> viewer while editor is connected
    const roleChangedPromise = new Promise<{ graphId: string; role: GraphRole | null }>((resolve) => {
      editorSocket.once('access:role_changed', resolve);
    });

    const patchRes = await app.fastify.inject({
      method: 'PATCH',
      url: `/api/graphs/${graph.id}/members/${editorMemberId}`,
      headers: { cookie: owner.cookie },
      payload: { role: 'viewer' },
    });
    expect(patchRes.statusCode).toBe(200);

    const roleEvent = await roleChangedPromise;
    expect(roleEvent.graphId).toBe(graph.id);
    expect(roleEvent.role).toBe('viewer');

    // In-flight / immediate subsequent write event from that same socket is now rejected
    const writeAfter = await new Promise<{ ok: boolean; error?: string }>((resolve) =>
      editorSocket.emit(
        'person:create',
        {
          graphId: graph.id,
          data: { name: 'Rejected After Downgrade', description: '', tags: [], properties: {}, pinned: false, avatarUrl: null },
        },
        resolve,
      ),
    );
    expect(writeAfter.ok).toBe(false);
    expect(writeAfter.error).toMatch(/editor/i);

    // Removing the member completely emits role: null
    const revokedPromise = new Promise<{ graphId: string; role: GraphRole | null }>((resolve) => {
      editorSocket.once('access:role_changed', resolve);
    });
    const removeRes = await app.fastify.inject({
      method: 'DELETE',
      url: `/api/graphs/${graph.id}/members/${editorMemberId}`,
      headers: { cookie: owner.cookie },
    });
    expect(removeRes.statusCode).toBe(200);

    const revokedEvent = await revokedPromise;
    expect(revokedEvent.role).toBeNull();
  });
});
