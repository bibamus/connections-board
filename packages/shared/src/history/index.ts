import type {
  Connection,
  ConnectionType,
  GraphSnapshot,
  Person,
  PersonPropertyDef,
  PropertyBag,
} from '../types/domain.js';
import type {
  GraphDiff,
  GraphEventPayload,
  GraphSnapshotData,
  ModifiedConnectionDiff,
  ModifiedConnectionTypeDiff,
  ModifiedPersonDiff,
  ModifiedPropertyDefDiff,
  PropertyDeltaMap,
} from '../types/history.js';

function cloneValue<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== 'object') {
    return val;
  }
  return JSON.parse(JSON.stringify(val)) as T;
}

function stableEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!stableEquals(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
    const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(objB, k)) return false;
      if (!stableEquals(objA[k], objB[k])) return false;
    }
    return true;
  }
  return false;
}

export function extractSnapshotData(snapshot: GraphSnapshot): GraphSnapshotData {
  return {
    name: snapshot.name,
    description: snapshot.description,
    people: cloneValue(snapshot.people),
    connections: cloneValue(snapshot.connections),
    connectionTypes: cloneValue(snapshot.connectionTypes),
    personPropertyDefs: cloneValue(snapshot.personPropertyDefs),
  };
}

export function computePropertyDeltas(
  before: PropertyBag,
  after: PropertyBag,
): { forward: PropertyDeltaMap; inverse: PropertyDeltaMap; changed: boolean } {
  const forward: PropertyDeltaMap = {};
  const inverse: PropertyDeltaMap = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  let changed = false;

  for (const key of keys) {
    const hadBefore = Object.prototype.hasOwnProperty.call(before, key) && before[key] !== undefined;
    const hasAfter = Object.prototype.hasOwnProperty.call(after, key) && after[key] !== undefined;
    const valBefore = hadBefore ? before[key] : undefined;
    const valAfter = hasAfter ? after[key] : undefined;

    if (hadBefore !== hasAfter || !stableEquals(valBefore, valAfter)) {
      changed = true;
      forward[key] = hasAfter ? { present: true, value: cloneValue(valAfter) } : { present: false };
      inverse[key] = hadBefore ? { present: true, value: cloneValue(valBefore) } : { present: false };
    }
  }

  return { forward, inverse, changed };
}

export function applyPropertyDeltas(base: PropertyBag, deltas?: PropertyDeltaMap): PropertyBag {
  if (!deltas) return cloneValue(base);
  const next: PropertyBag = cloneValue(base);
  for (const [key, delta] of Object.entries(deltas)) {
    if (!delta.present) {
      delete next[key];
    } else {
      next[key] = cloneValue(delta.value);
    }
  }
  return next;
}

/**
 * Deterministically applies a canonical GraphEventPayload to a GraphSnapshot,
 * returning a new GraphSnapshot without mutating the input.
 */
