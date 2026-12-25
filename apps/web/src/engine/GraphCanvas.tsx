import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { Compass, Crosshair, MessageSquarePlus, Route, Sparkles, X } from 'lucide-react';
import {
  type CommentThread,
  type Connection,
  type ConnectionType,
  type Person,
  canCommentOnGraph,
  canEditGraph,
} from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { useAnalyticsStore } from '../store/analyticsStore.js';
import { useHistoryStore } from '../store/historyStore.js';
import { useCommentsStore } from '../store/commentsStore.js';
import { realtimeClient } from '../realtime/socketClient.js';
import { CommentThreadPopover } from '../components/comments/CommentThreadPopover.js';
import {
  NODE_RADIUS,
  computeEdgeGeometries,
  computeFilterMatches,
  distanceToQuadraticBezier,
  getInitials,
  type Point,
} from './geometry.js';
import {
  computePaddedHullPolygon,
  getHeatmapColor,
  getScaledNodeRadius,
} from './analytics/index.js';
import { computeAutoLayout, type ClusterBadge } from './layouts/index.js';
import { PhysicsController } from './physics/physicsController.js';
import styles from './GraphCanvas.module.css';

export interface GraphCanvasHandle {
  fitToScreen: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  focusPerson: (personId: string) => void;
  focusConnection: (connectionId: string) => void;
  focusThread: (threadId: string) => void;
  focusPeople: (personIds: string[]) => void;
  animateToPositions: (
    positions: Array<{ id: string; x: number; y: number }>,
    clusters?: ClusterBadge[],
  ) => void;
  clearClusters: () => void;
}

interface GraphCanvasProps {
  onZoomChange?: (zoomPercent: number) => void;
}

interface Camera {
  x: number; // world center x
  y: number; // world center y
  scale: number;
}

