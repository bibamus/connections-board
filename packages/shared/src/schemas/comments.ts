import { z } from 'zod';

export const commentAnchorTypeSchema = z.enum(['person', 'connection', 'canvas']);

export const commentThreadStatusSchema = z.enum(['open', 'resolved']);

export const createThreadSchema = z
  .object({
    anchorType: commentAnchorTypeSchema,
    personId: z.string().uuid().nullable().optional(),
    connectionId: z.string().uuid().nullable().optional(),
    x: z.number().finite().nullable().optional(),
    y: z.number().finite().nullable().optional(),
    body: z.string().trim().min(1, 'Comment cannot be empty').max(4000, 'Comment is too long'),
  })
  .superRefine((val, ctx) => {
    if (val.anchorType === 'person' && !val.personId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['personId'],
        message: 'personId is required for person-anchored threads',
      });
    }
    if (val.anchorType === 'connection' && !val.connectionId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['connectionId'],
        message: 'connectionId is required for connection-anchored threads',
      });
    }
    if (val.anchorType === 'canvas' && (typeof val.x !== 'number' || typeof val.y !== 'number')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['x'],
        message: 'x and y coordinates are required for canvas-pinned threads',
      });
    }
  });

export const updateThreadSchema = z
  .object({
    status: commentThreadStatusSchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
  })
  .refine(
    (val) => val.status !== undefined || val.x !== undefined || val.y !== undefined,
    { message: 'At least one field (status, x, y) must be provided' },
  );

export const createCommentSchema = z.object({
  body: z.string().trim().min(1, 'Comment cannot be empty').max(4000, 'Comment is too long'),
});

export const updateCommentSchema = z
  .object({
    body: z
      .string()
      .trim()
      .min(1, 'Comment cannot be empty')
      .max(4000, 'Comment is too long')
      .optional(),
    toggleReaction: z.string().trim().min(1).max(16).optional(),
  })
  .refine((val) => val.body !== undefined || val.toggleReaction !== undefined, {
    message: 'Either body or toggleReaction must be provided',
  });

export const listThreadsQuerySchema = z.object({
  status: z.enum(['open', 'resolved', 'all']).default('all'),
});

export const markNotificationsReadSchema = z.object({
  notificationIds: z.array(z.string().uuid()).optional(),
  all: z.boolean().optional(),
});

export type CreateThreadInput = z.infer<typeof createThreadSchema>;
export type UpdateThreadInput = z.infer<typeof updateThreadSchema>;
export type CreateCommentInput = z.infer<typeof createCommentSchema>;
export type UpdateCommentInput = z.infer<typeof updateCommentSchema>;
export type ListThreadsQuery = z.infer<typeof listThreadsQuerySchema>;
export type MarkNotificationsReadInput = z.infer<typeof markNotificationsReadSchema>;