export function applyEventToSnapshot(
  snapshot: GraphSnapshot,
  payload: GraphEventPayload,
  nextRevision?: number,
): GraphSnapshot {
  const revision = nextRevision ?? snapshot.revision + 1;

  switch (payload.op) {
    case 'graph.update': {
      return {
        ...snapshot,
        revision,
        name: payload.name,
        description: payload.description,
        workspaceId:
          payload.workspaceId !== undefined ? payload.workspaceId : snapshot.workspaceId,
        updatedAt: payload.updatedAt,
      };
    }

    case 'graph.replace': {
      const data = cloneValue(payload.snapshot);
      return {
        ...snapshot,
        revision,
        name: data.name,
        description: data.description,
        people: data.people,
        connections: data.connections,
        connectionTypes: data.connectionTypes,
        personPropertyDefs: data.personPropertyDefs,
      };
    }

    case 'person.create': {
      const person = cloneValue(payload.person);
      const exists = snapshot.people.some((p) => p.id === person.id);
      return {
        ...snapshot,
        revision,
        people: exists
          ? snapshot.people.map((p) => (p.id === person.id ? person : p))
          : [...snapshot.people, person],
      };
    }

    case 'person.update': {
      const { personId, patch } = payload;
      return {
        ...snapshot,
        revision,
        people: snapshot.people.map((p) => {
          if (p.id !== personId) return p;
          return {
            ...p,
            name: patch.name !== undefined ? patch.name : p.name,
            description: patch.description !== undefined ? patch.description : p.description,
            avatarColor: patch.avatarColor !== undefined ? patch.avatarColor : p.avatarColor,
            avatarUrl: patch.avatarUrl !== undefined ? patch.avatarUrl : p.avatarUrl,
            tags: patch.tags !== undefined ? cloneValue(patch.tags) : p.tags,
            properties: applyPropertyDeltas(p.properties, patch.propertyChanges),
            x: patch.x !== undefined ? patch.x : p.x,
            y: patch.y !== undefined ? patch.y : p.y,
            pinned: patch.pinned !== undefined ? patch.pinned : p.pinned,
            updatedAt: patch.updatedAt ?? p.updatedAt,
          };
        }),
      };
    }

    case 'person.delete': {
      const deletedConns = new Set(payload.deletedConnectionIds);
      return {
        ...snapshot,
        revision,
        people: snapshot.people.filter((p) => p.id !== payload.personId),
        connections: snapshot.connections.filter(
          (c) =>
            !deletedConns.has(c.id) &&
            c.sourcePersonId !== payload.personId &&
            c.targetPersonId !== payload.personId,
        ),
      };
    }

    case 'person.restore': {
      const restoredPerson = cloneValue(payload.person);
      const personExists = snapshot.people.some((p) => p.id === restoredPerson.id);
      const nextPeople = personExists
        ? snapshot.people.map((p) => (p.id === restoredPerson.id ? restoredPerson : p))
        : [...snapshot.people, restoredPerson];

      const personIds = new Set(nextPeople.map((p) => p.id));
      const typeIds = new Set(snapshot.connectionTypes.map((t) => t.id));
      const existingConnIds = new Set(snapshot.connections.map((c) => c.id));
      const nextConnections = [...snapshot.connections];

      for (const rawConn of payload.connections) {
        if (existingConnIds.has(rawConn.id)) continue;
        if (
          personIds.has(rawConn.sourcePersonId) &&
          personIds.has(rawConn.targetPersonId) &&
          typeIds.has(rawConn.typeId)
        ) {
          nextConnections.push(cloneValue(rawConn));
          existingConnIds.add(rawConn.id);
        }
      }

      return {
        ...snapshot,
        revision,
        people: nextPeople,
        connections: nextConnections,
      };
    }

    case 'nodes.positions': {
      const posMap = new Map(payload.positions.map((p) => [p.id, p]));
      return {
        ...snapshot,
        revision,
        people: snapshot.people.map((p) => {
          const upd = posMap.get(p.id);
          if (!upd) return p;
          return {
            ...p,
            x: upd.x,
            y: upd.y,
            pinned: upd.pinned !== undefined ? upd.pinned : p.pinned,
            updatedAt: payload.updatedAt,
          };
        }),
      };
    }

    case 'connection.create': {
      const conn = cloneValue(payload.connection);
      const personIds = new Set(snapshot.people.map((p) => p.id));
      const typeIds = new Set(snapshot.connectionTypes.map((t) => t.id));
      if (
        !personIds.has(conn.sourcePersonId) ||
        !personIds.has(conn.targetPersonId) ||
        !typeIds.has(conn.typeId)
      ) {
        return { ...snapshot, revision };
      }
      const exists = snapshot.connections.some((c) => c.id === conn.id);
      return {
        ...snapshot,
        revision,
        connections: exists
          ? snapshot.connections.map((c) => (c.id === conn.id ? conn : c))
          : [...snapshot.connections, conn],
      };
    }

    case 'connection.update': {
      const { connectionId, patch } = payload;
      return {
        ...snapshot,
        revision,
        connections: snapshot.connections.map((c) => {
          if (c.id !== connectionId) return c;
          return {
            ...c,
            sourcePersonId: patch.sourcePersonId ?? c.sourcePersonId,
            targetPersonId: patch.targetPersonId ?? c.targetPersonId,
            typeId: patch.typeId ?? c.typeId,
            direction: patch.direction ?? c.direction,
            description: patch.description ?? c.description,
            properties: applyPropertyDeltas(c.properties, patch.propertyChanges),
            updatedAt: patch.updatedAt ?? c.updatedAt,
          };
        }),
      };
    }

    case 'connection.delete': {
      return {
        ...snapshot,
        revision,
        connections: snapshot.connections.filter((c) => c.id !== payload.connectionId),
      };
    }

    case 'connection_type.create': {
      const ct = cloneValue(payload.connectionType);
      const exists = snapshot.connectionTypes.some((t) => t.id === ct.id);
      return {
        ...snapshot,
        revision,
        connectionTypes: exists
          ? snapshot.connectionTypes.map((t) => (t.id === ct.id ? ct : t))
          : [...snapshot.connectionTypes, ct],
      };
    }

    case 'connection_type.update': {
      const { typeId, patch } = payload;
      return {
        ...snapshot,
        revision,
        connectionTypes: snapshot.connectionTypes.map((t) => {
          if (t.id !== typeId) return t;
          return {
            ...t,
            name: patch.name ?? t.name,
            description: patch.description ?? t.description,
            color: patch.color ?? t.color,
            lineStyle: patch.lineStyle ?? t.lineStyle,
            defaultDirection: patch.defaultDirection ?? t.defaultDirection,
            propertySchema:
              patch.propertySchema !== undefined
                ? cloneValue(patch.propertySchema)
                : t.propertySchema,
            updatedAt: patch.updatedAt ?? t.updatedAt,
          };
        }),
      };
    }

    case 'connection_type.delete': {
      const deletedSet = new Set(payload.deletedConnectionIds);
      let nextConnections = snapshot.connections.filter((c) => !deletedSet.has(c.id));
      if (payload.reassignedToTypeId) {
        const targetId = payload.reassignedToTypeId;
        nextConnections = nextConnections.map((c) =>
          c.typeId === payload.typeId ? { ...c, typeId: targetId } : c,
        );
      }
      return {
        ...snapshot,
        revision,
        connectionTypes: snapshot.connectionTypes.filter((t) => t.id !== payload.typeId),
        connections: nextConnections,
      };
    }

    case 'connection_type.restore': {
      const ct = cloneValue(payload.connectionType);
      const exists = snapshot.connectionTypes.some((t) => t.id === ct.id);
      const nextTypes = exists
        ? snapshot.connectionTypes.map((t) => (t.id === ct.id ? ct : t))
        : [...snapshot.connectionTypes, ct];

      const reassignedSet = new Set(payload.reassignedConnectionIds);
      const nextConnections = snapshot.connections.map((c) =>
        reassignedSet.has(c.id) ? { ...c, typeId: ct.id } : c,
      );

      const personIds = new Set(snapshot.people.map((p) => p.id));
      const existingConnIds = new Set(nextConnections.map((c) => c.id));
      for (const rc of payload.restoredConnections) {
        if (existingConnIds.has(rc.id)) continue;
        if (personIds.has(rc.sourcePersonId) && personIds.has(rc.targetPersonId)) {
          nextConnections.push(cloneValue(rc));
          existingConnIds.add(rc.id);
        }
      }

      return {
        ...snapshot,
        revision,
        connectionTypes: nextTypes,
        connections: nextConnections,
      };
    }

    case 'person_property_def.create': {
      const def = cloneValue(payload.def);
      const exists = snapshot.personPropertyDefs.some((d) => d.id === def.id);
      return {
        ...snapshot,
        revision,
        personPropertyDefs: exists
          ? snapshot.personPropertyDefs.map((d) => (d.id === def.id ? def : d))
          : [...snapshot.personPropertyDefs, def],
      };
    }

    case 'person_property_def.update': {
      const { defId, patch } = payload;
      return {
        ...snapshot,
        revision,
        personPropertyDefs: snapshot.personPropertyDefs.map((d) => {
          if (d.id !== defId) return d;
          return {
            ...d,
            label: patch.label ?? d.label,
            fieldType: patch.fieldType ?? d.fieldType,
            options:
              patch.options !== undefined
                ? patch.options === null
                  ? undefined
                  : cloneValue(patch.options)
                : d.options,
            required: patch.required ?? d.required,
            defaultValue:
              patch.defaultValue !== undefined
                ? patch.defaultValue === null
                  ? undefined
                  : cloneValue(patch.defaultValue)
                : d.defaultValue,
            sortOrder: patch.sortOrder ?? d.sortOrder,
          };
        }),
      };
    }

    case 'person_property_def.delete': {
      return {
        ...snapshot,
        revision,
        personPropertyDefs: snapshot.personPropertyDefs.filter((d) => d.id !== payload.defId),
      };
    }
  }
}

