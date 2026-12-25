import { create } from 'zustand';
import {
  type GraphDiff,
  type GraphEventEntry,
  type GraphEventType,
  type GraphSnapshot,
  type GraphSnapshotSummary,
  computeGraphDiff,
} from '@connections/shared';
import { apiClient } from '../api/client.js';
import { useGraphStore } from './graphStore.js';

const MAX_STACK_SIZE = 100;
const COALESCE_WINDOW_MS = 500;

const COALESCEABLE_TYPES = new Set<GraphEventType>([
  'graph.update',
  'person.update',
  'connection.update',
  'connection_type.update',
  'person_property_def.update',
]);

export interface UndoStackEntry {
  eventIds: string[];
  label: string;
  eventType: GraphEventType;
  entityKey?: string;
  recordedAt: number;
}

export interface HistoryState {
  // Per-session collaborative undo/redo stacks
  undoStack: UndoStackEntry[];
  redoStack: UndoStackEntry[];
  undoRedoBusy: boolean;

  // History drawer & timeline state
  drawerOpen: boolean;
  filterMode: 'all' | 'snapshots';
  events: GraphEventEntry[];
  snapshots: GraphSnapshotSummary[];
  nextCursor: number | null;
  loading: boolean;
  loadingMore: boolean;
  loadedGraphId: string | null;

  // Time-travel preview & visual diff state
  previewRevision: number | null;
  previewSnapshot: GraphSnapshot | null;
  previewLabel: string | null;
  previewTimestamp: string | null;
  previewLoading: boolean;
  showDiff: boolean;
  diffOverlay: GraphDiff | null;
  restoring: boolean;
  branching: boolean;

  // Stack mutations
  recordLocalEvent: (event: GraphEventEntry) => void;
  setUndoRedoBusy: (busy: boolean) => void;
  commitUndoEntry: (entry: UndoStackEntry, pushToRedo: boolean) => void;
  commitRedoEntry: (entry: UndoStackEntry, pushToUndo: boolean) => void;
  dropTopUndo: () => void;
  dropTopRedo: () => void;

  // Drawer actions
  openDrawer: (graphId: string) => void;
  closeDrawer: () => void;
  toggleDrawer: (graphId: string) => void;
  setFilterMode: (graphId: string, mode: 'all' | 'snapshots') => void;
  fetchHistory: (graphId: string, opts?: { snapshotsOnly?: boolean }) => Promise<void>;
  loadMore: (graphId: string) => Promise<void>;
  prependLiveEvent: (event: GraphEventEntry) => void;

  // Snapshot CRUD
  createSnapshot: (graphId: string, label: string, description: string) => Promise<boolean>;
  updateSnapshot: (
    graphId: string,
    snapshotId: string,
    patch: { label?: string; description?: string },
  ) => Promise<boolean>;
  deleteSnapshot: (graphId: string, snapshotId: string) => Promise<boolean>;

  // Preview, diff, restore & branch
  enterPreview: (
    graphId: string,
    revision: number,
    meta?: { label?: string | null; timestamp?: string | null },
  ) => Promise<void>;
  setShowDiff: (show: boolean) => void;
  refreshDiffAgainstLive: (liveGraph: GraphSnapshot) => void;
  exitPreview: () => void;
  restorePreviewRevision: (graphId: string) => Promise<boolean>;
  branchPreviewRevision: (graphId: string, name: string) => Promise<GraphSnapshot | null>;

  resetForGraph: () => void;
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  undoStack: [],
  redoStack: [],
  undoRedoBusy: false,

  drawerOpen: false,
  filterMode: 'all',
  events: [],
  snapshots: [],
  nextCursor: null,
  loading: false,
  loadingMore: false,
  loadedGraphId: null,

  previewRevision: null,
  previewSnapshot: null,
  previewLabel: null,
  previewTimestamp: null,
  previewLoading: false,
  showDiff: false,
  diffOverlay: null,
  restoring: false,
  branching: false,

  recordLocalEvent: (event) => {
    const now = Date.now();
    set((s) => {
      const stack = [...s.undoStack];
      const top = stack[stack.length - 1];
      if (
        top &&
        COALESCEABLE_TYPES.has(event.eventType) &&
        top.eventType === event.eventType &&
        top.entityKey &&
        event.entityKey === top.entityKey &&
        now - top.recordedAt <= COALESCE_WINDOW_MS
      ) {
        stack[stack.length - 1] = {
          ...top,
          eventIds: [...top.eventIds, event.id],
          label: event.summary,
          recordedAt: now,
        };
      } else {
        stack.push({
          eventIds: [event.id],
          label: event.summary,
          eventType: event.eventType,
          entityKey: event.entityKey,
          recordedAt: now,
        });
        if (stack.length > MAX_STACK_SIZE) {
          stack.shift();
        }
      }
      return { undoStack: stack, redoStack: [] };
    });
  },

