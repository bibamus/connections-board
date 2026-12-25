import { create } from 'zustand';
import type { AuthUser, UpdateProfileInput, Workspace } from '@connections/shared';
import { apiClient, type MagicLinkRequestResponse, type MagicLinkVerifyResponse } from '../api/client.js';
import { useGraphStore } from './graphStore.js';
import { realtimeClient } from '../realtime/socketClient.js';

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous';

interface AuthState {
  user: AuthUser | null;
  authStatus: AuthStatus;
  authRequired: boolean;
  allowGuestGraphs: boolean;
  workspaces: Workspace[];

  authModalOpen: boolean;
  authModalRedirectTo: string | null;
  profileModalOpen: boolean;

  hydrate: () => Promise<AuthUser | null>;
  requestMagicLink: (email: string, redirectTo?: string) => Promise<MagicLinkRequestResponse>;
  verifyMagicLink: (token: string) => Promise<MagicLinkVerifyResponse>;
  logout: () => Promise<void>;
  updateProfile: (patch: UpdateProfileInput) => Promise<AuthUser>;
  loadWorkspaces: () => Promise<Workspace[]>;
  createWorkspace: (name: string) => Promise<Workspace>;
  deleteWorkspace: (workspaceId: string) => Promise<void>;

  openAuthModal: (redirectTo?: string) => void;
  closeAuthModal: () => void;
  openProfileModal: () => void;
  closeProfileModal: () => void;
}

function syncUserToGraphIdentity(user: AuthUser | null): void {
  if (!user) return;
  useGraphStore.getState().setIdentity({
    name: user.displayName,
    color: user.color,
  });
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  authStatus: 'loading',
  authRequired: false,
  allowGuestGraphs: true,
  workspaces: [],

  authModalOpen: false,
  authModalRedirectTo: null,
  profileModalOpen: false,

  hydrate: async () => {
    try {
      const me = await apiClient.getMe();
      set({
        user: me.user,
        authStatus: me.user ? 'authenticated' : 'anonymous',
        authRequired: me.authRequired,
        allowGuestGraphs: me.allowGuestGraphs,
      });
      syncUserToGraphIdentity(me.user);
      if (me.user) {
        void get().loadWorkspaces();
      } else {
        set({ workspaces: [] });
      }
      return me.user;
    } catch {
      set({ user: null, authStatus: 'anonymous', workspaces: [] });
      return null;
    }
  },

  requestMagicLink: async (email, redirectTo) => {
    return apiClient.requestMagicLink(email, redirectTo);
  },

  verifyMagicLink: async (token) => {
    const res = await apiClient.verifyMagicLink(token);
    set({
      user: res.user,
      authStatus: 'authenticated',
      authModalOpen: false,
      authModalRedirectTo: null,
    });
    syncUserToGraphIdentity(res.user);
    realtimeClient.reconnectWithFreshAuth();
    void get().loadWorkspaces();
    return res;
  },

  logout: async () => {
    await apiClient.logout();
    set({
      user: null,
      authStatus: 'anonymous',
      workspaces: [],
      profileModalOpen: false,
    });
    realtimeClient.reconnectWithFreshAuth();
  },

  updateProfile: async (patch) => {
    const updated = await apiClient.updateProfile(patch);
    set({ user: updated });
    syncUserToGraphIdentity(updated);
    realtimeClient.reconnectWithFreshAuth();
    return updated;
  },

  loadWorkspaces: async () => {
    if (!get().user) {
      set({ workspaces: [] });
      return [];
    }
    try {
      const workspaces = await apiClient.listWorkspaces();
      set({ workspaces });
      return workspaces;
    } catch {
      return get().workspaces;
    }
  },

  createWorkspace: async (name) => {
    const ws = await apiClient.createWorkspace({ name });
    set((s) => ({ workspaces: [...s.workspaces, ws] }));
    return ws;
  },

  deleteWorkspace: async (workspaceId) => {
    await apiClient.deleteWorkspace(workspaceId);
    set((s) => ({ workspaces: s.workspaces.filter((w) => w.id !== workspaceId) }));
  },

  openAuthModal: (redirectTo) =>
    set({
      authModalOpen: true,
      authModalRedirectTo: redirectTo ?? window.location.pathname + window.location.search,
    }),

  closeAuthModal: () => set({ authModalOpen: false, authModalRedirectTo: null }),

  openProfileModal: () => set({ profileModalOpen: true }),
  closeProfileModal: () => set({ profileModalOpen: false }),
}));
