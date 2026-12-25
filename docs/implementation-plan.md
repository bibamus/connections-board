# Connections — Implementation Plan

## 1. Overview & Goals

**Connections** is a real-time collaborative web application for mapping, exploring, and managing graphs of how people are connected.

### Core Capabilities
- **People (Nodes) & Connections (Edges):** Add, edit, inspect, search, filter, and delete people and connections between them, including multiple distinct connections between the same pair of people.
- **Connection Directionality:** Support both **unidirectional** (`A → B`, e.g., *Mentors*, *Reports To*) and **bidirectional** (`A ↔ B`, e.g., *Friends*, *Colleagues*) connections.
- **Extensible Properties & Custom Connection Types:**
  - Every connection always includes a built-in **`description`** property.
  - Users can create, edit, and style custom **Connection Types** (color, stroke style, default directionality) and define a typed **property schema** for each type (text, long text, number, boolean, date, single-select, multi-select, URL).
  - People also support core fields (`name`, `description`, avatar/color, tags) plus extensible custom properties.
- **Real-Time Collaboration:** Multiple users edit the same graph simultaneously; all structural changes, property edits, type definitions, and node movements are immediately visible to all other connected users, accompanied by live presence indicators and cursors.
- **Auto-Sort / Multiple Layout Modes:** One-click automatic graph organization across multiple algorithms (Force-Directed, Hierarchical, Concentric/Radial, Circular, Grid, Clustered) with smooth animated transitions and configurable sort criteria.
- **Interactive Physics Mode:** A toggleable physics engine that activates live spring/repulsion/collision simulation when moving nodes, allowing organic rearrangement while preserving the option for rigid manual placement when disabled.

### Explicit Constraints
- **No Tailwind CSS**
- **No Material UI (MUI)**

---

## 2. Tech Stack & Rationale

| Layer | Choice | Rationale |
| :--- | :--- | :--- |
| **Monorepo** | **pnpm Workspaces** + TypeScript | Clean separation of `apps/web`, `apps/server`, and `packages/shared` with strict end-to-end type safety. |
| **Frontend Framework** | **React 19 + TypeScript + Vite** | Fast dev workflow, mature ecosystem, clean separation between UI panels and imperative Canvas engine. |
| **Styling** | **CSS Modules + Native CSS Custom Properties (Design Tokens)** | Zero Tailwind/MUI dependency; scoped styles, predictable cascade, native theming (light/dark), zero runtime CSS-in-JS overhead. |
| **UI Primitives & Icons** | **Radix UI Primitives** (unstyled) + **Lucide React** | Accessible dialogs, dropdowns, popovers, tabs, and tooltips styled entirely with our own CSS Modules. |
| **Client State** | **Zustand** | Minimal boilerplate; supports transient non-reactive subscriptions so the 60fps Canvas & physics engine don't trigger React re-renders on every animation frame. |
| **Graph Canvas Engine** | **Custom HTML5 Canvas 2D Renderer** | Full control over 60fps interactive physics, parallel curved multi-edges, directional arrowheads, HiDPI rendering, quadtree hit-testing, and live collaborator cursors. |
| **Physics & Layouts** | **`d3-force`** + **`elkjs`** + custom deterministic layouts | `d3-force` drives live drag-activated physics and force layout; `elkjs` handles layered hierarchical layouts cleanly; custom pure-TS layouts handle Circular, Radial, Grid, and Clustered modes. |
| **Backend Server** | **Node.js (LTS) + TypeScript + Fastify + Socket.IO** | Fast HTTP API for initial snapshots/CRUD + Socket.IO for low-latency room-based broadcasts, acknowledgments, and automatic reconnect recovery. |
| **Database & ORM** | **PostgreSQL + Drizzle ORM** | Relational integrity for graphs/people/edges/types combined with PostgreSQL `JSONB` for flexible custom properties and schemas. |
| **Validation & Contracts** | **Zod** (in `packages/shared`) | Single source of truth for API payloads, WebSocket events, and dynamic validation against user-defined property schemas. |
| **Infrastructure & Testing** | **Docker Compose** (PostgreSQL), **Vitest**, **Playwright** | Reproducible local database, fast unit/integration tests, and multi-browser real-time collaboration E2E tests. |

