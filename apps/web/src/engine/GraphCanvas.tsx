import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { type Connection, type ConnectionType, type Person, canEditGraph } from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { realtimeClient } from '../realtime/socketClient.js';
import {
  NODE_RADIUS,
  computeEdgeGeometries,
  computeFilterMatches,
  distanceToQuadraticBezier,
  getInitials,
  type Point,
} from './geometry.js';
import type { ClusterBadge } from './layouts/index.js';
import { PhysicsController } from './physics/physicsController.js';
import styles from './GraphCanvas.module.css';

export interface GraphCanvasHandle {
  fitToScreen: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  focusPerson: (personId: string) => void;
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
    const animationRef = useRef<LayoutAnimation | null>(null);
    const clustersRef = useRef<ClusterBadge[]>([]);
    const physicsRef = useRef<PhysicsController | null>(null);
    const hasAutoFittedRef = useRef<string | null>(null);

    // Interaction state refs
    const hoveredPersonIdRef = useRef<string | null>(null);
    const hoveredConnectionIdRef = useRef<string | null>(null);
    const draggingRef = useRef<
      | { kind: 'pan'; startScreenX: number; startScreenY: number; startCamX: number; startCamY: number }
      | { kind: 'node'; personId: string; moved: boolean; startWorld: Point; offsetX: number; offsetY: number }
      | { kind: 'connect'; sourcePersonId: string; currentWorld: Point }
      | null
    >(null);
    const spaceHeldRef = useRef(false);

    const [cursorStyle, setCursorStyle] = useState<string>('grab');

    const graph = useGraphStore((s) => s.graph);
    const activeTool = useGraphStore((s) => s.activeTool);
    const physicsEnabled = useGraphStore((s) => s.physicsEnabled);
    const physicsConfig = useGraphStore((s) => s.physicsConfig);

