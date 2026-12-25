# Connections — Big Features Roadmap & Status Tracker

> **Purpose:** Central index, architectural roadmap, and live status tracker for major post-MVP features planned for **Connections**.  
> Each major feature has its own detailed design and implementation checklist in a dedicated Markdown file linked below.

---

## Master Feature Status Dashboard

| ID | Feature | Status | Priority | Effort | Milestone | Dependencies | Checklist Progress | Owner |
| :--- | :--- | :---: | :---: | :---: | :--- | :--- | :---: | :--- |
| `FEAT-01` | [User Accounts, Auth & Role-Based Permissions](./01-auth-accounts-and-permissions.md) | ✅ `Done` | `P0` | `XL` | M1 — Foundations | None | `17 / 17` | _Implemented_ |
| `FEAT-02` | [Version History, Collaborative Undo/Redo & Snapshots](./02-version-history-undo-and-audit-log.md) | ✅ `Done` | `P0` | `L` | M1 — Foundations | Soft: `FEAT-01` | `15 / 15` | _Implemented_ |
| `FEAT-03` | [Graph Analytics, Pathfinding & Network Insights](./03-graph-analytics-and-pathfinding.md) | ✅ `Done` | `P1` | `L` | M2 — Power Workflows | None | `14 / 14` | _Implemented_ |
| `FEAT-04` | [Canvas Power Tools: Multi-Select, Groups, Minimap & Media](./04-canvas-power-tools-groups-and-media.md) | ⏸️ `Deferred` | `P1` | `XL` | M2 — Power Workflows | None | `0 / 16` | _Unassigned_ |
| `FEAT-05` | [Multi-View Workspace: Table, Matrix, Saved Views & Queries](./05-multi-view-workspace-and-saved-views.md) | ⏸️ `Deferred` | `P1` | `L` | M2 — Power Workflows | Soft: `FEAT-03`, `FEAT-04` | `0 / 12` | _Unassigned_ |
| `FEAT-06` | [Temporal Graphs & Animated Timeline Playback](./06-temporal-graphs-and-timeline.md) | ⏸️ `Deferred` | `P2` | `L` | M3 — Temporal & Collab | None | `0 / 10` | _Unassigned_ |
| `FEAT-07` | [Comments, Threads, @Mentions & Live Activity Feed](./07-comments-annotations-and-activity.md) | ✅ `Done` | `P2` | `M` | M3 — Temporal & Collab | `FEAT-01`, `FEAT-02` | `14 / 14` | _Implemented_ |
| `FEAT-08` | [Rich Import/Export, Templates, Embeds & Developer API](./08-import-export-templates-and-api.md) | ⏸️ `Deferred` | `P2` | `L` | M4 — Ecosystem & Scale | `FEAT-01` | `0 / 14` | _Unassigned_ |
| `FEAT-09` | [Scale, Performance Engine & Offline-First Resilience](./09-scale-performance-and-offline-resilience.md) | ⏸️ `Deferred` | `P1` | `XL` | M4 — Ecosystem & Scale | Soft: `FEAT-02` | `0 / 14` | _Unassigned_ |

**Overall Roadmap Progress:** `4 / 4` active features completed (`5` deferred; `60 / 60` active checklist items done, `60 / 126` total)

---

## Status Legend & Tracking Workflow

Use the following statuses consistently in both this table and each feature document's top metadata table:

| Badge | Status | Meaning |
| :---: | :--- | :--- |
| ⬜ | `Planned` | Scoped and approved for the roadmap; implementation has not started. |
| 📝 | `Designing` | Active technical design, schema prototyping, or UI wireframing underway. |
| 🚧 | `In Progress` | Active development in progress; checklist items are being checked off. |
| 👀 | `In Review` | Implementation complete; under code review, QA, or Playwright verification. |
| ⛔ | `Blocked` | Waiting on a dependency or architectural decision (note blocker in the log below). |
| ✅ | `Done` | Merged, verified against all acceptance criteria, and shipped. |
| ⏸️ | `Deferred` | Intentionally deprioritized for a later release. |

### How to Keep Status Updated
1. While working on a feature, check off sub-tasks (`- [x]`) in its individual feature file (`docs/features/0X-*.md`).
2. Update the feature's top metadata `Status` field and mirror the `Status`, `Checklist Progress`, and `Owner` columns in the **Master Feature Status Dashboard** above.
3. Add a brief dated entry to the **Status Update Log** at the bottom of this file whenever a feature changes status or reaches a major milestone.

---

## Feature Dependency & Milestone Overview

```mermaid
flowchart LR
    subgraph M1["M1: Multi-User Foundations"]
        F1["FEAT-01\nAuth & Permissions"]
        F2["FEAT-02\nHistory & Undo/Redo"]
    end

    subgraph M2["M2: Intelligence & Power Workflows"]
        F3["FEAT-03\nGraph Analytics"]
        F4["FEAT-04\nCanvas Power Tools"]
        F5["FEAT-05\nMulti-View & Queries"]
    end

    subgraph M3["M3: Temporal & Deep Collaboration"]
        F6["FEAT-06\nTimeline & Playback"]
        F7["FEAT-07\nComments & Activity"]
    end

    subgraph M4["M4: Ecosystem, Publishing & Scale"]
        F8["FEAT-08\nExport, Templates & API"]
        F9["FEAT-09\nScale & Offline Sync"]
    end

    F1 -.-> F2
    F1 --> F7
    F2 --> F7
    F1 --> F8
    F2 -.-> F9
    F3 -.-> F5
    F4 -.-> F5
    F3 -.-> F9
```