---

## 3. System Architecture

### High-Level Architecture

```mermaid
flowchart LR
    subgraph Clients["Browser Clients (React + Canvas 2D + Zustand)"]
        C1["User A\nUI + Canvas + d3-force"]
        C2["User B\nUI + Canvas + d3-force"]
    end

    subgraph Server["Node.js Server (Fastify + Socket.IO)"]
        API["REST API\nSnapshots, Export/Import, Health"]
        WS["Realtime Gateway\nRooms, Presence, Event Broadcast"]
        VAL["Domain & Schema Validator\nZod + Dynamic Property Validator"]
        REPO["Drizzle Data Layer"]
    end

    subgraph DB["PostgreSQL"]
        PG["graphs, people, connections,\nconnection_types, person_property_defs"]
    end

    C1 <-->|"HTTP + WebSocket (Socket.IO)"| Server
    C2 <-->|"HTTP + WebSocket (Socket.IO)"| Server
    API --> VAL
    WS --> VAL
    VAL --> REPO
    REPO --> PG
```

### Monorepo Directory Structure

```text
connections/
├── docs/
│   └── implementation-plan.md
├── packages/
│   └── shared/
│       └── src/
│           ├── types/           # Graph, Person, Connection, ConnectionType, PropertyDef
│           ├── schemas/         # Zod schemas & dynamic property validator
│           └── events/          # Typed Socket.IO client<->server event contracts
├── apps/
│   ├── server/
│   │   └── src/
│   │       ├── db/              # Drizzle schema, migrations, seed data
│   │       ├── services/        # Graph, Person, Connection, Type business logic
│   │       ├── routes/          # Fastify REST endpoints
│   │       ├── realtime/        # Socket.IO room manager, presence, broadcast handlers
│   │       └── index.ts
│   └── web/
│       └── src/
│           ├── styles/          # tokens.css, reset.css, themes.css, global.css
│           ├── store/           # Zustand stores (graph, selection, UI, presence, physics)
│           ├── realtime/        # Socket.IO client, optimistic sync, reconnect resync
│           ├── engine/          # Graph Canvas 2D renderer, camera, hit-testing
│           │   ├── layouts/     # force, hierarchical, radial, circular, grid, clustered
│           │   └── physics/     # d3-force live simulation controller
│           ├── components/      # Modular UI components + *.module.css
│           └── App.tsx
├── docker-compose.yml           # PostgreSQL for local development
├── package.json
└── pnpm-workspace.yaml
```

---

## 4. Data Model & Dynamic Property System

### Database Schema (PostgreSQL)

1. **`graphs`**
   - `id` (UUID, PK)
   - `slug` (TEXT, unique — shareable URL identifier)
   - `name` (TEXT)
   - `description` (TEXT, default `''`)
   - `revision` (BIGINT, default `0` — monotonic counter incremented on every persisted graph mutation for sync/resync)
   - `created_at`, `updated_at` (TIMESTAMPTZ)

2. **`person_property_defs`** (Workspace-level custom property schema for People)
   - `id` (UUID, PK)
   - `graph_id` (UUID, FK → `graphs.id`, CASCADE)
   - `key` (TEXT — unique per graph, e.g. `role`, `company`, `birthday`)
   - `label` (TEXT)
   - `field_type` (ENUM: `text | longtext | number | boolean | date | select | multiselect | url`)
   - `options` (JSONB — array of allowed values for `select`/`multiselect`)
   - `required` (BOOLEAN, default `false`)
   - `default_value` (JSONB, nullable)
   - `sort_order` (INTEGER)

