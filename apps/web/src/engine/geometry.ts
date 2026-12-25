import type { Connection, ConnectionDirection, ConnectionType, Person } from '@connections/shared';

export const NODE_RADIUS = 26;

export interface Point {
  x: number;
  y: number;
}

export interface EdgeCurveGeometry {
  connectionId: string;
  start: Point;
  control: Point;
  end: Point;
  labelPoint: Point;
  startAngle: number;
  endAngle: number;
  isStraight: boolean;
}

/**
 * Groups connections between the same unordered pair of people and computes
 * evenly spaced quadratic Bézier curves so parallel multi-edges never overlap.
 */
export function computeEdgeGeometries(
  connections: Connection[],
  positions: Map<string, Point>,
  nodeRadii?: Map<string, number>,
): EdgeCurveGeometry[] {
  const groups = new Map<string, Connection[]>();

  for (const conn of connections) {
    const a = conn.sourcePersonId;
    const b = conn.targetPersonId;
    const pairKey = a < b ? `${a}|${b}` : `${b}|${a}`;
    const list = groups.get(pairKey);
    if (list) list.push(conn);
    else groups.set(pairKey, [conn]);
  }

  const results: EdgeCurveGeometry[] = [];

  for (const group of groups.values()) {
    const count = group.length;
    for (let i = 0; i < count; i++) {
      const conn = group[i]!;
      const src = positions.get(conn.sourcePersonId);
      const tgt = positions.get(conn.targetPersonId);
      if (!src || !tgt) continue;

      const srcRadius = nodeRadii?.get(conn.sourcePersonId) ?? NODE_RADIUS;
      const tgtRadius = nodeRadii?.get(conn.targetPersonId) ?? NODE_RADIUS;

      const dx = tgt.x - src.x;
      const dy = tgt.y - src.y;
      const dist = Math.hypot(dx, dy) || 1;

      // Canonical pair normal so opposing directions still separate symmetrically
      const canonicalFlip = conn.sourcePersonId < conn.targetPersonId ? 1 : -1;
      const nx = (-dy / dist) * canonicalFlip;
      const ny = (dx / dist) * canonicalFlip;

      const offsetIndex = i - (count - 1) / 2;
      const curvature = count === 1 ? 0 : offsetIndex * Math.min(54, Math.max(30, dist * 0.24));

      const midX = (src.x + tgt.x) / 2;
      const midY = (src.y + tgt.y) / 2;
      const control: Point = {
        x: midX + nx * curvature,
        y: midY + ny * curvature,
      };

      // Trim start & end at each endpoint's variable node perimeter (along tangent toward control point)
      const sDx = control.x - src.x;
      const sDy = control.y - src.y;
      const sLen = Math.hypot(sDx, sDy) || 1;
      const startAngle = Math.atan2(sDy, sDx);
      const startTrim = Math.min(srcRadius + 3, Math.max(4, sLen - 4));
      const start: Point = {
        x: src.x + (sDx / sLen) * startTrim,
        y: src.y + (sDy / sLen) * startTrim,
      };

      const eDx = tgt.x - control.x;
      const eDy = tgt.y - control.y;
      const eLen = Math.hypot(eDx, eDy) || 1;
      const endAngle = Math.atan2(eDy, eDx);
      const endTrim = Math.min(tgtRadius + 4, Math.max(4, eLen - 4));
      const end: Point = {
        x: tgt.x - (eDx / eLen) * endTrim,
        y: tgt.y - (eDy / eLen) * endTrim,
      };

      // Quadratic Bézier midpoint at t = 0.5
      const labelPoint: Point = {
        x: 0.25 * start.x + 0.5 * control.x + 0.25 * end.x,
        y: 0.25 * start.y + 0.5 * control.y + 0.25 * end.y,
      };

      results.push({
        connectionId: conn.id,
        start,
        control,
        end,
        labelPoint,
        startAngle,
        endAngle,
        isStraight: Math.abs(curvature) < 0.01,
      });
    }
  }

  return results;
}

export function distanceToQuadraticBezier(p: Point, a: Point, c: Point, b: Point): number {
  const samples = 18;
  let minDist = Infinity;
  let prevX = a.x;
  let prevY = a.y;

  for (let i = 1; i <= samples; i++) {
    const t = i / samples;
    const inv = 1 - t;
    const qx = inv * inv * a.x + 2 * inv * t * c.x + t * t * b.x;
    const qy = inv * inv * a.y + 2 * inv * t * c.y + t * t * b.y;
    const d = distanceToSegment(p.x, p.y, prevX, prevY, qx, qy);
    if (d < minDist) minDist = d;
    prevX = qx;
    prevY = qy;
  }

  return minDist;
}

