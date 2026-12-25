import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from './api/client.js';
import { useGraphStore } from './store/graphStore.js';
import { realtimeClient } from './realtime/socketClient.js';
import { GraphCanvas, type GraphCanvasHandle } from './engine/GraphCanvas.js';
import { GraphHome } from './components/GraphHome.js';
import { HeaderBar } from './components/HeaderBar.js';
import { CanvasToolbar } from './components/CanvasToolbar.js';
import { InspectorPanel } from './components/InspectorPanel.js';
import { SchemaManagerModal } from './components/SchemaManagerModal.js';
import { QuickConnectModal } from './components/QuickConnectModal.js';
import { ToastStack } from './components/ToastStack.js';
import ui from './components/ui.module.css';
import styles from './App.module.css';

function getSlugFromLocation(): string | null {
  const match = window.location.pathname.match(/^\/g\/([^/]+)\/?$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export function App() {
  const [routeSlug, setRouteSlug] = useState<string | null>(() => getSlugFromLocation());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [zoomPercent, setZoomPercent] = useState(100);

  const canvasRef = useRef<GraphCanvasHandle | null>(null);

  const graph = useGraphStore((s) => s.graph);
  const theme = useGraphStore((s) => s.theme);
  const setSnapshot = useGraphStore((s) => s.setSnapshot);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const navigate = useCallback((path: string) => {
    window.history.pushState({}, '', path);
    setRouteSlug(getSlugFromLocation());
  }, []);

  useEffect(() => {
    const onPopState = () => setRouteSlug(getSlugFromLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Load graph & join Socket.IO room when routeSlug changes
  useEffect(() => {
    if (!routeSlug) {
      realtimeClient.leaveGraph();
      setLoadError(null);
      return;
    }

    let cancelled = false;
    setLoadError(null);

    void apiClient
      .getGraphBySlug(routeSlug)
      .then((snapshot) => {
        if (cancelled) return;
        setSnapshot(snapshot);
        realtimeClient.joinGraph(snapshot.id);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Graph not found');
      });

    return () => {
      cancelled = true;
    };
  }, [routeSlug, setSnapshot]);

  // Global workspace keyboard shortcuts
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

      if (e.key === 'Escape') {
        state.setActiveTool('select');
        state.selectPerson(null);
        state.selectConnection(null);
        realtimeClient.emitSelection([], [], null);
      } else if (e.key === '1') {
        state.setActiveTool('select');
      } else if (e.key === '2') {
        state.setActiveTool('add-person');
      } else if (e.key === '3') {
        state.setActiveTool('connect');
      } else if (e.key.toLowerCase() === 'p') {
        state.setPhysicsEnabled(!state.physicsEnabled);
      } else if (e.key.toLowerCase() === 'f') {
        canvasRef.current?.fitToScreen();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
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

  if (!routeSlug) {
    return (
      <>
        <GraphHome onOpenGraph={(slug) => navigate(`/g/${encodeURIComponent(slug)}`)} />
        <ToastStack />
      </>
    );
  }

  if (loadError) {
    return (
      <div className={styles.loadingScreen}>
        <h2>Could not open graph</h2>
        <p>{loadError}</p>
        <button type="button" className={`${ui.btn} ${ui.btnPrimary}`} onClick={() => navigate('/')}>
          Back to All Graphs
        </button>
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
      <HeaderBar onBackHome={() => navigate('/')} />

      <div className={styles.main}>
        <div className={styles.canvasArea}>
          <GraphCanvas ref={canvasRef} onZoomChange={setZoomPercent} />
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

        <InspectorPanel onFocusPerson={(pid) => canvasRef.current?.focusPerson(pid)} />
      </div>

      <SchemaManagerModal />
      <QuickConnectModal />
      <ToastStack />
    </div>
  );
}