*(Solid arrows = hard dependencies; dashed arrows = soft synergies that enhance the feature but do not block starting it.)*

### Milestone Goals

- **M1 — Multi-User Foundations (`FEAT-01`, `FEAT-02`):** Make **Connections** safe for real teams and sensitive relationship maps with authentication, RBAC permissions, collaborative Undo/Redo, and full version history.
- **M2 — Intelligence & Power Workflows (`FEAT-03`, `FEAT-04`, `FEAT-05`):** Transform the workspace from a basic node-link editor into a deep analysis and bulk-authoring tool with pathfinding, centrality, multi-select, visual groups, avatars, Table/Matrix views, advanced queries, and Saved Views.
- **M3 — Temporal & Deep Collaboration (`FEAT-06`, `FEAT-07`):** Add the dimension of time (relationship lifespans & animated playback) alongside asynchronous team collaboration (threaded comments, `@mentions`, and live activity feed).
- **M4 — Ecosystem, Publishing & Scale (`FEAT-08`, `FEAT-09`):** Unlock data portability (SVG/PNG/PDF, CSV/GraphML/GEXF merge import, templates, embeds, webhooks/API) and harden the engine for 5,000+ nodes, multi-instance scaling, and offline editing.

---

## Shared Architectural Guardrails

Every feature in this roadmap MUST adhere to the core constraints established in [docs/implementation-plan.md](../implementation-plan.md):

1. **Styling Constraint:** Pure **CSS Modules** + native CSS Custom Properties (`apps/web/src/styles/tokens.css`, supporting both Light & Dark themes) + unstyled **Radix UI Primitives** + **Lucide React**. **No Tailwind CSS and no Material UI (MUI).**
2. **Real-Time First:** All persisted graph mutations flow through typed Socket.IO contracts (`packages/shared/src/events/socket.ts`) and Fastify REST routes (`apps/server/src/routes/api.ts`) with monotonic `graphs.revision` updates and reconnect recovery.
3. **Single Source of Truth Validation:** All request/event payloads and custom property schemas are validated with **Zod** in `packages/shared`.
4. **Dual Database Compatibility:** All Drizzle ORM schemas and SQL migrations (`apps/server/src/db/schema.ts`) must remain compatible with both zero-config embedded **PGlite** (`@electric-sql/pglite`) for local dev and production **PostgreSQL**.
5. **60fps Canvas Architecture:** Keep imperative rendering, hit-testing, layout transitions, and physics decoupled from React component re-renders via Zustand transient reads and refs.

---

## Status Update Log

| Date | Feature | Change | Notes |
| :--- | :--- | :--- | :--- |
| 2026-12-25 | All (`FEAT-01`–`FEAT-09`) | Initialized roadmap | Created detailed feature specs (`01`–`09`) and master status tracker. |
| 2026-12-25 | `FEAT-01` | Updated auth spec | Switched login method to passwordless email magic links only with 30-day sessions. |
| 2026-12-25 | `FEAT-01` | Implemented (`17 / 17`) | Shipped passwordless magic-link auth, 30-day sessions, RBAC, ShareModal, Workspaces, and full test coverage. |
| 2026-12-25 | `FEAT-03` | Implemented (`14 / 14`) | Shipped Graph Analytics & Pathfinding engine (BFS/Dijkstra/Yen K-shortest paths, Degree/Betweenness/Harmonic Closeness/PageRank, Louvain communities + convex hulls, Tarjan bridges/articulation points, Ego-Network focus, duplicate detector, variable-radius Canvas 2D rendering, AnalyticsPanel, and benchmark unit tests). |
| 2026-12-25 | `FEAT-02` | Implemented (`15 / 15`) | Shipped Version History, Collaborative Per-User Undo/Redo (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`), append-only `graph_events` + keyframed `graph_snapshots`, `HistoryService` with conflict-safe inverse execution, non-destructive Restore & Branching, `HistoryDrawer`, `HistoryPreviewBanner`, Canvas visual diff overlay, and full unit/integration test coverage. |
| 2026-12-25 | `FEAT-04`, `FEAT-05`, `FEAT-06`, `FEAT-08`, `FEAT-09` | Deferred | Marked as `Deferred` for later; `FEAT-07` remains `Planned`. |
| 2026-12-25 | `FEAT-07` | Implemented (`14 / 14`) | Shipped anchored Comment Threads (person, connection, draggable canvas pins), `@mention` & `#person` autocomplete and server-verified notifications over personal `user:<userId>` Socket.IO rooms, emoji reactions, resolve/reopen workflow, unified Comments & Activity Feed drawer, `NotificationBell`, inline Inspector comments, cascade cleanup, and full integration/multi-socket tests. |