3. **`people`**
   - `id` (UUID, PK)
   - `graph_id` (UUID, FK → `graphs.id`, CASCADE)
   - `name` (TEXT, not null)
   - `description` (TEXT, default `''` — always available)
   - `avatar_color` (TEXT — hex token)
   - `avatar_url` (TEXT, nullable)
   - `tags` (JSONB — `string[]`)
   - `properties` (JSONB — map of `key -> value` for defined & ad-hoc custom properties)
   - `x` (DOUBLE PRECISION), `y` (DOUBLE PRECISION)
   - `pinned` (BOOLEAN, default `false` — locks position during physics simulation)
   - `created_at`, `updated_at` (TIMESTAMPTZ)

4. **`connection_types`**
   - `id` (UUID, PK)
   - `graph_id` (UUID, FK → `graphs.id`, CASCADE)
   - `name` (TEXT, not null, unique per graph)
   - `description` (TEXT, default `''`)
   - `color` (TEXT — hex color for edge rendering)
   - `line_style` (ENUM: `solid | dashed | dotted`, default `solid`)
   - `default_direction` (ENUM: `unidirectional | bidirectional`, default `bidirectional`)
   - `property_schema` (JSONB — ordered array of `PropertyDefinition` objects)
   - `created_at`, `updated_at` (TIMESTAMPTZ)

5. **`connections`**
   - `id` (UUID, PK)
   - `graph_id` (UUID, FK → `graphs.id`, CASCADE)
   - `source_person_id` (UUID, FK → `people.id`, CASCADE)
   - `target_person_id` (UUID, FK → `people.id`, CASCADE)
   - `type_id` (UUID, FK → `connection_types.id`, RESTRICT or reassign on delete)
   - `direction` (ENUM: `unidirectional | bidirectional`)
   - `description` (TEXT, default `''` — **always available** on every connection)
   - `properties` (JSONB — map of `key -> value` validated against `connection_types.property_schema`)
   - `created_at`, `updated_at` (TIMESTAMPTZ)
   - Check constraint: `source_person_id <> target_person_id` (prevent accidental self-loops unless explicitly desired later).

### Dynamic Property System Details
- **Built-in `description` Guarantee:** `description` is a first-class column on both `connections` and `people`, always rendered at the top of the inspector and never removable by custom schema edits.
- **Supported Custom Property Types:**
  - `text` (single-line string)
  - `longtext` (multi-line text)
  - `number` (numeric value, optional min/max/unit)
  - `boolean` (checkbox/toggle)
  - `date` (ISO date string `YYYY-MM-DD`)
  - `select` / `multiselect` (user-defined option chips)
  - `url` (validated clickable link)
- **Schema Evolution Safety:**
  - Adding a property to a Connection Type immediately renders it in the UI with its `defaultValue` fallback.
  - Removing a property from a Connection Type hides it from the schema form without destructively wiping historical values in `JSONB` (unless explicitly purged), preventing accidental data loss.
  - Deleting a Connection Type that still has existing connections prompts the user to either **reassign** those connections to another type or **delete** them together.
- **Ad-hoc Properties:** In addition to typed schema fields, users can optionally attach quick key-value custom properties to individual people if needed.
- **Starter Connection Types (Seeded for new graphs):**
  - *Friend* (bidirectional, green, properties: `since` [date], `closeness` [number 1–5])
  - *Colleague* (bidirectional, blue, properties: `organization` [text], `stillWorkingTogether` [boolean])
  - *Mentors* (unidirectional, purple, properties: `topic` [text], `active` [boolean])
  - *Family* (bidirectional, amber, properties: `relation` [select: Parent, Sibling, Partner, Relative])

---

## 5. Graph Engine, Auto-Sort Modes & Interactive Physics

