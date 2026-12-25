# Connections

A real-time collaborative web application for mapping, organizing, and exploring graphs of how people are connected.

## Features
- **Multiple Collaborative Graphs:** Create, open, share (`/g/:slug`), export, and import named graphs.
- **People & Connections:** Add people and connect them with **unidirectional** (`A → B`) or **bidirectional** (`A ↔ B`) relationships, including multiple parallel connections between the same two people.
- **Custom Connection Types & Extensible Properties:**
  - Every connection always includes a built-in **`description`** property.
  - Create custom Connection Types with custom colors, line styles (`solid`, `dashed`, `dotted`), default directionality, and typed custom property schemas (`text`, `longtext`, `number`, `boolean`, `date`, `select`, `multiselect`, `url`).
  - Define shared custom properties for People as well as quick ad-hoc custom fields.
- **Real-Time Collaboration:** Powered by Socket.IO rooms — all edits, schema changes, auto-sorts, live cursors, selection highlights, and node drags sync immediately across all connected users.
- **Auto-Sort Modes (6 Layouts):** Force-Directed, Hierarchical (`elkjs`), Radial / Concentric (degrees of separation), Circular, Grid, and Clustered — with smooth animated transitions and collaborative syncing.
- **Interactive Physics Mode:** Toggle live `d3-force` physics on/off while moving nodes so dragging one person organically pulls connected neighbors and repels overlapping nodes, with node pinning and tunable parameters.
- **Styling:** Built purely with CSS Modules, CSS Custom Properties (Light & Dark themes), and unstyled Radix UI Primitives — **no Tailwind CSS and no Material UI**.

## Getting Started

```bash
npm install
npm run dev
```

- **Web App:** http://localhost:5173
- **API & WebSocket Server:** http://localhost:4000

### Docker Compose (Full Stack)

Run the web app, API/WebSocket server, and PostgreSQL together:

```bash
docker compose up --build
```

- **Web App:** http://localhost:8080 (override with `WEB_PORT`)
- **API & WebSocket Server:** http://localhost:4000 (override with `SERVER_PORT`)
- **PostgreSQL:** `localhost:5432` (override with `POSTGRES_PORT`)

### Database Options
- **Zero-config local dev (default):** Uses embedded PostgreSQL (`@electric-sql/pglite`) persisted under `apps/server/data/pgdata`.
- **Docker PostgreSQL (for local `npm run dev`):** Run `docker compose up -d postgres` and set `DATABASE_URL=postgresql://connections:connections@localhost:5432/connections` in `.env` (see `.env.example`).

## Scripts
- `npm run dev` — Start both server and web app in development mode.
- `npm run typecheck` — Typecheck all workspaces (`shared`, `server`, `web`).
- `npm run test` — Run all Vitest unit and integration tests.
- `npm run build` — Build all workspaces for production.
