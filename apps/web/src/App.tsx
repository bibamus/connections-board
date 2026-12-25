import { useCallback, useEffect, useRef, useState } from 'react';
import { canCommentOnGraph, canEditGraph } from '@connections/shared';
import { ApiError, apiClient } from './api/client.js';
import { useGraphStore } from './store/graphStore.js';
import { useAnalyticsStore } from './store/analyticsStore.js';
import { useHistoryStore } from './store/historyStore.js';
import { useCommentsStore } from './store/commentsStore.js';
import { useAuthStore } from './store/authStore.js';
import { realtimeClient } from './realtime/socketClient.js';
import { GraphCanvas, type GraphCanvasHandle } from './engine/GraphCanvas.js';
import { GraphHome } from './components/GraphHome.js';
import { HeaderBar } from './components/HeaderBar.js';
import { CanvasToolbar } from './components/CanvasToolbar.js';
import { InspectorPanel } from './components/InspectorPanel.js';
import { HistoryDrawer } from './components/HistoryDrawer.js';
import { HistoryPreviewBanner } from './components/HistoryPreviewBanner.js';
import { CommentsAndActivityDrawer } from './components/comments/CommentsAndActivityDrawer.js';
import { AnalyticsPanel } from './components/AnalyticsPanel.js';
import { CanvasAnalyticsOverlay } from './components/CanvasAnalyticsOverlay.js';
import { SchemaManagerModal } from './components/SchemaManagerModal.js';
import { QuickConnectModal } from './components/QuickConnectModal.js';
import { ShareModal } from './components/ShareModal.js';
import { AuthModal } from './components/AuthModal.js';
import { AuthPage } from './components/AuthPage.js';
import { AuthVerifyPage } from './components/AuthVerifyPage.js';
import { InviteAcceptPage } from './components/InviteAcceptPage.js';
import { ProfileModal } from './components/ProfileModal.js';
import { ToastStack } from './components/ToastStack.js';
import ui from './components/ui.module.css';
import styles from './App.module.css';

type AppRoute =
  | { kind: 'home' }
  | { kind: 'graph'; slug: string }
  | { kind: 'auth'; redirectTo?: string }
  | { kind: 'auth-verify'; token: string | null }
  | { kind: 'invite'; token: string };

function parseLocation(): AppRoute {
  const path = window.location.pathname;
  const search = new URLSearchParams(window.location.search);

  if (path === '/auth/verify' || path === '/auth/verify/') {
    return { kind: 'auth-verify', token: search.get('token') };
  }
  if (path === '/auth' || path === '/login') {
    return { kind: 'auth', redirectTo: search.get('redirectTo') ?? undefined };
  }
  const inviteMatch = path.match(/^\/invite\/([^/]+)\/?$/);
  if (inviteMatch?.[1]) {
    return { kind: 'invite', token: decodeURIComponent(inviteMatch[1]) };
  }
  const graphMatch = path.match(/^\/g\/([^/]+)\/?$/);
  if (graphMatch?.[1]) {
    return { kind: 'graph', slug: decodeURIComponent(graphMatch[1]) };
  }
  return { kind: 'home' };
}

