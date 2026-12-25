import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type {
  MarkNotificationsReadInput,
  Notification,
  NotificationKind,
  NotificationPayload,
  NotificationsListResponse,
} from '@connections/shared';
import type { AppDatabase } from '../db/index.js';
import { notifications } from '../db/schema.js';

function toIso(d: Date | string): string {
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function mapNotification(row: typeof notifications.$inferSelect): Notification {
  return {
    id: row.id,
    userId: row.userId,
    graphId: row.graphId,
    kind: row.kind,
    payload: row.payload,
    readAt: row.readAt ? toIso(row.readAt) : null,
    createdAt: toIso(row.createdAt),
  };
}

export interface CreateNotificationInput {
  userId: string;
  graphId: string;
  kind: NotificationKind;
  payload: NotificationPayload;
}

export class NotificationService {
  constructor(private readonly db: AppDatabase) {}

  async createNotification(input: CreateNotificationInput): Promise<Notification> {
    const [created] = await this.db
      .insert(notifications)
      .values({
        userId: input.userId,
        graphId: input.graphId,
        kind: input.kind,
        payload: input.payload,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create notification');
    }
    return mapNotification(created);
  }

  async createManyNotifications(inputs: CreateNotificationInput[]): Promise<Notification[]> {
    if (inputs.length === 0) return [];
    const rows = await this.db
      .insert(notifications)
      .values(
        inputs.map((i) => ({
          userId: i.userId,
          graphId: i.graphId,
          kind: i.kind,
          payload: i.payload,
        })),
      )
      .returning();
    return rows.map(mapNotification);
  }

  async listNotifications(
    userId: string,
    options?: { limit?: number; unreadOnly?: boolean },
  ): Promise<NotificationsListResponse> {
    const limit = Math.min(100, Math.max(1, options?.limit ?? 40));
    const whereClause = options?.unreadOnly
      ? and(eq(notifications.userId, userId), isNull(notifications.readAt))
      : eq(notifications.userId, userId);

    const [rows, unreadRes] = await Promise.all([
      this.db
        .select()
        .from(notifications)
        .where(whereClause)
        .orderBy(desc(notifications.createdAt))
        .limit(limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(notifications)
        .where(and(eq(notifications.userId, userId), isNull(notifications.readAt))),
    ]);

    return {
      notifications: rows.map(mapNotification),
      unreadCount: Number(unreadRes[0]?.count ?? 0),
    };
  }

  async markRead(
    userId: string,
    input: MarkNotificationsReadInput,
  ): Promise<{ updatedCount: number; unreadCount: number }> {
    const now = new Date();
    const markAll = input.all === true || !input.notificationIds || input.notificationIds.length === 0;

    let updated: Array<{ id: string }>;
    if (markAll) {
      updated = await this.db
        .update(notifications)
        .set({ readAt: now })
        .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
        .returning({ id: notifications.id });
    } else {
      updated = await this.db
        .update(notifications)
        .set({ readAt: now })
        .where(
          and(
            eq(notifications.userId, userId),
            inArray(notifications.id, input.notificationIds!),
            isNull(notifications.readAt),
          ),
        )
        .returning({ id: notifications.id });
    }

    const unreadRes = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));

    return {
      updatedCount: updated.length,
      unreadCount: Number(unreadRes[0]?.count ?? 0),
    };
  }
}