function diffPerson(before: Person, after: Person): string[] {
  const changed: string[] = [];
  if (before.name !== after.name) changed.push('name');
  if (before.description !== after.description) changed.push('description');
  if (before.avatarColor !== after.avatarColor) changed.push('avatarColor');
  if (before.avatarUrl !== after.avatarUrl) changed.push('avatarUrl');
  if (!stableEquals(before.tags, after.tags)) changed.push('tags');
  if (!stableEquals(before.properties, after.properties)) changed.push('properties');
  if (Math.abs(before.x - after.x) > 0.01 || Math.abs(before.y - after.y) > 0.01) {
    changed.push('position');
  }
  if (before.pinned !== after.pinned) changed.push('pinned');
  return changed;
}

function diffConnection(before: Connection, after: Connection): string[] {
  const changed: string[] = [];
  if (before.sourcePersonId !== after.sourcePersonId) changed.push('sourcePersonId');
  if (before.targetPersonId !== after.targetPersonId) changed.push('targetPersonId');
  if (before.typeId !== after.typeId) changed.push('typeId');
  if (before.direction !== after.direction) changed.push('direction');
  if (before.description !== after.description) changed.push('description');
  if (!stableEquals(before.properties, after.properties)) changed.push('properties');
  return changed;
}

function diffConnectionType(before: ConnectionType, after: ConnectionType): string[] {
  const changed: string[] = [];
  if (before.name !== after.name) changed.push('name');
  if (before.description !== after.description) changed.push('description');
  if (before.color !== after.color) changed.push('color');
  if (before.lineStyle !== after.lineStyle) changed.push('lineStyle');
  if (before.defaultDirection !== after.defaultDirection) changed.push('defaultDirection');
  if (!stableEquals(before.propertySchema, after.propertySchema)) changed.push('propertySchema');
  return changed;
}

