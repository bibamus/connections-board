# Feature 02: Version History, Collaborative Undo/Redo & Snapshots

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-02` |
| **Status** | `Planned` |
| **Priority** | `P0 — Critical` |
| **Effort** | `L` |
| **Milestone** | `M1 — Multi-User Foundations` |
| **Dependencies** | Soft dependency on `FEAT-01` (actor attribution falls back to `CollaboratorIdentity` if auth is disabled) |
| **Summary Tracker** | [Feature Roadmap & Status Tracker](./README.md) |

---

## 1. Problem Statement & Goals

Currently, every graph mutation updates PostgreSQL in place and increments `graphs.revision` (`apps/server/src/services/graphService.ts`), discarding the previous state forever. Accidental deletions (e.g., pressing `Delete` on a heavily connected person, running an unwanted auto-sort, or importing bad JSON) cannot be undone.

This feature introduces:
- **Per-user Collaborative Undo / Redo (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`):** Undo only *your own* edits cleanly without clobbering teammates' concurrent changes.
- **Complete Revision & Event Log:** Every persisted mutation is recorded as an immutable, structured event with actor, timestamp, and before/after payloads.
- **Named Snapshots / Checkpoints:** Users can bookmark milestones (e.g., *"Q1 Org Chart Baseline"*) and restore or duplicate any point in time.
- **Visual Time-Travel Preview & Diff:** Preview any historical revision directly on the canvas with color-coded diff highlights (added = green, modified = amber, removed = red dashed).

---

## 2. User Stories & UX Flows

1. **Instant Undo / Redo:** After deleting a person (and their 8 incident connections), dragging nodes, or running Auto-Sort, pressing `Cmd/Ctrl+Z` restores the exact person, connections, and coordinates and broadcasts the reversal to all collaborators.
2. **History Drawer:** Clicking the **History** clock button in `HeaderBar` opens a collapsible right-side drawer (replacing or stacking cleanly beside `InspectorPanel`) showing:
   - Grouped timeline entries (rapid drags/typing debounced into logical actions, e.g., *"Alex moved 12 people (Force Layout)"*).
   - Filter by **All Changes** vs **Named Snapshots Only**.
3. **Preview & Visual Diff:** Clicking any history entry enters **History Preview Mode** (banner at top of canvas):
   - Canvas renders the reconstructed graph at that revision (read-only).
   - Toggle **"Show Changes Since Then"** to highlight added/modified/deleted nodes and edges.
4. **Restore or Branch:** From preview mode, the user can either:
   - **Restore this version** (creates a new forward revision so history itself is never destroyed and collaborators seamlessly sync), or
   - **Copy as New Graph** (branches the historical snapshot into a brand-new `/g/:slug`).
5. **Create Named Snapshot:** Users can click **Save Snapshot** at any time to name & describe the current graph state.

---

## 3. Data Model & Schema Changes

Additions to `apps/server/src/db/schema.ts`:

- **`graph_events`** (append-only audit & inverse-operation log)
  - `id` (UUID, PK)
  - `graphId` (UUID, FK → `graphs.id` CASCADE)
  - `revision` (BIGINT, not null — matches `graphs.revision` atomically)
  - `actorUserId` (UUID, nullable FK → `users.id`)
  - `actorName` (TEXT — snapshot of display name at edit time)
  - `actorColor` (TEXT)
  - `clientId` (TEXT — links to browser session for collaborative undo)
  - `eventType` (TEXT — e.g., `'person.create'`, `'person.update'`, `'person.delete'`, `'nodes.positions'`, `'connection.create'`, `'type.delete'`, `'graph.restore'`, `'graph.import'`)
  - `summary` (TEXT — human-readable summary, e.g. `"Deleted person 'Maya Lin' and 4 connections"`)
  - `forwardPayload` (JSONB — canonical forward delta)
  - `inversePayload` (JSONB — canonical inverse delta needed to undo)
  - `createdAt` (TIMESTAMPTZ, defaultNow)
  - Indexes: unique `(graphId, revision)`, index `(graphId, createdAt DESC)`.
- **`graph_snapshots`** (periodic automatic keyframes + user-named checkpoints)
  - `id` (UUID, PK)
  - `graphId` (UUID, FK → `graphs.id` CASCADE)
  - `revision` (BIGINT, not null)
  - `label` (TEXT, nullable — non-null for user-named snapshots, null for automatic keyframe checkpoints every N revisions)
  - `description` (TEXT, default `''`)
  - `isAutomatic` (BOOLEAN, default `false`)
  - `snapshotData` (JSONB — serialized `GraphSnapshot`)
  - `createdByName` (TEXT)
  - `createdAt` (TIMESTAMPTZ)
  - Index: `(graphId, revision DESC)`.

---

## 4. API & Real-Time Contract Changes

### REST Endpoints
- `GET /api/graphs/:graphId/history?cursor=<rev>&limit=50&snapshotsOnly=false` — Paginated event & snapshot list.
- `GET /api/graphs/:graphId/revisions/:revision` — Reconstructs and returns full `GraphSnapshot` at `:revision` (loads nearest prior keyframe in `graph_snapshots` + replays `graph_events` forward).
- `GET /api/graphs/:graphId/diff?from=<revA>&to=<revB>` — Returns structured diff (`addedPeople`, `removedPeople`, `modifiedPeople`, `addedConnections`, `removedConnections`, `modifiedConnections`).
- `POST /api/graphs/:graphId/snapshots` — Create a named snapshot at current revision.
- `PATCH /api/graphs/:graphId/snapshots/:snapshotId` — Rename/update snapshot description.
- `DELETE /api/graphs/:graphId/snapshots/:snapshotId` — Delete a named snapshot.
- `POST /api/graphs/:graphId/restore` — Body `{ revision: number }` — Restores graph state in a transaction as a new revision, broadcasting `graph:imported` / `graph:restored`.
- `POST /api/graphs/:graphId/branch` — Body `{ revision: number, name: string }` — Creates a new graph seeded from that revision.