    const screenToWorld = useCallback((sx: number, sy: number): Point => {
      const cam = cameraRef.current;
      const { width, height } = sizeRef.current;
      return {
        x: (sx - width / 2) / cam.scale + cam.x,
        y: (sy - height / 2) / cam.scale + cam.y,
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
        animateToPositions,
        clearClusters: () => {
          clustersRef.current = [];
        },
      }),
      [animateToPositions, fitToScreen, focusPerson, zoomBy],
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

    // Hit-test helpers
    const hitTestPerson = useCallback(
      (world: Point, people: Person[], positions: Map<string, Point>): Person | null => {
        for (let i = people.length - 1; i >= 0; i--) {
          const person = people[i]!;
          const pos = positions.get(person.id);
          if (!pos) continue;
          if (Math.hypot(world.x - pos.x, world.y - pos.y) <= NODE_RADIUS + 4) {
            return person;
          }
        }
        return null;
      },
      [],
    );

    const hitTestConnectHandle = useCallback(
      (world: Point, personId: string | null, positions: Map<string, Point>): boolean => {
        if (!personId) return false;
        const pos = positions.get(personId);
        if (!pos) return false;
        const hx = pos.x + NODE_RADIUS + 8;
        const hy = pos.y;
        return Math.hypot(world.x - hx, world.y - hy) <= 11;
      },
      [],
    );

    const hitTestConnection = useCallback(
      (world: Point, connections: Connection[], positions: Map<string, Point>): Connection | null => {
        const geoms = computeEdgeGeometries(connections, positions);
        const threshold = Math.max(9, 12 / cameraRef.current.scale);
        let best: Connection | null = null;
        let bestDist = threshold;

        for (const g of geoms) {
          const d = distanceToQuadraticBezier(world, g.start, g.control, g.end);
          if (d < bestDist) {
            bestDist = d;
            best = connections.find((c) => c.id === g.connectionId) ?? null;
          }
        }
        return best;
      },
      [],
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
        const currentGraph = state.graph;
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
          const positions = getEffectivePositions(currentGraph.people);
          const typeMap = new Map<string, ConnectionType>(
            currentGraph.connectionTypes.map((t) => [t.id, t]),
          );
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

          // Connections (Edges)
          const edgeGeoms = computeEdgeGeometries(currentGraph.connections, positions);
          const connById = new Map(currentGraph.connections.map((c) => [c.id, c]));

          for (const g of edgeGeoms) {
            const conn = connById.get(g.connectionId);
            if (!conn) continue;
            const cType = typeMap.get(conn.typeId);
            const color = cType?.color ?? '#64748b';
            const lineStyle = cType?.lineStyle ?? 'solid';

            const isSelected = state.selectedConnectionId === conn.id;
            const isHovered = hoveredConnectionIdRef.current === conn.id;
            const isMatched = filterMatch.matchedConnectionIds.has(conn.id);

            ctx.save();
            ctx.globalAlpha = filterMatch.hasActiveFilters && !isMatched ? 0.14 : 1;

            // Selection / hover halo
            if (isSelected || isHovered) {
              ctx.beginPath();
              ctx.moveTo(g.start.x, g.start.y);
              ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
              ctx.strokeStyle = isSelected ? accentColor : color;
              ctx.globalAlpha = isSelected ? 0.35 : 0.22;
              ctx.lineWidth = 9;
              ctx.stroke();
              ctx.globalAlpha = filterMatch.hasActiveFilters && !isMatched ? 0.14 : 1;
            }

            ctx.beginPath();
            ctx.moveTo(g.start.x, g.start.y);
            ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
            ctx.strokeStyle = color;
            ctx.lineWidth = isSelected ? 3.2 : isHovered ? 2.8 : 2.1;
            if (lineStyle === 'dashed') ctx.setLineDash([8, 6]);
            else if (lineStyle === 'dotted') ctx.setLineDash([2.5, 5]);
            else ctx.setLineDash([]);
            ctx.stroke();
            ctx.setLineDash([]);

            // Directional arrowheads
            const arrowSize = isSelected ? 11 : 9.5;
            if (conn.direction === 'unidirectional') {
              drawArrowhead(ctx, g.end.x, g.end.y, g.endAngle, arrowSize, color);
            } else {
              // Bidirectional: clean smaller dual arrowheads on both ends
              drawArrowhead(ctx, g.end.x, g.end.y, g.endAngle, arrowSize * 0.85, color);
              drawArrowhead(ctx, g.start.x, g.start.y, g.startAngle + Math.PI, arrowSize * 0.85, color);
            }

            // Edge label pill (shown when zoomed in enough or selected/hovered)
            if (cType && (cam.scale >= 0.62 || isSelected || isHovered)) {
              const label = cType.name;
              ctx.font = `${isSelected ? '600' : '500'} 11px Inter, sans-serif`;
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
              ctx.strokeStyle = isSelected ? accentColor : borderSubtle;
              ctx.lineWidth = isSelected ? 1.5 : 1;
              ctx.stroke();

              ctx.fillStyle = color;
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

            const isSelected = state.selectedPersonId === person.id;
            const isHovered = hoveredPersonIdRef.current === person.id;
            const isMatched = filterMatch.matchedPersonIds.has(person.id);
            const peers = remoteSelectors.get(person.id);

            ctx.save();
            ctx.globalAlpha = filterMatch.hasActiveFilters && !isMatched ? 0.18 : 1;

            // Remote collaborator ring(s)
            if (peers && peers.length > 0) {
              peers.forEach((peer, idx) => {
                ctx.beginPath();
                ctx.arc(pos.x, pos.y, NODE_RADIUS + 6 + idx * 4, 0, Math.PI * 2);
                ctx.strokeStyle = peer.color;
                ctx.lineWidth = 2.5;
                if (peer.dragging) ctx.setLineDash([4, 3]);
                ctx.stroke();
                ctx.setLineDash([]);
              });
            }

            // Local selection / hover halo
            if (isSelected) {
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, NODE_RADIUS + 5, 0, Math.PI * 2);
              ctx.strokeStyle = accentColor;
              ctx.lineWidth = 3;
              ctx.stroke();
            } else if (isHovered) {
              ctx.beginPath();
              ctx.arc(pos.x, pos.y, NODE_RADIUS + 4, 0, Math.PI * 2);
              ctx.strokeStyle = person.avatarColor;
              ctx.globalAlpha = 0.45;
              ctx.lineWidth = 3;
              ctx.stroke();
              ctx.globalAlpha = filterMatch.hasActiveFilters && !isMatched ? 0.18 : 1;
            }

            // Node drop shadow & circle
            ctx.save();
            ctx.shadowColor = 'rgba(15, 23, 42, 0.18)';
            ctx.shadowBlur = isSelected ? 14 : 8;
            ctx.shadowOffsetY = 3;
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, NODE_RADIUS, 0, Math.PI * 2);
            ctx.fillStyle = person.avatarColor;
            ctx.fill();
            ctx.restore();

            // Inner white/surface crisp rim
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, NODE_RADIUS, 0, Math.PI * 2);
            ctx.strokeStyle = surfaceColor;
            ctx.lineWidth = 2.5;
            ctx.stroke();

            // Initials
            ctx.font = '700 13px Inter, sans-serif';
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(getInitials(person.name), pos.x, pos.y + 0.5);

            // Pin indicator badge (top-left)
            if (person.pinned) {
              ctx.beginPath();
              ctx.arc(pos.x - NODE_RADIUS + 4, pos.y - NODE_RADIUS + 4, 7, 0, Math.PI * 2);
              ctx.fillStyle = surfaceColor;
              ctx.fill();
              ctx.strokeStyle = accentColor;
              ctx.lineWidth = 1.5;
              ctx.stroke();
              ctx.beginPath();
              ctx.arc(pos.x - NODE_RADIUS + 4, pos.y - NODE_RADIUS + 4, 2.8, 0, Math.PI * 2);
              ctx.fillStyle = accentColor;
              ctx.fill();
            }

            // Quick-connect handle on hover (right edge)
            if (
              isHovered &&
              state.activeTool === 'select' &&
              !draggingRef.current &&
              canEditGraph(currentGraph.currentUserRole)
            ) {
              const hx = pos.x + NODE_RADIUS + 8;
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
            if (cam.scale >= 0.35 || isSelected || isHovered) {
              ctx.font = `${isSelected ? '700' : '600'} 12.5px Inter, sans-serif`;
              const labelW = ctx.measureText(person.name).width;
              const ly = pos.y + NODE_RADIUS + 14;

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
              const by = pos.y - NODE_RADIUS - 24;
              ctx.beginPath();
              ctx.roundRect(bx, by, bw, 16, 8);
              ctx.fillStyle = badge.color;
              ctx.fill();
              ctx.fillStyle = '#ffffff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(badge.name, pos.x, by + 8.5);
            }

            ctx.restore();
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
    }, [getEffectivePositions]);