### Custom HTML5 Canvas 2D Graph Engine
Built as a dedicated, framework-independent module (`apps/web/src/engine/`):
- **Camera & Navigation:** Smooth pan (drag empty canvas / space+drag / middle-mouse), cursor-anchored zoom (scroll wheel / trackpad pinch), fit-to-screen, zoom-to-selection, and optional minimap.
- **Node Rendering:** Circular avatar nodes with initials/image, colored ring, label below, tag/property indicator dot, pin badge (when pinned), selection halo, and remote collaborator highlight ring.
- **Edge Rendering & Parallel Multi-Edges:**
  - Connections between the same pair of people `(A, B)` are grouped and rendered as evenly spaced quadratic Bézier curves so multiple relationship types never overlap ambiguously.
  - **Unidirectional (`A → B`):** Crisp directional arrowhead pointing to the target node's perimeter; quick "Reverse Direction" action in the inspector.
  - **Bidirectional (`A ↔ B`):** Symmetrical styling (dual subtle arrowheads or undirected styling configurable in view settings) clearly distinct from unidirectional edges.
  - Styled according to `ConnectionType.color` and `ConnectionType.lineStyle` (`solid`, `dashed`, `dotted`), with centered type pill/label (respecting Level-of-Detail when zoomed out).
- **Direct Manipulation:**
  - Dragging a node moves it smoothly (with or without physics).
  - Hovering a node reveals a subtle "connect" handle (or Shift+drag / Connect Tool mode) to draw a new edge directly onto another person, opening a quick-pick popover for connection type & direction.
  - Quadtree spatial indexing ensures fast hover/click/marquee multi-selection even on dense graphs.

### Auto-Sort Modes
Each layout computes target `(x, y)` coordinates and **smoothly animates** nodes to their new positions (~450ms ease-out cubic), then optionally broadcasts the committed layout to collaborators:

1. **Force-Directed (`force`)**
   - Powered by `d3-force` (link attraction, many-body repulsion, collision avoidance, centering).
   - Organically surfaces tightly connected communities and clusters.
2. **Hierarchical / Layered (`hierarchical`)**
   - Powered by `elkjs` (`layered` algorithm), configurable **Top-to-Bottom** or **Left-to-Right**.
   - Prioritizes unidirectional edges to reveal hierarchies (mentorship trees, reporting chains, influence flows) while minimizing edge crossings.
3. **Concentric / Radial (`radial`)**
   - Places a focal person (currently selected node, or highest-degree hub if none selected) at the center, arranging other people in concentric rings by shortest-path **degrees of separation** (1st-degree, 2nd-degree, 3rd-degree, disconnected outer ring).
4. **Circular (`circular`)**
   - Places all people evenly along a circle.
   - Sortable by: **Name (A–Z / Z–A)**, **Connection Count (Degree)**, **Tag / Group**, or any **Custom Property**.
5. **Grid (`grid`)**
   - Arranges people in a clean, evenly spaced matrix.
   - Sortable by: **Name**, **Degree**, **Created Date**, or any **Custom Property**.
6. **Clustered (`clustered`)**
   - Groups people into distinct spatial clusters based on a chosen **Person Property**, **Tag**, or **Dominant Connection Type**, with intra-cluster collision resolution and clear cluster labels on the canvas.

### Interactive Physics Mode
A prominent toggle in the toolbar (**Physics: ON / OFF**) plus an expandable **Physics Settings** popover:
- **When OFF (Manual Mode):**
  - Dragging a node moves only that node; all other nodes remain stationary.
- **When ON (Physics Mode):**
  - Moving/dragging any node activates a live `d3-force` simulation (`alphaTarget(0.3)` while dragging).
  - The dragged node is fixed to the pointer (`fx`, `fy`), dynamically pulling connected neighbors via spring links and pushing nearby nodes apart via repulsion + collision forces.
  - On release, `fx`/`fy` are cleared (unless the node is **Pinned**), `alphaTarget` returns to `0`, and the graph settles smoothly to rest before halting the animation loop to save CPU/battery.
  - **Node Pinning:** Users can pin/unpin specific people (context menu or inspector) so they act as anchors while other nodes react around them.
  - **Tunable Parameters:** Repulsion strength, ideal link distance, collision radius, and damping/friction (with a "Reset Defaults" button).
  - **Optional Continuous Simulation Mode:** Sub-toggle to either run physics *only when moving/adding nodes* (default, calm UX) or *continuously*.

