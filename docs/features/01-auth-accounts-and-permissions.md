# Feature 01: User Accounts, Authentication & Role-Based Permissions

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-01` |
| **Status** | `Done` |
| **Priority** | `P0 — Critical` |
| **Effort** | `XL` |
| **Milestone** | `M1 — Multi-User Foundations` |
| **Dependencies** | None (foundational for `FEAT-02`, `FEAT-07`, `FEAT-08`) |
| **Summary Tracker** | [Feature Roadmap & Status Tracker](./README.md) |

---

## 1. Problem Statement & Goals

Today, **Connections** operates with zero authentication: anyone with a `/g/:slug` link gets full read/write/delete access to a graph, and identity is a self-chosen name/color stored in `localStorage` (`apps/web/src/realtime/identity.ts`). While ideal for frictionless MVP prototyping, production teams and individuals need:

- Persistent user accounts with verified identities across devices.
- Private graphs that cannot be discovered or edited by unauthorized users.
- Fine-grained role-based access control (**Owner**, **Editor**, **Commenter**, **Viewer**).
- Shareable invite links and optional public read-only links without breaking the quick-join UX.
- Workspace / folder organization so users can group related graphs.

### Non-Goals (for v1 of this feature)
- Password-based authentication and third-party OAuth (Google, GitHub) — sign-in is passwordless via email magic links only.
- Enterprise SAML / SCIM provisioning.
- Paid billing / seat enforcement.

---

## 2. User Stories & UX Flows

1. **Passwordless Sign In (Email Magic Link):** Users enter their email address to receive a single-use, time-limited magic link (15-minute expiry). Clicking the link verifies their email, automatically creates an account on first login, and starts a **30-day session**. Guest/anonymous access remains possible for explicitly public or link-shared graphs.
2. **Account Profile:** Authenticated users manage display name, avatar, default collaborator color, and active 30-day sessions.
3. **Graph Visibility & Share Modal:** Clicking **Share** in `HeaderBar` opens a Radix `Dialog` (styled with CSS Modules) allowing Owners to:
   - Toggle graph link access: **Private (invited only)**, **Anyone with link can view**, **Anyone with link can edit**.
   - Invite collaborators by email with a role (`editor`, `commenter`, `viewer`).
   - Generate revocable invite links with optional expiration and role.
   - Change member roles or remove access (immediately revoking active Socket.IO write privileges).
4. **Role-Aware UI:**
   - **Viewer:** Read-only banner, editing controls disabled/hidden, panning/zooming/filtering/inspecting/local-only auto-sort preview remain enabled.
   - **Commenter:** Viewer capabilities + commenting (`FEAT-07`).
   - **Editor:** Full graph, node, connection, and schema editing.
   - **Owner:** Editor capabilities + share settings, graph deletion, danger-zone import/restore, and ownership transfer.
5. **Workspaces / Folders:** On `GraphHome`, users see **My Graphs**, **Shared with Me**, and optional **Workspaces** (team spaces where all members inherit a base role).

---

## 3. Data Model & Schema Changes

Additions to `apps/server/src/db/schema.ts` (compatible with both PostgreSQL and embedded PGlite):

- **`users`**
  - `id` (UUID, PK), `email` (TEXT, unique, lowercase normalized), `displayName` (TEXT), `avatarUrl` (TEXT, nullable), `color` (TEXT), `emailVerifiedAt` (TIMESTAMPTZ, nullable), `createdAt`, `updatedAt`.
- **`magic_link_tokens`**
  - `id` (UUID, PK), `email` (TEXT, lowercase normalized), `tokenHash` (TEXT, unique — SHA-256 hash of single-use token), `redirectTo` (TEXT, nullable — preserves `/g/:slug` or `/invite/:token` return path), `expiresAt` (TIMESTAMPTZ — 15-minute TTL), `consumedAt` (TIMESTAMPTZ, nullable), `requestedIp` (TEXT, nullable), `createdAt` (TIMESTAMPTZ).
- **`sessions`**
  - `id` (UUID, PK), `userId` (FK → `users.id` CASCADE), `tokenHash` (TEXT, unique), `userAgent` (TEXT), `ipAddress` (TEXT), `expiresAt` (TIMESTAMPTZ — **30 days** from creation), `createdAt`.
- **`workspaces`** & **`workspace_members`**
  - `workspaces`: `id`, `slug`, `name`, `ownerId`, `createdAt`, `updatedAt`.
  - `workspace_members`: `workspaceId`, `userId`, `role` (`'owner' | 'admin' | 'member'`), `createdAt`.
- **`graphs` table updates**
  - Add `ownerId` (UUID, nullable FK → `users.id`, nullable for legacy/migrated graphs).
  - Add `workspaceId` (UUID, nullable FK → `workspaces.id`).
  - Add `linkAccess` (`'private' | 'view' | 'comment' | 'edit'`, default `'private'` for authenticated creation, `'edit'` for legacy).
- **`graph_members`**
  - `id` (UUID, PK), `graphId` (FK → `graphs.id` CASCADE), `userId` (FK → `users.id` CASCADE), `role` (`'owner' | 'editor' | 'commenter' | 'viewer'`), `invitedBy` (UUID, nullable), `createdAt`.
  - Unique index on `(graphId, userId)`.
- **`graph_invites`**
  - `id` (UUID, PK), `graphId` (FK → `graphs.id` CASCADE), `email` (TEXT, nullable — null for link invites), `tokenHash` (TEXT, unique), `role` (`'editor' | 'commenter' | 'viewer'`), `expiresAt` (TIMESTAMPTZ, nullable), `maxUses` (INTEGER, nullable), `useCount` (INTEGER, default `0`), `createdBy` (FK → `users.id`), `createdAt`.

Shared type additions in `packages/shared/src/types/domain.ts`:
- `GraphRole = 'owner' | 'editor' | 'commenter' | 'viewer'`
- `LinkAccess = 'private' | 'view' | 'comment' | 'edit'`
- `AuthUser`, `GraphMember`, `GraphInvite`
- Extend `GraphSnapshot` with `currentUserRole: GraphRole` and `linkAccess: LinkAccess`.
- Extend `CollaboratorPresence` with optional `userId` and `role`.

---

## 4. API & Real-Time Contract Changes

### REST Endpoints (`apps/server/src/routes/auth.ts` & `api.ts`)
- `POST /api/auth/magic-link` — Accepts `{ email, redirectTo? }`, creates a single-use magic link token (15-minute TTL), dispatches the sign-in email, and returns a uniform `200 OK` response (preventing email enumeration).
- `POST /api/auth/magic-link/verify` — Validates and atomically consumes the magic link token, upserts the `users` record (setting `emailVerifiedAt`), creates a **30-day** session, and sets an `HttpOnly; SameSite=Lax; Max-Age=2592000` session cookie.
- `POST /api/auth/logout` — Revokes the current session and clears the session cookie.
- `GET /api/auth/me` — Returns current `AuthUser | null` (validating that the 30-day session has not expired or been revoked).
- `GET /api/graphs/:graphId/members` — List members & pending invites.
- `POST /api/graphs/:graphId/members` — Invite by email or create shareable invite token.
- `PATCH /api/graphs/:graphId/members/:memberId` — Update member role.
- `DELETE /api/graphs/:graphId/members/:memberId` — Remove member.
- `PATCH /api/graphs/:graphId/access` — Update `linkAccess`.
- `POST /api/invites/:token/accept` — Redeem an invite link.

### Socket.IO Auth & Enforcement (`apps/server/src/realtime/socketServer.ts`)
- Parse session cookie during Socket.IO connection handshake (`socket.data.user`).
- On `room:join`, resolve effective `GraphRole` via `PermissionService.resolveRole(graphId, userId)` — reject with `403 Forbidden` if `private` and user is not a member.
- Wrap all mutation handlers (`person:*`, `connection:*`, `connection_type:*`, `person_property_def:*`, `nodes:commit_positions`, `graph:update`) in a `requireRole(socket, graphId, 'editor')` guard.
- New server-to-client event `access:role_changed` so if an Owner downgrades or removes a connected collaborator, their client immediately switches to read-only or exits the room.

---

## 5. Frontend Architecture & Key Modules

- **`apps/web/src/store/authStore.ts`:** Zustand store managing `user`, `authStatus`, magic-link request/verify/logout actions, and fallback guest identity sync.
- **`apps/web/src/components/AuthModal.tsx` & `AuthPage.tsx`:** Clean CSS Modules email-only magic link sign-in form with "Check your inbox" confirmation state and `/auth/verify` callback route (no Tailwind/MUI).
- **`apps/web/src/components/ShareModal.tsx`:** Radix Dialog for link access selector, member list with role dropdowns, email invite form, and invite link copy/revoke.
- **Role-gating in `GraphCanvas`, `CanvasToolbar`, `InspectorPanel`, `SchemaManagerModal`:** Central helper `canEdit(role)` and `canManageAccess(role)` so read-only users get a polished view experience rather than failing mutations.
- **`GraphHome.tsx`:** Add tabs for *My Graphs*, *Shared with Me*, and *Workspaces*, plus sign-in prompt or account menu.

---

## 6. Implementation Checklist

### Shared & Database
- [x] Add `GraphRole`, `LinkAccess`, `AuthUser`, `GraphMember`, `GraphInvite` types & Zod schemas in `packages/shared`.
- [x] Add Drizzle schema tables (`users`, `magic_link_tokens`, `sessions`, `workspaces`, `workspace_members`, `graph_members`, `graph_invites`) and update `graphs`.
- [x] Add database migration & backward-compatible default for existing graphs.

### Backend
- [x] Implement `AuthService` (cryptographic magic link token generation/verification with 15-minute TTL and atomic single-use consumption, 30-day session lifecycle, `HttpOnly` cookie helpers, CSRF protection).
- [x] Implement pluggable `EmailService` (SMTP / transactional email provider via env config, plus zero-config console/log dev transport for local development).
- [x] Implement `PermissionService` (effective role resolution across direct membership, workspace membership, and link access).
- [x] Add Fastify auth middleware & enforce RBAC across all REST routes in `apps/server/src/routes/api.ts`.
- [x] Enforce Socket.IO handshake auth, `room:join` authorization, mutation role checks, and live `access:role_changed` disconnects/downgrades.
- [x] Add configurable `AUTH_REQUIRED` / `ALLOW_GUEST_GRAPHS` env flags so zero-config local dev remains effortless.

### Frontend
- [x] Build `authStore` and session hydration on app boot.
- [x] Build Magic Link Sign-In, `/auth/verify` handler, and Profile UI, and integrate account avatar menu into `HeaderBar` and `GraphHome`.
- [x] Build `ShareModal` (link access, member management, invite links) and `/invite/:token` route handler.
- [x] Gate editing tools, drag commits, inspector inputs, and schema management by `currentUserRole`, showing a clean "View Only" pill in `HeaderBar`.
- [x] Update `GraphHome` with *My Graphs* / *Shared with Me* / *Workspaces* filtering.

### Testing & Verification
- [x] Unit tests for `PermissionService` role precedence (owner > editor > commenter > viewer > linkAccess).
- [x] Integration tests verifying REST & Socket.IO reject unauthorized reads and viewer writes.
- [x] Multi-client test confirming live role downgrade revokes write capability immediately.

---

## 7. Edge Cases, Security & Performance Considerations

- **Last Owner Protection:** Prevent removing or demoting the last `owner` of a graph without transferring ownership first.
- **Session & Cookie Security:** Use `HttpOnly`, `Secure` (in production), `SameSite=Lax` cookies with a **30-day** `Max-Age` (`2592000` seconds) matching `sessions.expiresAt`; store only SHA-256 hashes of magic link, session, and invite tokens in DB; rate-limit `POST /api/auth/magic-link` per email and IP, and return uniform responses to prevent account enumeration.
- **Magic Link Safety & Email Scanners:** Magic links expire after 15 minutes and are strictly single-use (`consumedAt` set atomically in a DB transaction). Perform token verification via `POST /api/auth/magic-link/verify` from the `/auth/verify` page so email security scanners/prefetch bots cannot accidentally burn a token via `GET`.
- **Legacy Graphs & Zero-Config Local Dev:** Existing PGlite graphs created before `FEAT-01` keep `linkAccess = 'edit'` and `ownerId = null` so upgrades do not lock users out of their local data.
- **Presence Privacy:** When a user is authenticated, tie `CollaboratorPresence` to their verified `displayName` and `avatarUrl` instead of spoofable client payloads.

---

## 8. Verification & Acceptance Criteria

- Unauthenticated users cannot fetch or join a `private` graph via REST or Socket.IO (receive `401`/`403`).
- A `viewer` can open a shared graph, see live edits and cursors, filter/search, and run local-only layout previews, but cannot mutate people, connections, positions, or schemas.
- Changing a connected user's role from `editor` to `viewer` updates their UI to read-only within 1 second and rejects any in-flight write events.
- Magic link login emails (or logs in local dev) a single-use 15-minute link, rejects reused/expired tokens, and establishes a **30-day** session that persists across page refreshes and works smoothly with both PGlite and PostgreSQL.