function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

export interface FilterCriteria {
  searchQuery: string;
  filterTypeIds: string[];
  filterDirection: 'all' | ConnectionDirection;
  filterTag: string | null;
}

export interface FilterMatchSet {
  hasActiveFilters: boolean;
  matchedPersonIds: Set<string>;
  matchedConnectionIds: Set<string>;
}

export function computeFilterMatches(
  people: Person[],
  connections: Connection[],
  connectionTypes: ConnectionType[],
  criteria: FilterCriteria,
): FilterMatchSet {
  const q = criteria.searchQuery.trim().toLowerCase();
  const hasTypeFilter = criteria.filterTypeIds.length > 0;
  const hasDirFilter = criteria.filterDirection !== 'all';
  const hasTagFilter = Boolean(criteria.filterTag);
  const hasActiveFilters = Boolean(q || hasTypeFilter || hasDirFilter || hasTagFilter);

  if (!hasActiveFilters) {
    return {
      hasActiveFilters: false,
      matchedPersonIds: new Set(people.map((p) => p.id)),
      matchedConnectionIds: new Set(connections.map((c) => c.id)),
    };
  }

  const typeMap = new Map(connectionTypes.map((t) => [t.id, t]));
  const matchedPersonIds = new Set<string>();
  const matchedConnectionIds = new Set<string>();

  for (const conn of connections) {
    const typeMatch = !hasTypeFilter || criteria.filterTypeIds.includes(conn.typeId);
    const dirMatch = !hasDirFilter || conn.direction === criteria.filterDirection;
    if (!typeMatch || !dirMatch) continue;

    if (!q) {
      matchedConnectionIds.add(conn.id);
      continue;
    }

    const typeName = typeMap.get(conn.typeId)?.name.toLowerCase() ?? '';
    const descMatch = conn.description.toLowerCase().includes(q);
    const propMatch = Object.values(conn.properties ?? {}).some((v) =>
      String(v ?? '').toLowerCase().includes(q),
    );
    if (typeName.includes(q) || descMatch || propMatch) {
      matchedConnectionIds.add(conn.id);
    }
  }

  for (const person of people) {
    if (hasTagFilter && !person.tags.includes(criteria.filterTag!)) {
      continue;
    }

    if (q) {
      const nameMatch = person.name.toLowerCase().includes(q);
      const descMatch = person.description.toLowerCase().includes(q);
      const tagMatch = person.tags.some((t) => t.toLowerCase().includes(q));
      const propMatch = Object.values(person.properties ?? {}).some((v) =>
        String(v ?? '').toLowerCase().includes(q),
      );
      if (nameMatch || descMatch || tagMatch || propMatch) {
        matchedPersonIds.add(person.id);
      }
    } else if (hasTagFilter) {
      matchedPersonIds.add(person.id);
    }
  }

  // If filtering by edge type/direction (without person tag filter), highlight connected endpoints
  if ((hasTypeFilter || hasDirFilter) && !hasTagFilter && !q) {
    for (const conn of connections) {
      if (matchedConnectionIds.has(conn.id)) {
        matchedPersonIds.add(conn.sourcePersonId);
        matchedPersonIds.add(conn.targetPersonId);
      }
    }
  } else if (q) {
    // Also highlight connections between matched people and endpoints of matched connections
    for (const conn of connections) {
      if (matchedConnectionIds.has(conn.id)) {
        matchedPersonIds.add(conn.sourcePersonId);
        matchedPersonIds.add(conn.targetPersonId);
      } else if (
        matchedPersonIds.has(conn.sourcePersonId) &&
        matchedPersonIds.has(conn.targetPersonId) &&
        (!hasTypeFilter || criteria.filterTypeIds.includes(conn.typeId)) &&
        (!hasDirFilter || conn.direction === criteria.filterDirection)
      ) {
        matchedConnectionIds.add(conn.id);
      }
    }
  } else if (hasTagFilter) {
    // Restrict connections to those touching matched tagged people
    for (const connId of Array.from(matchedConnectionIds)) {
      const conn = connections.find((c) => c.id === connId);
      if (!conn || (!matchedPersonIds.has(conn.sourcePersonId) && !matchedPersonIds.has(conn.targetPersonId))) {
        matchedConnectionIds.delete(connId);
      }
    }
  }

  return { hasActiveFilters, matchedPersonIds, matchedConnectionIds };
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}
