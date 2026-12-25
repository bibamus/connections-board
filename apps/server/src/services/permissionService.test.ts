import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseHandle } from '../db/index.js';
import { ConsoleEmailTransport, EmailService } from './emailService.js';
import { AuthService } from './authService.js';
import { PermissionService } from './permissionService.js';
import { WorkspaceService } from './workspaceService.js';
import { GraphService } from './graphService.js';
import { graphMembers } from '../db/schema.js';
import { eq } from 'drizzle-orm';

describe('PermissionService role precedence & protections', () => {
  let dbHandle: DatabaseHandle;
  let emailTransport: ConsoleEmailTransport;
  let authService: AuthService;
  let permissionService: PermissionService;
  let workspaceService: WorkspaceService;
  let graphService: GraphService;

  beforeEach(async () => {
    dbHandle = await createDatabase('pglite://memory');
    emailTransport = new ConsoleEmailTransport(true);
    const emailService = new EmailService(emailTransport);
    authService = new AuthService(dbHandle.db, emailService, {
      appUrl: 'http://localhost:5173',
      exposeDevMagicLink: true,
    });
    permissionService = new PermissionService(dbHandle.db, emailService, {
      authRequired: false,
      allowGuestGraphs: true,
      appUrl: 'http://localhost:5173',
    });
    workspaceService = new WorkspaceService(dbHandle.db);
    graphService = new GraphService(dbHandle.db);
  });

  afterEach(async () => {
    await dbHandle.close();
  });

  async function createUser(email: string) {
    const req = await authService.requestMagicLink({ email });
    const url = new URL(req.devMagicLink!);
    const token = url.searchParams.get('token')!;
    const verified = await authService.verifyMagicLink({ token });
    return verified.user;
  }

  it('enforces role precedence: owner > editor > commenter > viewer > linkAccess', async () => {
    const owner = await createUser('owner@example.com');
    const teammate = await createUser('teammate@example.com');
    const outsider = await createUser('outsider@example.com');

    // Authenticated graph defaults to linkAccess='private'
    const graph = await graphService.createGraph(
      { name: 'Secret Map', description: '', seedStarterData: false },
      { ownerId: owner.id },
    );
    expect(graph.linkAccess).toBe('private');

    // Private graph: owner=owner, outsider=null, anonymous=null
    expect((await permissionService.resolveRole(graph.id, owner.id)).role).toBe('owner');
    expect((await permissionService.resolveRole(graph.id, outsider.id)).role).toBeNull();
    expect((await permissionService.resolveRole(graph.id, null)).role).toBeNull();

    // Add teammate as viewer while linkAccess is private -> viewer
    await permissionService.inviteToGraph(graph.id, owner, {
      email: teammate.email,
      role: 'viewer',
    });
    expect((await permissionService.resolveRole(graph.id, teammate.id)).role).toBe('viewer');

    // Upgrade linkAccess to comment -> anonymous gets commenter, teammate promoted to commenter via max(viewer, commenter)
    await permissionService.updateLinkAccess(graph.id, owner.id, 'comment');
    expect((await permissionService.resolveRole(graph.id, null)).role).toBe('commenter');
    expect((await permissionService.resolveRole(graph.id, teammate.id)).role).toBe('commenter');

    // Direct editor role beats linkAccess=view
    await permissionService.updateLinkAccess(graph.id, owner.id, 'view');
    await permissionService.inviteToGraph(graph.id, owner, {
      email: teammate.email,
      role: 'editor',
    });
    expect((await permissionService.resolveRole(graph.id, null)).role).toBe('viewer');
    expect((await permissionService.resolveRole(graph.id, outsider.id)).role).toBe('viewer');
    expect((await permissionService.resolveRole(graph.id, teammate.id)).role).toBe('editor');
    expect((await permissionService.resolveRole(graph.id, owner.id)).role).toBe('owner');
  });

  it('inherits permissions from workspace membership', async () => {
    const owner = await createUser('ws-owner@example.com');
    const member = await createUser('ws-member@example.com');
    const ws = await workspaceService.createWorkspace(owner.id, { name: 'Core Team' });
    await workspaceService.addMember(ws.id, owner.id, { email: member.email, role: 'member' });

    const graph = await graphService.createGraph(
      { name: 'Team Org', description: '', seedStarterData: false, workspaceId: ws.id },
      { ownerId: owner.id },
    );

    expect(graph.linkAccess).toBe('private');
    expect((await permissionService.resolveRole(graph.id, member.id)).role).toBe('editor');
    expect((await permissionService.resolveRole(graph.id, null)).role).toBeNull();
  });

  it('protects the last owner from demotion or removal until ownership is transferred', async () => {
    const owner = await createUser('solo-owner@example.com');
    const coOwner = await createUser('co-owner@example.com');

    const graph = await graphService.createGraph(
      { name: 'Protected Graph', description: '', seedStarterData: false },
      { ownerId: owner.id },
    );

    const [ownerMember] = await dbHandle.db
      .select()
      .from(graphMembers)
      .where(eq(graphMembers.graphId, graph.id));

    // Demoting or removing the sole owner must fail
    await expect(
      permissionService.updateMemberRole(graph.id, owner.id, ownerMember!.id, 'editor'),
    ).rejects.toThrow(/last owner/i);
    await expect(
      permissionService.removeMember(graph.id, owner.id, ownerMember!.id),
    ).rejects.toThrow(/last owner/i);

    // Add second user and promote them to owner
    const added = await permissionService.inviteToGraph(graph.id, owner, {
      email: coOwner.email,
      role: 'editor',
    });
    await permissionService.updateMemberRole(graph.id, owner.id, added.member!.id, 'owner');

    // Now original owner can be demoted safely
    const demoted = await permissionService.updateMemberRole(
      graph.id,
      owner.id,
      ownerMember!.id,
      'editor',
    );
    expect(demoted.member.role).toBe('editor');
  });
});
