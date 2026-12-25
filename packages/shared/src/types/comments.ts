import type { GraphRole } from './domain.js';

export type CommentAnchorType = 'person' | 'connection' | 'canvas';

export type CommentThreadStatus = 'open' | 'resolved';

export type NotificationKind = 'mention' | 'thread_reply' | 'invite' | 'role_changed';

export const COMMENT_REACTION_EMOJIS = ['👍', '👀', '✅', '❓'] as const;

export interface Comment {
  id: string;
  threadId: string;
  graphId: string;
  authorUserId: string | null;
  authorName: string;
  authorColor: string;
  body: string;
  mentionedUserIds: string[];
  mentionedPersonIds: string[];
  reactions: Record<string, string[]>;
  editedAt: string | null;
  createdAt: string;
}

export interface CommentThread {
  id: string;
  graphId: string;
  anchorType: CommentAnchorType;
  personId: string | null;
  connectionId: string | null;
  x: number | null;
  y: number | null;
  status: CommentThreadStatus;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  comments: Comment[];
}

export interface NotificationPayload {
  graphSlug?: string;
  graphName?: string;
  threadId?: string;
  commentId?: string;
  actorName: string;
  actorColor?: string;
  snippet: string;
  role?: GraphRole;
}

export interface Notification {
  id: string;
  userId: string;
  graphId: string;
  kind: NotificationKind;
  payload: NotificationPayload;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationsListResponse {
  notifications: Notification[];
  unreadCount: number;
}