function diffPropertyDef(before: PersonPropertyDef, after: PersonPropertyDef): string[] {
  const changed: string[] = [];
  if (before.label !== after.label) changed.push('label');
  if (before.fieldType !== after.fieldType) changed.push('fieldType');
  if (!stableEquals(before.options ?? [], after.options ?? [])) changed.push('options');
  if (before.required !== after.required) changed.push('required');
  if (!stableEquals(before.defaultValue ?? null, after.defaultValue ?? null)) {
    changed.push('defaultValue');
  }
  if (before.sortOrder !== after.sortOrder) changed.push('sortOrder');
  return changed;
}

/**
 * Computes a structured GraphDiff transforming snapshot `from` into snapshot `to`.
 */
export function computeGraphDiff(from: GraphSnapshot, to: GraphSnapshot): GraphDiff {
  const fromPeople = new Map(from.people.map((p) => [p.id, p]));
  const toPeople = new Map(to.people.map((p) => [p.id, p]));

  const addedPeople: Person[] = [];
  const removedPeople: Person[] = [];
  const modifiedPeople: ModifiedPersonDiff[] = [];

  for (const p of to.people) {
    const prev = fromPeople.get(p.id);
    if (!prev) {
      addedPeople.push(p);
    } else {
      const changedFields = diffPerson(prev, p);
      if (changedFields.length > 0) {
        modifiedPeople.push({ before: prev, after: p, changedFields });
      }
    }
  }
  for (const p of from.people) {
    if (!toPeople.has(p.id)) {
      removedPeople.push(p);
    }
  }

  const fromConns = new Map(from.connections.map((c) => [c.id, c]));
  const toConns = new Map(to.connections.map((c) => [c.id, c]));

  const addedConnections: Connection[] = [];
  const removedConnections: Connection[] = [];
  const modifiedConnections: ModifiedConnectionDiff[] = [];

  for (const c of to.connections) {
    const prev = fromConns.get(c.id);
    if (!prev) {
      addedConnections.push(c);
    } else {
      const changedFields = diffConnection(prev, c);
      if (changedFields.length > 0) {
        modifiedConnections.push({ before: prev, after: c, changedFields });
      }
    }
  }
  for (const c of from.connections) {
    if (!toConns.has(c.id)) {
      removedConnections.push(c);
    }
  }

  const fromTypes = new Map(from.connectionTypes.map((t) => [t.id, t]));
  const toTypes = new Map(to.connectionTypes.map((t) => [t.id, t]));

  const addedConnectionTypes: ConnectionType[] = [];
  const removedConnectionTypes: ConnectionType[] = [];
  const modifiedConnectionTypes: ModifiedConnectionTypeDiff[] = [];

  for (const t of to.connectionTypes) {
    const prev = fromTypes.get(t.id);
    if (!prev) {
      addedConnectionTypes.push(t);
    } else {
      const changedFields = diffConnectionType(prev, t);
      if (changedFields.length > 0) {
        modifiedConnectionTypes.push({ before: prev, after: t, changedFields });
      }
    }
  }
  for (const t of from.connectionTypes) {
    if (!toTypes.has(t.id)) {
      removedConnectionTypes.push(t);
    }
  }

  const fromDefs = new Map(from.personPropertyDefs.map((d) => [d.id, d]));
  const toDefs = new Map(to.personPropertyDefs.map((d) => [d.id, d]));

  const addedPropertyDefs: PersonPropertyDef[] = [];
  const removedPropertyDefs: PersonPropertyDef[] = [];
  const modifiedPropertyDefs: ModifiedPropertyDefDiff[] = [];

  for (const d of to.personPropertyDefs) {
    const prev = fromDefs.get(d.id);
    if (!prev) {
      addedPropertyDefs.push(d);
    } else {
      const changedFields = diffPropertyDef(prev, d);
      if (changedFields.length > 0) {
        modifiedPropertyDefs.push({ before: prev, after: d, changedFields });
      }
    }
  }
  for (const d of from.personPropertyDefs) {
    if (!toDefs.has(d.id)) {
      removedPropertyDefs.push(d);
    }
  }

  return {
    fromRevision: from.revision,
    toRevision: to.revision,
    addedPeople,
    removedPeople,
    modifiedPeople,
    addedConnections,
    removedConnections,
    modifiedConnections,
    addedConnectionTypes,
    removedConnectionTypes,
    modifiedConnectionTypes,
    addedPropertyDefs,
    removedPropertyDefs,
    modifiedPropertyDefs,
    summary: {
      addedPeopleCount: addedPeople.length,
      removedPeopleCount: removedPeople.length,
      modifiedPeopleCount: modifiedPeople.length,
      addedConnectionsCount: addedConnections.length,
      removedConnectionsCount: removedConnections.length,
      modifiedConnectionsCount: modifiedConnections.length,
    },
  };
}
