# Feature 01: User Accounts, Authentication & Role-Based Permissions

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-01` |
| **Status** | `Planned` |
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
- Enterprise SAML / SCIM provisioning (can layer onto the OAuth provider table later).
- Paid billing / seat enforcement.

---

## 2. User Stories & UX Flows

1. **Sign Up & Sign In:** Users can register with Email + Password (Argon2id hashed) or OAuth (Google, GitHub). Guest/anonymous access remains possible for explicitly public or link-shared graphs.
2. **Account Profile:** Authenticated users manage display name, avatar, default collaborator color, and active sessions.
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
  - `id` (UUID, PK), `email` (TEXT, unique), `passwordHash` (TEXT, nullable for OAuth-only), `displayName` (TEXT), `avatarUrl` (TEXT, nullable), `color` (TEXT), `emailVerifiedAt` (TIMESTAMPTZ, nullable), `createdAt`, `updatedAt`.
- **`oauth_accounts`**
  - `id` (UUID, PK), `userId` (FK → `users.id` CASCADE), `provider` (`'google' | 'github'`), `providerAccountId` (TEXT), unique index on `(provider, providerAccountId)`.
- **`sessions`**
  - `id` (UUID, PK), `userId` (FK → `users.id` CASCADE), `tokenHash` (TEXT, unique), `userAgent` (TEXT), `ipAddress` (TEXT), `expiresAt` (TIMESTAMPTZ), `createdAt`.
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
- `POST /api/auth/register` — Email/password registration, sets `HttpOnly; SameSite=Lax` session cookie.
- `POST /api/auth/login` — Email/password login.
- `POST /api/auth/logout` — Revokes session and clears cookie.
- `GET /api/auth/me` — Returns current `AuthUser | null`.
- `GET /api/auth/oauth/:provider` & `GET /api/auth/oauth/:provider/callback` — OAuth PKCE flow.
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

- **`apps/web/src/store/authStore.ts`:** Zustand store managing `user`, `authStatus`, login/logout actions, and fallback guest identity sync.
- **`apps/web/src/components/AuthModal.tsx` & `AuthPage.tsx`:** Clean CSS Modules login/signup forms + OAuth buttons (no Tailwind/MUI).
- **`apps/web/src/components/ShareModal.tsx`:** Radix Dialog for link access selector, member list with role dropdowns, email invite form, and invite link copy/revoke.
- **Role-gating in `GraphCanvas`, `CanvasToolbar`, `InspectorPanel`, `SchemaManagerModal`:** Central helper `canEdit(role)` and `canManageAccess(role)` so read-only users get a polished view experience rather than failing mutations.
- **`GraphHome.tsx`:** Add tabs for *My Graphs*, *Shared with Me*, and *Workspaces*, plus sign-in prompt or account menu.

---

## 6. Implementation Checklist

### Shared & Database
- [ ] Add `GraphRole`, `LinkAccess`, `AuthUser`, `GraphMember`, `GraphInvite` types & Zod schemas in `packages/shared`.
- [ ] Add Drizzle schema tables (`users`, `oauth_accounts`, `sessions`, `workspaces`, `workspace_members`, `graph_members`, `graph_invites`) and update `graphs`.
- [ ] Add database migration & backward-compatible default for existing graphs.

### Backend
- [ ] Implement `AuthService` (Argon2id password hashing, session token creation/verification, cookie helpers, CSRF protection).
- [ ] Implement OAuth provider adapters (Google & GitHub via OAuth 2.0 + PKCE).
- [ ] Implement `PermissionService` (effective role resolution across direct membership, workspace membership, and link access).
- [ ] Add Fastify auth middleware & enforce RBAC across all REST routes in `apps/server/src/routes/api.ts`.
- [ ] Enforce Socket.IO handshake auth, `room:join` authorization, mutation role checks, and live `access:role_changed` disconnects/downgrades.
- [ ] Add configurable `AUTH_REQUIRED` / `ALLOW_GUEST_GRAPHS` env flags so zero-config local dev remains effortless.

### Frontend
- [ ] Build `authStore` and session hydration on app boot.
- [ ] Build Login / Register / Profile UI and integrate account avatar menu into `HeaderBar` and `GraphHome`.
- [ ] Build `ShareModal` (link access, member management, invite links) and `/invite/:token` route handler.
- [ ] Gate editing tools, drag commits, inspector inputs, and schema management by `currentUserRole`, showing a clean "View Only" pill in `HeaderBar`.
- [ ] Update `GraphHome` with *My Graphs* / *Shared with Me* / *Workspaces* filtering.

### Testing & Verification
- [ ] Unit tests for `PermissionService` role precedence (owner > editor > commenter > viewer > linkAccess).
- [ ] Integration tests verifying REST & Socket.IO reject unauthorized reads and viewer writes.
- [ ] Multi-client test confirming live role downgrade revokes write capability immediately.

---

## 7. Edge Cases, Security & Performance Considerations

- **Last Owner Protection:** Prevent removing or demoting the last `owner` of a graph without transferring ownership first.
- **Session & Cookie Security:** Use `HttpOnly`, `Secure` (in production), `SameSite=Lax` cookies; store only SHA-256 hashes of session and invite tokens in DB; rate-limit `/api/auth/login` and `/api/auth/register`.
- **Legacy Graphs & Zero-Config Local Dev:** Existing PGlite graphs created before `FEAT-01` keep `linkAccess = 'edit'` and `ownerId = null` so upgrades do not lock users out of their local data.
- **Presence Privacy:** When a user is authenticated, tie `CollaboratorPresence` to their verified `displayName` and `avatarUrl` instead of spoofable client payloads.

---

## 8. Verification & Acceptance Criteria

- Unauthenticated users cannot fetch or join a `private` graph via REST or Socket.IO (receive `401`/`403`).
- A `viewer` can open a shared graph, see live edits and cursors, filter/search, and run local-only layout previews, but cannot mutate people, connections, positions, or schemas.
- Changing a connected user's role from `editor` to `viewer` updates their UI to read-only within 1 second and rejects any in-flight write events.
- OAuth and email/password login persist sessions across page refreshes and work smoothly with both PGlite and PostgreSQL.
