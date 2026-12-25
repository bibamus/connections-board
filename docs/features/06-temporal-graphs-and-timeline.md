# Feature 06: Temporal Graphs & Animated Timeline Playback

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-06` |
| **Status** | ⏸️ `Deferred` |
| **Priority** | `P2 — Medium` |
| **Effort** | `L` |
| **Milestone** | `M3 — Temporal & Deep Collaboration` |
| **Dependencies** | None (pairs well with `FEAT-05` Saved Views and `FEAT-03` Analytics over time) |
| **Summary Tracker** | [Feature Roadmap & Status Tracker](./README.md) |

---

## 1. Problem Statement & Goals

Real-world human relationships are rarely static: colleagues join and leave companies, mentorships begin and graduate, friendships evolve over decades, and characters meet across chapters of a story. Right now, **Connections** already supports `date` custom properties (e.g., seeded *Friend* has `since: date`), but the canvas always renders all people and connections simultaneously regardless of time.

This feature introduces first-class **Temporal Graph Modeling & Playback**:
- **Time Bounds on People & Connections:** Optional `validFrom` / `validTo` (or binding to existing `date` custom properties like `since` or `joinedAt`).
- **Interactive Timeline Scrubber:** Docked bottom timeline bar showing relationship density histograms, milestones, and a draggable playhead (single point-in-time or sliding date range window).
- **Animated Playback:** Press **Play** to watch the network organically grow, connect, and shift over time (with smooth node/edge fade-in/out and optional live physics reaction!).
- **Temporal Comparison Mode:** Compare two dates side-by-side or as a diff overlay (*"Show who joined or disconnected between 2023 and 2026"*).

---

## 2. User Stories & UX Flows

1. **Enabling Timeline Mode:**
   - Toggle **Timeline** in `CanvasToolbar` (or `HeaderBar`).
   - If the graph has no explicit temporal bounds yet, offer a one-click **"Auto-Map Date Properties"** helper (e.g., *"Use `since` from Friend as Start Date, or use `createdAt`"*).
2. **Setting Lifespans in Inspector:**
   - Both `PersonInspector` and `ConnectionInspector` gain a collapsible **Timeframe** section with `Start Date` (`validFrom`) and `End Date` (`validTo`, empty = ongoing).
   - Also supports custom non-calendar scales (e.g., numeric **Timeline Units** like *"Chapter 1 – Chapter 24"* or *"Phase 1 – Phase 5"* for storytelling and project roadmaps!).
3. **Timeline Scrubber & Controls:**
   - Bottom docked bar with:
     - Play / Pause button, playback speed (`0.5×`, `1×`, `2×`, `5×`), and Loop toggle.
     - Mode switch: **Cumulative** (`<= T`), **Active at T** (`validFrom <= T <= validTo`), or **Window Range** (`[T1, T2]`).
     - Mini sparkline histogram showing how many connections start/end along the timeline.
     - **Timeline Milestones:** Named vertical markers (e.g., *"Series A"*, *"Team Reorg"*) clickable to snap the playhead.
4. **Canvas Temporal Rendering:**
   - Nodes/edges entering the current time window smoothly fade/scale in with a subtle highlight pulse; expired connections either hide completely or render as faint dashed "past" ghost lines (user toggle: **Show Past Connections**).
   - Optional **"Live Physics on Playback"** mode lets newly appearing connections gently pull newly linked people closer together as time advances (preview-only unless committed).
5. **Temporal Metrics Sparklines (`FEAT-03` synergy):**
   - Display how total people, active connections, and graph density evolved across the timeline.

---

## 3. Data Model & Schema Changes

Additions to `apps/server/src/db/schema.ts`:

- **`graphs` table update:**
  - Add `timelineConfig` (JSONB, nullable — `{ enabled: boolean; scale: 'date' | 'numeric'; unitLabel?: string; defaultStartPropKey?: string; defaultEndPropKey?: string; milestones: Array<{ id: string; label: string; value: string | number; color: string }> }`).
- **`people` table update:**
  - Add `validFrom` (TEXT, nullable — ISO date `'YYYY-MM-DD'` or numeric string matching graph scale).
  - Add `validTo` (TEXT, nullable).
- **`connections` table update:**
  - Add `validFrom` (TEXT, nullable).
  - Add `validTo` (TEXT, nullable).

Shared types in `packages/shared/src/types/domain.ts`:
- `TimelineScale = 'date' | 'numeric'`
- `TimelineMilestone`, `TimelineConfig`
- Extend `GraphSnapshot`, `Person`, `Connection` with temporal fields and update Zod patch schemas (`updatePersonSchema`, `updateConnectionSchema`, `updateGraphSchema`).

---

## 4. API & Real-Time Contract Changes

- Existing `person:update`, `connection:update`, and `graph:update` REST + Socket.IO endpoints carry the new optional `validFrom`, `validTo`, and `timelineConfig` fields automatically — minimal API surface bloat!
- Optional ephemeral `presence:timeline_cursor` event if a presenter wants collaborators to watch synchronized playback.

---

## 5. Frontend Architecture & Key Modules

- **`apps/web/src/engine/temporal.ts`:**
  - Pure temporal evaluation engine: resolves effective `(start, end)` for each person/connection (explicit `validFrom`/`validTo` → fallback mapped `date` property → undated behavior toggle).
  - Computes timeline bounds `[minT, maxT]`, activity histogram buckets, and per-entity visibility state (`'hidden' | 'entering' | 'active' | 'past'`).
- **`apps/web/src/store/timelineStore.ts`:**
  - Manages `timelineOpen`, `isPlaying`, `playbackSpeed`, `mode` (`cumulative` | `active` | `window`), `playhead`, `windowRange`, `showUndated`, `showPastAsGhost`, and `compareTarget`.
- **`apps/web/src/components/TimelineBar.tsx` (+ `.module.css`):**
  - Docked bottom control bar with SVG histogram, draggable scrubber/range handles, milestone pins, date/unit readout, play/pause/speed controls, and settings popover (Radix Popover + CSS Modules).
- **`apps/web/src/engine/GraphCanvas.tsx`:**
  - Apply temporal visibility & alpha fade/pulse transitions during the animation frame loop without mutating persisted graph state.

---

## 6. Implementation Checklist

### Shared & Database
- [ ] Add `TimelineConfig`, `TimelineMilestone`, and `validFrom` / `validTo` fields to `packages/shared` types & Zod schemas (including validation that `validTo >= validFrom`).
- [ ] Add columns to `graphs`, `people`, and `connections` in `apps/server/src/db/schema.ts` + migration.

### Backend
- [ ] Persist and return `validFrom`, `validTo`, and `timelineConfig` across `GraphService` snapshot, CRUD, and JSON export/import.

### Frontend
- [ ] Implement `apps/web/src/engine/temporal.ts` (date & numeric scale support, property fallback mapping, histogram bucketing, diff between two timestamps).
- [ ] Create `timelineStore` with `requestAnimationFrame` playback loop.
- [ ] Build `TimelineBar` component with interactive scrubber, dual-thumb range mode, histogram, and milestone editor.
- [ ] Add collapsible **Timeframe** inputs to `PersonInspector` and `ConnectionInspector`.
- [ ] Integrate temporal visibility, smooth enter/exit opacity transitions, and past-connection ghost styling into `GraphCanvas`.

### Testing & Verification
- [ ] Unit tests for `temporal.ts` (edge cases: open-ended intervals, undated entities, single-day intervals, numeric scales, `validTo < validFrom` rejection).
- [ ] UI test verifying scrubbing updates visible nodes/edges smoothly and toggling Timeline OFF restores the full unfiltered graph cleanly.

---

## 7. Edge Cases, Security & Performance Considerations

- **Undated Entities:** Many graphs will have a mix of dated and undated people/connections. Provide an explicit toggle (**"Always show undated items"** vs **"Hide undated"**) so users aren't surprised when items disappear.
- **Connection vs. Person Bounds:** If a connection is active at `T`, ensure both endpoint people are visibly rendered (even if one person's own `validFrom` is slightly later or missing) to avoid floating dangling edges.
- **60fps Scrubbing:** Pre-parse ISO dates into numeric timestamps once per `graph.revision` so scrubbing the playhead evaluates visibility in `< 0.5ms` per frame.

---

## 8. Verification & Acceptance Criteria

- Users can set `validFrom`/`validTo` on people and connections (or map existing `date` custom properties) and scrub smoothly across the entire timeline.
- Playback animates nodes and connections appearing/expiring at configurable speed with zero React re-render jank.
- Both calendar dates (`YYYY-MM-DD`) and numeric timelines (e.g., Chapters `1–20`) work seamlessly.
- Exported/imported graphs preserve all temporal bounds and timeline milestones.
