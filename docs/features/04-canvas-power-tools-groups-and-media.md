# Feature 04: Canvas Power Tools — Multi-Select, Visual Groups, Minimap & Rich Media

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-04` |
| **Status** | ⏸️ `Deferred` |
| **Priority** | `P1 — High` |
| **Effort** | `XL` |
| **Milestone** | `M2 — Intelligence & Power Workflows` |
| **Dependencies** | None (bulk actions pair naturally with `FEAT-02` undo) |
| **Summary Tracker** | [Feature Roadmap & Status Tracker](./README.md) |

---

## 1. Problem Statement & Goals

Currently, `graphStore.ts` only supports selecting a single person (`selectedPersonId: string | null`) or a single connection (`selectedConnectionId: string | null`). Editing 10 people requires clicking each one individually; there is no marquee box selection, no right-click context menu, no visual containers/zones to organize sections of a large canvas, no minimap for orientation, and `people.avatar_url` exists in PostgreSQL (`apps/server/src/db/schema.ts`) without an upload/crop workflow or image rendering pipeline.

This feature elevates the Canvas 2D editor into a spatial power tool:
- **Multi-Select & Bulk Operations:** Marquee drag selection, `Shift+Click`, `Cmd/Ctrl+A`, group drag, alignment/distribution tools, and a Multi-Selection Inspector (bulk tag, bulk color, bulk pin/unpin, bulk property edit, bulk connect, bulk delete).
- **Visual Groups / Zones & Collapsible Supernodes:** Draw labeled translucent frames/zones on the canvas (e.g., *"Engineering Team"*, *"External Advisors"*). Moving a group moves its contained people; **collapsing** a group folds all members into a single supernode with aggregated cross-group edges!
- **Canvas Sticky Notes & Section Headers:** Lightweight collaborative annotations directly on the canvas background.
- **Interactive Minimap & Right-Click Context Menus:** Instant spatial awareness on large graphs and fast mouse-driven actions.
- **Rich Media & Avatars:** Image upload/crop/URL paste for `avatarUrl`, smooth image caching on Canvas 2D, and rich hover preview cards.

---

## 2. User Stories & UX Flows

1. **Multi-Selection & Bulk Editing:**
   - Drag on empty canvas (or hold `Shift` + drag) to draw a selection marquee box; `Shift+Click` toggles individuals in/out of selection.
   - Dragging any selected node moves the entire selection together (emitting a single batched `presence:nodes_moving` and `nodes:commit_positions`).
   - `InspectorPanel` switches to a **Multi-Person Bulk Inspector** showing count (*"7 people selected"*), alignment controls (Align Left/Center/Right/Top/Middle/Bottom, Distribute Horizontally/Vertically, Arrange in Circle/Grid), bulk Add/Remove Tags, bulk Avatar Color, bulk Pin/Unpin, bulk Custom Property setter, **"Connect Selected"** (chain, star, or full clique), and bulk Delete.
2. **Visual Groups / Zones:**
   - Select multiple people → **"Group Selection"** (`Cmd/Ctrl+G`) or draw a Group Frame using a toolbar tool.
   - Groups have a title, color tint, optional description, and auto-fit or manual resize handles.
   - **Collapse / Expand:** Clicking the collapse icon on a group header folds all member nodes into a compact rounded supernode badge (*"Engineering (14)"*); external connections seamlessly bundle onto the supernode perimeter with a count pill.
3. **Sticky Notes / Canvas Annotations:**
   - Drop colored sticky notes or text labels onto the canvas to document assumptions, legends, or open questions.
4. **Interactive Minimap:**
   - Collapsible bottom-right minimap showing node clusters, group rectangles, and the current camera viewport box; click or drag inside the minimap to pan smoothly.
5. **Context Menu:**
   - Right-click on **Person**: Edit, Add Connection, Duplicate, Pin/Unpin, Focus Neighborhood (`FEAT-03`), Find Path From Here, Group Selected, Delete.
   - Right-click on **Connection**: Flip Direction, Toggle Bidirectional, Change Type, Delete.
   - Right-click on **Empty Canvas**: Add Person Here, Add Sticky Note Here, Add Group Here, Paste, Fit to Screen.
6. **Avatar Images & Hover Cards:**
   - Upload an image (cropped to square, compressed to WebP/PNG ≤ 256×256) or paste an image URL in `PersonInspector`.
   - Canvas renders circular clipped avatars with crisp borders and graceful fallback to initials while loading.
   - Hovering a person (optional toggle) shows a compact floating card with avatar, description excerpt, tags, and connection count.

---

## 3. Data Model & Schema Changes

Additions to `apps/server/src/db/schema.ts`:

- **`canvas_groups`**
  - `id` (UUID, PK), `graphId` (UUID, FK → `graphs.id` CASCADE)
  - `title` (TEXT, not null), `description` (TEXT, default `''`), `color` (TEXT, default `'#6366f1'`)
  - `x` (DOUBLE PRECISION), `y` (DOUBLE PRECISION), `width` (DOUBLE PRECISION), `height` (DOUBLE PRECISION)
  - `collapsed` (BOOLEAN, default `false`), `autoFit` (BOOLEAN, default `false`), `zIndex` (INTEGER, default `0`)
  - `createdAt`, `updatedAt`.
- **`people` table update**
  - Add `groupId` (UUID, nullable FK → `canvas_groups.id`, `onDelete: 'set null'`).
- **`canvas_notes`**
  - `id` (UUID, PK), `graphId` (UUID, FK → `graphs.id` CASCADE)
  - `content` (TEXT, default `''`), `color` (TEXT, default `'#fef08a'`)
  - `x`, `y`, `width`, `height` (DOUBLE PRECISION)
  - `createdAt`, `updatedAt`.
- **`media_assets`** (optional local/S3-backed avatar storage)
  - `id` (UUID, PK), `graphId` (UUID, FK → `graphs.id` CASCADE), `mimeType` (TEXT), `byteSize` (INTEGER), `storageKey` (TEXT), `createdAt`.
  - For zero-config local dev, store resized avatars under `apps/server/data/uploads/` (or configurable S3/R2 bucket via env vars).

Shared types in `packages/shared/src/types/domain.ts`:
- `CanvasGroup`, `CanvasNote`
- Extend `GraphSnapshot` with `groups: CanvasGroup[]` and `notes: CanvasNote[]`.
- Extend `Person` with `groupId: string | null`.
- Bulk mutation input schemas: `bulkUpdatePeopleSchema`, `bulkDeleteSchema`, `bulkCreateConnectionsSchema`.

---

## 4. API & Real-Time Contract Changes

### REST Endpoints
- `POST /api/graphs/:graphId/people/bulk-update` — Atomic multi-person patch (tags add/remove, color, pinned, groupId, properties).
- `POST /api/graphs/:graphId/people/bulk-delete` — Atomic multi-person delete (returns deleted person & connection IDs).
- `POST /api/graphs/:graphId/connections/bulk-create` — Create chain/star/clique connections in one transaction.
- CRUD endpoints for `/api/graphs/:graphId/groups` and `/api/graphs/:graphId/notes`.
- `POST /api/graphs/:graphId/uploads/avatar` (multipart upload with strict size/type validation & server-side image sanitization) and `GET /api/uploads/:assetId`.

### Socket.IO Events (`packages/shared/src/events/socket.ts`)
- `people:bulk_update`, `people:bulk_delete`, `connections:bulk_create` → single revision increment + single broadcast (`people:bulk_updated`, `people:bulk_deleted`, `connections:bulk_created`).
- `group:create`, `group:update`, `group:delete` → `group:created`, `group:updated`, `group:deleted`.
- `note:create`, `note:update`, `note:delete` → `note:created`, `note:updated`, `note:deleted`.
- Note: `presence:selection` already transmits `selectedPersonIds: string[]` and `selectedConnectionIds: string[]`, so multi-selection presence works out of the box!

---

## 5. Frontend Architecture & Key Modules

- **`apps/web/src/store/graphStore.ts`:**
  - Migrate `selectedPersonId` / `selectedConnectionId` to `selectedPersonIds: string[]`, `selectedConnectionIds: string[]`, `selectedGroupId: string | null`, `selectedNoteId: string | null` (keep derived convenience selectors for single-selection views).
  - Add `groups`, `notes`, `minimapVisible`, and `hoverCardsEnabled` state.
- **`apps/web/src/engine/GraphCanvas.tsx`:**
  - Layered draw order: (1) Background Grid → (2) Expanded Group Frames → (3) Sticky Notes → (4) Connections (with collapsed-group edge bundling) → (5) People Nodes (with circular clipped `ImageBitmap` avatar cache) & Collapsed Group Supernodes → (6) Marquee Box & Alignment Snap Guides → (7) Collaborator Cursors.
  - Add magnetic alignment snap guides (optional toggle / hold `Alt` to disable) when dragging nodes.
- **`apps/web/src/engine/avatarCache.ts`:** LRU `Map<string, ImageBitmap | 'loading' | 'error'>` that triggers a canvas redraw once an avatar finishes decoding.
- **New UI Components (all CSS Modules + Radix UI):**
  - `apps/web/src/components/BulkInspector.tsx`
  - `apps/web/src/components/CanvasMinimap.tsx`
  - `apps/web/src/components/CanvasContextMenu.tsx`
  - `apps/web/src/components/AvatarUploadControl.tsx`
  - `apps/web/src/components/NodeHoverCard.tsx`

---

## 6. Implementation Checklist

### Shared & Database
- [ ] Add `CanvasGroup`, `CanvasNote`, and bulk operation Zod schemas/types in `packages/shared`.
- [ ] Add `canvas_groups`, `canvas_notes`, `media_assets` tables and `people.group_id` column in `apps/server/src/db/schema.ts`.
- [ ] Add Socket.IO event contracts for bulk operations, groups, and notes.

### Backend
- [ ] Implement transactional bulk people update/delete and bulk connection creation in `GraphService`.
- [ ] Implement CRUD services, REST routes, and Socket.IO handlers for `canvas_groups` and `canvas_notes`.
- [ ] Implement avatar upload endpoint (MIME/magic-byte check, max 2MB, local disk + optional S3 adapter, cache headers).

### Frontend
- [ ] Refactor `graphStore` selection state to multi-select arrays (`selectedPersonIds`, `selectedConnectionIds`) and update existing consumers.
- [ ] Implement marquee selection box, `Shift+Click`, `Cmd/Ctrl+A`, multi-node drag, and copy/paste (`Cmd/Ctrl+C`/`V`) in `GraphCanvas`.
- [ ] Build `BulkInspector` with alignment/distribution math, bulk tags/properties/color/pin, bulk connect, and bulk delete.
- [ ] Implement Visual Groups rendering, drag-group-with-members, resize handles, and collapse-to-supernode with bundled edges.
- [ ] Implement Sticky Notes rendering + inline edit overlay.
- [ ] Build `CanvasMinimap` (click/drag viewport navigation) and `CanvasContextMenu`.
- [ ] Build `AvatarUploadControl` + `avatarCache` circular rendering on Canvas + `NodeHoverCard`.

### Testing & Verification
- [ ] Unit tests for alignment/distribution geometry, marquee hit-testing, and collapsed-group edge bundling.
- [ ] Integration tests for atomic bulk updates/deletes and group collapse persistence.
- [ ] UI tests verifying multi-node drag syncs across two browser tabs in a single revision commit.

---

## 7. Edge Cases, Security & Performance Considerations

- **Physics + Groups:** When Physics Mode is enabled, collapsed supernodes act as single larger collision bodies; expanded groups either update their bounding box around contained nodes (`autoFit: true`) or softly contain members.
- **Avatar Security (SSRF / XSS):** Never proxy arbitrary external URLs server-side without strict allowlists; render uploaded avatars from our own origin with `Content-Security-Policy` and `X-Content-Type-Options: nosniff`; strip EXIF metadata on upload.
- **Copy/Paste Across Graphs:** Copying selected people (`Cmd/Ctrl+C`) serializes them + internal edges between them as JSON clipboard data so pasting (`Cmd/Ctrl+V`) duplicates the subgraph cleanly with offset coordinates (even into a different graph!).

---

## 8. Verification & Acceptance Criteria

- Selecting 10 people with marquee drag and moving them emits throttled live movement and commits all 10 positions in a single atomic revision.
- Bulk tagging, aligning, and deleting works in 1 click and integrates cleanly with Undo (`FEAT-02`).
- Collapsing a group of 8 people hides internal nodes/edges and displays aggregated cross-group edges cleanly; expanding restores exact member coordinates.
- Uploaded avatars render crisply at HiDPI (`devicePixelRatio >= 2`) and fall back gracefully to colored initials if offline or broken.
