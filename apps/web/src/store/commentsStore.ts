import { create } from 'zustand';
import type {
  Comment,
  CommentThread,
  GraphMember,
  Notification,
} from '@connections/shared';
import { apiClient } from '../api/client.js';
import { useGraphStore } from './graphStore.js';
import { useHistoryStore } from './historyStore.js';

export type CommentDraftAnchor =
  | { anchorType: 'person'; personId: string }
  | { anchorType: 'connection'; connectionId: string }
  | { anchorType: 'canvas'; x: number; y: number };

export type CommentsDrawerTab = 'comments' | 'activity';
export type ThreadFilterMode = 'open' | 'resolved' | 'all';

export interface CommentsState {
  // Graph-scoped threads & mention candidates
  threads: CommentThread[];
  loadingThreads: boolean;
  loadedGraphId: string | null;
  mentionableMembers: GraphMember[];

  // Canvas pins & floating popover
  showCommentPins: boolean;
  activeThreadId: string | null;
  draftAnchor: CommentDraftAnchor | null;

  // Unified Comments & Activity Drawer
  drawerOpen: boolean;
  drawerTab: CommentsDrawerTab;
  threadFilter: ThreadFilterMode;

  // User-scoped global notifications
  notifications: Notification[];
  unreadCount: number;
  loadingNotifications: boolean;
  notificationsLoadedForUserId: string | null;
  pendingFocusThreadId: string | null;

  // Graph-scoped actions
  fetchThreads: (graphId: string) => Promise<void>;
  fetchMentionableMembers: (graphId: string) => Promise<void>;

  // Incoming realtime reducers
  applyThreadCreated: (graphId: string, thread: CommentThread) => void;
  applyThreadUpdated: (graphId: string, thread: CommentThread) => void;
  applyThreadDeleted: (graphId: string, threadId: string) => void;
  applyCommentCreated: (graphId: string, threadId: string, comment: Comment) => void;
  applyCommentUpdated: (graphId: string, threadId: string, comment: Comment) => void;
  applyCommentDeleted: (
    graphId: string,
    threadId: string,
    commentId: string,
    threadDeleted: boolean,
  ) => void;

  // Canvas & popover UI
  setShowCommentPins: (show: boolean) => void;
  toggleShowCommentPins: () => void;
  openThreadPopover: (threadId: string) => void;
  startDraftComment: (anchor: CommentDraftAnchor) => void;
  closePopover: () => void;

  // Drawer UI
  openDrawer: (graphId: string, tab?: CommentsDrawerTab) => void;
  closeDrawer: () => void;
  toggleDrawer: (graphId: string, tab?: CommentsDrawerTab) => void;
  setDrawerTab: (graphId: string, tab: CommentsDrawerTab) => void;
  setThreadFilter: (filter: ThreadFilterMode) => void;

  // Notifications
  fetchNotifications: (userId: string) => Promise<void>;
  prependNotification: (notification: Notification) => void;
  markNotificationsRead: (ids?: string[]) => Promise<void>;
  clearNotifications: () => void;
  setPendingFocusThreadId: (threadId: string | null) => void;

  resetForGraph: () => void;
}

