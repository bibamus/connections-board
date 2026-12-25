# Feature 09: Scale, Performance Engine & Offline-First Resilience

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-09` |
| **Status** | ⏸️ `Deferred` |
| **Priority** | `P1 — High` |
| **Effort** | `XL` |
| **Milestone** | `M4 — Ecosystem, Publishing & Scale` |
| **Dependencies** | Benefits all features, especially `FEAT-03` (Analytics) and `FEAT-04` (Canvas Power Tools) |
| **Summary Tracker** | [Feature Roadmap & Status Tracker](./README.md) |

---

## 1. Problem Statement & Goals

The current architecture handles small-to-medium graphs (10–250 people) smoothly, but several architectural bottlenecks will surface at larger scale or under real-world multi-server deployments:
1. **Linear Hit-Testing & Full Redraws:** `GraphCanvas.tsx` loops over all people and edges on every pointer move and animation frame without spatial indexing or viewport frustum culling.
2. **Main-Thread Compute:** `d3-force` physics (`physicsController.ts`), `elkjs` hierarchical layouts (`layouts/index.ts`), and future graph analytics (`FEAT-03`) run on the browser UI thread, causing frame drops past ~500–1,000 nodes.
3. **Single-Instance Server State:** `RealtimeGateway` (`apps/server/src/realtime/socketServer.ts`) stores `roomPresence` in process memory, preventing horizontal scaling behind a load balancer.
4. **Online-Only Editing:** If a user's Wi-Fi drops on a train or plane, mutations fail immediately instead of queueing cleanly and reconciling on reconnect.

This feature hardens **Connections** for **5,000+ node graphs**, **multi-instance cloud deployments**, and **graceful offline resilience**.

---

## 2. User Stories & UX Flows

1. **Silky 60fps on Large Graphs (1,000 – 5,000+ nodes):**
   - Zooming out smoothly transitions through **Level-of-Detail (LOD)** tiers: full avatar + labels + edge pills when zoomed in → simplified circles + crisp strokes at medium zoom → fast dots + alpha-blended edges when zoomed far out.
   - Dragging a node with Physics ON or running Hierarchical/Force Auto-Sort never freezes buttons, inputs, or scrolling.
2. **Offline / Flaky Network Resilience:**
   - If the WebSocket disconnects, `HeaderBar` shows a clear **"Offline — edits queued locally (N)"** badge rather than blocking edits.
   - Users can continue inspecting, adding, editing, and moving nodes; edits persist in IndexedDB across tab refreshes.
   - Upon reconnect, queued mutations replay cleanly against the server with conflict reporting if an entity was deleted remotely.
3. **Performance Diagnostics Overlay (Developer / Power-User Toggle):**
   - Optional FPS counter, visible vs. culled node/edge count, worker queue time, and revision sync latency (`Alt+Shift+D`).

---

## 3. Architecture & Technical Design

### A. Canvas Spatial Indexing, Viewport Culling & LOD (`apps/web/src/engine/`)
- **Spatial Index (`spatialIndex.ts`):** Maintain a `d3-quadtree` (for nodes) and an R-tree / grid hash (for edge bounding boxes & groups), rebuilt incrementally when positions change.
  - Pointer hover/click hit-testing drops from $O(N + E)$ to $O(\log N)$.
  - Viewport culling skips drawing off-screen nodes/edges (with padding margin for curved Bézier control points and labels).
- **Level-of-Detail (LOD) Tiers:**
  - `scale >= 0.65`: Full rendering (avatars, initials, badges, tags, edge type pills, arrowheads).
  - `0.30 <= scale < 0.65`: Skip edge pills & tag dots; simplify shadows and text collision checks.
  - `scale < 0.30`: Batch-draw nodes as lightweight colored circles and edges as single-path strokes; hide text labels except hovered/selected/high-centrality nodes.
- **Dirty-Flag Render Loop:** Stop running `requestAnimationFrame` continuously when the canvas is idle (no animation, no physics tick, no hover/drag change, no remote cursor movement) to slash idle CPU/battery usage near 0%.
- **Optional WebGL2 / PixiJS Renderer Backend (Phase 2):** Abstract the `GraphCanvas` rendering interface so graphs exceeding `> 2,500` nodes can opt into an instanced WebGL2 renderer while reusing the exact same camera, spatial index, and hit-testing logic.

### B. Dedicated Web Worker Pool (`apps/web/src/workers/`)
- **`compute.worker.ts`:** Offload CPU-heavy tasks off the main thread using structured message passing (and `Float32Array` Transferables for node coordinates):
  - `d3-force` live physics simulation ticks (streaming packed `[idIndex, x, y]` buffers back at 60Hz).
  - `elkjs` hierarchical layout & `d3-force` static layout computation.
  - Graph analytics (`FEAT-03`: Betweenness, PageRank, Louvain communities, K-shortest paths).
  - Large CSV/GraphML parsing (`FEAT-08`).

### C. Offline-First Client Queue (`apps/web/src/realtime/offlineQueue.ts`)
- Persist last fetched `GraphSnapshot` + ordered pending mutation queue (`opId`, `event`, `payload`, `timestamp`) in **IndexedDB** (lightweight wrapper, zero heavy framework lock-in).
- Add idempotency key (`clientOpId`) to Socket.IO mutations so if an ack is lost mid-flight during a network blip, replaying the operation on reconnect never duplicates a created person or connection.
- On reconnect:
  1. Fetch latest server snapshot/delta (`GET /api/graphs/:graphId/events?since=<lastRevision>`).
  2. Replay queued local mutations sequentially via Socket.IO with acks.
  3. Surface a concise summary toast (e.g., *"Synced 4 offline edits"* or *"1 edit skipped because 'Alex' was deleted remotely"*).

### D. Backend & Database Scale Hardening (`apps/server/`)
- **Horizontal Socket.IO Scaling:** Optional `@socket.io/redis-adapter` + Redis-backed presence store activated via `REDIS_URL` env var (falling back seamlessly to in-memory for zero-config single-node/PGlite dev).
- **Delta Sync Endpoint:** `GET /api/graphs/:graphId/delta?sinceRevision=<N>` (powered by `FEAT-02` `graph_events`) so short reconnects fetch only missed events instead of re-downloading an entire 5,000-node snapshot.
- **Response Compression & Payload Hygiene:** Enable `@fastify/compress` (Brotli/gzip) on REST snapshot endpoints and Socket.IO `perMessageDeflate`.
- **Database Indexing & Query Tuning:** Add composite indexes, batched `UNNEST` PostgreSQL updates in `commitNodePositions` (currently loops individual `UPDATE` statements inside a transaction — switching to a single bulk `UPDATE ... FROM (VALUES ...)` cuts layout commit latency by 10–50× on large graphs!).
- **Rate Limiting & Payload Bounds:** Add `@fastify/rate-limit` and enforce sensible maximum batch sizes on ephemeral `presence:nodes_moving` streams.

---

## 4. Data Model & Contract Changes

- **`processed_client_ops` table** (lightweight TTL table in PostgreSQL for mutation idempotency):
  - `clientOpId` (TEXT, PK), `graphId` (UUID), `revision` (BIGINT), `responsePayload` (JSONB), `createdAt` (TIMESTAMPTZ — pruned after 24h).
- Socket.IO mutation payloads accept optional `clientOpId?: string` in `packages/shared/src/events/socket.ts`.

---

## 5. Implementation Checklist

### Canvas Engine & Worker Offloading
- [ ] Implement `spatialIndex.ts` (quadtree node index + edge bounding-box index) and integrate viewport culling into `GraphCanvas.tsx`.
- [ ] Implement 3-tier LOD rendering and dirty-flag idle-pause render loop in `GraphCanvas.tsx`.
- [ ] Move `d3-force` physics ticks, `elkjs` layouts, and heavy analytics into `apps/web/src/workers/compute.worker.ts` using transferable typed arrays.
- [ ] Add optional Performance HUD (`Alt+Shift+D`) and synthetic 1,000 / 5,000-node stress-test benchmark generator.

### Offline Resilience & Idempotency
- [ ] Add `clientOpId` idempotency support on server (`processed_client_ops`) and shared Socket.IO contracts.
- [ ] Implement IndexedDB snapshot cache and `offlineQueue.ts` in `apps/web/src/realtime/`.
- [ ] Update `HeaderBar` connection pill to display offline queue count, syncing progress, and conflict resolution details.

### Server & Database Optimization
- [ ] Optimize `GraphService.commitNodePositions` from N sequential updates to a single bulk SQL `UPDATE`.
- [ ] Add `@fastify/compress`, `@fastify/rate-limit`, and Socket.IO compression.
- [ ] Add optional Redis adapter + Redis presence backend (`REDIS_URL` gated) for multi-instance horizontal scaling.
- [ ] Add delta-sync endpoint (`GET /api/graphs/:graphId/delta?sinceRevision=N`).

### Testing & Verification
- [ ] Benchmark suite measuring frame time (target `< 16ms` p95) on 1,000-node / 3,000-edge graphs during pan, zoom, hover, and drag.
- [ ] Integration tests verifying duplicate `clientOpId` replay returns original result without creating duplicate rows.
- [ ] Playwright network-throttling / offline-toggle E2E test confirming offline edits survive refresh and sync cleanly on reconnect.

---

## 6. Edge Cases, Security & Performance Considerations

- **PGlite vs. PostgreSQL Compatibility:** Ensure bulk `commitNodePositions` SQL and `processed_client_ops` migrations work identically on both embedded `@electric-sql/pglite` and standard PostgreSQL 16.
- **Offline Conflicts:** Never silently overwrite newer remote changes if a queued edit targets a deleted entity — surface clear actionable toasts and preserve local unsynced payloads in a recoverable log if needed.
- **Worker Fallback:** Keep pure-TS fallback paths if a test environment (Vitest/jsdom) lacks `Worker` support.

---

## 7. Verification & Acceptance Criteria

- Panning, zooming, and hovering on a **2,000-node, 5,000-edge** graph sustains `>= 55 FPS` on mid-range hardware.
- Idle canvas uses `< 1%` CPU when no animations or interactions are active.
- `commitNodePositions` for 1,000 nodes completes in `< 80ms` on PostgreSQL (down from multi-second N+1 updates).
- Editing offline, refreshing the browser, and coming back online syncs all queued edits with zero duplicates and zero lost work.
- Two server instances connected via Redis sync real-time edits, cursors, and presence roster across users connected to different nodes.
