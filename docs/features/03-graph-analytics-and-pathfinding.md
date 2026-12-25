# Feature 03: Graph Analytics, Pathfinding & Network Insights

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-03` |
| **Status** | `Planned` |
| **Priority** | `P1 — High` |
| **Effort** | `L` |
| **Milestone** | `M2 — Intelligence & Power Workflows` |
| **Dependencies** | None (benefits from `FEAT-09` Web Worker offloading on very large graphs) |
| **Summary Tracker** | [Feature Roadmap & Status Tracker](./README.md) |

---

## 1. Problem Statement & Goals

Mapping people and connections is only half the value; users also want to **answer structural questions** about their network:
- *"How is Maya connected to Carlos, and what is the shortest introduction chain?"*
- *"Who are the key bridges/connectors between two departments?"*
- *"Which tight-knit communities exist naturally in this graph?"*
- *"Who is isolated (0 connections) or only connected via a single fragile link?"*

Currently, **Connections** only shows raw people/connection counts in the overview (`InspectorPanel.tsx`). This feature adds an interactive **Analytics & Pathfinding Engine** directly integrated with the Canvas 2D renderer.

---

## 2. User Stories & UX Flows

1. **Shortest Path & All-Paths Finder:**
   - Accessible from the toolbar ("Find Path" button or `Cmd/Ctrl+Shift+P`), or via right-clicking a person → *"Find path from here..."*.
   - Pick **Person A** and **Person B**, plus options:
     - Respect edge directionality (`Follow arrows only` vs `Ignore direction`).
     - Filter allowed Connection Types (e.g., *"only via Colleague or Mentors"*).
     - Optional weight property (e.g., numeric `closeness` or `strength` custom property).
   - Displays shortest path length (**N degrees of separation**), interactive path breadcrumbs (`Maya → Priya → Carlos`), alternative paths (top K shortest paths), and highlights the path vividly on the canvas while dimming the rest of the graph.
2. **Ego-Network / N-Hop Focus Mode:**
   - From any selected person in `InspectorPanel`, toggle **"Focus Neighborhood"** with a hop slider (`1 hop`, `2 hops`, `3 hops`) and direction toggle (`All`, `Incoming`, `Outgoing`).
   - Non-neighbor nodes dim or hide cleanly; optionally trigger Radial layout centered on that person.
3. **Centrality & Importance Metrics:**
   - **Analytics Panel** (tab/drawer) computes and ranks people by:
     - **Degree Centrality** (total, in-degree, out-degree).
     - **Betweenness Centrality** (identifies *brokers / bridges* whose removal splits communities).
     - **Closeness Centrality** (who can reach everyone else in the fewest hops).
     - **PageRank / Influence** (weighted by directional links and neighbor importance).
   - **Visual Canvas Encoding:** One-click toggles to:
     - **Scale node radius** by selected metric (e.g., hubs appear noticeably larger).
     - **Heat-map color ring** by metric score (low → high gradient).
4. **Automatic Community Detection:**
   - Run **Louvain / Label Propagation** community detection in the browser.
   - Visually tint detected communities with subtle translucent hulls/halos on the canvas, display community summary cards, and offer one-click **"Apply as Tags"** or **"Cluster Layout by Detected Community"**.
5. **Network Health & Summary Dashboard:**
   - Connected components count, graph density, average path length, diameter, articulation points (single points of failure), isolated people list (clickable to jump/focus), and potential duplicate people (fuzzy name similarity check).

---

## 3. Data Model & Schema Changes

Most analytics are computed client-side deterministically from `GraphSnapshot` (zero server round-trip, instant feedback, works offline!). Optional persistence additions:
- **No mandatory DB schema changes** for core analytics.
- Optional integration with `FEAT-05` (`saved_views`) so users can persist an analytics visual encoding (e.g., *"Betweenness Heatmap View"*) or active Ego-Network filter.

Shared type additions in `packages/shared/src/types/analytics.ts`:
- `PathQueryOptions` (`sourceId`, `targetId`, `directed`, `allowedTypeIds`, `weightPropertyKey`, `maxPaths`)
- `PathResult` (`nodeIds`, `edgeIds`, `hops`, `totalWeight`)
- `CentralityMetric = 'degree' | 'inDegree' | 'outDegree' | 'betweenness' | 'closeness' | 'pagerank'`
- `NodeMetricScores`, `CommunityResult`, `GraphHealthSummary`

---

## 4. API & Real-Time Contract Changes

- **Zero mandatory backend endpoints** — pure TypeScript graph algorithms run in `packages/shared/src/analytics/` (or `apps/web/src/engine/analytics/`) and can be shared with server-side scripts or API exports (`FEAT-08`).
- **Collaborative Path/Focus Sharing (Optional Ephemeral Event):**
  - Add optional `presence:spotlight` Socket.IO event or shareable URL query params (`?path=idA,idB&metric=betweenness`) so collaborators can jump straight to the same analytical view.

---

## 5. Frontend Architecture & Key Modules

- **`apps/web/src/engine/analytics/`** (pure, side-effect-free TypeScript algorithms):
  - `adjacency.ts`: Fast adjacency list builder respecting `ConnectionDirection` (`unidirectional` vs `bidirectional`), active filters, and multi-edges.
  - `pathfinding.ts`: BFS shortest path, Dijkstra weighted shortest path, and Yen's K-shortest paths algorithm.
  - `centrality.ts`: Degree, Brandes' Betweenness Centrality, Closeness Centrality, and iterative PageRank.
  - `communities.ts`: Louvain modularity optimization + connected components + Tarjan's articulation points / bridges.
  - `duplicates.ts`: Normalized Levenshtein / token-overlap duplicate person detector.
- **`apps/web/src/store/analyticsStore.ts`:** Holds active pathfinding query/results, ego-network state (`centerPersonId`, `hops`, `direction`), active visual encoding (`sizeByMetric`, `colorByMetric`, `showCommunityHulls`), and cached metric results invalidated when `graph.revision` changes.
- **`apps/web/src/components/AnalyticsPanel.tsx`:** Radix Tabs (`Overview`, `Pathfinder`, `Rankings`, `Communities`, `Health`) styled with CSS Modules.
- **`apps/web/src/engine/GraphCanvas.tsx`:**
  - Read `analyticsStore` in the render loop:
    - Variable node radius (`NODE_RADIUS * lerp(0.8, 1.85, normalizedScore)`).
    - Animated directional flow dashes along highlighted shortest-path edges.
    - Translucent convex-hull / metaball community overlays with community labels.
    - Ego-network hop ring badges (`1°`, `2°`).

---

## 6. Implementation Checklist

### Algorithms (`engine/analytics` or `packages/shared`)
- [ ] Build direction-aware, filter-aware graph adjacency adapter handling parallel multi-edges cleanly.
- [ ] Implement BFS shortest path, weighted Dijkstra, and Yen's K-shortest paths.
- [ ] Implement Degree (in/out/total), Brandes' Betweenness, Closeness, and PageRank centrality algorithms.
- [ ] Implement Connected Components, Tarjan's Articulation Points / Bridges, Graph Density, and Diameter metrics.
- [ ] Implement Louvain community detection + convex hull geometry helper for canvas overlays.
- [ ] Implement N-hop Ego-Network extractor and fuzzy duplicate-person detector.

### Store & Canvas Integration
- [ ] Create `analyticsStore` with memoized recomputation keyed by `(graph.revision, filterSignature)`.
- [ ] Update `GraphCanvas` hit-testing & rendering to support variable node radii cleanly (no mismatched click targets!).
- [ ] Render animated path highlights, step badges, metric heat-rings, and translucent community hulls in `GraphCanvas`.

### UI Components
- [ ] Build `AnalyticsPanel` (Overview stats, Pathfinder form + interactive path list, Top-N Rankings table, Community cards with "Apply as Tags", Health & Orphan explorer).
- [ ] Add quick "Focus Neighborhood (N-hops)" and "Find Path From Here" actions inside `InspectorPanel`.
- [ ] Add visual encoding legend overlay on canvas when a centrality metric or community overlay is active.

### Testing & Verification
- [ ] Comprehensive Vitest unit suite on known benchmark graphs (Zachary's Karate Club, star graph, barbell graph, directed DAG, disconnected components, parallel multi-edges).
- [ ] Verify variable node radii keep canvas hit-testing, edge perimeter intersections, and arrowheads geometrically accurate.

---

## 7. Edge Cases, Security & Performance Considerations

- **Disconnected Graphs:** Closeness centrality must use harmonic centrality (`sum(1 / d(u, v))`) so disconnected nodes produce meaningful finite scores rather than `Infinity` or `0`.
- **Parallel Multi-Edges:** Pathfinding should return the specific matching `connection.id` (e.g., minimum weight or matching allowed `typeId`), not just node pairs.
- **Compute Budget:** Brandes' Betweenness is $O(V \cdot E)$. For graphs `> 300` nodes, run centrality & community detection lazily (only when the Analytics Panel or visual encoding is enabled) and offload to a Web Worker (`FEAT-09`) to keep 60fps smooth.
- **Unidirectional Semantics:** Clearly label in UI whether a path respects arrows (`A → B`) or treats all connections as traversable.

---

## 8. Verification & Acceptance Criteria

- Shortest path accurately respects unidirectional vs bidirectional edges and displays multiple alternative routes when they exist.
- On a barbell graph (two cliques joined by one bridge person), Betweenness Centrality ranks the bridge person #1 and Louvain cleanly separates the two communities.
- Enabling node scaling by Degree or Betweenness smoothly updates both node visuals and pointer hit-testing without visual overlap of arrowheads.
- Ego-network focus (`1–3` hops) isolates the selected person's neighborhood and clears cleanly with one click or `Escape`.