    // Pointer Event Handlers
    const getCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
      const rect = e.currentTarget.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const handlePointerDown = async (e: React.PointerEvent<HTMLCanvasElement>) => {
      const currentGraph = useGraphStore.getState().graph;
      if (!currentGraph) return;

      e.currentTarget.setPointerCapture(e.pointerId);
      const screenPt = getCanvasCoords(e);
      const worldPt = screenToWorld(screenPt.x, screenPt.y);
      const positions = getEffectivePositions(currentGraph.people);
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

      const editable = canEditGraph(currentGraph.currentUserRole);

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
        hitTestConnectHandle(worldPt, hoveredPersonIdRef.current, positions)
      ) {
        draggingRef.current = {
          kind: 'connect',
          sourcePersonId: hoveredPersonIdRef.current!,
          currentWorld: worldPt,
        };
        setCursorStyle('crosshair');
        return;
      }

      const hitPerson = hitTestPerson(worldPt, currentGraph.people, positions);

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

      const hitConn = hitTestConnection(worldPt, currentGraph.connections, positions);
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
          const target = hitTestPerson(worldPt, currentGraph.people, positions);
          hoveredPersonIdRef.current = target?.id ?? null;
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
      const state = useGraphStore.getState();

      if (
        canEditGraph(currentGraph.currentUserRole) &&
        state.activeTool === 'select' &&
        hitTestConnectHandle(worldPt, hoveredPersonIdRef.current, positions)
      ) {
        setCursorStyle('crosshair');
        return;
      }

      const hitPerson = hitTestPerson(worldPt, currentGraph.people, positions);
      hoveredPersonIdRef.current = hitPerson?.id ?? null;
      if (hitPerson) {
        hoveredConnectionIdRef.current = null;
        setCursorStyle(state.activeTool === 'connect' ? 'crosshair' : 'pointer');
        return;
      }

      const hitConn = hitTestConnection(worldPt, currentGraph.connections, positions);
      hoveredConnectionIdRef.current = hitConn?.id ?? null;
      if (hitConn) {
        setCursorStyle('pointer');
      } else if (state.activeTool === 'add-person' || state.activeTool === 'connect') {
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

      if (drag.kind === 'connect') {
        const screenPt = getCanvasCoords(e);
        const worldPt = screenToWorld(screenPt.x, screenPt.y);
        const positions = getEffectivePositions(currentGraph.people);
        const target = hitTestPerson(worldPt, currentGraph.people, positions);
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
    };

    const handleDoubleClick = async (e: React.MouseEvent<HTMLCanvasElement>) => {
      const currentGraph = useGraphStore.getState().graph;
      if (!currentGraph || !canEditGraph(currentGraph.currentUserRole)) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const worldPt = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const positions = getEffectivePositions(currentGraph.people);
      if (hitTestPerson(worldPt, currentGraph.people, positions)) return;
      if (hitTestConnection(worldPt, currentGraph.connections, positions)) return;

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

    const modeHintText =
      activeTool === 'add-person'
        ? 'Click anywhere on the canvas to place a new person (Esc to cancel)'
        : activeTool === 'connect'
          ? 'Drag from one person to another to create a connection (Esc to cancel)'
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
          onDoubleClick={handleDoubleClick}
          onWheel={handleWheel}
        />

        {modeHintText && <div className={styles.modeHint}>{modeHintText}</div>}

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