export function App() {
  const [route, setRoute] = useState<AppRoute>(() => parseLocation());
  const [loadError, setLoadError] = useState<{ status?: number; message: string } | null>(null);
  const [zoomPercent, setZoomPercent] = useState(100);

  const canvasRef = useRef<GraphCanvasHandle | null>(null);

  const graph = useGraphStore((s) => s.graph);
  const theme = useGraphStore((s) => s.theme);
  const setSnapshot = useGraphStore((s) => s.setSnapshot);
  const accessRevokedReason = useGraphStore((s) => s.accessRevokedReason);
  const setAccessRevokedReason = useGraphStore((s) => s.setAccessRevokedReason);

  const hydrateAuth = useAuthStore((s) => s.hydrate);
  const authUser = useAuthStore((s) => s.user);
  const authStatus = useAuthStore((s) => s.authStatus);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const analyticsPanelOpen = useAnalyticsStore((s) => s.panelOpen);
  const sizeByMetric = useAnalyticsStore((s) => s.sizeByMetric);
  const colorByMetric = useAnalyticsStore((s) => s.colorByMetric);
  const showCommunityHulls = useAnalyticsStore((s) => s.showCommunityHulls);
  const highlightArticulationPoints = useAnalyticsStore((s) => s.highlightArticulationPoints);
  const centralityDirected = useAnalyticsStore((s) => s.centralityDirected);

  const hydratedAnalyticsGraphIdRef = useRef<string | null>(null);

  useEffect(() => {
    void hydrateAuth();
  }, [hydrateAuth]);

  // Fetch user notifications and keep personal Socket.IO room connected while authenticated
  useEffect(() => {
    if (authStatus === 'loading') return;
    if (authUser) {
      realtimeClient.connectForNotifications();
      void useCommentsStore.getState().fetchNotifications(authUser.id);
    } else {
      useCommentsStore.getState().clearNotifications();
    }
  }, [authUser, authStatus]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const navigate = useCallback((path: string) => {
    window.history.pushState({}, '', path);
    setRoute(parseLocation());
  }, []);

  useEffect(() => {
    const onPopState = () => setRoute(parseLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const routeSlug = route.kind === 'graph' ? route.slug : null;

  // Load graph & join Socket.IO room when routeSlug or auth user changes
  useEffect(() => {
    if (!routeSlug) {
      realtimeClient.leaveGraph();
      useAnalyticsStore.getState().resetForGraph();
      useHistoryStore.getState().resetForGraph();
      useCommentsStore.getState().resetForGraph();
      hydratedAnalyticsGraphIdRef.current = null;
      setLoadError(null);
      setAccessRevokedReason(null);
      return;
    }

    if (authStatus === 'loading') return;

    let cancelled = false;
    setLoadError(null);
    setAccessRevokedReason(null);

    void apiClient
      .getGraphBySlug(routeSlug)
      .then((snapshot) => {
        if (cancelled) return;
        const analytics = useAnalyticsStore.getState();
        if (hydratedAnalyticsGraphIdRef.current !== snapshot.id) {
          analytics.resetForGraph();
          useHistoryStore.getState().resetForGraph();
          useCommentsStore.getState().resetForGraph();
          hydratedAnalyticsGraphIdRef.current = snapshot.id;
          analytics.hydrateFromUrl(snapshot, window.location.search);
        }
        setSnapshot(snapshot);
        realtimeClient.joinGraph(snapshot.id);
        void useCommentsStore.getState().fetchThreads(snapshot.id).then(() => {
          const activeThread = useCommentsStore.getState().activeThreadId;
          if (activeThread) {
            requestAnimationFrame(() => canvasRef.current?.focusThread(activeThread));
          }
        });
        void useCommentsStore.getState().fetchMentionableMembers(snapshot.id);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError) {
          setLoadError({ status: err.status, message: err.message });
        } else {
          setLoadError({ message: err instanceof Error ? err.message : 'Graph not found' });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [routeSlug, authUser?.id, authStatus, setSnapshot, setAccessRevokedReason]);

  // Keep memoized analytics & active queries synced when graph revision or encodings change
  useEffect(() => {
    if (!graph) return;
    const analytics = useAnalyticsStore.getState();
    analytics.ensureComputed(graph);
    analytics.recomputeActiveQueries(graph);
    useHistoryStore.getState().refreshDiffAgainstLive(graph);
  }, [
    graph,
    graph?.revision,
    analyticsPanelOpen,
    sizeByMetric,
    colorByMetric,
    showCommunityHulls,
    highlightArticulationPoints,
    centralityDirected,
  ]);

  // Global workspace keyboard shortcuts (role-gated for edits)
  useEffect(() => {
    if (!routeSlug) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable;
      if (inInput) return;

      const state = useGraphStore.getState();
      const analytics = useAnalyticsStore.getState();
      const history = useHistoryStore.getState();
      const comments = useCommentsStore.getState();
      const inPreview = history.previewRevision !== null;
      const editable = canEditGraph(state.graph?.currentUserRole) && !inPreview;
      const commentable = canCommentOnGraph(state.graph?.currentUserRole) && !inPreview;

      // Collaborative Undo (Cmd/Ctrl+Z) & Redo (Cmd/Ctrl+Shift+Z or Ctrl+Y)
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 'z' && !e.shiftKey && editable) {
          e.preventDefault();
          void realtimeClient.undo();
          return;
        }
        if (((key === 'z' && e.shiftKey) || (key === 'y' && !e.metaKey)) && editable) {
          e.preventDefault();
          void realtimeClient.redo();
          return;
        }
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (state.selectedPersonId && !analytics.pathSourceId) {
          analytics.startPathFrom(state.selectedPersonId);
        } else {
          analytics.openPanel('pathfinder');
        }
        return;
      }

      if (e.key === 'Escape') {
        if (comments.activeThreadId || comments.draftAnchor) {
          comments.closePopover();
        }
        if (history.previewRevision !== null) {
          history.exitPreview();
          return;
        }
        if (analytics.egoCenterPersonId) {
          analytics.clearEgoFocus();
        }
        if (analytics.pathResults.length > 0) {
          analytics.clearPath();
        }
        state.setActiveTool('select');
        state.selectPerson(null);
        state.selectConnection(null);
        realtimeClient.emitSelection([], [], null);
      } else if (e.key === '1') {
        state.setActiveTool('select');
      } else if (e.key === '2' && editable) {
        state.setActiveTool('add-person');
      } else if (e.key === '3' && editable) {
        state.setActiveTool('connect');
      } else if (e.key.toLowerCase() === 'c' && !e.metaKey && !e.ctrlKey && !e.altKey && commentable) {
        state.setActiveTool(state.activeTool === 'comment' ? 'select' : 'comment');
      } else if (e.key.toLowerCase() === 'p' && !e.metaKey && !e.ctrlKey && editable) {
        state.setPhysicsEnabled(!state.physicsEnabled);
      } else if (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey) {
        canvasRef.current?.fitToScreen();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && editable) {
        if (state.selectedConnectionId) {
          void realtimeClient.deleteConnection(state.selectedConnectionId);
        } else if (state.selectedPersonId) {
          void realtimeClient.deletePerson(state.selectedPersonId);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [routeSlug]);

  if (route.kind === 'auth') {
    return (
      <>
        <AuthPage redirectTo={route.redirectTo} onNavigate={navigate} />
        <ToastStack />
      </>
    );
  }

  if (route.kind === 'auth-verify') {
    return (
      <>
        <AuthVerifyPage token={route.token} onNavigate={navigate} />
        <ToastStack />
      </>
    );
  }

  if (route.kind === 'invite') {
    return (
      <>
        <InviteAcceptPage token={route.token} onNavigate={navigate} />
        <ToastStack />
      </>
    );
  }

  if (!routeSlug) {
    return (
      <>
        <GraphHome
          onOpenGraph={(slug) => navigate(`/g/${encodeURIComponent(slug)}`)}
          onNavigate={navigate}
        />
        <AuthModal onNavigate={navigate} />
        <ProfileModal />
        <ToastStack />
      </>
    );
  }

  if (accessRevokedReason) {
    return (
      <div className={styles.loadingScreen}>
        <h2>Access Changed</h2>
        <p>{accessRevokedReason}</p>
        <div className={ui.row}>
          <button
            type="button"
            className={`${ui.btn} ${ui.btnPrimary}`}
            onClick={() => navigate('/')}
          >
            Back to All Graphs
          </button>
        </div>
        <AuthModal onNavigate={navigate} />
        <ToastStack />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className={styles.loadingScreen}>
        <h2>{loadError.status === 401 ? 'Sign in required' : 'Could not open graph'}</h2>
        <p>{loadError.message}</p>
        <div className={ui.row}>
          {loadError.status === 401 && !authUser && (
            <button
              type="button"
              className={`${ui.btn} ${ui.btnPrimary}`}
              onClick={() => openAuthModal(`/g/${encodeURIComponent(routeSlug)}`)}
            >
              Sign In with Magic Link
            </button>
          )}
          <button type="button" className={ui.btn} onClick={() => navigate('/')}>
            Back to All Graphs
          </button>
        </div>
        <AuthModal onNavigate={navigate} />
        <ToastStack />
      </div>
    );
  }

  if (!graph || graph.slug !== routeSlug) {
    return (
      <div className={styles.loadingScreen}>
        <span>Loading collaborative graph...</span>
        <ToastStack />
      </div>
    );
  }

  return (
    <div className={styles.workspace}>
      <HeaderBar
        onBackHome={() => navigate('/')}
        onNavigate={navigate}
        onFocusThread={(tid) => canvasRef.current?.focusThread(tid)}
      />

      <div className={styles.main}>
        <AnalyticsPanel
          onFocusPerson={(pid) => canvasRef.current?.focusPerson(pid)}
          onFocusPeople={(pids) => canvasRef.current?.focusPeople(pids)}
          onAnimateLayout={(positions, clusters) =>
            canvasRef.current?.animateToPositions(positions, clusters)
          }
          onFitToScreen={() => canvasRef.current?.fitToScreen()}
        />

        <div className={styles.canvasArea}>
          <GraphCanvas ref={canvasRef} onZoomChange={setZoomPercent} />
          <HistoryPreviewBanner
            onOpenGraph={(slug) => navigate(`/g/${encodeURIComponent(slug)}`)}
          />
          <CanvasAnalyticsOverlay
            onAnimateLayout={(positions, clusters) =>
              canvasRef.current?.animateToPositions(positions, clusters)
            }
            onFitToScreen={() => canvasRef.current?.fitToScreen()}
          />
          <CanvasToolbar
            zoomPercent={zoomPercent}
            onZoomIn={() => canvasRef.current?.zoomIn()}
            onZoomOut={() => canvasRef.current?.zoomOut()}
            onFitToScreen={() => canvasRef.current?.fitToScreen()}
            onAnimateLayout={(positions, clusters) =>
              canvasRef.current?.animateToPositions(positions, clusters)
            }
          />
        </div>

        <CommentsAndActivityDrawer
          onFocusPerson={(pid) => canvasRef.current?.focusPerson(pid)}
          onFocusConnection={(cid) => canvasRef.current?.focusConnection(cid)}
          onFocusThread={(tid) => canvasRef.current?.focusThread(tid)}
        />

        <HistoryDrawer />

        <InspectorPanel
          onFocusPerson={(pid) => canvasRef.current?.focusPerson(pid)}
          onAnimateLayout={(positions, clusters) =>
            canvasRef.current?.animateToPositions(positions, clusters)
          }
          onFitToScreen={() => canvasRef.current?.fitToScreen()}
        />
      </div>

      <SchemaManagerModal />
      <QuickConnectModal />
      <ShareModal />
      <AuthModal onNavigate={navigate} />
      <ProfileModal />
      <ToastStack />
    </div>
  );
}
