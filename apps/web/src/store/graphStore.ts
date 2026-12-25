import { create } from 'zustand';
import type {
  CollaboratorIdentity,
  CollaboratorPresence,
  Connection,
  ConnectionDirection,
  ConnectionType,
  GraphRole,
  GraphSnapshot,
  LayoutMode,
  LinkAccess,
  NodePositionUpdate,
  Person,
  PersonPropertyDef,
} from '@connections/shared';
import { canCommentOnGraph, canEditGraph } from '@connections/shared';
import { loadOrCreateIdentity, saveIdentity } from '../realtime/identity.js';

export type ActiveTool = 'select' | 'add-person' | 'connect' | 'comment';
export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
export type ThemeMode = 'light' | 'dark';

export interface PhysicsConfig {
  repulsion: number;
  linkDistance: number;
  collisionRadius: number;
  continuous: boolean;
}

export interface LayoutOptions {
  mode: LayoutMode;
  sortBy: string; // 'name' | 'degree' | 'createdAt' | 'prop:<key>'
  hierarchicalDirection: 'DOWN' | 'RIGHT';
  clusterBy: string; // 'tag' | 'dominantType' | 'prop:<key>'
  syncToCollaborators: boolean;
}

export interface ToastItem {
  id: string;
  kind: 'info' | 'success' | 'error';
  message: string;
}

export interface GraphState {
  // Active graph data
  graph: GraphSnapshot | null;
  lastRevision: number;
  connectionStatus: ConnectionStatus;

  // Identity & presence
  identity: CollaboratorIdentity;
  mySocketId: string | null;
  roster: CollaboratorPresence[];

  // Selection & UI
  selectedPersonId: string | null;
  selectedConnectionId: string | null;
  activeTool: ActiveTool;
  inspectorOpen: boolean;
  schemaModalOpen: boolean;
  schemaModalTab: 'connection-types' | 'person-properties';
  shareModalOpen: boolean;
  accessRevokedReason: string | null;
  quickConnectDraft: { sourcePersonId: string; targetPersonId: string } | null;

  // Physics & Layout
  physicsEnabled: boolean;
  physicsConfig: PhysicsConfig;
  layoutOptions: LayoutOptions;

  // Search & Filtering
  searchQuery: string;
  filterTypeIds: string[]; // empty = show all
  filterDirection: 'all' | ConnectionDirection;
  filterTag: string | null;

  // Theme & Notifications
  theme: ThemeMode;
  toasts: ToastItem[];

  // Ephemeral live positions (updated smoothly during remote drags/physics)
  ephemeralPositions: Record<string, { x: number; y: number }>;

  // Actions
  setTheme: (theme: ThemeMode) => void;
  setIdentity: (patch: Partial<CollaboratorIdentity>) => CollaboratorIdentity;
  setMySocketId: (socketId: string | null) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;

  setSnapshot: (snapshot: GraphSnapshot | null) => void;
  clearGraph: () => void;
  applyRoleChanged: (role: GraphRole | null, linkAccess?: LinkAccess, reason?: string) => void;
  applyLinkAccessUpdated: (linkAccess: LinkAccess) => void;
  setAccessRevokedReason: (reason: string | null) => void;

  // Incoming realtime reducers
  applyGraphUpdated: (payload: { revision: number; name: string; description: string; updatedAt: string }) => void;
  applyPersonCreated: (payload: { revision: number; person: Person }) => void;
  applyPersonUpdated: (payload: { revision: number; person: Person }) => void;
  applyPersonDeleted: (payload: { revision: number; personId: string; deletedConnectionIds: string[] }) => void;
  applyPositionsCommitted: (payload: { revision: number; positions: NodePositionUpdate[] }) => void;
  applyConnectionCreated: (payload: { revision: number; connection: Connection }) => void;
  applyConnectionUpdated: (payload: { revision: number; connection: Connection }) => void;
  applyConnectionDeleted: (payload: { revision: number; connectionId: string }) => void;
  applyConnectionTypeCreated: (payload: { revision: number; connectionType: ConnectionType }) => void;
  applyConnectionTypeUpdated: (payload: { revision: number; connectionType: ConnectionType }) => void;
  applyConnectionTypeDeleted: (payload: {
    revision: number;
    typeId: string;
    reassignedToTypeId?: string;
    deletedConnectionIds: string[];
  }) => void;
  applyPersonPropertyDefCreated: (payload: { revision: number; def: PersonPropertyDef }) => void;
  applyPersonPropertyDefUpdated: (payload: { revision: number; def: PersonPropertyDef }) => void;
  applyPersonPropertyDefDeleted: (payload: { revision: number; defId: string }) => void;

