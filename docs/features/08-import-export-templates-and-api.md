# Feature 08: Rich Import/Export, Templates, Embeds & Developer API

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-08` |
| **Status** | ⏸️ `Deferred` |
| **Priority** | `P2 — Medium` |
| **Effort** | `L` |
| **Milestone** | `M4 — Ecosystem, Publishing & Scale` |
| **Dependencies** | `FEAT-01` (Auth for scoped API keys & public embed controls) |
| **Summary Tracker** | [Feature Roadmap & Status Tracker](./README.md) |

---

## 1. Problem Statement & Goals

Currently, data portability is limited to raw JSON export and destructive full-replace JSON import (`HeaderBar.tsx`, `POST /api/graphs/:graphId/import`). Users cannot easily bring in spreadsheets of contacts, export a publication-ready visual diagram for slides/docs, start from curated domain templates, embed an interactive read-only graph into Notion/Confluence/wikis, or automate graph updates from external systems (CRM, HRIS, GitHub).

This feature opens **Connections** to the broader ecosystem:
- **Publication-Grade Visual Exports:** High-DPI **PNG**, crisp resolution-independent **SVG**, and print-ready **PDF** exports (with optional legend, title header, light/dark theme override, and transparent background).
- **Smart Multi-Format Import & Export:** **CSV / TSV**, **GraphML**, **GEXF** (Gephi compatible), and **vCard (.vcf)** with an interactive Column Mapping Wizard and **Merge / Deduplicate** mode (not just destructive overwrite!).
- **Graph Templates Gallery:** One-click starter templates on `GraphHome` (e.g., *Company Org & Mentorship Map*, *Family Tree*, *Customer Stakeholder Map*, *Research Citations / Co-Authors*, *Novel / Story Character Web*) with pre-built Connection Types, Person Property Schemas, and sample data.
- **Interactive Read-Only Embeds:** Clean, chrome-light `/embed/:slug` view for embedding live graphs in docs, blogs, and wikis via `<iframe>`.
- **Developer Platform (API Keys & Outbound Webhooks):** Scoped Personal/Graph API Keys, OpenAPI/Swagger documentation, and signed outbound webhooks when people/connections change.

---

## 2. User Stories & UX Flows

1. **Export Studio Modal (`HeaderBar` → Export):**
   - **Image / Vector Tab:** Choose `PNG` (1×, 2×, 4×), `SVG`, or `PDF`; choose scope (`Entire Graph`, `Current Viewport`, or `Selected Nodes`); toggle Legend, Graph Title, Watermark/Background (`Light`, `Dark`, `Transparent`); live preview before download.
   - **Data Tab:** Export as `JSON` (full lossless), `CSV Zip` (`people.csv` + `connections.csv`), `GraphML`, or `GEXF`.
2. **Smart Import Wizard (`HeaderBar` → Import):**
   - Drop a `CSV`, `JSON`, `GraphML`, or `vCard` file.
   - **CSV Mapping Step:** Map CSV columns to `name`, `description`, `tags`, or existing/new `PersonPropertyDef` keys (and for Connections CSV: `source`, `target`, `type`, `direction`, `description`, plus custom properties).
   - **Conflict / Merge Strategy:** Choose between:
     - **Merge (Recommended):** Match existing people by ID or normalized name/email property; preview summary (*"+24 new people, ~6 updated, +41 connections"*).
     - **Append Only:** Create all imported rows as new entities placed in a clean grid outside existing nodes.
     - **Replace Graph:** Existing full-overwrite behavior (with explicit confirmation and Undo snapshot via `FEAT-02`).
3. **Templates Gallery on `GraphHome`:**
   - Replace/augment the single "New Graph" button with a curated gallery of templates + option to **"Save Current Graph as Template"**.
4. **Embed Dialog (inside `ShareModal`):**
   - When a graph allows public view access, copy an `<iframe>` snippet pointing to `/embed/:slug?theme=auto&controls=minimal&view=<savedViewId>`.
   - Embed view supports pan, zoom, search, inspect (read-only), and optional "Open in Connections" link.
5. **API Keys & Webhooks (Graph Settings / Account Settings):**
   - Generate scoped API keys (`read:graph`, `write:graph`) displayed once on creation.
   - Register webhook URLs subscribed to events (`person.created`, `person.updated`, `connection.created`, etc.) with HMAC-SHA256 signature verification and delivery logs.

---

## 3. Data Model & Schema Changes

Additions to `apps/server/src/db/schema.ts`:

- **`graph_templates`**
  - `id` (UUID, PK), `slug` (TEXT, unique), `name` (TEXT), `category` (TEXT), `description` (TEXT), `thumbnailSvg` (TEXT, nullable), `isBuiltin` (BOOLEAN, default `false`), `ownerId` (UUID, nullable), `templateData` (JSONB — schema + optional sample people/connections), `createdAt`.
- **`api_keys`**
  - `id` (UUID, PK), `userId` (UUID, FK → `users.id` CASCADE), `graphId` (UUID, nullable FK → `graphs.id` CASCADE — null means user-wide key), `name` (TEXT), `keyPrefix` (TEXT — e.g. `cnx_live_a1b2`), `keyHash` (TEXT, unique SHA-256), `scopes` (JSONB — `string[]`), `lastUsedAt` (TIMESTAMPTZ, nullable), `expiresAt` (TIMESTAMPTZ, nullable), `revokedAt` (TIMESTAMPTZ, nullable), `createdAt`.
- **`webhooks`** & **`webhook_deliveries`**
  - `webhooks`: `id`, `graphId` (FK CASCADE), `url` (TEXT), `secret` (TEXT, encrypted/hashed), `events` (JSONB — `string[]`), `enabled` (BOOLEAN, default `true`), `createdAt`.
  - `webhook_deliveries`: `id`, `webhookId` (FK CASCADE), `eventType`, `statusCode`, `attemptCount`, `errorMessage`, `deliveredAt`, `createdAt`.

---

## 4. API & Real-Time Contract Changes

### REST Endpoints
- `POST /api/graphs/:graphId/import/preview` — Dry-run parser & merge diff summary for CSV/JSON/GraphML before committing.
- `POST /api/graphs/:graphId/import/merge` — Executes non-destructive merge import in one transaction and broadcasts `graph:imported`.
- `GET /api/graphs/:graphId/export?format=json|csv|graphml|gexf` — Server-side data exports (consistent for both UI and API consumers).
- `GET /api/templates` & `POST /api/graphs/from-template/:templateSlug` & `POST /api/graphs/:graphId/save-template`.
- `GET/POST/DELETE /api/api-keys` and `GET/POST/PATCH/DELETE /api/graphs/:graphId/webhooks`.
- `GET /api/docs` — Interactive OpenAPI 3.1 specification (via `@fastify/swagger`).
- Accept `Authorization: Bearer cnx_...` across all `/api/graphs/*` routes alongside session cookies.

---

## 5. Frontend Architecture & Key Modules

- **`apps/web/src/engine/exportRenderer.ts`:**
  - **SVG Generator:** Pure TypeScript serializer translating visible people, curved parallel multi-edges (`computeEdgeGeometries` from `engine/geometry.ts`), arrowheads, labels, groups, and an optional legend into clean, editable SVG markup.
  - **High-DPI PNG / PDF Exporter:** Renders offscreen HiDPI Canvas (or SVG → Canvas/PDF wrapper) with bounding-box auto-framing and chosen theme CSS token values.
- **`apps/web/src/components/ExportModal.tsx`:** Radix Dialog with live visual preview, format tabs, and export options.
- **`apps/web/src/components/ImportWizardModal.tsx`:** Multi-step Radix Dialog (Upload → Parse & Map Columns → Preview Merge Diff → Apply).
- **`apps/web/src/components/TemplatesGallery.tsx`:** Cards with mini SVG previews on `GraphHome`.
- **`apps/web/src/components/EmbedWorkspace.tsx`:** Stripped-down read-only route (`/embed/:slug`) reusing `GraphCanvas` + lightweight floating controls.
- **`apps/web/src/components/DeveloperSettingsModal.tsx`:** API Keys & Webhooks management UI (pure CSS Modules + Radix UI).

---

## 6. Implementation Checklist

### Visual Export Engine
- [ ] Build `exportRenderer.ts` producing deterministic SVG from `GraphSnapshot` + `computeEdgeGeometries`.
- [ ] Implement high-DPI PNG (1×/2×/4×) and printable PDF export with legend, title, and theme selection.
- [ ] Build `ExportModal` UI with live preview.

### Multi-Format Import & Merge
- [ ] Build parsers/serializers for CSV (people & connections), GraphML, GEXF, and vCard in `packages/shared/src/formats/`.
- [ ] Implement transactional `mergeImportGraph` in `GraphService` with dry-run preview & deduplication matching.
- [ ] Build `ImportWizardModal` with column mapping & merge diff preview.

### Templates & Embeds
- [ ] Seed 5+ built-in high-quality Graph Templates (Org Chart, Family Tree, Stakeholder Map, Character Web, Research Network).
- [ ] Build `TemplatesGallery` on `GraphHome` and "Save as Template" flow.
- [ ] Implement `/embed/:slug` route with `EmbedWorkspace` and copyable `<iframe>` generator in `ShareModal`.

### Developer API & Webhooks
- [ ] Add `api_keys`, `webhooks`, `webhook_deliveries` tables and `Bearer` token auth middleware.
- [ ] Implement async outbound webhook dispatcher with HMAC-SHA256 `X-Connections-Signature`, exponential backoff retries, and SSRF protection (block private/loopback IP ranges!).
- [ ] Expose OpenAPI 3.1 schema via `@fastify/swagger` and build `DeveloperSettingsModal`.

### Testing & Verification
- [ ] Unit tests for CSV, GraphML, GEXF, vCard round-trip parsing and SVG generation.
- [ ] Integration tests for merge import (dedupe, schema creation, revision bump), API key scoping, and signed webhook delivery + SSRF IP blocking.

---

## 7. Edge Cases, Security & Performance Considerations

- **Webhook SSRF Protection:** Resolve target hostnames and strictly reject loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.0.0/16`), and private RFC1918 networks before dispatching webhook HTTP requests.
- **CSV Injection & Large Files:** Escape formula-leading characters (`=`, `+`, `-`, `@`) on CSV export; enforce upload size limits (e.g., 10 MB) and row caps with clear error feedback.
- **Embed Framing Security:** Set `Content-Security-Policy: frame-ancestors *` *only* on `/embed/:slug` routes while keeping `frame-ancestors 'none'` on the main app to prevent clickjacking.

---

## 8. Verification & Acceptance Criteria

- Exporting a graph with parallel curved edges, directional arrowheads, dark theme, and custom Connection Types to SVG produces a valid vector file that opens cleanly in Figma/Inkscape/browsers.
- Importing a 200-row CSV of people + 350-row CSV of connections maps custom properties, merges cleanly without duplicating existing names, and syncs live to connected collaborators.
- Creating a graph from any built-in template opens a fully configured graph in 1 click.
- An external `curl` request with a scoped `Bearer` API key can add a person and trigger both a real-time Canvas update and a signed outbound webhook delivery.