---

## 6. Real-Time Collaboration Architecture

### Workspace Rooms & Identity
- Each graph has a unique shareable URL (`/g/:slug`). Opening the link joins that graph's Socket.IO room immediately.
- **Lightweight Collaborator Identity (MVP):** On first visit, users pick a display name (or receive a friendly random alias + color) stored in `localStorage`, enabling instant frictionless collaboration across tabs, browsers, and devices without blocking on account creation.

### Synchronization Protocol
1. **Initial Hydration:** Client fetches full graph snapshot (`GET /api/graphs/:slug`) containing `revision`, `people`, `connections`, `connectionTypes`, and `personPropertyDefs`, then joins Socket.IO room `graph:<id>`.
2. **Authoritative Mutations with Optimistic UI:**
   - Client applies edits optimistically with a temporary client operation ID (`opId`) and emits a typed Socket.IO event with acknowledgment.
   - Server validates payload (including dynamic property schema validation), persists to PostgreSQL inside a transaction, increments `graphs.revision`, and broadcasts the canonical event + new `revision` to all room members.
   - If validation fails, the server returns an error ack and the client cleanly rolls back the optimistic change and displays a toast.
3. **Reconnect & Gap Recovery:**
   - Clients track `lastAppliedRevision`. On WebSocket reconnect or if an incoming event skips a revision number, the client automatically fetches a fresh snapshot to guarantee zero state drift.

### Real-Time Event Catalog
- **Persisted State Events (broadcast with `revision`):**
  - `person:created`, `person:updated`, `person:deleted`
  - `nodes:positions_committed` (batched array of `{ id, x, y, pinned? }` — used after node drag drop, physics settle, or auto-sort layout)
  - `connection:created`, `connection:updated`, `connection:deleted`
  - `connection_type:created`, `connection_type:updated`, `connection_type:deleted`
  - `person_property_def:created`, `person_property_def:updated`, `person_property_def:deleted`
  - `graph:updated`
- **Ephemeral Presence Events (not stored in DB, throttled ~20–30 Hz):**
  - `presence:roster` (list of connected users, names, colors, current selection)
  - `presence:cursor` (world-space `(x, y)` cursor position)
  - `presence:selection` (selected person/connection IDs)
  - `presence:nodes_moving` (throttled live `(x, y)` stream during active drag or live physics simulation so collaborators watch nodes move smoothly in real time without writing every frame to PostgreSQL)