  // Presence reducers
  setRoster: (roster: CollaboratorPresence[]) => void;
  updateRemoteCursor: (socketId: string, cursor: { x: number; y: number } | null) => void;
  updateRemoteSelection: (
    socketId: string,
    selectedPersonIds: string[],
    selectedConnectionIds: string[],
    draggingPersonId: string | null,
  ) => void;
  setEphemeralPositions: (positions: Array<{ id: string; x: number; y: number }>) => void;
  clearEphemeralPositions: (ids?: string[]) => void;

  // UI Actions
  selectPerson: (personId: string | null) => void;
  selectConnection: (connectionId: string | null) => void;
  setActiveTool: (tool: ActiveTool) => void;
  setInspectorOpen: (open: boolean) => void;
  openSchemaModal: (tab?: 'connection-types' | 'person-properties') => void;
  closeSchemaModal: () => void;
  openShareModal: () => void;
  closeShareModal: () => void;
  setQuickConnectDraft: (draft: { sourcePersonId: string; targetPersonId: string } | null) => void;

  setPhysicsEnabled: (enabled: boolean) => void;
  updatePhysicsConfig: (patch: Partial<PhysicsConfig>) => void;
  resetPhysicsConfig: () => void;
  updateLayoutOptions: (patch: Partial<LayoutOptions>) => void;

  setSearchQuery: (q: string) => void;
  toggleFilterTypeId: (typeId: string) => void;
  clearFilters: () => void;
  setFilterDirection: (dir: 'all' | ConnectionDirection) => void;
  setFilterTag: (tag: string | null) => void;

  pushToast: (kind: ToastItem['kind'], message: string) => void;
  dismissToast: (id: string) => void;
}

export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
  repulsion: -340,
  linkDistance: 165,
  collisionRadius: 46,
  continuous: false,
};

function loadInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('connections_theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore
  }
  return 'light';
}

