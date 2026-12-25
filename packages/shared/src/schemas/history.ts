import { z } from 'zod';

export const historyQuerySchema = z.object({
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  snapshotsOnly: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
});

export const revisionParamSchema = z.object({
  revision: z.coerce.number().int().min(1),
});

export const diffQuerySchema = z.object({
  from: z.coerce.number().int().min(1),
  to: z.coerce.number().int().min(1),
});

export const createSnapshotSchema = z.object({
  label: z.string().trim().min(1, 'Snapshot name is required').max(120),
  description: z.string().trim().max(1000).optional().default(''),
});

export const updateSnapshotSchema = z.object({
  label: z.string().trim().min(1, 'Snapshot name is required').max(120).optional(),
  description: z.string().trim().max(1000).optional(),
});

export const restoreGraphSchema = z.object({
  revision: z.number().int().min(1),
});

export const branchGraphSchema = z.object({
  revision: z.number().int().min(1),
  name: z.string().trim().min(1, 'Graph name is required').max(120),
  description: z.string().max(1000).optional(),
});

export const historyUndoRedoSchema = z.object({
  graphId: z.string().uuid(),
  eventId: z.string().uuid(),
});

export type HistoryQueryInput = z.infer<typeof historyQuerySchema>;
export type DiffQueryInput = z.infer<typeof diffQuerySchema>;
export type CreateSnapshotInput = z.infer<typeof createSnapshotSchema>;
export type UpdateSnapshotInput = z.infer<typeof updateSnapshotSchema>;
export type RestoreGraphInput = z.infer<typeof restoreGraphSchema>;
export type BranchGraphInput = z.infer<typeof branchGraphSchema>;
export type HistoryUndoRedoInput = z.infer<typeof historyUndoRedoSchema>;
