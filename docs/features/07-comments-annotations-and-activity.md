# Feature 07: Comments, Threads, @Mentions & Live Activity Feed

| Field | Value |
| :--- | :--- |
| **Feature ID** | `FEAT-07` |
| **Status** | `Planned` |
| **Priority** | `P2 — Medium` |
| **Effort** | `M` |
| **Milestone** | `M3 — Temporal & Deep Collaboration` |
| **Dependencies** | `FEAT-01` (Auth/Commenter role & user mentions), `FEAT-02` (Audit events powering Activity Feed) |
| **Summary Tracker** | [Feature Roadmap & Status Tracker](./README.md) |

---

## 1. Problem Statement & Goals

Real-time cursors and synchronized editing (`socketServer.ts`) enable synchronous co-editing, but teams working asynchronously need to **discuss, review, and track changes** without leaving the graph:
- *"Wait — is Priya still mentoring Jordan, or did Jordan switch teams?"*
- *"Who added 15 new people yesterday and changed the Colleague schema?"*

This feature adds:
- **Anchored Comment Threads:** Attach threaded discussions directly to a **Person**, a **Connection**, or a **Canvas Pin `(x, y)`**.
- **Rich `@Mentions` & `#Entity` Links:** Tag collaborators (`@alex`) to notify them, or reference people on the graph (`#Maya Lin`) as clickable jump links.
- **Resolve / Reopen Workflow:** Keep the canvas uncluttered by resolving finished discussions while preserving them in a filterable archive.
- **Live Activity Feed & Notifications:** Real-time sidebar stream of edits, comments, and mentions with unread indicators and click-to-focus.

---

## 2. User Stories & UX Flows

1. **Adding Comments Anywhere:**
   - **Comment Tool (`C` shortcut)** on `CanvasToolbar`: click any person, connection, or empty spot on the canvas to drop a comment pin and open an inline composer popover.
   - Inside `PersonInspector` or `ConnectionInspector`: a dedicated **Comments (N)** tab/section shows threads attached to that entity.
2. **Thread Badges on Canvas:**
   - People, connections, and pinned spots with open comments display a subtle speech-bubble badge with unread dot (toggleable via **"Show Comments"** button in toolbar).
   - Clicking a badge focuses the thread popover or opens it in the Comments sidebar.
3. **Threaded Replies, Reactions & Resolution:**
   - Reply to a thread, add lightweight emoji reactions (`👍`, `👀`, `✅`, `❓`), edit/delete your own comment, and click **Resolve** (or **Reopen** from Resolved filter).
4. **`@Mention` & `#Person` Autocomplete:**
   - Typing `@` opens an autocomplete menu of graph members / active collaborators; typing `#` searches people in the graph and inserts a clickable chip that focuses that person on the canvas when clicked.
5. **Live Activity Feed & Notification Bell:**
   - **Activity Feed Drawer** combines `graph_events` (`FEAT-02`) and comment activity into a clean chronological stream (*"Sam added connection Maya → Leo (Mentors) · 2m ago"*), clickable to jump directly to the referenced person/connection.
   - **Notification Bell** in `HeaderBar` shows unread `@mentions` and replies to your threads, with optional email digest support when `FEAT-01` is configured.

---

## 3. Data Model & Schema Changes

Additions to `apps/server/src/db/schema.ts`:

- **`comment_threads`**
  - `id` (UUID, PK)
  - `graphId` (UUID, FK → `graphs.id` CASCADE)
  - `anchorType` (`'person' | 'connection' | 'canvas'`)
  - `personId` (UUID, nullable FK → `people.id` CASCADE)
  - `connectionId` (UUID, nullable FK → `connections.id` CASCADE)
  - `x` (DOUBLE PRECISION, nullable — used when `anchorType = 'canvas'`)
  - `y` (DOUBLE PRECISION, nullable)
  - `status` (`'open' | 'resolved'`, default `'open'`)
  - `resolvedByUserId` (UUID, nullable FK → `users.id`)
  - `resolvedAt` (TIMESTAMPTZ, nullable)
  - `createdAt`, `updatedAt`.
  - Index on `(graphId, status)`.
- **`comments`**
  - `id` (UUID, PK)
  - `threadId` (UUID, FK → `comment_threads.id` CASCADE)
  - `graphId` (UUID, FK → `graphs.id` CASCADE)
  - `authorUserId` (UUID, nullable FK → `users.id`)
  - `authorName` (TEXT, not null)
  - `authorColor` (TEXT, not null)
  - `body` (TEXT, not null — supports lightweight markdown + structured mention tokens)
  - `mentionedUserIds` (JSONB — `string[]`)
  - `mentionedPersonIds` (JSONB — `string[]`)
  - `reactions` (JSONB — `Record<string, string[]>` mapping emoji → user/client IDs)
  - `editedAt` (TIMESTAMPTZ, nullable)
  - `createdAt` (TIMESTAMPTZ, defaultNow).