  setUndoRedoBusy: (undoRedoBusy) => set({ undoRedoBusy }),

  commitUndoEntry: (entry, pushToRedo) =>
    set((s) => {
      const undoStack = s.undoStack.slice(0, -1);
      const redoStack = pushToRedo
        ? [...s.redoStack.slice(-(MAX_STACK_SIZE - 1)), entry]
        : s.redoStack;
      return { undoStack, redoStack };
    }),

  commitRedoEntry: (entry, pushToUndo) =>
    set((s) => {
      const redoStack = s.redoStack.slice(0, -1);
      const undoStack = pushToUndo
        ? [...s.undoStack.slice(-(MAX_STACK_SIZE - 1)), entry]
        : s.undoStack;
      return { undoStack, redoStack };
    }),

  dropTopUndo: () => set((s) => ({ undoStack: s.undoStack.slice(0, -1) })),
  dropTopRedo: () => set((s) => ({ redoStack: s.redoStack.slice(0, -1) })),

  openDrawer: (graphId) => {
    set({ drawerOpen: true });
    void get().fetchHistory(graphId);
  },

  closeDrawer: () => set({ drawerOpen: false }),

  toggleDrawer: (graphId) => {
    const next = !get().drawerOpen;
    set({ drawerOpen: next });
    if (next) {
      void get().fetchHistory(graphId);
    }
  },

  setFilterMode: (graphId, filterMode) => {
    set({ filterMode });
    void get().fetchHistory(graphId, { snapshotsOnly: filterMode === 'snapshots' });
  },