interface LayoutAnimation {
  startTime: number;
  duration: number;
  from: Map<string, Point>;
  to: Map<string, Point>;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 3.2;

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(
  function GraphCanvas({ onZoomChange }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const wrapperRef = useRef<HTMLDivElement | null>(null);

    const cameraRef = useRef<Camera>({ x: 0, y: 0, scale: 1 });
    const sizeRef = useRef({ width: 800, height: 600 });

    // Local transient positions during drag, physics simulation, or layout animation
    const localPositionsRef = useRef<Map<string, Point>>(new Map());
    const localPinPositionsRef = useRef<Map<string, Point>>(new Map());
    const animationRef = useRef<LayoutAnimation | null>(null);
    const clustersRef = useRef<ClusterBadge[]>([]);
    const physicsRef = useRef<PhysicsController | null>(null);
    const hasAutoFittedRef = useRef<string | null>(null);

    // Interaction state refs
    const hoveredPersonIdRef = useRef<string | null>(null);
    const hoveredConnectionIdRef = useRef<string | null>(null);
    const hoveredCommentThreadIdRef = useRef<string | null>(null);
    const draggingRef = useRef<
      | { kind: 'pan'; startScreenX: number; startScreenY: number; startCamX: number; startCamY: number }
      | { kind: 'node'; personId: string; moved: boolean; startWorld: Point; offsetX: number; offsetY: number }
      | { kind: 'connect'; sourcePersonId: string; currentWorld: Point }
      | { kind: 'comment-pin'; threadId: string; moved: boolean; startWorld: Point; offsetX: number; offsetY: number }
      | null
    >(null);
    const spaceHeldRef = useRef(false);

    const [cursorStyle, setCursorStyle] = useState<string>('grab');
    const [contextMenu, setContextMenu] = useState<{
      personId: string;
      x: number;
      y: number;
    } | null>(null);
    const [popoverScreenPos, setPopoverScreenPos] = useState<Point | null>(null);
    const popoverScreenPosRef = useRef<Point | null>(null);

    const graph = useGraphStore((s) => s.graph);
    const activeTool = useGraphStore((s) => s.activeTool);
    const physicsEnabled = useGraphStore((s) => s.physicsEnabled);
    const physicsConfig = useGraphStore((s) => s.physicsConfig);

    const getEffectiveNodeRadii = useCallback((people: Person[]): Map<string, number> | undefined => {
      const analytics = useAnalyticsStore.getState();
      if (!analytics.sizeByMetric || !analytics.centrality) return undefined;
      const normMap = analytics.centrality.normalized[analytics.sizeByMetric];
      if (!normMap) return undefined;
      const radii = new Map<string, number>();
      for (const p of people) {
        radii.set(p.id, getScaledNodeRadius(normMap[p.id] ?? 0));
      }
      return radii;
    }, []);

    const screenToWorld = useCallback((sx: number, sy: number): Point => {
      const cam = cameraRef.current;
      const { width, height } = sizeRef.current;
      return {
        x: (sx - width / 2) / cam.scale + cam.x,
        y: (sy - height / 2) / cam.scale + cam.y,
      };
    }, []);

    const worldToScreen = useCallback((wx: number, wy: number): Point => {
      const cam = cameraRef.current;
      const { width, height } = sizeRef.current;
      return {
        x: (wx - cam.x) * cam.scale + width / 2,
        y: (wy - cam.y) * cam.scale + height / 2,
      };
    }, []);

    const getEffectivePositions = useCallback((people: Person[]): Map<string, Point> => {
      const ephemeral = useGraphStore.getState().ephemeralPositions;
      const local = localPositionsRef.current;
      const map = new Map<string, Point>();
      for (const p of people) {
        const lp = local.get(p.id);
        if (lp) {
          map.set(p.id, lp);
        } else if (ephemeral[p.id]) {
          map.set(p.id, ephemeral[p.id]!);
        } else {
          map.set(p.id, { x: p.x, y: p.y });
        }
      }
      return map;
    }, []);

    const notifyZoom = useCallback(() => {
      onZoomChange?.(Math.round(cameraRef.current.scale * 100));
    }, [onZoomChange]);

    const fitToScreen = useCallback(() => {
      const currentGraph = useGraphStore.getState().graph;
      if (!currentGraph || currentGraph.people.length === 0) {
        cameraRef.current = { x: 0, y: 0, scale: 1 };
        notifyZoom();
        return;
      }
      const positions = getEffectivePositions(currentGraph.people);
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const pt of positions.values()) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
      const pad = 110;
      const spanX = Math.max(200, maxX - minX + pad * 2);
      const spanY = Math.max(200, maxY - minY + pad * 2);
      const { width, height } = sizeRef.current;
      const scale = Math.min(1.35, Math.max(MIN_SCALE, Math.min(width / spanX, height / spanY)));
      cameraRef.current = {
        x: (minX + maxX) / 2,
        y: (minY + maxY) / 2,
        scale,
      };
      notifyZoom();
    }, [getEffectivePositions, notifyZoom]);

    const zoomBy = useCallback(
      (factor: number, anchorScreen?: Point) => {
        const cam = cameraRef.current;
        const { width, height } = sizeRef.current;
        const ax = anchorScreen ? anchorScreen.x : width / 2;
        const ay = anchorScreen ? anchorScreen.y : height / 2;
        const worldBefore = screenToWorld(ax, ay);
        const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, cam.scale * factor));
        cam.scale = nextScale;
        cam.x = worldBefore.x - (ax - width / 2) / nextScale;
        cam.y = worldBefore.y - (ay - height / 2) / nextScale;
        notifyZoom();
      },
      [notifyZoom, screenToWorld],
    );

    const focusPerson = useCallback(
      (personId: string) => {
        const currentGraph = useGraphStore.getState().graph;
        if (!currentGraph) return;
        const person = currentGraph.people.find((p) => p.id === personId);
        if (!person) return;
        const pos = getEffectivePositions(currentGraph.people).get(personId) ?? {
          x: person.x,
          y: person.y,
        };
        cameraRef.current.x = pos.x;
        cameraRef.current.y = pos.y;
        if (cameraRef.current.scale < 0.85) {
          cameraRef.current.scale = 1;
          notifyZoom();
        }
      },
      [getEffectivePositions, notifyZoom],
    );

    const focusConnection = useCallback(
      (connectionId: string) => {
        const currentGraph = useGraphStore.getState().graph;
        if (!currentGraph) return;
        const conn = currentGraph.connections.find((c) => c.id === connectionId);
        if (!conn) return;
        const positions = getEffectivePositions(currentGraph.people);
        const nodeRadii = getEffectiveNodeRadii(currentGraph.people);
        const geoms = computeEdgeGeometries(currentGraph.connections, positions, nodeRadii);
        const g = geoms.find((item) => item.connectionId === connectionId);
        if (!g) return;
        cameraRef.current.x = g.labelPoint.x;
        cameraRef.current.y = g.labelPoint.y;
        if (cameraRef.current.scale < 0.85) {
          cameraRef.current.scale = 1;
          notifyZoom();
        }
      },
      [getEffectiveNodeRadii, getEffectivePositions, notifyZoom],
    );

    const focusThread = useCallback(
      (threadId: string) => {
        const thread = useCommentsStore.getState().threads.find((t) => t.id === threadId);
        if (!thread) return;
        if (thread.anchorType === 'person' && thread.personId) {
          focusPerson(thread.personId);
        } else if (thread.anchorType === 'connection' && thread.connectionId) {
          focusConnection(thread.connectionId);
        } else if (thread.anchorType === 'canvas' && thread.x !== null && thread.y !== null) {
          cameraRef.current.x = thread.x;
          cameraRef.current.y = thread.y;
          if (cameraRef.current.scale < 0.85) {
            cameraRef.current.scale = 1;
            notifyZoom();
          }
        }
      },
      [focusConnection, focusPerson, notifyZoom],
    );

    const focusPeople = useCallback(
      (personIds: string[]) => {
        const currentGraph = useGraphStore.getState().graph;
        if (!currentGraph || personIds.length === 0) return;
        if (personIds.length === 1) {
          focusPerson(personIds[0]!);
          return;
        }
        const positions = getEffectivePositions(currentGraph.people);
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let found = 0;
        for (const id of personIds) {
          const pt = positions.get(id);
          if (!pt) continue;
          found++;
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
        }
        if (found === 0) return;
        const pad = 120;
        const spanX = Math.max(220, maxX - minX + pad * 2);
        const spanY = Math.max(220, maxY - minY + pad * 2);
        const { width, height } = sizeRef.current;
        const scale = Math.min(1.25, Math.max(MIN_SCALE, Math.min(width / spanX, height / spanY)));
        cameraRef.current = {
          x: (minX + maxX) / 2,
          y: (minY + maxY) / 2,
          scale,
        };
        notifyZoom();
      },
      [focusPerson, getEffectivePositions, notifyZoom],
    );

    const animateToPositions = useCallback(
      (positions: Array<{ id: string; x: number; y: number }>, clusters?: ClusterBadge[]) => {
        const currentGraph = useGraphStore.getState().graph;
        if (!currentGraph) return;
        const currentPos = getEffectivePositions(currentGraph.people);
        const from = new Map<string, Point>();
        const to = new Map<string, Point>();

        for (const p of positions) {
          from.set(p.id, currentPos.get(p.id) ?? { x: 0, y: 0 });
          to.set(p.id, { x: p.x, y: p.y });
        }

        clustersRef.current = clusters ?? [];
        animationRef.current = {
          startTime: performance.now(),
          duration: 460,
          from,
          to,
        };
      },
      [getEffectivePositions],
    );

    useImperativeHandle(
      ref,
      () => ({
        fitToScreen,
        zoomIn: () => zoomBy(1.2),
        zoomOut: () => zoomBy(1 / 1.2),
        focusPerson,
        focusConnection,
        focusThread,
        focusPeople,
        animateToPositions,
        clearClusters: () => {
          clustersRef.current = [];
        },
      }),
      [animateToPositions, fitToScreen, focusConnection, focusPeople, focusPerson, focusThread, zoomBy],
    );

    // Initialize Physics Controller
    useEffect(() => {
      const controller = new PhysicsController(useGraphStore.getState().physicsConfig, {
        onTick: (positions) => {
          const map = localPositionsRef.current;
          for (const p of positions) {
            map.set(p.id, { x: p.x, y: p.y });
          }
          realtimeClient.emitNodesMoving(positions);
        },
        onSettled: (positions) => {
          void realtimeClient.commitPositions(positions).then(() => {
            localPositionsRef.current.clear();
          });
        },
      });
      physicsRef.current = controller;
      return () => {
        controller.destroy();
        physicsRef.current = null;
      };
    }, []);

    // Keep Physics synced with graph & settings
    useEffect(() => {
      if (!graph || !physicsRef.current) return;
      physicsRef.current.syncGraph(
        graph.people,
        graph.connections,
        localPositionsRef.current.size > 0 ? localPositionsRef.current : undefined,
      );
      if (hasAutoFittedRef.current !== graph.id) {
        hasAutoFittedRef.current = graph.id;
        clustersRef.current = [];
        localPositionsRef.current.clear();
        requestAnimationFrame(() => fitToScreen());
      }
    }, [graph, fitToScreen]);

    useEffect(() => {
      physicsRef.current?.setActive(physicsEnabled);
      if (!physicsEnabled) {
        localPositionsRef.current.clear();
      } else if (graph) {
        physicsRef.current?.syncGraph(graph.people, graph.connections);
      }
    }, [physicsEnabled, graph]);

    useEffect(() => {
      physicsRef.current?.updateConfig(physicsConfig);
    }, [physicsConfig]);

    // Track Space key for panning shortcut
    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if (
          e.code === 'Space' &&
          !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
        ) {
          spaceHeldRef.current = true;
        }
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.code === 'Space') {
          spaceHeldRef.current = false;
        }
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
      };
    }, []);

    // ResizeObserver for crisp HiDPI Canvas
    useEffect(() => {
      const wrapper = wrapperRef.current;
      const canvas = canvasRef.current;
      if (!wrapper || !canvas) return;

      const updateSize = () => {
        const rect = wrapper.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        sizeRef.current = { width: rect.width, height: rect.height };
        canvas.width = Math.max(1, Math.floor(rect.width * dpr));
        canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      };

      updateSize();
      const observer = new ResizeObserver(updateSize);
      observer.observe(wrapper);
      return () => observer.disconnect();
    }, []);

    // Hit-test helpers (respecting variable node radii & hidden ego-network nodes)
    const hitTestPerson = useCallback(
      (
        world: Point,
        people: Person[],
        positions: Map<string, Point>,
        nodeRadii?: Map<string, number>,
      ): Person | null => {
        const analytics = useAnalyticsStore.getState();
        const hiddenCheck =
          analytics.egoResult && analytics.egoHideNonNeighbors
            ? new Set(analytics.egoResult.nodeIds)
            : null;

        for (let i = people.length - 1; i >= 0; i--) {
          const person = people[i]!;
          if (hiddenCheck && !hiddenCheck.has(person.id)) continue;
          const pos = positions.get(person.id);
          if (!pos) continue;
          const r = nodeRadii?.get(person.id) ?? NODE_RADIUS;
          if (Math.hypot(world.x - pos.x, world.y - pos.y) <= r + 4) {
            return person;
          }
        }
        return null;
      },
      [],
    );

    const hitTestConnectHandle = useCallback(
      (
        world: Point,
        personId: string | null,
        positions: Map<string, Point>,
        nodeRadii?: Map<string, number>,
      ): boolean => {
        if (!personId) return false;
        const pos = positions.get(personId);
        if (!pos) return false;
        const r = nodeRadii?.get(personId) ?? NODE_RADIUS;
        const hx = pos.x + r + 8;
        const hy = pos.y;
        return Math.hypot(world.x - hx, world.y - hy) <= 11;
      },
      [],
    );

    const hitTestConnection = useCallback(
      (
        world: Point,
        connections: Connection[],
        positions: Map<string, Point>,
        nodeRadii?: Map<string, number>,
      ): Connection | null => {
        const analytics = useAnalyticsStore.getState();
        const visibleConnections =
          analytics.egoResult && analytics.egoHideNonNeighbors
            ? (() => {
                const egoEdges = new Set(analytics.egoResult.edgeIds);
                return connections.filter((c) => egoEdges.has(c.id));
              })()
            : connections;

        const geoms = computeEdgeGeometries(visibleConnections, positions, nodeRadii);
        const threshold = Math.max(9, 12 / cameraRef.current.scale);
        let best: Connection | null = null;
        let bestDist = threshold;

        for (const g of geoms) {
          const d = distanceToQuadraticBezier(world, g.start, g.control, g.end);
          if (d < bestDist) {
            bestDist = d;
            best = visibleConnections.find((c) => c.id === g.connectionId) ?? null;
          }
        }
        return best;
      },
      [],
    );

    const getThreadWorldBadgePos = useCallback(
      (
        thread: CommentThread,
        positions: Map<string, Point>,
        edgeLabelMap: Map<string, Point>,
        nodeRadii?: Map<string, number>,
      ): Point | null => {
        if (thread.anchorType === 'person' && thread.personId) {
          const pos = positions.get(thread.personId);
          if (!pos) return null;
          const r = nodeRadii?.get(thread.personId) ?? NODE_RADIUS;
          return { x: pos.x + r * 0.78, y: pos.y + r * 0.72 };
        }
        if (thread.anchorType === 'connection' && thread.connectionId) {
          const mid = edgeLabelMap.get(thread.connectionId);
          if (!mid) return null;
          return { x: mid.x + 18, y: mid.y - 16 };
        }
        if (thread.anchorType === 'canvas' && thread.x !== null && thread.y !== null) {
          const lp = localPinPositionsRef.current.get(thread.id);
          return lp ?? { x: thread.x, y: thread.y };
        }
        return null;
      },
      [],
    );

    const hitTestCommentBadge = useCallback(
      (
        world: Point,
        positions: Map<string, Point>,
        connections: Connection[],
        nodeRadii?: Map<string, number>,
      ): { thread: CommentThread; badgePos: Point } | null => {
        const commentsState = useCommentsStore.getState();
        if (!commentsState.showCommentPins || useHistoryStore.getState().previewRevision !== null) {
          return null;
        }
        const openThreads = commentsState.threads.filter((t) => t.status === 'open');
        if (openThreads.length === 0) return null;

        const geoms = computeEdgeGeometries(connections, positions, nodeRadii);
        const edgeLabelMap = new Map(geoms.map((g) => [g.connectionId, g.labelPoint]));

        // Check in reverse order so top-most rendered pin wins
        const hitRadius = Math.max(13, 14 / Math.max(0.5, cameraRef.current.scale));
        for (let i = openThreads.length - 1; i >= 0; i--) {
          const thread = openThreads[i]!;
          const badgePos = getThreadWorldBadgePos(thread, positions, edgeLabelMap, nodeRadii);
          if (!badgePos) continue;
          if (Math.hypot(world.x - badgePos.x, world.y - badgePos.y) <= hitRadius) {
            return { thread, badgePos };
          }
        }
        return null;
      },
      [getThreadWorldBadgePos],
    );

    // Main 60fps Canvas Render Loop
    useEffect(() => {
      let rafId = 0;

      const drawArrowhead = (
        ctx: CanvasRenderingContext2D,
        tipX: number,
        tipY: number,
        angle: number,
        size: number,
        color: string,
      ) => {
        ctx.save();
        ctx.translate(tipX, tipY);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-size, -size * 0.56);
        ctx.lineTo(-size * 0.78, 0);
        ctx.lineTo(-size, size * 0.56);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.restore();
      };

      const render = (now: number) => {
        const canvas = canvasRef.current;
        if (!canvas) {
          rafId = requestAnimationFrame(render);
          return;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          rafId = requestAnimationFrame(render);
          return;
        }

        // Advance layout animation if active
        const anim = animationRef.current;
        if (anim) {
          const elapsed = now - anim.startTime;
          const t = Math.min(1, elapsed / anim.duration);
          const eased = 1 - Math.pow(1 - t, 3);
          const local = localPositionsRef.current;
          for (const [id, target] of anim.to.entries()) {
            const start = anim.from.get(id) ?? target;
            local.set(id, {
              x: start.x + (target.x - start.x) * eased,
              y: start.y + (target.y - start.y) * eased,
            });
          }
          if (t >= 1) {
            animationRef.current = null;
            // Sync physics nodes with newly settled animated positions
            const g = useGraphStore.getState().graph;
            if (g && physicsRef.current) {
              physicsRef.current.syncGraph(g.people, g.connections, local);
            }
          }
        }

        const state = useGraphStore.getState();
        const historyState = useHistoryStore.getState();
        const previewSnapshot = historyState.previewSnapshot;
        const isPreviewMode = previewSnapshot !== null;
        const showDiffOverlay = Boolean(
          isPreviewMode && historyState.showDiff && historyState.diffOverlay && state.graph,
        );
        const diffOverlay = showDiffOverlay ? historyState.diffOverlay : null;

        const liveGraph = state.graph;
        const currentGraph = isPreviewMode
          ? showDiffOverlay && liveGraph
            ? liveGraph
            : previewSnapshot
          : liveGraph;

        const { width, height } = sizeRef.current;
        const dpr = window.devicePixelRatio || 1;
        const cam = cameraRef.current;

        const css = getComputedStyle(document.documentElement);
        const bgCanvas = css.getPropertyValue('--bg-canvas').trim() || '#f8fafc';
        const dotColor = css.getPropertyValue('--canvas-dot').trim() || '#d6dde8';
        const surfaceColor = css.getPropertyValue('--bg-surface').trim() || '#ffffff';
        const textPrimary = css.getPropertyValue('--text-primary').trim() || '#0f172a';
        const textSecondary = css.getPropertyValue('--text-secondary').trim() || '#475569';
        const borderSubtle = css.getPropertyValue('--border-subtle').trim() || '#e2e8f0';
        const accentColor = css.getPropertyValue('--accent').trim() || '#4f46e5';

        ctx.save();
        ctx.scale(dpr, dpr);

        // Background
        ctx.fillStyle = bgCanvas;
        ctx.fillRect(0, 0, width, height);

        // Adaptive subtle dot grid
        const gridStep = cam.scale < 0.45 ? 80 : 32;
        const worldLeft = cam.x - width / 2 / cam.scale;
        const worldRight = cam.x + width / 2 / cam.scale;
        const worldTop = cam.y - height / 2 / cam.scale;
        const worldBottom = cam.y + height / 2 / cam.scale;

        ctx.save();
        ctx.translate(width / 2, height / 2);
        ctx.scale(cam.scale, cam.scale);
        ctx.translate(-cam.x, -cam.y);

        const startX = Math.floor(worldLeft / gridStep) * gridStep;
        const startY = Math.floor(worldTop / gridStep) * gridStep;
        ctx.fillStyle = dotColor;
        const dotR = Math.max(1, 1.35 / Math.sqrt(cam.scale));
        for (let gx = startX; gx <= worldRight; gx += gridStep) {
          for (let gy = startY; gy <= worldBottom; gy += gridStep) {
            ctx.beginPath();
            ctx.arc(gx, gy, dotR, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        if (currentGraph) {
          const analytics = useAnalyticsStore.getState();
          const positions =
            isPreviewMode && !showDiffOverlay
              ? new Map(currentGraph.people.map((p) => [p.id, { x: p.x, y: p.y }]))
              : getEffectivePositions(currentGraph.people);
          const nodeRadii = isPreviewMode ? undefined : getEffectiveNodeRadii(currentGraph.people);
          const typeMap = new Map<string, ConnectionType>(
            currentGraph.connectionTypes.map((t) => [t.id, t]),
          );
          if (previewSnapshot && showDiffOverlay) {
            for (const t of previewSnapshot.connectionTypes) {
              if (!typeMap.has(t.id)) typeMap.set(t.id, t);
            }
          }

          const diffAddedPeople = diffOverlay
            ? new Set(diffOverlay.addedPeople.map((p) => p.id))
            : null;
          const diffModifiedPeople = diffOverlay
            ? new Map(diffOverlay.modifiedPeople.map((m) => [m.after.id, m]))
            : null;
          const diffAddedConns = diffOverlay
            ? new Set(diffOverlay.addedConnections.map((c) => c.id))
            : null;
          const diffModifiedConns = diffOverlay
            ? new Set(diffOverlay.modifiedConnections.map((m) => m.after.id))
            : null;

          const ghostPositions = new Map<string, Point>(positions);
          if (diffOverlay) {
            for (const rp of diffOverlay.removedPeople) {
              if (!ghostPositions.has(rp.id)) {
                ghostPositions.set(rp.id, { x: rp.x, y: rp.y });
              }
            }
          }
          const filterMatch = computeFilterMatches(
            currentGraph.people,
            currentGraph.connections,
            currentGraph.connectionTypes,
            {
              searchQuery: state.searchQuery,
              filterTypeIds: state.filterTypeIds,
              filterDirection: state.filterDirection,
              filterTag: state.filterTag,
            },
          );

          // Active Path lookup maps
          const activePath =
            analytics.pathResults.length > 0
              ? analytics.pathResults[analytics.selectedPathIndex] ?? analytics.pathResults[0] ?? null
              : null;
          const pathNodeSteps = new Map<string, number>();
          const pathEdgeDirections = new Map<string, { reversed: boolean }>();
          if (activePath) {
            activePath.nodeIds.forEach((pid, idx) => pathNodeSteps.set(pid, idx + 1));
            const connLookup = new Map(currentGraph.connections.map((c) => [c.id, c]));
            activePath.edgeIds.forEach((eid, idx) => {
              const fromNode = activePath.nodeIds[idx];
              const c = connLookup.get(eid);
              const reversed = Boolean(c && fromNode && c.targetPersonId === fromNode);
              pathEdgeDirections.set(eid, { reversed });
            });
          }

          // Active Ego-Network lookup maps
          const egoResult = analytics.egoResult;
          const egoNodeSet = egoResult ? new Set(egoResult.nodeIds) : null;
          const egoEdgeSet = egoResult ? new Set(egoResult.edgeIds) : null;
          const hideNonEgo = Boolean(egoResult && analytics.egoHideNonNeighbors);

          // Articulation Points & Bridges highlights
          const articulationSet =
            analytics.highlightArticulationPoints && analytics.health
              ? new Set(analytics.health.articulationPointIds)
              : null;
          const bridgeEdgeSet =
            analytics.highlightArticulationPoints && analytics.health
              ? new Set(analytics.health.bridges.map((b) => b.connectionId))
              : null;

          // Community Translucent Convex Hull Overlays
          if (analytics.showCommunityHulls && analytics.communities) {
            for (const comm of analytics.communities.communities) {
              const pts: Point[] = [];
              let maxR = NODE_RADIUS;
              for (const pid of comm.nodeIds) {
                if (hideNonEgo && egoNodeSet && !egoNodeSet.has(pid)) continue;
                const pt = positions.get(pid);
                if (!pt) continue;
                pts.push(pt);
                const nr = nodeRadii?.get(pid) ?? NODE_RADIUS;
                if (nr > maxR) maxR = nr;
              }
              if (pts.length === 0) continue;

              const poly = computePaddedHullPolygon(pts, maxR + 26);
              if (poly.length < 3) continue;

              const isHighlighted = analytics.highlightedCommunityId === comm.id;
              const anotherHighlighted =
                analytics.highlightedCommunityId !== null && !isHighlighted;

              ctx.save();
              // Smooth closed quadratic spline through edge midpoints
              ctx.beginPath();
              const lastPt = poly[poly.length - 1]!;
              const firstPt = poly[0]!;
              ctx.moveTo((lastPt.x + firstPt.x) / 2, (lastPt.y + firstPt.y) / 2);
              for (let i = 0; i < poly.length; i++) {
                const curr = poly[i]!;
                const next = poly[(i + 1) % poly.length]!;
                ctx.quadraticCurveTo(curr.x, curr.y, (curr.x + next.x) / 2, (curr.y + next.y) / 2);
              }
              ctx.closePath();

              ctx.globalAlpha = isHighlighted ? 0.2 : anotherHighlighted ? 0.04 : 0.11;
              ctx.fillStyle = comm.color;
              ctx.fill();

              ctx.globalAlpha = isHighlighted ? 0.85 : anotherHighlighted ? 0.16 : 0.48;
              ctx.strokeStyle = comm.color;
              ctx.lineWidth = isHighlighted ? 2.6 : 1.7;
              if (!isHighlighted) ctx.setLineDash([7, 5]);
              ctx.stroke();
              ctx.setLineDash([]);

              // Community label pill near top of hull
              let minY = Infinity;
              let avgX = 0;
              for (const p of poly) {
                if (p.y < minY) minY = p.y;
                avgX += p.x;
              }
              avgX /= poly.length;

              if (cam.scale >= 0.32 || isHighlighted) {
                const labelText = `${comm.label} (${comm.nodeIds.length})`;
                ctx.globalAlpha = anotherHighlighted ? 0.35 : 0.96;
                ctx.font = '600 11.5px Inter, sans-serif';
                const lw = ctx.measureText(labelText).width + 14;
                const lh = 20;
                const lx = avgX - lw / 2;
                const ly = minY - lh - 4;

                ctx.beginPath();
                ctx.roundRect(lx, ly, lw, lh, 10);
                ctx.fillStyle = surfaceColor;
                ctx.fill();
                ctx.strokeStyle = comm.color;
                ctx.lineWidth = 1.4;
                ctx.stroke();

                ctx.fillStyle = comm.color;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(labelText, avgX, ly + lh / 2 + 0.5);
              }
              ctx.restore();
            }
          }

          // Optional cluster backdrops (when Clustered auto-sort was applied)
          for (const cluster of clustersRef.current) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(cluster.x, cluster.y, cluster.radius, 0, Math.PI * 2);
            ctx.fillStyle = state.theme === 'dark' ? 'rgba(99, 102, 241, 0.06)' : 'rgba(79, 70, 229, 0.045)';
            ctx.fill();
            ctx.setLineDash([6, 6]);
            ctx.strokeStyle = borderSubtle;
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.font = '600 12px Inter, sans-serif';
            ctx.fillStyle = textSecondary;
            ctx.textAlign = 'center';
            ctx.fillText(cluster.label, cluster.x, cluster.y - cluster.radius - 10);
            ctx.restore();
          }

          // Diff Ghost Edges (removed since preview revision — red dashed faded)
          if (diffOverlay && diffOverlay.removedConnections.length > 0) {
            const ghostEdgeGeoms = computeEdgeGeometries(
              diffOverlay.removedConnections,
              ghostPositions,
              undefined,
            );
            const ghostConnById = new Map(diffOverlay.removedConnections.map((c) => [c.id, c]));
            for (const g of ghostEdgeGeoms) {
              const conn = ghostConnById.get(g.connectionId);
              if (!conn) continue;
              ctx.save();
              ctx.globalAlpha = 0.55;
              ctx.beginPath();
              ctx.moveTo(g.start.x, g.start.y);
              ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
              ctx.strokeStyle = '#ef4444';
              ctx.lineWidth = 2.4;
              ctx.setLineDash([6, 5]);
              ctx.stroke();
              ctx.setLineDash([]);
              if (conn.direction === 'unidirectional') {
                drawArrowhead(ctx, g.end.x, g.end.y, g.endAngle, 9, '#ef4444');
              } else {
                drawArrowhead(ctx, g.end.x, g.end.y, g.endAngle, 8, '#ef4444');
                drawArrowhead(ctx, g.start.x, g.start.y, g.startAngle + Math.PI, 8, '#ef4444');
              }
              ctx.restore();
            }
          }

          // Diff Motion Trails for people whose position changed since preview revision
          if (diffModifiedPeople) {
            for (const mod of diffModifiedPeople.values()) {
              if (!mod.changedFields.includes('position')) continue;
              const afterPos = positions.get(mod.after.id);
              if (!afterPos) continue;
              ctx.save();
              ctx.globalAlpha = 0.45;
              ctx.beginPath();
              ctx.moveTo(mod.before.x, mod.before.y);
              ctx.lineTo(afterPos.x, afterPos.y);
              ctx.strokeStyle = '#f59e0b';
              ctx.lineWidth = 1.8;
              ctx.setLineDash([4, 4]);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.beginPath();
              ctx.arc(mod.before.x, mod.before.y, 4.5, 0, Math.PI * 2);
              ctx.fillStyle = '#f59e0b';
              ctx.fill();
              ctx.restore();
            }
          }

          // Connections (Edges) — with variable node radius trimming
          const edgeGeoms = computeEdgeGeometries(currentGraph.connections, positions, nodeRadii);
          const connById = new Map(currentGraph.connections.map((c) => [c.id, c]));

          for (const g of edgeGeoms) {
            const conn = connById.get(g.connectionId);
            if (!conn) continue;

            const inEgo = !egoEdgeSet || egoEdgeSet.has(conn.id);
            if (hideNonEgo && !inEgo) continue;

            const cType = typeMap.get(conn.typeId);
            const color = cType?.color ?? '#64748b';
            const lineStyle = cType?.lineStyle ?? 'solid';

            const isSelected = state.selectedConnectionId === conn.id;
            const isHovered = hoveredConnectionIdRef.current === conn.id;
            const isMatched = filterMatch.matchedConnectionIds.has(conn.id);
            const pathEdgeMeta = pathEdgeDirections.get(conn.id);
            const isOnPath = Boolean(pathEdgeMeta);
            const isBridge = Boolean(bridgeEdgeSet?.has(conn.id));
            const isDiffAdded = Boolean(diffAddedConns?.has(conn.id));
            const isDiffModified = Boolean(diffModifiedConns?.has(conn.id));

            let baseAlpha = 1;
            if (diffOverlay && !isDiffAdded && !isDiffModified) {
              baseAlpha = 0.45;
            } else if (activePath && !isOnPath) {
              baseAlpha = 0.13;
            } else if (egoEdgeSet && !inEgo) {
              baseAlpha = 0.12;
            } else if (filterMatch.hasActiveFilters && !isMatched) {
              baseAlpha = 0.14;
            }

            ctx.save();
            ctx.globalAlpha = baseAlpha;

            // Diff added/modified under-glow
            if (isDiffAdded || isDiffModified) {
              ctx.beginPath();
              ctx.moveTo(g.start.x, g.start.y);
              ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
              ctx.strokeStyle = isDiffAdded ? '#10b981' : '#f59e0b';
              ctx.globalAlpha = 0.35;
              ctx.lineWidth = 9;
              ctx.stroke();
              ctx.globalAlpha = 1;
            }

            // Bridge warning highlight
            if (isBridge) {
              ctx.beginPath();
              ctx.moveTo(g.start.x, g.start.y);
              ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
              ctx.strokeStyle = '#f59e0b';
              ctx.globalAlpha = Math.min(1, baseAlpha * 0.45);
              ctx.lineWidth = 8;
              ctx.stroke();
              ctx.globalAlpha = baseAlpha;
            }

            // Active shortest-path glow under-stroke
            if (isOnPath) {
              ctx.beginPath();
              ctx.moveTo(g.start.x, g.start.y);
              ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
              ctx.strokeStyle = accentColor;
              ctx.globalAlpha = 0.28;
              ctx.lineWidth = 11;
              ctx.stroke();
              ctx.globalAlpha = 1;
            } else if (isSelected || isHovered) {
              // Selection / hover halo
              ctx.beginPath();
              ctx.moveTo(g.start.x, g.start.y);
              ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
              ctx.strokeStyle = isSelected ? accentColor : color;
              ctx.globalAlpha = isSelected ? 0.35 : 0.22;
              ctx.lineWidth = 9;
              ctx.stroke();
              ctx.globalAlpha = baseAlpha;
            }

            ctx.beginPath();
            ctx.moveTo(g.start.x, g.start.y);
            ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
            ctx.strokeStyle = isOnPath ? accentColor : color;
            ctx.lineWidth = isOnPath ? 3.8 : isSelected ? 3.2 : isHovered ? 2.8 : 2.1;
            if (!isOnPath) {
              if (lineStyle === 'dashed') ctx.setLineDash([8, 6]);
              else if (lineStyle === 'dotted') ctx.setLineDash([2.5, 5]);
              else ctx.setLineDash([]);
            }
            ctx.stroke();
            ctx.setLineDash([]);

            // Animated directional flow dashes along highlighted shortest-path edges
            if (isOnPath && pathEdgeMeta) {
              ctx.beginPath();
              ctx.moveTo(g.start.x, g.start.y);
              ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
              ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
              ctx.lineWidth = 2;
              ctx.setLineDash([6, 10]);
              const flowShift = (now * 0.042) % 16;
              ctx.lineDashOffset = pathEdgeMeta.reversed ? flowShift : -flowShift;
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.lineDashOffset = 0;
            }

            // Directional arrowheads
            const arrowColor = isOnPath ? accentColor : color;
            const arrowSize = isOnPath ? 12 : isSelected ? 11 : 9.5;
            if (conn.direction === 'unidirectional') {
              drawArrowhead(ctx, g.end.x, g.end.y, g.endAngle, arrowSize, arrowColor);
            } else {
              // Bidirectional: clean smaller dual arrowheads on both ends
              drawArrowhead(ctx, g.end.x, g.end.y, g.endAngle, arrowSize * 0.85, arrowColor);
              drawArrowhead(ctx, g.start.x, g.start.y, g.startAngle + Math.PI, arrowSize * 0.85, arrowColor);
            }

            // Edge label pill (shown when zoomed in enough or selected/hovered/on path)
            if (cType && (cam.scale >= 0.62 || isSelected || isHovered || isOnPath)) {
              const label = cType.name;
              ctx.font = `${isSelected || isOnPath ? '600' : '500'} 11px Inter, sans-serif`;
              const metrics = ctx.measureText(label);
              const padX = 7;
              const pillW = metrics.width + padX * 2;
              const pillH = 20;
              const px = g.labelPoint.x - pillW / 2;
              const py = g.labelPoint.y - pillH / 2;

              ctx.beginPath();
              ctx.roundRect(px, py, pillW, pillH, 10);
              ctx.fillStyle = surfaceColor;
              ctx.fill();
              ctx.strokeStyle = isOnPath || isSelected ? accentColor : borderSubtle;
              ctx.lineWidth = isOnPath || isSelected ? 1.6 : 1;
              ctx.stroke();

              ctx.fillStyle = isOnPath ? accentColor : color;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(label, g.labelPoint.x, g.labelPoint.y + 0.5);
            }

            ctx.restore();
          }

          // Active connect rubber-band line
          if (draggingRef.current?.kind === 'connect') {
            const srcPos = positions.get(draggingRef.current.sourcePersonId);
            if (srcPos) {
              const tgt = draggingRef.current.currentWorld;
              ctx.save();
              ctx.beginPath();
              ctx.moveTo(srcPos.x, srcPos.y);
              ctx.lineTo(tgt.x, tgt.y);
              ctx.strokeStyle = accentColor;
              ctx.lineWidth = 2.4;
              ctx.setLineDash([6, 4]);
              ctx.stroke();
              ctx.setLineDash([]);
              const angle = Math.atan2(tgt.y - srcPos.y, tgt.x - srcPos.x);
              drawArrowhead(ctx, tgt.x, tgt.y, angle, 10, accentColor);
              ctx.restore();
            }
          }

          // Build map of remote collaborator selections per person
          const remoteSelectors = new Map<string, Array<{ name: string; color: string; dragging: boolean }>>();
          for (const peer of state.roster) {
            if (peer.socketId === state.mySocketId) continue;
            const ids = new Set(peer.selectedPersonIds);
            if (peer.draggingPersonId) ids.add(peer.draggingPersonId);
            for (const pid of ids) {
              const list = remoteSelectors.get(pid) ?? [];
              list.push({
                name: peer.name,
                color: peer.color,
                dragging: peer.draggingPersonId === pid,
              });
              remoteSelectors.set(pid, list);
            }
          }

          // People (Nodes)
          for (const person of currentGraph.people) {
            const pos = positions.get(person.id);
            if (!pos) continue;

            const inEgo = !egoNodeSet || egoNodeSet.has(person.id);
            if (hideNonEgo && !inEgo) continue;

            const r = nodeRadii?.get(person.id) ?? NODE_RADIUS;
            const isSelected = state.selectedPersonId === person.id;
            const isHovered = hoveredPersonIdRef.current === person.id;
            const isMatched = filterMatch.matchedPersonIds.has(person.id);
            const pathStep = pathNodeSteps.get(person.id);
            const isOnPath = pathStep !== undefined;
            const isEgoCenter = egoResult?.centerPersonId === person.id;
            const egoHop = egoResult?.distances[person.id];
            const isArticulation = Boolean(articulationSet?.has(person.id));
            const peers = isPreviewMode ? undefined : remoteSelectors.get(person.id);
            const isDiffAdded = Boolean(diffAddedPeople?.has(person.id));
            const isDiffModified = Boolean(diffModifiedPeople?.has(person.id));

            let nodeAlpha = 1;
            if (diffOverlay && !isDiffAdded && !isDiffModified) {
              nodeAlpha = 0.58;
            } else if (activePath && !isOnPath) {
              nodeAlpha = 0.2;
            } else if (egoNodeSet && !inEgo) {
              nodeAlpha = 0.16;
            } else if (filterMatch.hasActiveFilters && !isMatched) {
              nodeAlpha = 0.18;
            }

            ctx.save();
            ctx.globalAlpha = nodeAlpha;

            // Diff highlight halo (green for added, amber for modified)
            if (isDiffAdded || isDiffModified) {
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, r + 6.5, 0, Math.PI * 2);
              ctx.strokeStyle = isDiffAdded ? '#10b981' : '#f59e0b';
              ctx.lineWidth = 3.5;
              ctx.stroke();
            }

            // Ego-network center radar halo
            if (isEgoCenter) {
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, r + 11, 0, Math.PI * 2);
              ctx.strokeStyle = accentColor;
              ctx.globalAlpha = 0.28;
              ctx.lineWidth = 3;
              ctx.setLineDash([5, 4]);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.globalAlpha = nodeAlpha;
            }

            // Centrality Heat-Map Color Ring
            if (analytics.colorByMetric && analytics.centrality) {
              const normScore =
                analytics.centrality.normalized[analytics.colorByMetric]?.[person.id] ?? 0;
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, r + 4.5, 0, Math.PI * 2);
              ctx.strokeStyle = getHeatmapColor(normScore);
              ctx.lineWidth = 4.5;
              ctx.stroke();
            }

            // Articulation point warning ring
            if (isArticulation) {
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, r + 8.5, 0, Math.PI * 2);
              ctx.strokeStyle = '#f59e0b';
              ctx.lineWidth = 2.6;
              ctx.setLineDash([4, 3]);
              ctx.stroke();
              ctx.setLineDash([]);
            }

            // Remote collaborator ring(s)
            if (peers && peers.length > 0) {
              peers.forEach((peer, idx) => {
                ctx.beginPath();
                ctx.arc(pos.x, pos.y, r + 6 + idx * 4, 0, Math.PI * 2);
                ctx.strokeStyle = peer.color;
                ctx.lineWidth = 2.5;
                if (peer.dragging) ctx.setLineDash([4, 3]);
                ctx.stroke();
                ctx.setLineDash([]);
              });
            }

            // Active shortest-path highlight halo
            if (isOnPath) {
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, r + 6, 0, Math.PI * 2);
              ctx.strokeStyle = accentColor;
              ctx.lineWidth = 3.5;
              ctx.stroke();
            } else if (isSelected) {
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, r + 5, 0, Math.PI * 2);
              ctx.strokeStyle = accentColor;
              ctx.lineWidth = 3;
              ctx.stroke();
            } else if (isHovered) {
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, r + 4, 0, Math.PI * 2);
              ctx.strokeStyle = person.avatarColor;
              ctx.globalAlpha = 0.45;
              ctx.lineWidth = 3;
              ctx.stroke();
              ctx.globalAlpha = nodeAlpha;
            }

            // Node drop shadow & circle
            ctx.save();
            ctx.shadowColor = isOnPath ? 'rgba(79, 70, 229, 0.34)' : 'rgba(15, 23, 42, 0.18)';
            ctx.shadowBlur = isSelected || isOnPath ? 15 : 8;
            ctx.shadowOffsetY = 3;
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
            ctx.fillStyle = person.avatarColor;
            ctx.fill();
            ctx.restore();

            // Inner white/surface crisp rim
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
            ctx.strokeStyle = surfaceColor;
            ctx.lineWidth = 2.5;
            ctx.stroke();

            // Initials (scaled gently with node radius)
            const initialsFontSize = Math.round(Math.max(11, Math.min(18, r * 0.5)));
            ctx.font = `700 ${initialsFontSize}px Inter, sans-serif`;
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(getInitials(person.name), pos.x, pos.y + 0.5);

            // Pin indicator badge (top-left)
            if (person.pinned) {
              const px = pos.x - r * 0.72;
              const py = pos.y - r * 0.72;
              ctx.beginPath();
              ctx.arc(px, py, 7, 0, Math.PI * 2);
              ctx.fillStyle = surfaceColor;
              ctx.fill();
              ctx.strokeStyle = accentColor;
              ctx.lineWidth = 1.5;
              ctx.stroke();
              ctx.beginPath();
              ctx.arc(px, py, 2.8, 0, Math.PI * 2);
              ctx.fillStyle = accentColor;
              ctx.fill();
            }

            // Path step badge OR Ego-network hop badge (top-right)
            if (isOnPath && pathStep !== undefined) {
              const bx = pos.x + r * 0.76;
              const by = pos.y - r * 0.76;
              ctx.beginPath();
              ctx.arc(bx, by, 10, 0, Math.PI * 2);
              ctx.fillStyle = accentColor;
              ctx.fill();
              ctx.strokeStyle = surfaceColor;
              ctx.lineWidth = 2;
              ctx.stroke();
              ctx.font = '700 10.5px Inter, sans-serif';
              ctx.fillStyle = '#ffffff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(String(pathStep), bx, by + 0.5);
            } else if (egoHop !== undefined && egoHop > 0) {
              const bx = pos.x + r * 0.78;
              const by = pos.y - r * 0.78;
              const badgeText = `${egoHop}°`;
              ctx.beginPath();
              ctx.roundRect(bx - 11, by - 9, 22, 18, 9);
              ctx.fillStyle =
                egoHop === 1 ? '#10b981' : egoHop === 2 ? '#0ea5e9' : '#8b5cf6';
              ctx.fill();
              ctx.strokeStyle = surfaceColor;
              ctx.lineWidth = 1.8;
              ctx.stroke();
              ctx.font = '700 10px Inter, sans-serif';
              ctx.fillStyle = '#ffffff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(badgeText, bx, by + 0.5);
            }

            // Quick-connect handle on hover (right edge)
            if (
              !isPreviewMode &&
              isHovered &&
              state.activeTool === 'select' &&
              !draggingRef.current &&
              canEditGraph(currentGraph.currentUserRole)
            ) {
              const hx = pos.x + r + 8;
              const hy = pos.y;
              ctx.beginPath();
              ctx.arc(hx, hy, 8.5, 0, Math.PI * 2);
              ctx.fillStyle = accentColor;
              ctx.fill();
              ctx.strokeStyle = surfaceColor;
              ctx.lineWidth = 1.8;
              ctx.stroke();
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 1.8;
              ctx.beginPath();
              ctx.moveTo(hx - 3.5, hy);
              ctx.lineTo(hx + 3.5, hy);
              ctx.moveTo(hx, hy - 3.5);
              ctx.lineTo(hx, hy + 3.5);
              ctx.stroke();
            }

            // Person name label below node
            if (cam.scale >= 0.35 || isSelected || isHovered || isOnPath || isEgoCenter) {
              ctx.font = `${isSelected || isOnPath ? '700' : '600'} 12.5px Inter, sans-serif`;
              const labelW = ctx.measureText(person.name).width;
              const ly = pos.y + r + 14;

              // Subtle pill behind text for readability over edges
              ctx.beginPath();
              ctx.roundRect(pos.x - labelW / 2 - 6, ly - 9, labelW + 12, 18, 6);
              ctx.fillStyle =
                state.theme === 'dark' ? 'rgba(15, 23, 42, 0.82)' : 'rgba(248, 250, 252, 0.86)';
              ctx.fill();

              ctx.fillStyle = textPrimary;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(person.name, pos.x, ly);

              // First tag or role subtitle when zoomed in
              const subtitle =
                person.tags[0] ??
                (typeof person.properties?.role === 'string' && person.properties.role
                  ? person.properties.role
                  : null);
              if (subtitle && cam.scale >= 0.85) {
                ctx.font = '500 10.5px Inter, sans-serif';
                ctx.fillStyle = textSecondary;
                ctx.fillText(subtitle, pos.x, ly + 15);
              }
            }

            // Remote collaborator name badge above node
            if (peers && peers[0]) {
              const badge = peers[0];
              ctx.font = '600 10px Inter, sans-serif';
              const bw = ctx.measureText(badge.name).width + 10;
              const bx = pos.x - bw / 2;
              const by = pos.y - r - 24;
              ctx.beginPath();
              ctx.roundRect(bx, by, bw, 16, 8);
              ctx.fillStyle = badge.color;
              ctx.fill();
              ctx.fillStyle = '#ffffff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(badge.name, pos.x, by + 8.5);
            }

            // Diff badge (+ or ~) on top-right of node when diff overlay is active
            if (isDiffAdded || isDiffModified) {
              const bx = pos.x + r * 0.78;
              const by = pos.y - r * 0.78;
              ctx.beginPath();
              ctx.arc(bx, by, 10, 0, Math.PI * 2);
              ctx.fillStyle = isDiffAdded ? '#10b981' : '#f59e0b';
              ctx.fill();
              ctx.strokeStyle = surfaceColor;
              ctx.lineWidth = 2;
              ctx.stroke();
              ctx.font = '800 12px Inter, sans-serif';
              ctx.fillStyle = '#ffffff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(isDiffAdded ? '+' : '~', bx, by + 0.5);
            }

            ctx.restore();
          }

          // Diff Ghost People (removed since preview revision — faded red dashed)
          if (diffOverlay && diffOverlay.removedPeople.length > 0) {
            for (const rp of diffOverlay.removedPeople) {
              const r = NODE_RADIUS;
              ctx.save();
              ctx.globalAlpha = 0.55;

              ctx.beginPath();
              ctx.arc(rp.x, rp.y, r + 6, 0, Math.PI * 2);
              ctx.strokeStyle = '#ef4444';
              ctx.lineWidth = 2.8;
              ctx.setLineDash([5, 4]);
              ctx.stroke();
              ctx.setLineDash([]);

              ctx.beginPath();
              ctx.arc(rp.x, rp.y, r, 0, Math.PI * 2);
              ctx.fillStyle = rp.avatarColor;
              ctx.fill();
              ctx.strokeStyle = '#ef4444';
              ctx.lineWidth = 2;
              ctx.stroke();

              ctx.font = '700 13px Inter, sans-serif';
              ctx.fillStyle = '#ffffff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(getInitials(rp.name), rp.x, rp.y + 0.5);

              const bx = rp.x + r * 0.78;
              const by = rp.y - r * 0.78;
              ctx.globalAlpha = 0.92;
              ctx.beginPath();
              ctx.arc(bx, by, 10, 0, Math.PI * 2);
              ctx.fillStyle = '#ef4444';
              ctx.fill();
              ctx.strokeStyle = surfaceColor;
              ctx.lineWidth = 2;
              ctx.stroke();
              ctx.font = '800 13px Inter, sans-serif';
              ctx.fillStyle = '#ffffff';
              ctx.fillText('−', bx, by + 0.5);

              ctx.font = '600 12px Inter, sans-serif';
              const labelW = ctx.measureText(rp.name).width;
              const ly = rp.y + r + 14;
              ctx.beginPath();
              ctx.roundRect(rp.x - labelW / 2 - 6, ly - 9, labelW + 12, 18, 6);
              ctx.fillStyle =
                state.theme === 'dark' ? 'rgba(15, 23, 42, 0.82)' : 'rgba(248, 250, 252, 0.86)';
              ctx.fill();
              ctx.fillStyle = '#ef4444';
              ctx.fillText(rp.name, rp.x, ly);

              ctx.restore();
            }
          }

          // Comment Pins & Entity Thread Badges (open threads + active draft pin)
          const commentsState = useCommentsStore.getState();
          const edgeLabelMap = new Map(edgeGeoms.map((g) => [g.connectionId, g.labelPoint]));

          if (!isPreviewMode && commentsState.showCommentPins) {
            // Group open threads per person/connection so multiple threads on same entity show combined badge cleanly
            const openThreads = commentsState.threads.filter((t) => t.status === 'open');
            const personThreadMap = new Map<string, CommentThread[]>();
            const connThreadMap = new Map<string, CommentThread[]>();
            const canvasThreads: CommentThread[] = [];

            for (const t of openThreads) {
              if (t.anchorType === 'person' && t.personId) {
                const list = personThreadMap.get(t.personId) ?? [];
                list.push(t);
                personThreadMap.set(t.personId, list);
              } else if (t.anchorType === 'connection' && t.connectionId) {
                const list = connThreadMap.get(t.connectionId) ?? [];
                list.push(t);
                connThreadMap.set(t.connectionId, list);
              } else if (t.anchorType === 'canvas' && t.x !== null && t.y !== null) {
                canvasThreads.push(t);
              }
            }

            const drawCommentPinBadge = (
              bx: number,
              by: number,
              count: number,
              isActive: boolean,
              isHoveredPin: boolean,
              isCanvasPin: boolean,
            ) => {
              ctx.save();
              ctx.shadowColor = 'rgba(15, 23, 42, 0.22)';
              ctx.shadowBlur = isActive ? 12 : 6;
              ctx.shadowOffsetY = 2;

              const radius = isCanvasPin ? 13 : 10.5;
              if (isCanvasPin) {
                // Speech-bubble teardrop pin anchored cleanly at (bx, by)
                ctx.beginPath();
                ctx.arc(bx, by, radius, 0, Math.PI * 2);
                ctx.fillStyle = isActive ? '#4f46e5' : isHoveredPin ? '#6366f1' : accentColor;
                ctx.fill();
                ctx.strokeStyle = surfaceColor;
                ctx.lineWidth = isActive ? 2.6 : 2;
                ctx.stroke();

                // Small pointer tail at bottom-left
                ctx.shadowColor = 'transparent';
                ctx.beginPath();
                ctx.moveTo(bx - radius * 0.72, by + radius * 0.55);
                ctx.lineTo(bx - radius * 1.05, by + radius * 1.08);
                ctx.lineTo(bx - radius * 0.15, by + radius * 0.88);
                ctx.closePath();
                ctx.fillStyle = isActive ? '#4f46e5' : isHoveredPin ? '#6366f1' : accentColor;
                ctx.fill();
              } else {
                ctx.beginPath();
                ctx.arc(bx, by, radius, 0, Math.PI * 2);
                ctx.fillStyle = isActive ? '#4f46e5' : isHoveredPin ? '#6366f1' : accentColor;
                ctx.fill();
                ctx.strokeStyle = surfaceColor;
                ctx.lineWidth = 2;
                ctx.stroke();
              }

              ctx.shadowColor = 'transparent';
              ctx.font = '700 10.5px Inter, sans-serif';
              ctx.fillStyle = '#ffffff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(count > 9 ? '9+' : String(count), bx, by + 0.5);
              ctx.restore();
            };

            for (const [personId, list] of personThreadMap.entries()) {
              if (hideNonEgo && egoNodeSet && !egoNodeSet.has(personId)) continue;
              const pos = positions.get(personId);
              if (!pos) continue;
              const r = nodeRadii?.get(personId) ?? NODE_RADIUS;
              const totalMsgs = list.reduce((acc, t) => acc + t.comments.length, 0);
              const isActive = list.some((t) => t.id === commentsState.activeThreadId);
              const isHov = list.some((t) => t.id === hoveredCommentThreadIdRef.current);
              drawCommentPinBadge(pos.x + r * 0.78, pos.y + r * 0.72, totalMsgs, isActive, isHov, false);
            }

            for (const [connId, list] of connThreadMap.entries()) {
              if (hideNonEgo && egoEdgeSet && !egoEdgeSet.has(connId)) continue;
              const mid = edgeLabelMap.get(connId);
              if (!mid) continue;
              const totalMsgs = list.reduce((acc, t) => acc + t.comments.length, 0);
              const isActive = list.some((t) => t.id === commentsState.activeThreadId);
              const isHov = list.some((t) => t.id === hoveredCommentThreadIdRef.current);
              drawCommentPinBadge(mid.x + 18, mid.y - 16, totalMsgs, isActive, isHov, false);
            }

            for (const thread of canvasThreads) {
              const lp = localPinPositionsRef.current.get(thread.id);
              const px = lp ? lp.x : thread.x!;
              const py = lp ? lp.y : thread.y!;
              const isActive = commentsState.activeThreadId === thread.id;
              const isHov = hoveredCommentThreadIdRef.current === thread.id;
              drawCommentPinBadge(px, py, thread.comments.length, isActive, isHov, true);
            }

            // Draft canvas pin indicator
            if (commentsState.draftAnchor?.anchorType === 'canvas') {
              const { x: dx, y: dy } = commentsState.draftAnchor;
              ctx.save();
              ctx.beginPath();
              ctx.arc(dx, dy, 13, 0, Math.PI * 2);
              ctx.fillStyle = accentColor;
              ctx.fill();
              ctx.strokeStyle = surfaceColor;
              ctx.lineWidth = 2.5;
              ctx.stroke();
              ctx.font = '700 13px Inter, sans-serif';
              ctx.fillStyle = '#ffffff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText('+', dx, dy + 0.5);
              ctx.restore();
            }
          }

          // Project active thread / draft anchor to screen coords for floating CommentThreadPopover
          let nextPopScreen: Point | null = null;
          if (!isPreviewMode && (commentsState.activeThreadId || commentsState.draftAnchor)) {
            let anchorWorld: Point | null = null;
            if (commentsState.activeThreadId) {
              const t = commentsState.threads.find((item) => item.id === commentsState.activeThreadId);
              if (t) {
                anchorWorld = getThreadWorldBadgePos(t, positions, edgeLabelMap, nodeRadii);
              }
            } else if (commentsState.draftAnchor) {
              const draft = commentsState.draftAnchor;
              if (draft.anchorType === 'person') {
                const p = positions.get(draft.personId);
                if (p) {
                  const r = nodeRadii?.get(draft.personId) ?? NODE_RADIUS;
                  anchorWorld = { x: p.x + r * 0.78, y: p.y + r * 0.72 };
                }
              } else if (draft.anchorType === 'connection') {
                const mid = edgeLabelMap.get(draft.connectionId);
                if (mid) anchorWorld = { x: mid.x + 18, y: mid.y - 16 };
              } else {
                anchorWorld = { x: draft.x, y: draft.y };
              }
            }
            if (anchorWorld) {
              nextPopScreen = worldToScreen(anchorWorld.x, anchorWorld.y);
            }
          }
          const prevPop = popoverScreenPosRef.current;
          const changed =
            (nextPopScreen === null) !== (prevPop === null) ||
            (nextPopScreen !== null &&
              prevPop !== null &&
              (Math.abs(nextPopScreen.x - prevPop.x) > 0.6 ||
                Math.abs(nextPopScreen.y - prevPop.y) > 0.6));
          if (changed) {
            popoverScreenPosRef.current = nextPopScreen;
            setPopoverScreenPos(nextPopScreen);
          }

          // Remote Collaborator Live Cursors
          for (const peer of state.roster) {
            if (peer.socketId === state.mySocketId || !peer.cursor) continue;
            const { x, y } = peer.cursor;
            ctx.save();
            ctx.translate(x, y);
            const inv = 1 / Math.max(0.5, cam.scale);
            ctx.scale(inv, inv);

            // Pointer arrow
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(0, 15);
            ctx.lineTo(4.2, 11.5);
            ctx.lineTo(7.5, 17);
            ctx.lineTo(10, 15.6);
            ctx.lineTo(6.8, 10.2);
            ctx.lineTo(12, 10);
            ctx.closePath();
            ctx.fillStyle = peer.color;
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.4;
            ctx.stroke();

            // Name tag
            ctx.font = '600 11px Inter, sans-serif';
            const tw = ctx.measureText(peer.name).width + 12;
            ctx.beginPath();
            ctx.roundRect(12, 12, tw, 20, 6);
            ctx.fillStyle = peer.color;
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(peer.name, 18, 22.5);
            ctx.restore();
          }
        }

        ctx.restore();
        ctx.restore();

        rafId = requestAnimationFrame(render);
      };

      rafId = requestAnimationFrame(render);
      return () => cancelAnimationFrame(rafId);
    }, [getEffectiveNodeRadii, getEffectivePositions, getThreadWorldBadgePos, worldToScreen]);

    // Pointer Event Handlers
    const getCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
      const rect = e.currentTarget.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const handlePointerDown = async (e: React.PointerEvent<HTMLCanvasElement>) => {
      setContextMenu(null);
      const currentGraph = useGraphStore.getState().graph;
      if (!currentGraph) return;

      e.currentTarget.setPointerCapture(e.pointerId);
      const screenPt = getCanvasCoords(e);
      const worldPt = screenToWorld(screenPt.x, screenPt.y);
      const positions = getEffectivePositions(currentGraph.people);
      const nodeRadii = getEffectiveNodeRadii(currentGraph.people);
      const state = useGraphStore.getState();

      // Middle click or Space+click -> Pan
      if (e.button === 1 || spaceHeldRef.current) {
        draggingRef.current = {
          kind: 'pan',
          startScreenX: screenPt.x,
          startScreenY: screenPt.y,
          startCamX: cameraRef.current.x,
          startCamY: cameraRef.current.y,
        };
        setCursorStyle('grabbing');
        return;
      }

      if (e.button !== 0) return;

      const editable =
        canEditGraph(currentGraph.currentUserRole) &&
        useHistoryStore.getState().previewRevision === null;
      const commentable =
        canCommentOnGraph(currentGraph.currentUserRole) &&
        useHistoryStore.getState().previewRevision === null;

      // Check comment badges / canvas pins first
      const hitBadge = hitTestCommentBadge(worldPt, positions, currentGraph.connections, nodeRadii);
      if (hitBadge) {
        if (hitBadge.thread.anchorType === 'canvas' && commentable) {
          draggingRef.current = {
            kind: 'comment-pin',
            threadId: hitBadge.thread.id,
            moved: false,
            startWorld: worldPt,
            offsetX: hitBadge.badgePos.x - worldPt.x,
            offsetY: hitBadge.badgePos.y - worldPt.y,
          };
          setCursorStyle('grabbing');
        } else {
          useCommentsStore.getState().openThreadPopover(hitBadge.thread.id);
        }
        return;
      }

      // Comment tool -> drop comment anchor on person, connection, or empty canvas
      if (state.activeTool === 'comment' && commentable) {
        const hitPersonForComment = hitTestPerson(worldPt, currentGraph.people, positions, nodeRadii);
        if (hitPersonForComment) {
          useCommentsStore
            .getState()
            .startDraftComment({ anchorType: 'person', personId: hitPersonForComment.id });
          return;
        }
        const hitConnForComment = hitTestConnection(
          worldPt,
          currentGraph.connections,
          positions,
          nodeRadii,
        );
        if (hitConnForComment) {
          useCommentsStore
            .getState()
            .startDraftComment({ anchorType: 'connection', connectionId: hitConnForComment.id });
          return;
        }
        useCommentsStore.getState().startDraftComment({
          anchorType: 'canvas',
          x: Number(worldPt.x.toFixed(1)),
          y: Number(worldPt.y.toFixed(1)),
        });
        return;
      }

      // Close open comment popover when clicking elsewhere on canvas
      if (useCommentsStore.getState().activeThreadId || useCommentsStore.getState().draftAnchor) {
        useCommentsStore.getState().closePopover();
      }

      // Add Person tool
      if (state.activeTool === 'add-person' && editable) {
        const created = await realtimeClient.createPerson({
          name: `Person ${currentGraph.people.length + 1}`,
          description: '',
          tags: [],
          properties: {},
          avatarUrl: null,
          pinned: false,
          x: Number(worldPt.x.toFixed(1)),
          y: Number(worldPt.y.toFixed(1)),
        });
        if (created) {
          state.selectPerson(created.id);
          realtimeClient.emitSelection([created.id], [], null);
          state.setActiveTool('select');
        }
        return;
      }

      // Check connect handle on currently hovered person
      if (
        editable &&
        state.activeTool === 'select' &&
        hitTestConnectHandle(worldPt, hoveredPersonIdRef.current, positions, nodeRadii)
      ) {
        draggingRef.current = {
          kind: 'connect',
          sourcePersonId: hoveredPersonIdRef.current!,
          currentWorld: worldPt,
        };
        setCursorStyle('crosshair');
        return;
      }

      const hitPerson = hitTestPerson(worldPt, currentGraph.people, positions, nodeRadii);

      // Connect tool or Shift+Drag from person -> draw connection
      if (editable && hitPerson && (state.activeTool === 'connect' || e.shiftKey)) {
        draggingRef.current = {
          kind: 'connect',
          sourcePersonId: hitPerson.id,
          currentWorld: worldPt,
        };
        setCursorStyle('crosshair');
        return;
      }

      if (hitPerson) {
        const pos = positions.get(hitPerson.id) ?? { x: hitPerson.x, y: hitPerson.y };
        state.selectPerson(hitPerson.id);
        if (!editable) {
          realtimeClient.emitSelection([hitPerson.id], [], null);
          return;
        }
        realtimeClient.emitSelection([hitPerson.id], [], hitPerson.id);

        // Cancel any ongoing layout animation on manual grab
        animationRef.current = null;
        clustersRef.current = [];

        if (state.physicsEnabled && physicsRef.current) {
          physicsRef.current.syncGraph(currentGraph.people, currentGraph.connections, positions);
          physicsRef.current.startDrag(hitPerson.id, pos.x, pos.y);
        }

        draggingRef.current = {
          kind: 'node',
          personId: hitPerson.id,
          moved: false,
          startWorld: worldPt,
          offsetX: pos.x - worldPt.x,
          offsetY: pos.y - worldPt.y,
        };
        setCursorStyle('grabbing');
        return;
      }

      const hitConn = hitTestConnection(worldPt, currentGraph.connections, positions, nodeRadii);
      if (hitConn) {
        state.selectConnection(hitConn.id);
        realtimeClient.emitSelection([], [hitConn.id], null);
        return;
      }

      // Clicked empty canvas -> deselect and begin pan
      state.selectPerson(null);
      state.selectConnection(null);
      realtimeClient.emitSelection([], [], null);
      draggingRef.current = {
        kind: 'pan',
        startScreenX: screenPt.x,
        startScreenY: screenPt.y,
        startCamX: cameraRef.current.x,
        startCamY: cameraRef.current.y,
      };
      setCursorStyle('grabbing');
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const currentGraph = useGraphStore.getState().graph;
      if (!currentGraph) return;

      const screenPt = getCanvasCoords(e);
      const worldPt = screenToWorld(screenPt.x, screenPt.y);
      realtimeClient.emitCursor({ x: Number(worldPt.x.toFixed(1)), y: Number(worldPt.y.toFixed(1)) });

      const drag = draggingRef.current;
      if (drag) {
        if (drag.kind === 'pan') {
          const cam = cameraRef.current;
          cam.x = drag.startCamX - (screenPt.x - drag.startScreenX) / cam.scale;
          cam.y = drag.startCamY - (screenPt.y - drag.startScreenY) / cam.scale;
          return;
        }
        if (drag.kind === 'connect') {
          drag.currentWorld = worldPt;
          const positions = getEffectivePositions(currentGraph.people);
          const nodeRadii = getEffectiveNodeRadii(currentGraph.people);
          const target = hitTestPerson(worldPt, currentGraph.people, positions, nodeRadii);
          hoveredPersonIdRef.current = target?.id ?? null;
          return;
        }
        if (drag.kind === 'comment-pin') {
          const nx = worldPt.x + drag.offsetX;
          const ny = worldPt.y + drag.offsetY;
          if (!drag.moved && Math.hypot(worldPt.x - drag.startWorld.x, worldPt.y - drag.startWorld.y) > 3) {
            drag.moved = true;
          }
          if (drag.moved) {
            localPinPositionsRef.current.set(drag.threadId, { x: nx, y: ny });
          }
          return;
        }
        if (drag.kind === 'node') {
          const nx = worldPt.x + drag.offsetX;
          const ny = worldPt.y + drag.offsetY;
          if (!drag.moved && Math.hypot(worldPt.x - drag.startWorld.x, worldPt.y - drag.startWorld.y) > 2) {
            drag.moved = true;
          }

          if (useGraphStore.getState().physicsEnabled && physicsRef.current) {
            physicsRef.current.moveDrag(drag.personId, nx, ny);
          } else {
            localPositionsRef.current.set(drag.personId, { x: nx, y: ny });
            realtimeClient.emitNodesMoving([
              { id: drag.personId, x: Number(nx.toFixed(2)), y: Number(ny.toFixed(2)) },
            ]);
          }
          return;
        }
      }

      // Hover hit-testing
      const positions = getEffectivePositions(currentGraph.people);
      const nodeRadii = getEffectiveNodeRadii(currentGraph.people);
      const state = useGraphStore.getState();

      if (
        canEditGraph(currentGraph.currentUserRole) &&
        useHistoryStore.getState().previewRevision === null &&
        state.activeTool === 'select' &&
        hitTestConnectHandle(worldPt, hoveredPersonIdRef.current, positions, nodeRadii)
      ) {
        setCursorStyle('crosshair');
        return;
      }

      const hitBadge = hitTestCommentBadge(worldPt, positions, currentGraph.connections, nodeRadii);
      hoveredCommentThreadIdRef.current = hitBadge?.thread.id ?? null;
      if (hitBadge) {
        hoveredPersonIdRef.current = null;
        hoveredConnectionIdRef.current = null;
        setCursorStyle('pointer');
        return;
      }

      const hitPerson = hitTestPerson(worldPt, currentGraph.people, positions, nodeRadii);
      hoveredPersonIdRef.current = hitPerson?.id ?? null;
      if (hitPerson) {
        hoveredConnectionIdRef.current = null;
        setCursorStyle(
          state.activeTool === 'connect' || state.activeTool === 'comment'
            ? 'crosshair'
            : 'pointer',
        );
        return;
      }

      const hitConn = hitTestConnection(worldPt, currentGraph.connections, positions, nodeRadii);
      hoveredConnectionIdRef.current = hitConn?.id ?? null;
      if (hitConn) {
        setCursorStyle(state.activeTool === 'comment' ? 'crosshair' : 'pointer');
      } else if (
        state.activeTool === 'add-person' ||
        state.activeTool === 'connect' ||
        state.activeTool === 'comment'
      ) {
        setCursorStyle('crosshair');
      } else {
        setCursorStyle('grab');
      }
    };

    const handlePointerUp = async (e: React.PointerEvent<HTMLCanvasElement>) => {
      const drag = draggingRef.current;
      draggingRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }

      const state = useGraphStore.getState();
      const currentGraph = state.graph;
      setCursorStyle(state.activeTool === 'select' ? 'grab' : 'crosshair');

      if (!drag || !currentGraph) return;

      if (drag.kind === 'comment-pin') {
        if (drag.moved) {
          const finalPos = localPinPositionsRef.current.get(drag.threadId);
          if (finalPos) {
            await realtimeClient.updateThread(drag.threadId, {
              x: Number(finalPos.x.toFixed(1)),
              y: Number(finalPos.y.toFixed(1)),
            });
            localPinPositionsRef.current.delete(drag.threadId);
          }
        } else {
          useCommentsStore.getState().openThreadPopover(drag.threadId);
        }
        return;
      }

      if (drag.kind === 'connect') {
        const screenPt = getCanvasCoords(e);
        const worldPt = screenToWorld(screenPt.x, screenPt.y);
        const positions = getEffectivePositions(currentGraph.people);
        const nodeRadii = getEffectiveNodeRadii(currentGraph.people);
        const target = hitTestPerson(worldPt, currentGraph.people, positions, nodeRadii);
        if (target && target.id !== drag.sourcePersonId) {
          state.setQuickConnectDraft({
            sourcePersonId: drag.sourcePersonId,
            targetPersonId: target.id,
          });
        }
        return;
      }

      if (drag.kind === 'node') {
        realtimeClient.emitSelection([drag.personId], [], null);

        if (state.physicsEnabled && physicsRef.current) {
          physicsRef.current.endDrag(drag.personId);
          // If continuous mode is on, commit snapshot of current positions right away
          if (state.physicsConfig.continuous && drag.moved) {
            await realtimeClient.commitPositions(physicsRef.current.getPositions());
          }
        } else if (drag.moved) {
          const finalPos = localPositionsRef.current.get(drag.personId);
          if (finalPos) {
            await realtimeClient.commitPositions([
              {
                id: drag.personId,
                x: Number(finalPos.x.toFixed(2)),
                y: Number(finalPos.y.toFixed(2)),
              },
            ]);
            localPositionsRef.current.delete(drag.personId);
          }
        }
      }
    };

    const handlePointerLeave = () => {
      realtimeClient.emitCursor(null);
      hoveredPersonIdRef.current = null;
      hoveredConnectionIdRef.current = null;
      hoveredCommentThreadIdRef.current = null;
    };

    const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
      const currentGraph = useGraphStore.getState().graph;
      if (!currentGraph) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const worldPt = screenToWorld(sx, sy);
      const positions = getEffectivePositions(currentGraph.people);
      const nodeRadii = getEffectiveNodeRadii(currentGraph.people);
      const hitPerson = hitTestPerson(worldPt, currentGraph.people, positions, nodeRadii);
      if (!hitPerson) {
        setContextMenu(null);
        return;
      }

      e.preventDefault();
      useGraphStore.getState().selectPerson(hitPerson.id);
      realtimeClient.emitSelection([hitPerson.id], [], null);

      const clampedX = Math.min(sx, Math.max(8, sizeRef.current.width - 225));
      const clampedY = Math.min(sy, Math.max(8, sizeRef.current.height - 190));
      setContextMenu({ personId: hitPerson.id, x: clampedX, y: clampedY });
    };

    const handleDoubleClick = async (e: React.MouseEvent<HTMLCanvasElement>) => {
      setContextMenu(null);
      const currentGraph = useGraphStore.getState().graph;
      if (
        !currentGraph ||
        !canEditGraph(currentGraph.currentUserRole) ||
        useHistoryStore.getState().previewRevision !== null
      ) {
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const worldPt = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const positions = getEffectivePositions(currentGraph.people);
      const nodeRadii = getEffectiveNodeRadii(currentGraph.people);
      if (hitTestPerson(worldPt, currentGraph.people, positions, nodeRadii)) return;
      if (hitTestConnection(worldPt, currentGraph.connections, positions, nodeRadii)) return;

      const created = await realtimeClient.createPerson({
        name: `Person ${currentGraph.people.length + 1}`,
        description: '',
        tags: [],
        properties: {},
        avatarUrl: null,
        pinned: false,
        x: Number(worldPt.x.toFixed(1)),
        y: Number(worldPt.y.toFixed(1)),
      });
      if (created) {
        useGraphStore.getState().selectPerson(created.id);
        realtimeClient.emitSelection([created.id], [], null);
      }
    };

    const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      zoomBy(factor, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    };

    const contextPerson =
      contextMenu && graph
        ? graph.people.find((p) => p.id === contextMenu.personId) ?? null
        : null;
    const analyticsPathSourceId = useAnalyticsStore((s) => s.pathSourceId);
    const analyticsEgoCenterId = useAnalyticsStore((s) => s.egoCenterPersonId);

    const modeHintText =
      activeTool === 'add-person'
        ? 'Click anywhere on the canvas to place a new person (Esc to cancel)'
        : activeTool === 'connect'
          ? 'Drag from one person to another to create a connection (Esc to cancel)'
          : activeTool === 'comment'
            ? 'Click any person, connection, or canvas area to add a comment (Esc to cancel)'
            : physicsEnabled
              ? 'Physics Mode ON — drag any person to pull connected people organically'
              : null;

    return (
      <div ref={wrapperRef} className={styles.canvasWrapper}>
        <canvas
          ref={canvasRef}
          className={styles.canvas}
          style={{ cursor: cursorStyle }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          onContextMenu={handleContextMenu}
          onDoubleClick={handleDoubleClick}
          onWheel={handleWheel}
        />

        {modeHintText && <div className={styles.modeHint}>{modeHintText}</div>}

        <CommentThreadPopover
          screenPosition={popoverScreenPos}
          containerSize={sizeRef.current}
          onFocusPerson={(pid) => {
            useGraphStore.getState().selectPerson(pid);
            focusPerson(pid);
          }}
          onFocusThread={focusThread}
        />

        {contextMenu && contextPerson && graph && (
          <div
            className={styles.contextMenu}
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className={styles.contextMenuHeader}>{contextPerson.name}</div>
            {canCommentOnGraph(graph.currentUserRole) &&
              useHistoryStore.getState().previewRevision === null && (
                <button
                  type="button"
                  className={styles.contextMenuItem}
                  onClick={() => {
                    useCommentsStore
                      .getState()
                      .startDraftComment({ anchorType: 'person', personId: contextPerson.id });
                    setContextMenu(null);
                  }}
                >
                  <MessageSquarePlus size={14} /> Add comment
                </button>
              )}
            <button
              type="button"
              className={styles.contextMenuItem}
              onClick={() => {
                useAnalyticsStore.getState().startPathFrom(contextPerson.id);
                setContextMenu(null);
              }}
            >
              <Route size={14} /> Find path from here...
            </button>
            {analyticsPathSourceId && analyticsPathSourceId !== contextPerson.id && (
              <button
                type="button"
                className={styles.contextMenuItem}
                onClick={() => {
                  const a = useAnalyticsStore.getState();
                  a.setPathTarget(contextPerson.id);
                  a.openPanel('pathfinder');
                  const paths = a.runPathfinding(graph);
                  if (paths[0]) focusPeople(paths[0].nodeIds);
                  setContextMenu(null);
                }}
              >
                <Compass size={14} /> Find path to here
              </button>
            )}
            {analyticsEgoCenterId === contextPerson.id ? (
              <button
                type="button"
                className={styles.contextMenuItem}
                onClick={() => {
                  useAnalyticsStore.getState().clearEgoFocus();
                  setContextMenu(null);
                }}
              >
                <X size={14} /> Clear neighborhood focus
              </button>
            ) : (
              <button
                type="button"
                className={styles.contextMenuItem}
                onClick={() => {
                  useAnalyticsStore.getState().startEgoFocus(contextPerson.id, graph, 2);
                  focusPerson(contextPerson.id);
                  setContextMenu(null);
                }}
              >
                <Crosshair size={14} /> Focus neighborhood (2 hops)
              </button>
            )}
            <button
              type="button"
              className={styles.contextMenuItem}
              onClick={async () => {
                setContextMenu(null);
                const result = await computeAutoLayout({
                  mode: 'radial',
                  people: graph.people,
                  connections: graph.connections,
                  connectionTypes: graph.connectionTypes,
                  selectedPersonId: contextPerson.id,
                });
                animateToPositions(result.positions, result.clusters);
                const editable = canEditGraph(graph.currentUserRole);
                if (editable && useGraphStore.getState().layoutOptions.syncToCollaborators) {
                  await realtimeClient.commitPositions(result.positions);
                }
                setTimeout(() => fitToScreen(), 480);
              }}
            >
              <Sparkles size={14} /> Radial layout from here
            </button>
          </div>
        )}

        {graph && graph.people.length === 0 && (
          <div className={styles.emptyPrompt}>
            <div className={styles.emptyTitle}>This graph has no people yet</div>
            <div>Double-click anywhere on the canvas or click “Add Person” below to get started.</div>
          </div>
        )}
      </div>
    );
  },
);
