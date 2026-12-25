import { describe, expect, it, vi } from 'vitest';
import type { Connection, Person } from '@connections/shared';
import { PhysicsController } from './physicsController.js';
import { DEFAULT_PHYSICS_CONFIG } from '../../store/graphStore.js';

function makePerson(id: string, x: number, y: number, pinned = false): Person {
  return {
    id,
    graphId: 'g1',
    name: id,
    description: '',
    avatarColor: '#6366f1',
    avatarUrl: null,
    tags: [],
    properties: {},
    x,
    y,
    pinned,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

describe('PhysicsController', () => {
  it('moves dragged node, pulls connected neighbor, and keeps pinned nodes anchored', async () => {
    const onTick = vi.fn();
    const onSettled = vi.fn();

    const controller = new PhysicsController(DEFAULT_PHYSICS_CONFIG, {
      onTick,
      onSettled,
    });

    const people: Person[] = [
      makePerson('a', 0, 0, false),
      makePerson('b', 100, 0, false),
      makePerson('pinnedNode', -200, -200, true),
    ];
    const connections: Connection[] = [
      {
        id: 'c1',
        graphId: 'g1',
        sourcePersonId: 'a',
        targetPersonId: 'b',
        typeId: 't1',
        direction: 'bidirectional',
        description: '',
        properties: {},
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    controller.syncGraph(people, connections);
    controller.setActive(true);
    controller.startDrag('a', 0, 0);
    controller.moveDrag('a', 300, 200);

    // Allow a few simulation ticks
    await new Promise((r) => setTimeout(r, 120));

    const positions = new Map(controller.getPositions().map((p) => [p.id, p]));
    expect(positions.get('a')).toEqual({ id: 'a', x: 300, y: 200 });
    // Neighbor b should have been pulled toward (300, 200)
    expect(positions.get('b')!.x).toBeGreaterThan(105);
    expect(positions.get('b')!.y).toBeGreaterThan(5);
    // Pinned node stays fixed at (-200, -200)
    expect(positions.get('pinnedNode')).toEqual({ id: 'pinnedNode', x: -200, y: -200 });

    controller.endDrag('a');
    controller.destroy();
  });
});