export const useGraphStore = create<GraphState>((set, get) => ({
  graph: null,
  lastRevision: 0,
  connectionStatus: 'idle',

  identity: loadOrCreateIdentity(),
  mySocketId: null,
  roster: [],

  selectedPersonId: null,
  selectedConnectionId: null,
  activeTool: 'select',
  inspectorOpen: true,
  schemaModalOpen: false,
  schemaModalTab: 'connection-types',
  shareModalOpen: false,
  accessRevokedReason: null,
  quickConnectDraft: null,

  physicsEnabled: false,
  physicsConfig: { ...DEFAULT_PHYSICS_CONFIG },
  layoutOptions: {
    mode: 'force',
    sortBy: 'name',
    hierarchicalDirection: 'DOWN',
    clusterBy: 'tag',
    syncToCollaborators: true,
  },

  searchQuery: '',
  filterTypeIds: [],
  filterDirection: 'all',
  filterTag: null,

  theme: loadInitialTheme(),
  toasts: [],
  ephemeralPositions: {},

  setTheme: (theme) => {
    try {
      localStorage.setItem('connections_theme', theme);
    } catch {
      // ignore
    }
    document.documentElement.setAttribute('data-theme', theme);
    set({ theme });
  },

  setIdentity: (patch) => {
    const next = { ...get().identity, ...patch };
    saveIdentity(next);
    set({ identity: next });
    return next;
  },

  setMySocketId: (mySocketId) => set({ mySocketId }),
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),

  setSnapshot: (snapshot) =>
    set({
      graph: snapshot,
      lastRevision: snapshot?.revision ?? 0,
      ephemeralPositions: {},
      accessRevokedReason: null,
    }),

  clearGraph: () =>
    set({
      graph: null,
      lastRevision: 0,
      roster: [],
      selectedPersonId: null,
      selectedConnectionId: null,
      ephemeralPositions: {},
      connectionStatus: 'idle',
      shareModalOpen: false,
      accessRevokedReason: null,
    }),

  applyRoleChanged: (role, linkAccess, reason) =>
    set((s) => {
      if (!s.graph) return s;
      if (role === null) {
        return {
          graph: null,
          roster: [],
          shareModalOpen: false,
          schemaModalOpen: false,
          quickConnectDraft: null,
          activeTool: 'select',
          accessRevokedReason: reason ?? 'Your access to this graph was removed.',
        };
      }
      const editable = canEditGraph(role);
      const commentable = canCommentOnGraph(role);
      const nextTool = editable
        ? s.activeTool
        : commentable && s.activeTool === 'comment'
          ? 'comment'
          : 'select';
      return {
        graph: {
          ...s.graph,
          currentUserRole: role,
          linkAccess: linkAccess ?? s.graph.linkAccess,
        },
        activeTool: nextTool,
        quickConnectDraft: editable ? s.quickConnectDraft : null,
        schemaModalOpen: editable ? s.schemaModalOpen : false,
      };
    }),

  applyLinkAccessUpdated: (linkAccess) =>
    set((s) => {
      if (!s.graph) return s;
      return {
        graph: {
          ...s.graph,
          linkAccess,
        },
      };
    }),

  setAccessRevokedReason: (accessRevokedReason) => set({ accessRevokedReason }),

  applyGraphUpdated: ({ revision, name, description, updatedAt }) =>
    set((s) => {
      if (!s.graph) return s;
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: { ...s.graph, revision, name, description, updatedAt },
      };
    }),

  applyPersonCreated: ({ revision, person }) =>
    set((s) => {
      if (!s.graph) return s;
      const exists = s.graph.people.some((p) => p.id === person.id);
      const people = exists
        ? s.graph.people.map((p) => (p.id === person.id ? person : p))
        : [...s.graph.people, person];
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: { ...s.graph, revision, people },
      };
    }),

  applyPersonUpdated: ({ revision, person }) =>
    set((s) => {
      if (!s.graph) return s;
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: {
          ...s.graph,
          revision,
          people: s.graph.people.map((p) => (p.id === person.id ? person : p)),
        },
      };
    }),

  applyPersonDeleted: ({ revision, personId, deletedConnectionIds }) =>
    set((s) => {
      if (!s.graph) return s;
      const deletedConnSet = new Set(deletedConnectionIds);
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        selectedPersonId: s.selectedPersonId === personId ? null : s.selectedPersonId,
        selectedConnectionId:
          s.selectedConnectionId && deletedConnSet.has(s.selectedConnectionId)
            ? null
            : s.selectedConnectionId,
        graph: {
          ...s.graph,
          revision,
          people: s.graph.people.filter((p) => p.id !== personId),
          connections: s.graph.connections.filter(
            (c) =>
              !deletedConnSet.has(c.id) &&
              c.sourcePersonId !== personId &&
              c.targetPersonId !== personId,
          ),
        },
      };
    }),

  applyPositionsCommitted: ({ revision, positions }) =>
    set((s) => {
      if (!s.graph) return s;
      const map = new Map(positions.map((p) => [p.id, p]));
      const nextEphemeral = { ...s.ephemeralPositions };
      for (const pos of positions) {
        delete nextEphemeral[pos.id];
      }
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        ephemeralPositions: nextEphemeral,
        graph: {
          ...s.graph,
          revision,
          people: s.graph.people.map((person) => {
            const updated = map.get(person.id);
            if (!updated) return person;
            return {
              ...person,
              x: updated.x,
              y: updated.y,
              pinned: updated.pinned !== undefined ? updated.pinned : person.pinned,
            };
          }),
        },
      };
    }),

  applyConnectionCreated: ({ revision, connection }) =>
    set((s) => {
      if (!s.graph) return s;
      const exists = s.graph.connections.some((c) => c.id === connection.id);
      const connections = exists
        ? s.graph.connections.map((c) => (c.id === connection.id ? connection : c))
        : [...s.graph.connections, connection];
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: { ...s.graph, revision, connections },
      };
    }),

  applyConnectionUpdated: ({ revision, connection }) =>
    set((s) => {
      if (!s.graph) return s;
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: {
          ...s.graph,
          revision,
          connections: s.graph.connections.map((c) => (c.id === connection.id ? connection : c)),
        },
      };
    }),

  applyConnectionDeleted: ({ revision, connectionId }) =>
    set((s) => {
      if (!s.graph) return s;
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        selectedConnectionId:
          s.selectedConnectionId === connectionId ? null : s.selectedConnectionId,
        graph: {
          ...s.graph,
          revision,
          connections: s.graph.connections.filter((c) => c.id !== connectionId),
        },
      };
    }),

  applyConnectionTypeCreated: ({ revision, connectionType }) =>
    set((s) => {
      if (!s.graph) return s;
      const exists = s.graph.connectionTypes.some((t) => t.id === connectionType.id);
      const connectionTypes = exists
        ? s.graph.connectionTypes.map((t) => (t.id === connectionType.id ? connectionType : t))
        : [...s.graph.connectionTypes, connectionType];
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: { ...s.graph, revision, connectionTypes },
      };
    }),

  applyConnectionTypeUpdated: ({ revision, connectionType }) =>
    set((s) => {
      if (!s.graph) return s;
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: {
          ...s.graph,
          revision,
          connectionTypes: s.graph.connectionTypes.map((t) =>
            t.id === connectionType.id ? connectionType : t,
          ),
        },
      };
    }),

  applyConnectionTypeDeleted: ({ revision, typeId, reassignedToTypeId, deletedConnectionIds }) =>
    set((s) => {
      if (!s.graph) return s;
      const deletedSet = new Set(deletedConnectionIds);
      let nextConnections = s.graph.connections.filter((c) => !deletedSet.has(c.id));
      if (reassignedToTypeId) {
        nextConnections = nextConnections.map((c) =>
          c.typeId === typeId ? { ...c, typeId: reassignedToTypeId } : c,
        );
      }
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        filterTypeIds: s.filterTypeIds.filter((id) => id !== typeId),
        selectedConnectionId:
          s.selectedConnectionId && deletedSet.has(s.selectedConnectionId)
            ? null
            : s.selectedConnectionId,
        graph: {
          ...s.graph,
          revision,
          connectionTypes: s.graph.connectionTypes.filter((t) => t.id !== typeId),
          connections: nextConnections,
        },
      };
    }),

  applyPersonPropertyDefCreated: ({ revision, def }) =>
    set((s) => {
      if (!s.graph) return s;
      const exists = s.graph.personPropertyDefs.some((d) => d.id === def.id);
      const personPropertyDefs = exists
        ? s.graph.personPropertyDefs.map((d) => (d.id === def.id ? def : d))
        : [...s.graph.personPropertyDefs, def];
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: { ...s.graph, revision, personPropertyDefs },
      };
    }),

  applyPersonPropertyDefUpdated: ({ revision, def }) =>
    set((s) => {
      if (!s.graph) return s;
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: {
          ...s.graph,
          revision,
          personPropertyDefs: s.graph.personPropertyDefs.map((d) => (d.id === def.id ? def : d)),
        },
      };
    }),

  applyPersonPropertyDefDeleted: ({ revision, defId }) =>
    set((s) => {
      if (!s.graph) return s;
      return {
        lastRevision: Math.max(s.lastRevision, revision),
        graph: {
          ...s.graph,
          revision,
          personPropertyDefs: s.graph.personPropertyDefs.filter((d) => d.id !== defId),
        },
      };
    }),

  setRoster: (roster) => set({ roster }),

  updateRemoteCursor: (socketId, cursor) =>
    set((s) => ({
      roster: s.roster.map((u) => (u.socketId === socketId ? { ...u, cursor } : u)),
    })),

  updateRemoteSelection: (socketId, selectedPersonIds, selectedConnectionIds, draggingPersonId) =>
    set((s) => ({
      roster: s.roster.map((u) =>
        u.socketId === socketId
          ? { ...u, selectedPersonIds, selectedConnectionIds, draggingPersonId }
          : u,
      ),
    })),

  setEphemeralPositions: (positions) =>
    set((s) => {
      const next = { ...s.ephemeralPositions };
      for (const p of positions) {
        next[p.id] = { x: p.x, y: p.y };
      }
      return { ephemeralPositions: next };
    }),

  clearEphemeralPositions: (ids) =>
    set((s) => {
      if (!ids) return { ephemeralPositions: {} };
      const next = { ...s.ephemeralPositions };
      for (const id of ids) delete next[id];
      return { ephemeralPositions: next };
    }),

  selectPerson: (personId) =>
    set({
      selectedPersonId: personId,
      selectedConnectionId: null,
      inspectorOpen: personId ? true : get().inspectorOpen,
    }),

  selectConnection: (connectionId) =>
    set({
      selectedConnectionId: connectionId,
      selectedPersonId: null,
      inspectorOpen: connectionId ? true : get().inspectorOpen,
    }),

  setActiveTool: (activeTool) => set({ activeTool }),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  openSchemaModal: (tab = 'connection-types') =>
    set({ schemaModalOpen: true, schemaModalTab: tab }),
  closeSchemaModal: () => set({ schemaModalOpen: false }),
  openShareModal: () => set({ shareModalOpen: true }),
  closeShareModal: () => set({ shareModalOpen: false }),
  setQuickConnectDraft: (quickConnectDraft) => set({ quickConnectDraft }),

  setPhysicsEnabled: (physicsEnabled) => set({ physicsEnabled }),
  updatePhysicsConfig: (patch) =>
    set((s) => ({ physicsConfig: { ...s.physicsConfig, ...patch } })),
  resetPhysicsConfig: () => set({ physicsConfig: { ...DEFAULT_PHYSICS_CONFIG } }),
  updateLayoutOptions: (patch) =>
    set((s) => ({ layoutOptions: { ...s.layoutOptions, ...patch } })),

  setSearchQuery: (searchQuery) => set({ searchQuery }),
  toggleFilterTypeId: (typeId) =>
    set((s) => ({
      filterTypeIds: s.filterTypeIds.includes(typeId)
        ? s.filterTypeIds.filter((id) => id !== typeId)
        : [...s.filterTypeIds, typeId],
    })),
  clearFilters: () =>
    set({ searchQuery: '', filterTypeIds: [], filterDirection: 'all', filterTag: null }),
  setFilterDirection: (filterDirection) => set({ filterDirection }),
  setFilterTag: (filterTag) => set({ filterTag }),

  pushToast: (kind, message) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, message }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 4200);
  },

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
