# Feature 05: Multi-View Workspace — Table View, Matrix View, Saved Views & Query Builder

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-05` |
| **Status** | ⏸️ `Deferred` |
| **Priority** | `P1 — High` |
| **Effort** | `L` |
| **Milestone** | `M2 — Intelligence & Power Workflows` |
| **Dependencies** | Pairs well with `FEAT-03` (analytics columns/views) and `FEAT-04` (multi-select) |
| **Summary Tracker** | [Feature Roadmap & Status Tracker](./README.md) |

---

## 1. Problem Statement & Goals

The Canvas 2D graph view excels at visual exploration, but when a graph grows to 100+ people and 300+ connections with rich custom schemas (`personPropertyDefs` and `connectionTypes.propertySchema`), users frequently need structured ways to scan, sort, audit, and bulk-edit data — as well as save and share curated "lenses" into the same underlying graph.

This feature transforms **Connections** into a synchronized **Multi-View Workspace** over the single real-time graph state:
- **Spreadsheet / Table View:** Fast, inline-editable tables for **People** and **Connections** with dynamic columns generated directly from custom property schemas.
- **Adjacency Matrix View:** Row × Column grid showing every person-to-person relationship, color-coded by Connection Type, with matrix reordering (by cluster, degree, or name) to spot dense cliques and missing connections instantly.
- **Advanced Filter / Query Builder:** Composable `AND / OR` rule builder supporting custom property operators (`equals`, `contains`, `>`, `<`, `between`, `is empty`, `has tag`, `degree >= N`, `connected to X`).
- **Saved Views & Presentation Mode:** Save named configurations (view mode + filters + layout/camera + analytics overlay) in the database so teams can switch between curated perspectives or step through them as a guided slide deck.

---

## 2. User Stories & UX Flows

1. **Instant View Switcher (`HeaderBar` Segmented Control):**
   - Switch seamlessly between **Canvas**, **Table**, and **Matrix** views (keyboard shortcuts `Alt+1`, `Alt+2`, `Alt+3`) while preserving active filters, selection, and real-time sync.
2. **Table View (People & Connections Tabs):**
   - Columns auto-populate from core fields (`name`, `description`, `tags`, `degree`) plus every `PersonPropertyDef` (for People tab) or `source`, `direction`, `target`, `type`, `description`, plus union of `propertySchema` fields (for Connections tab).
   - Features: multi-column sort, resizable/hideable columns, inline cell editing (double-click or `Enter` — commits immediately via Socket.IO), quick "+ Add Row", row multi-select, and "Locate on Canvas" button on every row.
3. **Adjacency Matrix View:**
   - Displays an `N × N` grid of people; cell `(i, j)` displays colored dots/pills for all connections from `i` to `j` (handling parallel multi-edges cleanly).
   - Clicking an empty cell opens `QuickConnectModal` pre-filled with `(rowPerson, colPerson)`. Clicking a populated cell selects that connection in `InspectorPanel`.
   - Sort axes by Name, Degree, Tag, or Community (`FEAT-03`) so dense blocks visibly emerge along the diagonal.
4. **Advanced Query / Filter Builder:**
   - Upgrade the existing simple filter popover (`HeaderBar.tsx`) with an expandable **Filter Rules** drawer supporting grouped `ALL (AND)` / `ANY (OR)` conditions across:
     - Person fields, tags, degree count, and any custom `PersonPropertyDef` (type-aware operators: numeric range, date before/after, boolean toggle, select multi-pick).
     - Connection type, direction, and custom `ConnectionType` property values.
   - Toggle between **Dim non-matches** (default context) and **Hide non-matches** (clean subset view).
5. **Saved Views & Presentation Walkthrough:**
   - Left collapsible **Views Sidebar** (or dropdown in `HeaderBar`) listing saved views (e.g., *"Leadership Mentorship Tree"*, *"Unassigned Prospects"*, *"Q4 Stakeholders"*).
   - Clicking **Save Current View** captures active view mode, filter query AST, hidden/dim mode, camera `(x, y, scale)`, analytics visual encoding (`FEAT-03`), and optional caption.
   - **Present Mode:** Steps through an ordered list of Saved Views fullscreen with smooth camera fly-to animations, filter crossfades, and slide notes overlay — ideal for executive demos or workshops!

---

## 3. Data Model & Schema Changes

Additions to `apps/server/src/db/schema.ts`:

- **`saved_views`**
  - `id` (UUID, PK)
  - `graphId` (UUID, FK → `graphs.id` CASCADE)
  - `name` (TEXT, not null)
  - `description` (TEXT, default `''`)
  - `viewMode` (`'canvas' | 'table' | 'matrix'`, default `'canvas'`)
  - `config` (JSONB — typed `SavedViewConfig`: filter AST, filterDisplayMode `'dim' | 'hide'`, camera `{ x, y, scale }`, tableColumnConfig, matrixSortBy, analyticsEncoding, timelineDate)
  - `sortOrder` (INTEGER, default `0` — order in sidebar & Presentation Mode)
  - `isDefault` (BOOLEAN, default `false`)
  - `createdBy` (UUID, nullable)
  - `createdAt`, `updatedAt`.

Shared types in `packages/shared/src/types/views.ts`:
- `FilterOperator`: `'eq' | 'neq' | 'contains' | 'not_contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'is_empty' | 'is_not_empty'`
- `FilterCondition` & `FilterGroup` (recursive `AND`/`OR` AST)
- `ViewMode = 'canvas' | 'table' | 'matrix'`
- `SavedView`, `SavedViewConfig`
- Extend `GraphSnapshot` with `savedViews: SavedView[]`.

