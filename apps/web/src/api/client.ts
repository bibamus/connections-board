import type {
  AddWorkspaceMemberInput,
  AuthUser,
  BranchGraphInput,
  Comment,
  CommentThread,
  CreateCommentInput,
  CreateGraphInput,
  CreateSnapshotInput,
  CreateThreadInput,
  CreateWorkspaceInput,
  GraphDiff,
  GraphHistoryResponse,
  GraphHistoryRestoreResult,
  GraphInvite,
  GraphInvitePreview,
  GraphMember,
  GraphRole,
  GraphSnapshot,
  GraphSnapshotSummary,
  GraphSummary,
  ImportGraphInput,
  InviteGraphMemberInput,
  LinkAccess,
  MarkNotificationsReadInput,
  NotificationsListResponse,
  UpdateCommentInput,
  UpdateProfileInput,
  UpdateSnapshotInput,
  UpdateThreadInput,
  UserSession,
  Workspace,
  WorkspaceMember,
} from '@connections/shared';
import { loadOrCreateIdentity } from '../realtime/identity.js';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const hasBody = init?.body !== undefined;
  const identity = loadOrCreateIdentity();
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      'x-actor-name': identity.name,
      'x-actor-color': identity.color,
      'x-client-id': identity.clientId,
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore json parse error
    }
    throw new ApiError(res.status, message);
  }

  return (await res.json()) as T;
}

export interface AuthMeResponse {
  user: AuthUser | null;
  authRequired: boolean;
  allowGuestGraphs: boolean;
}

export interface MagicLinkRequestResponse {
  ok: true;
  message: string;
  expiresInMinutes: number;
  devMagicLink?: string;
}

export interface MagicLinkVerifyResponse {
  user: AuthUser;
  expiresAt: string;
  redirectTo: string | null;
}

export interface GraphAccessResponse {
  graphId: string;
  linkAccess: LinkAccess;
  currentUserRole: GraphRole;
  members: GraphMember[];
  invites: GraphInvite[];
}