  fetchHistory: async (graphId, opts) => {
    const snapshotsOnly = opts?.snapshotsOnly ?? get().filterMode === 'snapshots';
    set({ loading: true });
    try {
      const res = await apiClient.getGraphHistory(graphId, { limit: 50, snapshotsOnly });
      set({
        events: res.events,
        snapshots: res.snapshots,
        nextCursor: res.nextCursor,
        loadedGraphId: graphId,
        loading: false,
      });
    } catch (err) {
      set({ loading: false });
      useGraphStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : 'Failed to load version history');
    }
  },

  loadMore: async (graphId) => {
    const { nextCursor, loadingMore, filterMode } = get();
    if (nextCursor === null || loadingMore || filterMode === 'snapshots') return;
    set({ loadingMore: true });
    try {
      const res = await apiClient.getGraphHistory(graphId, { cursor: nextCursor, limit: 50 });
      set((s) => {
        const seen = new Set(s.events.map((e) => e.id));
        const merged = [...s.events, ...res.events.filter((e) => !seen.has(e.id))];
        return {
          events: merged,
          nextCursor: res.nextCursor,
          loadingMore: false,
        };
      });
    } catch (err) {
      set({ loadingMore: false });
      useGraphStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : 'Failed to load more history');
    }
  },

  prependLiveEvent: (event) => {
    set((s) => {
      const updates: Partial<HistoryState> = {};
      if (s.loadedGraphId === event.graphId && s.filterMode === 'all') {
        const exists = s.events.some((e) => e.id === event.id);
        if (!exists) {
          updates.events = [event, ...s.events];
        }
      }
      if (s.previewSnapshot && s.showDiff) {
        const live = useGraphStore.getState().graph;
        if (live && live.id === event.graphId) {
          updates.diffOverlay = computeGraphDiff(s.previewSnapshot, live);
        }
      }
      return updates;
    });
  },

  createSnapshot: async (graphId, label, description) => {
    try {
      const created = await apiClient.createSnapshot(graphId, { label, description });
      set((s) => ({ snapshots: [created, ...s.snapshots] }));
      useGraphStore.getState().pushToast('success', `Saved snapshot "${created.label}"`);
      return true;
    } catch (err) {
      useGraphStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : 'Failed to create snapshot');
      return false;
    }
  },

  updateSnapshot: async (graphId, snapshotId, patch) => {
    try {
      const updated = await apiClient.updateSnapshot(graphId, snapshotId, patch);
      set((s) => ({
        snapshots: s.snapshots.map((snap) => (snap.id === snapshotId ? updated : snap)),
      }));
      useGraphStore.getState().pushToast('success', 'Updated snapshot');
      return true;
    } catch (err) {
      useGraphStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : 'Failed to update snapshot');
      return false;
    }
  },

  deleteSnapshot: async (graphId, snapshotId) => {
    try {
      await apiClient.deleteSnapshot(graphId, snapshotId);
      set((s) => ({
        snapshots: s.snapshots.filter((snap) => snap.id !== snapshotId),
      }));
      useGraphStore.getState().pushToast('info', 'Deleted named snapshot');
      return true;
    } catch (err) {
      useGraphStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : 'Failed to delete snapshot');
      return false;
    }
  },

  enterPreview: async (graphId, revision, meta) => {
    const live = useGraphStore.getState().graph;
    if (live && revision === live.revision) {
      get().exitPreview();
      return;
    }

    set({
      previewRevision: revision,
      previewLabel: meta?.label ?? null,
      previewTimestamp: meta?.timestamp ?? null,
      previewLoading: true,
    });

    try {
      const snapshot = await apiClient.getGraphRevision(graphId, revision);
      const currentLive = useGraphStore.getState().graph;
      const diff = currentLive ? computeGraphDiff(snapshot, currentLive) : null;
      set({
        previewSnapshot: snapshot,
        previewTimestamp: meta?.timestamp ?? snapshot.updatedAt,
        previewLoading: false,
        diffOverlay: diff,
      });
    } catch (err) {
      set({
        previewRevision: null,
        previewSnapshot: null,
        previewLoading: false,
        diffOverlay: null,
      });
      useGraphStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : 'Failed to load revision preview');
    }
  },

  setShowDiff: (showDiff) => {
    const { previewSnapshot } = get();
    const live = useGraphStore.getState().graph;
    const diffOverlay = showDiff && previewSnapshot && live ? computeGraphDiff(previewSnapshot, live) : get().diffOverlay;
    set({ showDiff, diffOverlay });
  },

  refreshDiffAgainstLive: (liveGraph) => {
    const { previewSnapshot, showDiff } = get();
    if (!previewSnapshot || !showDiff) return;
    set({ diffOverlay: computeGraphDiff(previewSnapshot, liveGraph) });
  },

  exitPreview: () =>
    set({
      previewRevision: null,
      previewSnapshot: null,
      previewLabel: null,
      previewTimestamp: null,
      previewLoading: false,
      showDiff: false,
      diffOverlay: null,
    }),

  restorePreviewRevision: async (graphId) => {
    const { previewRevision } = get();
    if (previewRevision === null) return false;
    set({ restoring: true });
    try {
      const res = await apiClient.restoreRevision(graphId, previewRevision);
      useGraphStore.getState().setSnapshot(res.snapshot);
      get().recordLocalEvent(res.event);
      get().exitPreview();
      set({ restoring: false });
      useGraphStore
        .getState()
        .pushToast('success', `Restored revision #${previewRevision} (now revision #${res.snapshot.revision})`);
      return true;
    } catch (err) {
      set({ restoring: false });
      useGraphStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : 'Failed to restore revision');
      return false;
    }
  },

  branchPreviewRevision: async (graphId, name) => {
    const { previewRevision } = get();
    if (previewRevision === null) return null;
    set({ branching: true });
    try {
      const branched = await apiClient.branchRevision(graphId, {
        revision: previewRevision,
        name,
      });
      set({ branching: false });
      get().exitPreview();
      useGraphStore
        .getState()
        .pushToast('success', `Created branch "${branched.name}" from revision #${previewRevision}`);
      return branched;
    } catch (err) {
      set({ branching: false });
      useGraphStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : 'Failed to branch revision');
      return null;
    }
  },

  resetForGraph: () =>
    set({
      undoStack: [],
      redoStack: [],
      undoRedoBusy: false,
      drawerOpen: false,
      filterMode: 'all',
      events: [],
      snapshots: [],
      nextCursor: null,
      loading: false,
      loadingMore: false,
      loadedGraphId: null,
      previewRevision: null,
      previewSnapshot: null,
      previewLabel: null,
      previewTimestamp: null,
      previewLoading: false,
      showDiff: false,
      diffOverlay: null,
      restoring: false,
      branching: false,
    }),
}));
