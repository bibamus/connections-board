import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { io as createClient, type Socket } from 'socket.io-client';
import {
  type ClientToServerEvents,
  type Comment,
  type CommentThread,
  type GraphSnapshot,
  type Notification,
  type NotificationsListResponse,
  type ServerToClientEvents,
  type SimpleSocketAck,
  type SocketAck,
  formatPersonMentionToken,
  formatUserMentionToken,
} from '@connections/shared';
import { createApp, type AppInstance } from './app.js';
import { ConsoleEmailTransport } from './services/emailService.js';
import { SESSION_COOKIE_NAME } from './services/authService.js';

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

describe('FEAT-07: Comments, Threads, @Mentions, Reactions & Live Notifications', () => {
  let app: AppInstance;
  let baseUrl: string;
  const openSockets: TestSocket[] = [];

  beforeEach(async () => {
    app = await createApp({
      databaseUrl: 'pglite://memory',
      logger: false,
      emailTransport: new ConsoleEmailTransport(true),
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

  async function signIn(email: string, displayName?: string) {
    const reqRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/magic-link',
      payload: { email },
    });
    expect(reqRes.statusCode).toBe(200);
    const { devMagicLink } = reqRes.json() as { devMagicLink: string };
    const token = new URL(devMagicLink).searchParams.get('token')!;

    const verifyRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/auth/magic-link/verify',
      payload: { token },
    });
    expect(verifyRes.statusCode).toBe(200);
    const cookie = extractSessionCookie(verifyRes.headers['set-cookie']);
    let user = (
      verifyRes.json() as {
        user: { id: string; email: string; displayName: string; color: string };
      }
    ).user;

    if (displayName) {
      const patchRes = await app.fastify.inject({
        method: 'PATCH',
        url: '/api/auth/me',
        headers: { cookie },
        payload: { displayName },
      });
      expect(patchRes.statusCode).toBe(200);
      user = (patchRes.json() as { user: typeof user }).user;
    }

    return { cookie, user };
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

  function joinRoom(
    socket: TestSocket,
    graphId: string,
    collaborator: { clientId: string; name: string; color: string },
  ) {
    return new Promise<{ ok: boolean; snapshot?: GraphSnapshot }>((resolve) => {
      socket.emit('room:join', { graphId, collaborator }, resolve);
    });
  }

  it('allows commenter role to create/reply/react/resolve comments while blocking graph edits, and blocks viewer from commenting', async () => {
    const owner = await signIn('owner@example.com', 'Owner Alice');
    const commenter = await signIn('commenter@example.com', 'Commenter Sam');
    const viewer = await signIn('viewer@example.com', 'Viewer Lee');

    // Owner creates private graph
    const createGraphRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/graphs',
      headers: { cookie: owner.cookie },
      payload: { name: 'Comment RBAC Graph', seedStarterData: true, linkAccess: 'private' },
    });
    expect(createGraphRes.statusCode).toBe(201);
    const graph = createGraphRes.json() as GraphSnapshot;
    const person = graph.people[0]!;

    // Invite commenter and viewer
    await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/members`,
      headers: { cookie: owner.cookie },
      payload: { email: commenter.user.email, role: 'commenter' },
    });
    await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/members`,
      headers: { cookie: owner.cookie },
      payload: { email: viewer.user.email, role: 'viewer' },
    });

    // Commenter is blocked from editing nodes/connections (REST & Socket)
    const editRestRes = await app.fastify.inject({
      method: 'PATCH',
      url: `/api/graphs/${graph.id}/people/${person.id}`,
      headers: { cookie: commenter.cookie },
      payload: { name: 'Hacked Name' },
    });
    expect(editRestRes.statusCode).toBe(403);

    const commenterSocket = await connectClient(commenter.cookie);
    await joinRoom(commenterSocket, graph.id, {
      clientId: 'c-sam',
      name: commenter.user.displayName,
      color: commenter.user.color,
    });

    const editSocketAck = await new Promise<SocketAck<unknown>>((resolve) => {
      commenterSocket.emit(
        'person:update',
        { graphId: graph.id, personId: person.id, patch: { name: 'Nope' } },
        resolve,
      );
    });
    expect(editSocketAck.ok).toBe(false);

    // Commenter CAN create a thread, reply, react, and resolve
    const createThreadRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/threads`,
      headers: { cookie: commenter.cookie },
      payload: {
        anchorType: 'person',
        personId: person.id,
        body: 'Is this role still current?',
      },
    });
    expect(createThreadRes.statusCode).toBe(201);
    const thread = createThreadRes.json() as CommentThread;
    expect(thread.comments).toHaveLength(1);
    expect(thread.status).toBe('open');

    const replyAck = await new Promise<SimpleSocketAck<Comment>>((resolve) => {
      commenterSocket.emit(
        'comment:create',
        { graphId: graph.id, threadId: thread.id, data: { body: 'Following up!' } },
        resolve,
      );
    });
    expect(replyAck.ok).toBe(true);

    const reactAck = await new Promise<SimpleSocketAck<Comment>>((resolve) => {
      commenterSocket.emit(
        'comment:update',
        {
          graphId: graph.id,
          commentId: thread.comments[0]!.id,
          patch: { toggleReaction: '👍' },
        },
        resolve,
      );
    });
    expect(reactAck.ok).toBe(true);
    if (reactAck.ok) {
      expect(reactAck.data.reactions['👍']).toContain(`user:${commenter.user.id}`);
    }

    const resolveRes = await app.fastify.inject({
      method: 'PATCH',
      url: `/api/graphs/${graph.id}/threads/${thread.id}`,
      headers: { cookie: commenter.cookie },
      payload: { status: 'resolved' },
    });
    expect(resolveRes.statusCode).toBe(200);
    expect((resolveRes.json() as CommentThread).status).toBe('resolved');

    // Viewer can READ threads, but is blocked from creating or replying
    const viewerReadRes = await app.fastify.inject({
      method: 'GET',
      url: `/api/graphs/${graph.id}/threads?status=all`,
      headers: { cookie: viewer.cookie },
    });
    expect(viewerReadRes.statusCode).toBe(200);
    expect((viewerReadRes.json() as { threads: CommentThread[] }).threads).toHaveLength(1);

    const viewerCreateRes = await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/threads`,
      headers: { cookie: viewer.cookie },
      payload: { anchorType: 'canvas', x: 10, y: 20, body: 'Should be blocked' },
    });
    expect(viewerCreateRes.statusCode).toBe(403);
  });

  it('delivers real-time comments, @mention notifications on personal user rooms, and thread reply notifications', async () => {
    const alice = await signIn('alice@example.com', 'Alice');
    const bob = await signIn('bob@example.com', 'Bob');
    const outsider = await signIn('outsider@example.com', 'Outsider');

    const createGraphRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/graphs',
      headers: { cookie: alice.cookie },
      payload: { name: 'Team Discussion', seedStarterData: true, linkAccess: 'private' },
    });
    const graph = createGraphRes.json() as GraphSnapshot;
    const targetPerson = graph.people[0]!;

    // Add Bob as editor (also creates an 'invite' notification for Bob)
    await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/members`,
      headers: { cookie: alice.cookie },
      payload: { email: bob.user.email, role: 'editor' },
    });

    // Mark Bob's invite notification as read first so we measure mention/reply cleanly
    await app.fastify.inject({
      method: 'POST',
      url: '/api/notifications/mark-read',
      headers: { cookie: bob.cookie },
      payload: { all: true },
    });

    const socketA = await connectClient(alice.cookie);
    const socketB = await connectClient(bob.cookie);
    const socketOutsider = await connectClient(outsider.cookie);

    await joinRoom(socketA, graph.id, { clientId: 'a', name: 'Alice', color: alice.user.color });
    await joinRoom(socketB, graph.id, { clientId: 'b', name: 'Bob', color: bob.user.color });

    // Listen on Bob for both canvas thread:created and personal notification:new
    const threadReceivedOnB = new Promise<CommentThread>((resolve) => {
      socketB.once('thread:created', (p) => resolve(p.thread));
    });
    const notifReceivedOnB = new Promise<Notification>((resolve) => {
      socketB.once('notification:new', (p) => resolve(p.notification));
    });
    let outsiderGotNotif = false;
    socketOutsider.on('notification:new', () => {
      outsiderGotNotif = true;
    });

    // Alice creates a canvas-pinned thread mentioning Bob, linking a Person, and trying to mention Outsider
    const body = `Hey ${formatUserMentionToken('Bob', bob.user.id)}, check ${formatPersonMentionToken(targetPerson.name, targetPerson.id)} (ignore ${formatUserMentionToken('Outsider', outsider.user.id)})`;
    const createAck = await new Promise<SimpleSocketAck<CommentThread>>((resolve) => {
      socketA.emit(
        'thread:create',
        {
          graphId: graph.id,
          data: { anchorType: 'canvas', x: 240, y: 120, body },
        },
        resolve,
      );
    });
    expect(createAck.ok).toBe(true);
    if (!createAck.ok) return;

    const [bThread, bNotif] = await Promise.all([threadReceivedOnB, notifReceivedOnB]);
    expect(bThread.id).toBe(createAck.data.id);
    expect(bThread.comments[0]?.mentionedUserIds).toEqual([bob.user.id]);
    expect(bThread.comments[0]?.mentionedPersonIds).toEqual([targetPerson.id]);

    expect(bNotif.kind).toBe('mention');
    expect(bNotif.userId).toBe(bob.user.id);
    expect(bNotif.payload.threadId).toBe(createAck.data.id);
    expect(bNotif.payload.graphSlug).toBe(graph.slug);
    expect(bNotif.payload.snippet).toContain('@Bob');
    expect(bNotif.payload.snippet).toContain(`#${targetPerson.name}`);
    expect(outsiderGotNotif).toBe(false);

    // Alice leaves the graph room, Bob replies -> Alice still receives live thread_reply notification on her personal room!
    socketA.emit('room:leave', { graphId: graph.id });
    const replyNotifOnA = new Promise<Notification>((resolve) => {
      socketA.once('notification:new', (p) => resolve(p.notification));
    });

    const replyAck = await new Promise<SimpleSocketAck<Comment>>((resolve) => {
      socketB.emit(
        'comment:create',
        {
          graphId: graph.id,
          threadId: createAck.data.id,
          data: { body: 'On it, thanks!' },
        },
        resolve,
      );
    });
    expect(replyAck.ok).toBe(true);

    const aNotif = await replyNotifOnA;
    expect(aNotif.kind).toBe('thread_reply');
    expect(aNotif.userId).toBe(alice.user.id);
    expect(aNotif.payload.actorName).toBe('Bob');

    // Verify GET /api/notifications and mark-read for Bob
    const listNotifRes = await app.fastify.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: { cookie: bob.cookie },
    });
    expect(listNotifRes.statusCode).toBe(200);
    const notifData = listNotifRes.json() as NotificationsListResponse;
    expect(notifData.unreadCount).toBe(1);

    const markRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/notifications/mark-read',
      headers: { cookie: bob.cookie },
      payload: { notificationIds: [bNotif.id] },
    });
    expect(markRes.statusCode).toBe(200);
    expect((markRes.json() as { unreadCount: number }).unreadCount).toBe(0);
  });

  it('cascades thread deletions cleanly when anchored people or connections are deleted and supports owner moderation', async () => {
    const owner = await signIn('mod-owner@example.com', 'Owner');
    const member = await signIn('mod-member@example.com', 'Member');

    const createGraphRes = await app.fastify.inject({
      method: 'POST',
      url: '/api/graphs',
      headers: { cookie: owner.cookie },
      payload: { name: 'Cascade Comments Graph', seedStarterData: true, linkAccess: 'private' },
    });
    const graph = createGraphRes.json() as GraphSnapshot;

    await app.fastify.inject({
      method: 'POST',
      url: `/api/graphs/${graph.id}/members`,
      headers: { cookie: owner.cookie },
      payload: { email: member.user.email, role: 'commenter' },
    });

    const p1 = graph.people[0]!;
    const conn = graph.connections.find(
      (c) => c.sourcePersonId !== p1.id && c.targetPersonId !== p1.id,
    ) ?? graph.connections[0]!;

    // Create 3 threads: person-anchored, connection-anchored, and canvas-pinned
    const tPerson = (
      await app.fastify.inject({
        method: 'POST',
        url: `/api/graphs/${graph.id}/threads`,
        headers: { cookie: member.cookie },
        payload: { anchorType: 'person', personId: p1.id, body: 'Person thread' },
      })
    ).json() as CommentThread;

    const tConn = (
      await app.fastify.inject({
        method: 'POST',
        url: `/api/graphs/${graph.id}/threads`,
        headers: { cookie: member.cookie },
        payload: { anchorType: 'connection', connectionId: conn.id, body: 'Conn thread' },
      })
    ).json() as CommentThread;

    const tCanvas = (
      await app.fastify.inject({
        method: 'POST',
        url: `/api/graphs/${graph.id}/threads`,
        headers: { cookie: member.cookie },
        payload: { anchorType: 'canvas', x: 50, y: 60, body: 'Canvas thread' },
      })
    ).json() as CommentThread;

    // Reposition canvas thread
    const moveRes = await app.fastify.inject({
      method: 'PATCH',
      url: `/api/graphs/${graph.id}/threads/${tCanvas.id}`,
      headers: { cookie: member.cookie },
      payload: { x: 180, y: 220 },
    });
    expect(moveRes.statusCode).toBe(200);
    expect(moveRes.json() as CommentThread).toMatchObject({ x: 180, y: 220 });

    // Owner moderates/deletes member's only comment on canvas thread -> deletes canvas thread too
    const modDelRes = await app.fastify.inject({
      method: 'DELETE',
      url: `/api/graphs/${graph.id}/comments/${tCanvas.comments[0]!.id}`,
      headers: { cookie: owner.cookie },
    });
    expect(modDelRes.statusCode).toBe(200);
    expect(modDelRes.json()).toMatchObject({ threadDeleted: true, threadId: tCanvas.id });

    // Connect member socket to observe thread:deleted events when owner deletes person & connection
    const memberSocket = await connectClient(member.cookie);
    await joinRoom(memberSocket, graph.id, {
      clientId: 'm1',
      name: 'Member',
      color: member.user.color,
    });

    const deletedThreadIds: string[] = [];
    memberSocket.on('thread:deleted', ({ threadId }) => {
      deletedThreadIds.push(threadId);
    });

    // Delete connection first (if not already attached to p1), then delete p1
    await app.fastify.inject({
      method: 'DELETE',
      url: `/api/graphs/${graph.id}/connections/${conn.id}`,
      headers: { cookie: owner.cookie },
    });
    await app.fastify.inject({
      method: 'DELETE',
      url: `/api/graphs/${graph.id}/people/${p1.id}`,
      headers: { cookie: owner.cookie },
    });

    // Wait briefly for socket events to arrive
    await new Promise((r) => setTimeout(r, 60));

    expect(deletedThreadIds).toContain(tConn.id);
    expect(deletedThreadIds).toContain(tPerson.id);

    const remainingRes = await app.fastify.inject({
      method: 'GET',
      url: `/api/graphs/${graph.id}/threads`,
      headers: { cookie: owner.cookie },
    });
    expect((remainingRes.json() as { threads: CommentThread[] }).threads).toHaveLength(0);
  });
});