export const apiClient = {
  // ==================== Auth & Profile ====================

  async getMe(): Promise<AuthMeResponse> {
    return request<AuthMeResponse>('/api/auth/me');
  },

  async requestMagicLink(email: string, redirectTo?: string): Promise<MagicLinkRequestResponse> {
    return request<MagicLinkRequestResponse>('/api/auth/magic-link', {
      method: 'POST',
      body: JSON.stringify({ email, redirectTo }),
    });
  },

  async verifyMagicLink(token: string): Promise<MagicLinkVerifyResponse> {
    return request<MagicLinkVerifyResponse>('/api/auth/magic-link/verify', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  },

  async logout(): Promise<void> {
    await request('/api/auth/logout', { method: 'POST' });
  },

  async updateProfile(patch: UpdateProfileInput): Promise<AuthUser> {
    const res = await request<{ user: AuthUser }>('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.user;
  },

  async listSessions(): Promise<UserSession[]> {
    const res = await request<{ sessions: UserSession[] }>('/api/auth/sessions');
    return res.sessions;
  },

  async revokeSession(sessionId: string): Promise<void> {
    await request(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },

  async revokeOtherSessions(): Promise<number> {
    const res = await request<{ revokedCount: number }>('/api/auth/sessions/revoke-others', {
      method: 'POST',
    });
    return res.revokedCount;
  },

  // ==================== Graphs ====================

  async listGraphs(options?: {
    scope?: 'all' | 'mine' | 'shared' | 'workspace';
    workspaceId?: string;
  }): Promise<GraphSummary[]> {
    const params = new URLSearchParams();
    if (options?.scope) params.set('scope', options.scope);
    if (options?.workspaceId) params.set('workspaceId', options.workspaceId);
    const qs = params.toString();
    const res = await request<{ graphs: GraphSummary[] }>(`/api/graphs${qs ? `?${qs}` : ''}`);
    return res.graphs;
  },

  async createGraph(input: CreateGraphInput): Promise<GraphSnapshot> {
    return request<GraphSnapshot>('/api/graphs', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async getGraphBySlug(slug: string): Promise<GraphSnapshot> {
    return request<GraphSnapshot>(`/api/graphs/by-slug/${encodeURIComponent(slug)}`);
  },

  async getGraphById(graphId: string): Promise<GraphSnapshot> {
    return request<GraphSnapshot>(`/api/graphs/${encodeURIComponent(graphId)}`);
  },

  async deleteGraph(graphId: string): Promise<void> {
    await request(`/api/graphs/${encodeURIComponent(graphId)}`, {
      method: 'DELETE',
    });
  },

  async importGraph(graphId: string, payload: ImportGraphInput): Promise<GraphSnapshot> {
    return request<GraphSnapshot>(`/api/graphs/${encodeURIComponent(graphId)}/import`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // ==================== Version History, Diffs & Snapshots ====================

  async getGraphHistory(
    graphId: string,
    options?: { cursor?: number; limit?: number; snapshotsOnly?: boolean },
  ): Promise<GraphHistoryResponse> {
    const params = new URLSearchParams();
    if (options?.cursor !== undefined) params.set('cursor', String(options.cursor));
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    if (options?.snapshotsOnly) params.set('snapshotsOnly', 'true');
    const qs = params.toString();
    return request<GraphHistoryResponse>(
      `/api/graphs/${encodeURIComponent(graphId)}/history${qs ? `?${qs}` : ''}`,
    );
  },

  async getGraphRevision(graphId: string, revision: number): Promise<GraphSnapshot> {
    return request<GraphSnapshot>(
      `/api/graphs/${encodeURIComponent(graphId)}/revisions/${encodeURIComponent(String(revision))}`,
    );
  },

  async getGraphDiff(graphId: string, from: number, to: number): Promise<GraphDiff> {
    return request<GraphDiff>(
      `/api/graphs/${encodeURIComponent(graphId)}/diff?from=${encodeURIComponent(String(from))}&to=${encodeURIComponent(String(to))}`,
    );
  },

  async createSnapshot(
    graphId: string,
    input: CreateSnapshotInput,
  ): Promise<GraphSnapshotSummary> {
    return request<GraphSnapshotSummary>(
      `/api/graphs/${encodeURIComponent(graphId)}/snapshots`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  async updateSnapshot(
    graphId: string,
    snapshotId: string,
    patch: UpdateSnapshotInput,
  ): Promise<GraphSnapshotSummary> {
    return request<GraphSnapshotSummary>(
      `/api/graphs/${encodeURIComponent(graphId)}/snapshots/${encodeURIComponent(snapshotId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },

  async deleteSnapshot(graphId: string, snapshotId: string): Promise<void> {
    await request(
      `/api/graphs/${encodeURIComponent(graphId)}/snapshots/${encodeURIComponent(snapshotId)}`,
      { method: 'DELETE' },
    );
  },

  async restoreRevision(
    graphId: string,
    revision: number,
  ): Promise<GraphHistoryRestoreResult> {
    return request<GraphHistoryRestoreResult>(
      `/api/graphs/${encodeURIComponent(graphId)}/restore`,
      {
        method: 'POST',
        body: JSON.stringify({ revision }),
      },
    );
  },

  async branchRevision(graphId: string, input: BranchGraphInput): Promise<GraphSnapshot> {
    return request<GraphSnapshot>(`/api/graphs/${encodeURIComponent(graphId)}/branch`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  // ==================== Graph Sharing, Members & Invites ====================

  async getGraphAccess(graphId: string): Promise<GraphAccessResponse> {
    return request<GraphAccessResponse>(`/api/graphs/${encodeURIComponent(graphId)}/members`);
  },

  async updateGraphAccess(graphId: string, linkAccess: LinkAccess): Promise<{ graphId: string; linkAccess: LinkAccess }> {
    return request(`/api/graphs/${encodeURIComponent(graphId)}/access`, {
      method: 'PATCH',
      body: JSON.stringify({ linkAccess }),
    });
  },

  async inviteGraphMember(
    graphId: string,
    input: InviteGraphMemberInput,
  ): Promise<{ member: GraphMember | null; invite: GraphInvite | null; inviteUrl: string | null }> {
    return request(`/api/graphs/${encodeURIComponent(graphId)}/members`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async updateGraphMemberRole(
    graphId: string,
    memberId: string,
    role: GraphRole,
  ): Promise<GraphMember> {
    const res = await request<{ member: GraphMember }>(
      `/api/graphs/${encodeURIComponent(graphId)}/members/${encodeURIComponent(memberId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      },
    );
    return res.member;
  },

  async removeGraphMember(graphId: string, memberId: string): Promise<void> {
    await request(
      `/api/graphs/${encodeURIComponent(graphId)}/members/${encodeURIComponent(memberId)}`,
      { method: 'DELETE' },
    );
  },

  async revokeGraphInvite(graphId: string, inviteId: string): Promise<void> {
    await request(
      `/api/graphs/${encodeURIComponent(graphId)}/invites/${encodeURIComponent(inviteId)}`,
      { method: 'DELETE' },
    );
  },

  async getInvitePreview(token: string): Promise<GraphInvitePreview> {
    return request<GraphInvitePreview>(`/api/invites/${encodeURIComponent(token)}`);
  },

  async acceptInvite(token: string): Promise<{ graphId: string; slug: string; role: GraphRole }> {
    return request(`/api/invites/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
    });
  },

  // ==================== Workspaces ====================

  async listWorkspaces(): Promise<Workspace[]> {
    const res = await request<{ workspaces: Workspace[] }>('/api/workspaces');
    return res.workspaces;
  },

  async createWorkspace(input: CreateWorkspaceInput): Promise<Workspace> {
    return request<Workspace>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    const res = await request<{ members: WorkspaceMember[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
    );
    return res.members;
  },

  async addWorkspaceMember(
    workspaceId: string,
    input: AddWorkspaceMemberInput,
  ): Promise<WorkspaceMember> {
    const res = await request<{ member: WorkspaceMember }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return res.member;
  },

  async removeWorkspaceMember(workspaceId: string, memberId: string): Promise<void> {
    await request(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}`,
      { method: 'DELETE' },
    );
  },

  async deleteWorkspace(workspaceId: string): Promise<void> {
    await request(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: 'DELETE',
    });
  },

  // ==================== Comments, Threads & Notifications ====================

  async listThreads(
    graphId: string,
    status: 'open' | 'resolved' | 'all' = 'all',
  ): Promise<CommentThread[]> {
    const res = await request<{ threads: CommentThread[] }>(
      `/api/graphs/${encodeURIComponent(graphId)}/threads?status=${encodeURIComponent(status)}`,
    );
    return res.threads;
  },

  async createThread(graphId: string, data: CreateThreadInput): Promise<CommentThread> {
    return request<CommentThread>(`/api/graphs/${encodeURIComponent(graphId)}/threads`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateThread(
    graphId: string,
    threadId: string,
    patch: UpdateThreadInput,
  ): Promise<CommentThread> {
    return request<CommentThread>(
      `/api/graphs/${encodeURIComponent(graphId)}/threads/${encodeURIComponent(threadId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },

  async deleteThread(graphId: string, threadId: string): Promise<{ threadId: string }> {
    return request<{ threadId: string }>(
      `/api/graphs/${encodeURIComponent(graphId)}/threads/${encodeURIComponent(threadId)}`,
      { method: 'DELETE' },
    );
  },

  async createComment(
    graphId: string,
    threadId: string,
    data: CreateCommentInput,
  ): Promise<Comment> {
    return request<Comment>(
      `/api/graphs/${encodeURIComponent(graphId)}/threads/${encodeURIComponent(threadId)}/comments`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
    );
  },

  async updateComment(
    graphId: string,
    commentId: string,
    patch: UpdateCommentInput,
  ): Promise<Comment> {
    return request<Comment>(
      `/api/graphs/${encodeURIComponent(graphId)}/comments/${encodeURIComponent(commentId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },

  async deleteComment(
    graphId: string,
    commentId: string,
  ): Promise<{ commentId: string; threadId: string; threadDeleted: boolean }> {
    return request<{ commentId: string; threadId: string; threadDeleted: boolean }>(
      `/api/graphs/${encodeURIComponent(graphId)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'DELETE' },
    );
  },

  async listNotifications(options?: {
    limit?: number;
    unreadOnly?: boolean;
  }): Promise<NotificationsListResponse> {
    const params = new URLSearchParams();
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    if (options?.unreadOnly) params.set('unreadOnly', 'true');
    const qs = params.toString();
    return request<NotificationsListResponse>(`/api/notifications${qs ? `?${qs}` : ''}`);
  },

  async markNotificationsRead(
    input: MarkNotificationsReadInput,
  ): Promise<{ updatedCount: number; unreadCount: number }> {
    return request<{ updatedCount: number; unreadCount: number }>('/api/notifications/mark-read', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
};
