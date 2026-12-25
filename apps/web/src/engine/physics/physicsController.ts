import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import type { Connection, Person } from '@connections/shared';
import type { PhysicsConfig } from '../../store/graphStore.js';

export interface PhysicsNode extends SimulationNodeDatum {
  id: string;
  pinned: boolean;
  x: number;
  y: number;
}

interface PhysicsLink extends SimulationLinkDatum<PhysicsNode> {
  id: string;
}

export interface PhysicsCallbacks {
  onTick: (positions: Array<{ id: string; x: number; y: number }>) => void;
  onSettled: (positions: Array<{ id: string; x: number; y: number }>) => void;
}

export class PhysicsController {
  private sim: Simulation<PhysicsNode, PhysicsLink> | null = null;
  private nodes: PhysicsNode[] = [];
  private nodeMap = new Map<string, PhysicsNode>();
  private draggedNodeId: string | null = null;
  private active = false;
  private settledNotified = true;
  private config: PhysicsConfig;

  constructor(config: PhysicsConfig, private readonly callbacks: PhysicsCallbacks) {
    this.config = { ...config };
  }

  syncGraph(
    people: Person[],
    connections: Connection[],
    currentPositions?: Map<string, { x: number; y: number }>,
  ): void {
    const nextNodes: PhysicsNode[] = people.map((p) => {
      const existing = this.nodeMap.get(p.id);
      const override = currentPositions?.get(p.id);
      const x = override?.x ?? existing?.x ?? p.x;
      const y = override?.y ?? existing?.y ?? p.y;
      const isDragged = this.draggedNodeId === p.id;
      const node: PhysicsNode = {
        id: p.id,
        pinned: p.pinned,
        x,
        y,
        vx: existing?.vx ?? 0,
        vy: existing?.vy ?? 0,
        fx: isDragged ? (existing?.fx ?? x) : p.pinned ? x : null,
        fy: isDragged ? (existing?.fy ?? y) : p.pinned ? y : null,
      };
      return node;
    });

    this.nodes = nextNodes;
    this.nodeMap = new Map(nextNodes.map((n) => [n.id, n]));

    const validIds = new Set(nextNodes.map((n) => n.id));
    const links: PhysicsLink[] = connections
      .filter((c) => validIds.has(c.sourcePersonId) && validIds.has(c.targetPersonId))
      .map((c) => ({
        id: c.id,
        source: c.sourcePersonId,
        target: c.targetPersonId,
      }));

    if (!this.sim) {
      this.sim = forceSimulation<PhysicsNode>(this.nodes)
        .alphaDecay(0.035)
        .velocityDecay(0.36)
        .on('tick', () => this.handleTick())
        .on('end', () => this.handleEnd());
      this.applyForces(links);
      if (!this.active || !this.config.continuous) {
        this.sim.stop();
      }
    } else {
      this.sim.nodes(this.nodes);
      this.applyForces(links);
    }
  }

  private applyForces(links?: PhysicsLink[]): void {
    if (!this.sim) return;
    const existingLinkForce = this.sim.force<ReturnType<typeof forceLink<PhysicsNode, PhysicsLink>>>('link');
    const linkList = links ?? existingLinkForce?.links() ?? [];

    this.sim
      .force(
        'link',
        forceLink<PhysicsNode, PhysicsLink>(linkList)
          .id((d) => d.id)
          .distance(this.config.linkDistance)
          .strength(0.45),
      )
      .force('charge', forceManyBody<PhysicsNode>().strength(this.config.repulsion))
      .force('collide', forceCollide<PhysicsNode>(this.config.collisionRadius).iterations(2));
  }

  updateConfig(config: PhysicsConfig): void {
    const prevContinuous = this.config.continuous;
    this.config = { ...config };
    this.applyForces();
    if (this.active && this.sim) {
      if (config.continuous) {
        this.settledNotified = false;
        this.sim.alphaTarget(0.08).restart();
      } else if (prevContinuous && !config.continuous && !this.draggedNodeId) {
        this.sim.alphaTarget(0);
      }
    }
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!this.sim) return;
    if (!active) {
      this.draggedNodeId = null;
      this.sim.stop();
      this.settledNotified = true;
    } else if (this.config.continuous) {
      this.settledNotified = false;
      this.sim.alpha(0.35).alphaTarget(0.06).restart();
    }
  }

  startDrag(personId: string, x: number, y: number): void {
    if (!this.active || !this.sim) return;
    const node = this.nodeMap.get(personId);
    if (!node) return;
    this.draggedNodeId = personId;
    this.settledNotified = false;
    node.x = x;
    node.y = y;
    node.fx = x;
    node.fy = y;
    this.sim.alpha(Math.max(this.sim.alpha(), 0.35)).alphaTarget(0.28).restart();
  }

  moveDrag(personId: string, x: number, y: number): void {
    if (!this.active || !this.sim) return;
    const node = this.nodeMap.get(personId);
    if (!node) return;
    node.fx = x;
    node.fy = y;
    node.x = x;
    node.y = y;
    if (this.sim.alpha() < 0.15) {
      this.sim.alpha(0.25).restart();
    }
  }

  endDrag(personId: string): void {
    if (!this.active || !this.sim) return;
    const node = this.nodeMap.get(personId);
    if (node) {
      if (node.pinned) {
        node.fx = node.x;
        node.fy = node.y;
      } else {
        node.fx = null;
        node.fy = null;
      }
    }
    this.draggedNodeId = null;
    this.sim.alphaTarget(this.config.continuous ? 0.05 : 0);
    if (!this.config.continuous) {
      this.sim.alpha(Math.max(this.sim.alpha(), 0.2)).restart();
    }
  }

  nudge(): void {
    if (!this.active || !this.sim) return;
    this.settledNotified = false;
    this.sim.alpha(0.45).alphaTarget(this.config.continuous ? 0.05 : 0).restart();
  }

  getPositions(): Array<{ id: string; x: number; y: number }> {
    return this.nodes.map((n) => ({
      id: n.id,
      x: Number.isFinite(n.x) ? Number(n.x.toFixed(2)) : 0,
      y: Number.isFinite(n.y) ? Number(n.y.toFixed(2)) : 0,
    }));
  }

  private handleTick(): void {
    const positions = this.getPositions();
    this.callbacks.onTick(positions);

    if (
      !this.draggedNodeId &&
      !this.config.continuous &&
      !this.settledNotified &&
      this.sim &&
      this.sim.alpha() < 0.025
    ) {
      this.settledNotified = true;
      this.sim.stop();
      this.callbacks.onSettled(positions);
    }
  }

  private handleEnd(): void {
    if (!this.draggedNodeId && !this.settledNotified) {
      this.settledNotified = true;
      this.callbacks.onSettled(this.getPositions());
    }
  }

  destroy(): void {
    this.sim?.stop();
    this.sim = null;
  }
}