export const useCommentsStore = create<CommentsState>((set, get) => ({
  threads: [],
  loadingThreads: false,
  loadedGraphId: null,
  mentionableMembers: [],

  showCommentPins: true,
  activeThreadId: null,
  draftAnchor: null,

  drawerOpen: false,
  drawerTab: 'comments',
  threadFilter: 'open',

  notifications: [],
  unreadCount: 0,
  loadingNotifications: false,
  notificationsLoadedForUserId: null,
  pendingFocusThreadId: null,

  fetchThreads: async (graphId) => {
    set({ loadingThreads: true });
    try {
      const threads = await apiClient.listThreads(graphId, 'all');
      set((s) => {
        const pending = s.pendingFocusThreadId;
        const matchedPending = pending && threads.some((t) => t.id === pending) ? pending : null;
        return {
          threads,
          loadedGraphId: graphId,
          loadingThreads: false,
          ...(matchedPending
            ? {
                activeThreadId: matchedPending,
                draftAnchor: null,
                showCommentPins: true,
                pendingFocusThreadId: null,
              }
            : {}),
        };
      });
    } catch (err) {
      set({ loadingThreads: false });
      useGraphStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : 'Failed to load comments');
    }
  },

  fetchMentionableMembers: async (graphId) => {
    try {
      const access = await apiClient.getGraphAccess(graphId);
      set({ mentionableMembers: access.members });
    } catch {
      // Non-fatal; fallback to online roster
    }
  },

  applyThreadCreated: (graphId, thread) =>
    set((s) => {
      if (s.loadedGraphId && s.loadedGraphId !== graphId) return s;
      const exists = s.threads.some((t) => t.id === thread.id);
      const threads = exists
        ? s.threads.map((t) => (t.id === thread.id ? thread : t))
        : [thread, ...s.threads];
      return { threads };
    }),

  applyThreadUpdated: (graphId, thread) =>
    set((s) => {
      if (s.loadedGraphId && s.loadedGraphId !== graphId) return s;
      const exists = s.threads.some((t) => t.id === thread.id);
      const threads = exists
        ? s.threads.map((t) => (t.id === thread.id ? thread : t))
        : [thread, ...s.threads];
      const shouldClose = s.activeThreadId === thread.id && thread.status === 'resolved';
      return {
        threads,
        activeThreadId: shouldClose ? null : s.activeThreadId,
      };
    }),

  applyThreadDeleted: (graphId, threadId) =>
    set((s) => {
      if (s.loadedGraphId && s.loadedGraphId !== graphId) return s;
      return {
        threads: s.threads.filter((t) => t.id !== threadId),
        activeThreadId: s.activeThreadId === threadId ? null : s.activeThreadId,
      };
    }),

  applyCommentCreated: (graphId, threadId, comment) =>
    set((s) => {
      if (s.loadedGraphId && s.loadedGraphId !== graphId) return s;
      const threads = s.threads.map((t) => {
        if (t.id !== threadId) return t;
        const exists = t.comments.some((c) => c.id === comment.id);
        const comments = exists
          ? t.comments.map((c) => (c.id === comment.id ? comment : c))
          : [...t.comments, comment];
        return {
          ...t,
          updatedAt: comment.createdAt,
          comments,
        };
      });
      return { threads };
    }),

  applyCommentUpdated: (graphId, threadId, comment) =>
    set((s) => {
      if (s.loadedGraphId && s.loadedGraphId !== graphId) return s;
      const threads = s.threads.map((t) => {
        if (t.id !== threadId) return t;
        return {
          ...t,
          comments: t.comments.map((c) => (c.id === comment.id ? comment : c)),
        };
      });
      return { threads };
    }),

  applyCommentDeleted: (graphId, threadId, commentId, threadDeleted) =>
    set((s) => {
      if (s.loadedGraphId && s.loadedGraphId !== graphId) return s;
      if (threadDeleted) {
        return {
          threads: s.threads.filter((t) => t.id !== threadId),
          activeThreadId: s.activeThreadId === threadId ? null : s.activeThreadId,
        };
      }
      const threads = s.threads.map((t) => {
        if (t.id !== threadId) return t;
        return {
          ...t,
          comments: t.comments.filter((c) => c.id !== commentId),
        };
      });
      return { threads };
    }),

  setShowCommentPins: (showCommentPins) => set({ showCommentPins }),
  toggleShowCommentPins: () => set((s) => ({ showCommentPins: !s.showCommentPins })),

  openThreadPopover: (threadId) =>
    set({
      activeThreadId: threadId,
      draftAnchor: null,
      showCommentPins: true,
    }),

  startDraftComment: (anchor) =>
    set({
      draftAnchor: anchor,
      activeThreadId: null,
      showCommentPins: true,
    }),

  closePopover: () =>
    set({
      activeThreadId: null,
      draftAnchor: null,
    }),

  openDrawer: (graphId, tab) => {
    const nextTab = tab ?? get().drawerTab;
    set({ drawerOpen: true, drawerTab: nextTab });
    if (get().loadedGraphId !== graphId) {
      void get().fetchThreads(graphId);
    }
    if (nextTab === 'activity') {
      const hist = useHistoryStore.getState();
      if (hist.loadedGraphId !== graphId) {
        void hist.fetchHistory(graphId);
      }
    }
  },

  closeDrawer: () => set({ drawerOpen: false }),

  toggleDrawer: (graphId, tab) => {
    const state = get();
    if (state.drawerOpen && (!tab || state.drawerTab === tab)) {
      set({ drawerOpen: false });
    } else {
      state.openDrawer(graphId, tab);
    }
  },

  setDrawerTab: (graphId, drawerTab) => {
    set({ drawerTab });
    if (drawerTab === 'activity') {
      const hist = useHistoryStore.getState();
      if (hist.loadedGraphId !== graphId) {
        void hist.fetchHistory(graphId);
      }
    }
  },

  setThreadFilter: (threadFilter) => set({ threadFilter }),

  fetchNotifications: async (userId) => {
    set({ loadingNotifications: true });
    try {
      const res = await apiClient.listNotifications({ limit: 40 });
      set({
        notifications: res.notifications,
        unreadCount: res.unreadCount,
        loadingNotifications: false,
        notificationsLoadedForUserId: userId,
      });
    } catch {
      set({ loadingNotifications: false });
    }
  },

  prependNotification: (notification) =>
    set((s) => {
      if (s.notifications.some((n) => n.id === notification.id)) return s;
      return {
        notifications: [notification, ...s.notifications].slice(0, 60),
        unreadCount: s.unreadCount + (notification.readAt ? 0 : 1),
      };
    }),

  markNotificationsRead: async (ids) => {
    try {
      const res = await apiClient.markNotificationsRead(
        ids && ids.length > 0 ? { notificationIds: ids } : { all: true },
      );
      const nowIso = new Date().toISOString();
      const idSet = ids && ids.length > 0 ? new Set(ids) : null;
      set((s) => ({
        unreadCount: res.unreadCount,
        notifications: s.notifications.map((n) => {
          if (n.readAt) return n;
          if (!idSet || idSet.has(n.id)) {
            return { ...n, readAt: nowIso };
          }
          return n;
        }),
      }));
    } catch {
      // ignore transient error
    }
  },

  clearNotifications: () =>
    set({
      notifications: [],
      unreadCount: 0,
      loadingNotifications: false,
      notificationsLoadedForUserId: null,
    }),

  setPendingFocusThreadId: (pendingFocusThreadId) => set({ pendingFocusThreadId }),

  resetForGraph: () =>
    set({
      threads: [],
      loadingThreads: false,
      loadedGraphId: null,
      mentionableMembers: [],
      activeThreadId: null,
      draftAnchor: null,
      drawerOpen: false,
      threadFilter: 'open',
    }),
}));