### Concurrency & Conflict Handling
- **Field-Level Patching:** Updates send only modified fields (e.g., changing a person's `name` won't overwrite a teammate's concurrent edit to `description` or a custom property).
- **Drag Ownership:** While User A is dragging a node, collaborators see User A's badge on that node; incoming ephemeral drag streams smoothly interpolate remote motion, and final settled coordinates are committed in one atomic `nodes:positions_committed` batch.

---

## 7. UI/UX Design & Styling Strategy (No Tailwind / No MUI)

### CSS Architecture
- **Design Tokens (`apps/web/src/styles/tokens.css`):**
  - Semantic CSS variables for surfaces (`--bg-canvas`, `--bg-panel`, `--bg-elevated`), borders, typography scale, spacing scale (`4px` base), radii, elevation shadows, z-index layers, and status accents.
  - Built-in **Light & Dark theme** support via `[data-theme="dark"]` token overrides.
- **Component Styles:** Co-located `ComponentName.module.css` files using modern standard CSS (Flexbox, CSS Grid, logical properties, smooth transitions).
- **Headless Primitives:** Radix UI (`Dialog`, `Popover`, `Select`, `Tabs`, `Tooltip`, `Switch`, `DropdownMenu`) for full keyboard navigation and ARIA compliance, styled 100% via CSS Modules.

### Application Layout & Key Panels
1. **Top Header Bar:**
   - Graph title (inline editable) & share link button.
   - Search & Filter input (filter canvas by person name, tag, connection type, or property values—non-matching elements dim smoothly).
   - Collaborator presence avatars (showing active online users).
   - Theme toggle (Light/Dark) & Graph menu (Create new graph, Export/Import JSON).
2. **Floating Canvas Toolbar:**
   - Mode tools: Select/Pan, Add Person, Draw Connection.
   - **Auto-Sort Selector:** Dropdown to pick layout mode (`Force`, `Hierarchical`, `Radial`, `Circular`, `Grid`, `Clustered`), sort criteria, and trigger animated layout.
   - **Physics Toggle:** Prominent ON/OFF pill button + gear popover for physics settings.
   - Zoom controls (`+`, `-`, Fit to Screen).
3. **Right Collapsible Inspector Panel:**
   - **When a Person is selected:** Name, avatar color, description, tags, pin toggle, dynamic custom properties, quick-list of their incoming/outgoing/bidirectional connections, and "Add Connection" button.
   - **When a Connection is selected:** Source ↔/→ Target header with quick "Reverse Direction" and "Bidirectional/Unidirectional" toggle, Connection Type selector, always-visible **Description** field, and dynamically rendered **Type Properties** form.
   - **When nothing is selected:** Graph overview, quick stats (people/connections count), and Legend of Connection Types (clickable to filter/highlight).
4. **Schema & Connection Types Manager (Modal/Drawer):**
   - **Connection Types Tab:** Create/edit/delete types; pick color, line style, default direction; manage ordered custom properties (add/edit/reorder/delete fields while displaying the locked built-in `description` field).
   - **People Properties Tab:** Define custom workspace-wide properties for people (same intuitive property builder).

---

## 8. Phased Implementation Roadmap

### Phase 1: Project Scaffolding, Monorepo & Database Foundation
- Initialize pnpm monorepo (`apps/web`, `apps/server`, `packages/shared`) with TypeScript, ESLint, Prettier, and Vitest configs.
- Add `docker-compose.yml` for PostgreSQL and set up Drizzle ORM schema + initial migrations + starter seed logic.
- Define shared domain types, Zod schemas, and Socket.IO event contracts in `packages/shared`.
- Implement the dynamic property validator (validating `JSONB` property bags against `PropertyDefinition[]`).

### Phase 2: Backend REST API & Persistence
- Set up Fastify server with structured logging, CORS, and error handling.
- Implement full CRUD service layer + REST routes for:
  - Graphs (create, get full snapshot by slug, update metadata, export/import JSON).
  - People (create, patch, batch position update, delete).
  - Connection Types (create, update schema/style, delete with reassign/cascade option).
  - Connections (create, patch, direction flip, delete — enforcing dynamic schema validation).
  - Person Property Definitions (create, update, reorder, delete).
- Write Vitest unit & integration tests for schema validation and CRUD services.

### Phase 3: Real-Time Collaboration Engine
- Attach Socket.IO to the Fastify server with room management (`graph:<id>`).
- Implement typed handlers for all persisted mutation events (transactionally incrementing `graphs.revision` and broadcasting).
- Implement ephemeral presence system (join/leave roster, throttled cursors, active selection, live `nodes_moving` broadcast).
- Build client-side `realtime/` manager with optimistic updates, error rollback, and automatic revision-gap resync on reconnect.

### Phase 4: Interactive Graph Canvas & Core CRUD UI
- Create CSS design system (`tokens.css`, `themes.css`, `reset.css`) and base UI components (Button, Input, Select, Modal, Panel, Toast — pure CSS Modules + Radix UI).
- Build the HTML5 Canvas 2D Graph Engine:
  - Camera pan/zoom, HiDPI scaling, quadtree hit-testing.
  - Node rendering, curved parallel multi-edges, unidirectional vs. bidirectional arrowheads, edge labels.
  - Dragging nodes, marquee selection, interactive edge-drawing tool, and remote collaborator cursors/selection overlays.
- Build the Top Header, Floating Toolbar, and Right Inspector Panel for adding/editing/deleting People and Connections.

### Phase 5: Connection Types & Dynamic Property Builders
- Build the **Connection Types Manager** UI (create/edit/delete types, visual style picker, default directionality, interactive property schema editor showing built-in `description` + custom fields).
- Build the **People Properties Manager** UI for workspace-level person properties + ad-hoc property support.
- Build the dynamic form renderer used inside both the Person Inspector and Connection Inspector for all supported field types (`text`, `longtext`, `number`, `boolean`, `date`, `select`, `multiselect`, `url`).
- Verify instant real-time propagation when User A modifies a Connection Type schema while User B is viewing/editing a connection of that type.

### Phase 6: Auto-Sort Layout Modes & Interactive Physics Mode
- Implement all 6 layout engines under `apps/web/src/engine/layouts/`:
  - `force` (`d3-force`)
  - `hierarchical` (`elkjs`)
  - `radial` (BFS degrees of separation from focal node)
  - `circular` (configurable sort order)
  - `grid` (configurable sort order)
  - `clustered` (group by property/tag/type)
- Implement smooth interpolated position transitions and collaborative layout commit.
- Implement the interactive **Physics Controller** (`d3-force` live simulation):
  - Toolbar toggle (ON/OFF), drag-activated simulation, node pinning, tunable parameters popover.
  - Throttled live `presence:nodes_moving` streaming while physics runs + atomic `nodes:positions_committed` on settle.

### Phase 7: Search, Filtering, Polish & Automated Verification
- Implement real-time search & multi-criteria filtering (by text, tags, connection types, directionality, custom property values) with canvas focus/dimming.
- Add keyboard shortcuts (`Delete`, `Escape`, `Space` pan, `Cmd/Ctrl+K` quick search, `F` fit to screen, `P` toggle physics) and context menus.
- Add JSON Export / Import for backing up or sharing graphs.
- Add Playwright E2E test suite verifying multi-client real-time sync, custom connection type creation, auto-sort modes, and physics mode interactions.

---

## 9. Testing & Verification Strategy

- **Unit Tests (Vitest):**
  - Dynamic property validator (required fields, type coercion/rejection, select options, built-in `description` preservation).
  - Pure layout algorithms (deterministic coordinates, zero `NaN` values, disconnected components handling, circular/grid sorting correctness).
  - Parallel multi-edge curve offset math and hit-testing geometry.
- **Backend Integration Tests (Vitest + PostgreSQL):**
  - Full CRUD lifecycle, revision monotonicity, cascading deletes, and connection-type reassignment.
  - Multi-socket tests confirming broadcasts reach all room clients and reconnects recover missed revisions.
- **End-to-End Tests (Playwright):**
  - Open two independent browser contexts on the same graph URL:
    - Add a person & unidirectional connection in Context A → verify immediate appearance in Context B.
    - Create a custom Connection Type with new properties in Context A → verify Context B can immediately create a connection using that type and fill in both `description` and the custom properties.
    - Toggle Physics Mode ON, drag a connected node in Context A → verify neighbors react organically and final positions sync to Context B.
    - Switch across Auto-Sort modes (Force, Hierarchical, Radial, Circular, Grid, Clustered) → verify clean layout transitions without errors.

---

## 10. Confirmed Scope Decisions & Post-MVP Roadmap

### Confirmed Decisions
1. **Authentication / Access Model (MVP):** No user accounts for now — frictionless shareable graph rooms with customizable display name & collaborator color. Full user accounts, authentication, and workspace permissions are scheduled as **Post-MVP Phase 1**.
2. **Multiple Graphs:** Supported from day one via shareable URLs (`/g/:slug`) with a Graph Home / Switcher view to create, open, rename, or delete graphs.
3. **Auto-Sort Sync Scope:** Running an Auto-Sort layout broadcasts and commits the newly computed positions to all collaborators by default (with optional local-only preview).

### Post-MVP Phase 1 (Planned Next)
- User accounts (passwordless email magic-link login with 30-day sessions), workspace ownership, and role-based permissions (viewer/editor/owner) per graph.