### Socket.IO Events (`packages/shared/src/events/socket.ts`)
- Client → Server:
  - `history:undo` (`{ graphId, eventId }`) — Server validates inverse applicability, applies inverse mutation inside a transaction, increments revision, broadcasts canonical mutation events.
  - `history:redo` (`{ graphId, eventId }`) — Re-applies forward mutation.
- Server → Client:
  - `history:event_recorded` (lightweight metadata for live History Drawer & `FEAT-07` Activity Feed).
  - `graph:restored` (`{ snapshot: GraphSnapshot, restoredFromRevision: number, actorName: string }`).

---

## 5. Frontend Architecture & Key Modules

- **Undo/Redo Stack (`apps/web/src/store/historyStore.ts`):**
  - Maintains bounded per-session `undoStack` and `redoStack` (e.g., last 100 local operations) containing server-assigned `eventId`s and human-readable labels.
  - Cleared on graph switch; redo stack cleared on new local edit.
  - Coalesces rapid property keystrokes (500ms debounce) into single logical undoable operations.
- **Keyboard Shortcuts & Toolbar:**
  - Wire `Cmd/Ctrl+Z` (Undo) and `Cmd/Ctrl+Shift+Z` / `Ctrl+Y` (Redo) in `App.tsx`.
  - Add subtle Undo / Redo icon buttons with tooltips (e.g., *"Undo: Move 6 people"*) in `CanvasToolbar`.
- **History Drawer & Preview Mode (`apps/web/src/components/HistoryDrawer.tsx`):**
  - Manages `previewSnapshot` and `diffOverlay` state in `historyStore`.
  - `GraphCanvas` renders `previewSnapshot` when active, plus diff badges/rings (`+`, `~`, `-`) and faded ghost rendering for removed nodes/edges.

---

## 6. Implementation Checklist

### Shared & Database
- [ ] Define `GraphEventEntry`, `GraphSnapshotSummary`, `GraphDiff` types & Zod schemas in `packages/shared`.
- [ ] Add `graph_events` and `graph_snapshots` tables to `apps/server/src/db/schema.ts`.
- [ ] Create deterministic `applyEventToSnapshot` and `computeGraphDiff` utilities in `packages/shared` (reusable on server and client).

### Backend
- [ ] Instrument every mutating method in `GraphService` to emit atomic `graph_events` rows (with accurate `forwardPayload` & `inversePayload`, including cascading connection deletes when deleting a person or type).
- [ ] Auto-save keyframe rows in `graph_snapshots` every 50 revisions so historical reconstruction stays fast (`O(<=50)` replay).
- [ ] Implement `HistoryService`: list events, reconstruct revision, compute diff, create/manage named snapshots, restore revision, branch graph.
- [ ] Implement server-authoritative `undo` / `redo` conflict-safe inverse execution (e.g., skip or warn cleanly if target entity was deleted by another user).
- [ ] Add REST endpoints and Socket.IO handlers.

### Frontend
- [ ] Build `historyStore` with local undo/redo stacks and preview state.
- [ ] Wire `Cmd/Ctrl+Z` and `Cmd/Ctrl+Shift+Z` shortcuts + Undo/Redo toolbar buttons.
- [ ] Build `HistoryDrawer` with timeline grouping, named snapshot creation, preview trigger, diff toggle, Restore, and Branch actions.
- [ ] Add diff visualization layer to `GraphCanvas` (ghost deleted nodes/edges, color-coded halos, preview mode top banner).

### Testing & Verification
- [ ] Unit tests for `computeGraphDiff` and inverse payloads for every mutation type (person delete + cascade restore, connection type delete + reassign restore, batch positions).
- [ ] Integration tests verifying revision reconstruction matches exact state at revisions 1..100 across keyframe boundaries.
- [ ] Collaborative test: User A edits Person 1, User B edits Person 2, User A presses Undo → Person 1 reverts while Person 2's edit by User B remains intact.

---

## 7. Edge Cases, Security & Performance Considerations

- **Cascading Delete Undo:** Deleting a `Person` cascades to `connections`. The `inversePayload` MUST capture the full deleted `Person` row *and* all deleted `Connection` rows (including original IDs) so Undo restores them seamlessly.
- **Schema Evolution vs. Old Revisions:** Restoring a historical revision replaces `connectionTypes` and `personPropertyDefs` alongside `people` and `connections` atomically so property schemas always match historical values.
- **Conflict on Undo:** If User A edits Person X's description, User B deletes Person X, and User A clicks Undo, the server returns a friendly toast (*"Cannot undo: this person was deleted"*) instead of corrupting state.
- **Storage Growth:** Automatic keyframes can be pruned with exponential retention (keep recent keyframes + all user-named snapshots) while keeping `graph_events` compact.

---

## 8. Verification & Acceptance Criteria

- Undoing a person deletion restores the person, their exact `(x, y)` coordinates, custom properties, and all previously attached connections across all connected clients.
- Undoing a Force/Hierarchical Auto-Sort restores all affected nodes to their pre-sort positions in a single step.
- Time-travel preview loads any revision in `< 200ms` for graphs up to 500 nodes and accurately highlights added, modified, and removed elements.
- Restoring an older version appends a new revision rather than truncating history, allowing users to undo the restore itself.