- **`notifications`**
  - `id` (UUID, PK)
  - `userId` (UUID, FK → `users.id` CASCADE)
  - `graphId` (UUID, FK → `graphs.id` CASCADE)
  - `kind` (`'mention' | 'thread_reply' | 'invite' | 'role_changed'`)
  - `payload` (JSONB — threadId, commentId, actorName, snippet)
  - `readAt` (TIMESTAMPTZ, nullable)
  - `createdAt` (TIMESTAMPTZ, defaultNow).

---

## 4. API & Real-Time Contract Changes

### REST Endpoints
- `GET /api/graphs/:graphId/threads?status=open|resolved|all` — List threads with nested comments.
- `POST /api/graphs/:graphId/threads` — Create thread + initial comment (requires `commenter` role or higher).
- `POST /api/graphs/:graphId/threads/:threadId/comments` — Reply to thread.
- `PATCH /api/graphs/:graphId/comments/:commentId` — Edit body or toggle reaction.
- `DELETE /api/graphs/:graphId/comments/:commentId` — Delete own comment (or Owner moderates).
- `PATCH /api/graphs/:graphId/threads/:threadId` — Resolve / reopen / move canvas pin `(x, y)`.
- `GET /api/notifications` & `POST /api/notifications/mark-read`.

### Socket.IO Events (`packages/shared/src/events/socket.ts`)
- Persisted broadcasts (do not require bumping structural `graphs.revision`, or use a dedicated comments channel):
  - `thread:created`, `thread:updated` (status/position), `thread:deleted`
  - `comment:created`, `comment:updated`, `comment:deleted`
  - `notification:new` (sent directly to personal Socket.IO room `user:<userId>` so users get real-time alerts even while viewing another graph!).

---

## 5. Frontend Architecture & Key Modules

- **`apps/web/src/store/commentsStore.ts`:** Manages threads by graph, active open thread popover, comment overlay visibility, filter (`open` / `resolved`), and unread notification counts.
- **`apps/web/src/components/comments/` (CSS Modules + Radix Popover/Tabs):**
  - `CommentThreadPopover.tsx`: Anchored floating thread card on canvas.
  - `CommentComposer.tsx`: Input with `@mention` and `#person` autocomplete popup.
  - `CommentsAndActivityDrawer.tsx`: Unified right-side drawer with tabs for **Comments** and **Activity Feed**.
  - `NotificationBell.tsx`: Header popover listing unread mentions/replies with one-click deep-link jump.
- **`apps/web/src/engine/GraphCanvas.tsx`:**
  - Support `activeTool === 'comment'` cursor & click-to-drop pin.
  - Draw crisp circular comment badges on nodes, edge midpoints, and canvas pins, plus hit-testing so clicking a badge opens its thread popover immediately.

---

## 6. Implementation Checklist

### Shared & Database
- [ ] Add `CommentThread`, `Comment`, `Notification` types & Zod schemas in `packages/shared`.
- [ ] Add `comment_threads`, `comments`, and `notifications` tables to `apps/server/src/db/schema.ts`.
- [ ] Add Socket.IO comment & personal notification event contracts.

### Backend
- [ ] Implement `CommentService` & `NotificationService` with `commenter` role authorization (`FEAT-01`).
- [ ] Parse `@mention` tokens server-side to persist verified `notifications` rows and push live `notification:new` events to `user:<userId>` rooms.
- [ ] Add REST routes and Socket.IO handlers for threads, comments, reactions, and notifications.
- [ ] Ensure deleting a Person or Connection cascades cleanly to attached threads and notifies room clients.

### Frontend
- [ ] Create `commentsStore` and wire Socket.IO listeners.
- [ ] Add `Comment` tool (`C`) to `CanvasToolbar` and comment pin rendering + hit-testing to `GraphCanvas`.
- [ ] Build `CommentComposer` with `@mention` and `#person` autocomplete.
- [ ] Build `CommentThreadPopover`, `CommentsAndActivityDrawer`, and `NotificationBell` in `HeaderBar`.
- [ ] Integrate inline entity thread list into `PersonInspector` and `ConnectionInspector`.

### Testing & Verification
- [ ] Integration tests verifying `commenter` role can create/reply to comments while being blocked from editing nodes/connections.
- [ ] Multi-socket test confirming User A's comment and `@mention` appear immediately on User B's canvas and notification bell.

---

## 7. Edge Cases, Security & Performance Considerations

- **XSS Prevention:** Render comment bodies strictly as escaped React elements / safe sanitized markdown — never `dangerouslySetInnerHTML`.
- **Moving Anchored Entities:** Person-anchored and connection-anchored badges compute screen position dynamically from the entity's current `(x, y)` or curve midpoint, so dragging a node or running Auto-Sort keeps comment badges attached seamlessly.
- **Orphaned Canvas Pins:** Canvas-pinned threads `(x, y)` can be dragged to reposition if the layout changes.

---

## 8. Verification & Acceptance Criteria

- Clicking a person, edge, or canvas area with the Comment tool creates a real-time thread visible to all collaborators in `< 200ms`.
- Resolving a thread hides its canvas pin immediately while remaining accessible under the *Resolved* filter.
- Mentioning `@user` delivers a live notification badge; clicking the notification navigates straight to the graph and focuses the exact thread.
- Activity Feed accurately reflects both graph edits and comment events with clickable entity jumps.