---

## 4. API & Real-Time Contract Changes

### REST Endpoints
- `POST /api/graphs/:graphId/views` — Create saved view.
- `PATCH /api/graphs/:graphId/views/:viewId` — Update name, config, sortOrder, or default flag.
- `DELETE /api/graphs/:graphId/views/:viewId` — Delete saved view.

### Socket.IO Events (`packages/shared/src/events/socket.ts`)
- `view:create`, `view:update`, `view:delete` → `view:created`, `view:updated`, `view:deleted` (incrementing `graphs.revision` so all collaborators immediately see new/updated shared views).
- Optional ephemeral `presence:present_slide` event so a presenter in **Present Mode** can sync slide/camera transitions to followers ("Follow Presenter").

---

## 5. Frontend Architecture & Key Modules

- **`packages/shared/src/query/evaluator.ts`:** Pure deterministic evaluator running a `FilterGroup` AST against `GraphSnapshot` to return matching `personIds` and `connectionIds` (replaces/extends `computeFilterMatches` in `apps/web/src/engine/geometry.ts`).
- **`apps/web/src/components/views/TableView.tsx` (+ `.module.css`):**
  - Virtualized rows (lightweight windowing for 1,000+ rows without MUI DataGrid) with pure CSS Modules sticky headers, inline type-aware editors reusing `DynamicPropertyFields` primitives, and keyboard cell navigation.
- **`apps/web/src/components/views/MatrixView.tsx` (+ `.module.css`):**
  - Synchronized sticky row/column headers, virtualized canvas or DOM grid for crisp hover crosshairs, quick-connect on empty cell click, and legend tooltip.
- **`apps/web/src/components/FilterBuilderPopover.tsx`:** Visual `AND`/`OR` rule builder built with Radix Popover/Select + CSS Modules.
- **`apps/web/src/components/SavedViewsPanel.tsx` & `PresentationOverlay.tsx`:** Sidebar/dropdown for managing Saved Views + fullscreen slide presenter with `←`/`→` keyboard controls and smooth `GraphCanvas.flyToCamera(...)`.

---

## 6. Implementation Checklist

### Shared & Database
- [ ] Define `FilterGroup` AST, `SavedView`, and `SavedViewConfig` types & Zod schemas in `packages/shared`.
- [ ] Implement `evaluateFilterQuery(snapshot, filterGroup)` with comprehensive unit tests.
- [ ] Add `saved_views` table to `apps/server/src/db/schema.ts` and include `savedViews` in `GraphSnapshot`.

### Backend
- [ ] Implement CRUD methods in `GraphService`, REST endpoints, and Socket.IO handlers for `saved_views`.

### Frontend
- [ ] Add `activeViewMode`, `filterQuery`, `filterDisplayMode` (`dim` | `hide`), and `activeSavedViewId` to `graphStore`.
- [ ] Upgrade `GraphCanvas` to consume `evaluateFilterQuery` and support `hide` mode + animated `flyToCamera(camera)`.
- [ ] Build `TableView` (People & Connections tabs, dynamic custom-property columns, sorting, inline editing, row virtualization, "Locate on Canvas").
- [ ] Build `MatrixView` (axis sorting, hover crosshairs, multi-edge cell badges, click-to-connect).
- [ ] Build `FilterBuilderPopover` (`AND`/`OR` rule groups, dynamic operators based on field type).
- [ ] Build `SavedViewsPanel` and `PresentationOverlay` (slide transitions, notes, optional Follow Presenter).

### Testing & Verification
- [ ] Unit tests for `evaluateFilterQuery` across every `PropertyFieldType` (`text`, `number`, `boolean`, `date`, `select`, `multiselect`, `url`) and nested `AND`/`OR` groups.
- [ ] Component/integration tests verifying inline edits in `TableView` sync live to `GraphCanvas` and remote sockets.

---

## 7. Edge Cases, Security & Performance Considerations

- **Schema Drift in Saved Views:** If a `SavedView` references a `ConnectionType` or `PersonPropertyDef` that was later deleted, gracefully ignore or flag the stale filter rule with a warning badge rather than crashing or returning zero results silently.
- **Large Matrix Scaling:** An `N × N` DOM table degrades past ~150 people (`22,500` cells). Render the matrix body using either virtualized 2D windowing or a dedicated Canvas 2D renderer with HTML sticky headers so even 500×500 matrices scroll at 60fps.
- **No Tailwind / No MUI:** Keep Table View, Matrix View, and Query Builder 100% styled with CSS Modules + design tokens (`tokens.css`) + Radix UI primitives so Light and Dark themes remain pixel-consistent.

---

## 8. Verification & Acceptance Criteria

- Editing a person's custom property cell in `TableView` updates the database and reflects instantaneously on another collaborator's `GraphCanvas` and `InspectorPanel`.
- Clicking an empty cell `(Alice, Bob)` in `MatrixView` creates a connection that immediately renders in `MatrixView`, `TableView`, and `GraphCanvas`.
- Complex query `(Tag = "Engineering" AND Degree >= 3) OR (Property:role contains "Lead")` filters all three views consistently.
- Saving a View and opening it in another browser restores exact view mode, filters, and camera position, and Presentation Mode smoothly animates across saved views.
