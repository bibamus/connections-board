import { z } from 'zod';
import type { PropertyBag, PropertyDefinition, PropertyValue } from '../types/domain.js';

export const propertyFieldTypeSchema = z.enum([
  'text',
  'longtext',
  'number',
  'boolean',
  'date',
  'select',
  'multiselect',
  'url',
]);

export const connectionDirectionSchema = z.enum(['unidirectional', 'bidirectional']);

export const lineStyleSchema = z.enum(['solid', 'dashed', 'dotted']);

export const graphRoleSchema = z.enum(['owner', 'editor', 'commenter', 'viewer']);

export const inviteRoleSchema = z.enum(['editor', 'commenter', 'viewer']);

export const linkAccessSchema = z.enum(['private', 'view', 'comment', 'edit']);

export const workspaceRoleSchema = z.enum(['owner', 'admin', 'member']);

export const requestMagicLinkSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address').max(255),
  redirectTo: z.string().max(500).optional(),
});

export const verifyMagicLinkSchema = z.object({
  token: z.string().trim().min(16, 'Invalid magic link token').max(256),
});

export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1, 'Display name is required').max(80).optional(),
  avatarUrl: z.string().url('Avatar must be a valid URL').nullable().optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code like #3b82f6')
    .optional(),
});

export const updateGraphAccessSchema = z.object({
  linkAccess: linkAccessSchema,
});

export const inviteGraphMemberSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address').max(255).optional(),
  role: inviteRoleSchema.default('editor'),
  expiresInHours: z.number().int().min(1).max(24 * 365).nullable().optional(),
  maxUses: z.number().int().min(1).max(1000).nullable().optional(),
});

export const updateGraphMemberRoleSchema = z.object({
  role: graphRoleSchema,
});

export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(1, 'Workspace name is required').max(100),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug can only contain lowercase letters, numbers, and hyphens')
    .min(2)
    .max(80)
    .optional(),
});

export const addWorkspaceMemberSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address').max(255),
  role: z.enum(['admin', 'member']).default('member'),
});

export const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code like #3b82f6');

export const propertyKeySchema = z
  .string()
  .trim()
  .min(1, 'Property key is required')
  .max(64, 'Property key must be 64 characters or fewer')
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/, 'Key must start with a letter and contain only letters, numbers, _ or -')
  .refine((val) => val.toLowerCase() !== 'description', {
    message: '"description" is a built-in property and is always available',
  });

export const propertyValueSchema: z.ZodType<PropertyValue> = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.null(),
  z.undefined(),
]);

export const propertyDefinitionSchema = z
  .object({
    id: z.string().min(1),
    key: propertyKeySchema,
    label: z.string().trim().min(1, 'Label is required').max(80),
    fieldType: propertyFieldTypeSchema,
    options: z.array(z.string().trim().min(1)).optional(),
    required: z.boolean().default(false),
    defaultValue: propertyValueSchema.optional(),
    sortOrder: z.number().int().min(0).default(0),
  })
  .superRefine((def, ctx) => {
    if ((def.fieldType === 'select' || def.fieldType === 'multiselect') && (!def.options || def.options.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: 'Select fields must have at least one option',
      });
    }
  });

export const createGraphSchema = z.object({
  name: z.string().trim().min(1, 'Graph name is required').max(120),
  description: z.string().max(1000).optional().default(''),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug can only contain lowercase letters, numbers, and hyphens')
    .min(2)
    .max(80)
    .optional(),
  seedStarterData: z.boolean().optional().default(true),
  workspaceId: z.string().uuid().nullable().optional(),
  linkAccess: linkAccessSchema.optional(),
});

export const updateGraphSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(1000).optional(),
  workspaceId: z.string().uuid().nullable().optional(),
});

export const createPersonSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  description: z.string().max(5000).optional().default(''),
  avatarColor: hexColorSchema.optional(),
  avatarUrl: z.string().url().nullable().optional().default(null),
  tags: z.array(z.string().trim().min(1).max(40)).max(50).optional().default([]),
  properties: z.record(propertyValueSchema).optional().default({}),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  pinned: z.boolean().optional().default(false),
});

export const updatePersonSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(5000).optional(),
  avatarColor: hexColorSchema.optional(),
  avatarUrl: z.string().url().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  properties: z.record(propertyValueSchema).optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  pinned: z.boolean().optional(),
});

export const batchPositionsSchema = z.object({
  positions: z
    .array(
      z.object({
        id: z.string().uuid(),
        x: z.number().finite(),
        y: z.number().finite(),
        pinned: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(5000),
});

export const createConnectionTypeSchema = z.object({
  name: z.string().trim().min(1, 'Type name is required').max(80),
  description: z.string().max(1000).optional().default(''),
  color: hexColorSchema.default('#3b82f6'),
  lineStyle: lineStyleSchema.default('solid'),
  defaultDirection: connectionDirectionSchema.default('bidirectional'),
  propertySchema: z.array(propertyDefinitionSchema).default([]),
});

export const updateConnectionTypeSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(1000).optional(),
  color: hexColorSchema.optional(),
  lineStyle: lineStyleSchema.optional(),
  defaultDirection: connectionDirectionSchema.optional(),
  propertySchema: z.array(propertyDefinitionSchema).optional(),
});

export const deleteConnectionTypeOptionsSchema = z.object({
  reassignToTypeId: z.string().uuid().optional(),
  deleteConnections: z.boolean().optional().default(false),
});

export const createConnectionSchema = z
  .object({
    sourcePersonId: z.string().uuid(),
    targetPersonId: z.string().uuid(),
    typeId: z.string().uuid(),
    direction: connectionDirectionSchema.optional(),
    description: z.string().max(5000).optional().default(''),
    properties: z.record(propertyValueSchema).optional().default({}),
  })
  .refine((data) => data.sourcePersonId !== data.targetPersonId, {
    message: 'A person cannot be connected to themselves',
    path: ['targetPersonId'],
  });

export const updateConnectionSchema = z
  .object({
    sourcePersonId: z.string().uuid().optional(),
    targetPersonId: z.string().uuid().optional(),
    typeId: z.string().uuid().optional(),
    direction: connectionDirectionSchema.optional(),
    description: z.string().max(5000).optional(),
    properties: z.record(propertyValueSchema).optional(),
  })
  .refine(
    (data) =>
      !data.sourcePersonId ||
      !data.targetPersonId ||
      data.sourcePersonId !== data.targetPersonId,
    {
      message: 'A person cannot be connected to themselves',
      path: ['targetPersonId'],
    },
  );

export const createPersonPropertyDefSchema = z
  .object({
    key: propertyKeySchema,
    label: z.string().trim().min(1).max(80),
    fieldType: propertyFieldTypeSchema,
    options: z.array(z.string().trim().min(1)).optional(),
    required: z.boolean().optional().default(false),
    defaultValue: propertyValueSchema.optional(),
    sortOrder: z.number().int().min(0).optional().default(0),
  })
  .superRefine((def, ctx) => {
    if ((def.fieldType === 'select' || def.fieldType === 'multiselect') && (!def.options || def.options.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: 'Select fields must have at least one option',
      });
    }
  });

export const updatePersonPropertyDefSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  fieldType: propertyFieldTypeSchema.optional(),
  options: z.array(z.string().trim().min(1)).optional(),
  required: z.boolean().optional(),
  defaultValue: propertyValueSchema.optional(),
  sortOrder: z.number().int().min(0).optional(),
});

export interface PropertyValidationError {
  key: string;
  message: string;
}

export interface PropertyValidationResult {
  valid: boolean;
  sanitized: PropertyBag;
  errors: PropertyValidationError[];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isBlank(value: PropertyValue): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  if (Array.isArray(value) && value.length === 0) return true;
  return false;
}

/**
 * Validates and normalizes a dynamic property bag against a list of PropertyDefinitions.
 * Preserves unknown/historical keys cleanly without destructive loss.
 */
export function validatePropertiesAgainstSchema(
  input: PropertyBag | undefined,
  schema: PropertyDefinition[],
  options: { applyDefaults?: boolean } = {},
): PropertyValidationResult {
  const source: PropertyBag = { ...(input ?? {}) };
  const sanitized: PropertyBag = { ...source };
  const errors: PropertyValidationError[] = [];

  for (const def of schema) {
    let val = source[def.key];

    if (isBlank(val) && options.applyDefaults && !isBlank(def.defaultValue)) {
      val = def.defaultValue;
      sanitized[def.key] = val;
    }

    if (isBlank(val)) {
      if (def.required) {
        errors.push({
          key: def.key,
          message: `"${def.label}" is required`,
        });
      } else if (def.key in sanitized && val === '') {
        sanitized[def.key] = null;
      }
      continue;
    }

    switch (def.fieldType) {
      case 'text':
      case 'longtext': {
        if (typeof val !== 'string') {
          errors.push({ key: def.key, message: `"${def.label}" must be text` });
        } else {
          sanitized[def.key] = val;
        }
        break;
      }
      case 'number': {
        const num = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
        if (!Number.isFinite(num)) {
          errors.push({ key: def.key, message: `"${def.label}" must be a valid number` });
        } else {
          sanitized[def.key] = num;
        }
        break;
      }
      case 'boolean': {
        if (typeof val !== 'boolean') {
          errors.push({ key: def.key, message: `"${def.label}" must be true or false` });
        } else {
          sanitized[def.key] = val;
        }
        break;
      }
      case 'date': {
        if (typeof val !== 'string' || !ISO_DATE_RE.test(val)) {
          errors.push({ key: def.key, message: `"${def.label}" must be a valid YYYY-MM-DD date` });
        } else {
          sanitized[def.key] = val;
        }
        break;
      }
      case 'select': {
        if (typeof val !== 'string') {
          errors.push({ key: def.key, message: `"${def.label}" must be a string option` });
        } else if (def.options && def.options.length > 0 && !def.options.includes(val)) {
          errors.push({
            key: def.key,
            message: `"${def.label}" must be one of: ${def.options.join(', ')}`,
          });
        } else {
          sanitized[def.key] = val;
        }
        break;
      }
      case 'multiselect': {
        if (!Array.isArray(val) || !val.every((item) => typeof item === 'string')) {
          errors.push({ key: def.key, message: `"${def.label}" must be a list of options` });
        } else if (def.options && def.options.length > 0) {
          const invalid = val.filter((item) => !def.options!.includes(item));
          if (invalid.length > 0) {
            errors.push({
              key: def.key,
              message: `"${def.label}" contains invalid options: ${invalid.join(', ')}`,
            });
          } else {
            sanitized[def.key] = Array.from(new Set(val));
          }
        }
        break;
      }
      case 'url': {
        if (typeof val !== 'string') {
          errors.push({ key: def.key, message: `"${def.label}" must be a valid URL` });
        } else {
          try {
            const parsed = new URL(val);
            if (!['http:', 'https:'].includes(parsed.protocol)) {
              errors.push({ key: def.key, message: `"${def.label}" must start with http:// or https://` });
            } else {
              sanitized[def.key] = val;
            }
          } catch {
            errors.push({ key: def.key, message: `"${def.label}" must be a valid URL` });
          }
        }
        break;
      }
    }
  }

  return {
    valid: errors.length === 0,
    sanitized,
    errors,
  };
}

export const importGraphSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(1000).optional(),
  personPropertyDefs: z
    .array(
      z.object({
        id: z.string().optional(),
        key: propertyKeySchema,
        label: z.string().trim().min(1).max(80),
        fieldType: propertyFieldTypeSchema,
        options: z.array(z.string()).optional(),
        required: z.boolean().default(false),
        defaultValue: propertyValueSchema.optional(),
        sortOrder: z.number().int().min(0).default(0),
      }),
    )
    .default([]),
  connectionTypes: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().trim().min(1).max(80),
        description: z.string().default(''),
        color: hexColorSchema.default('#3b82f6'),
        lineStyle: lineStyleSchema.default('solid'),
        defaultDirection: connectionDirectionSchema.default('bidirectional'),
        propertySchema: z.array(propertyDefinitionSchema).default([]),
      }),
    )
    .default([]),
  people: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().trim().min(1).max(120),
        description: z.string().default(''),
        avatarColor: hexColorSchema.default('#3b82f6'),
        avatarUrl: z.string().nullable().default(null),
        tags: z.array(z.string()).default([]),
        properties: z.record(propertyValueSchema).default({}),
        x: z.number().finite().default(0),
        y: z.number().finite().default(0),
        pinned: z.boolean().default(false),
      }),
    )
    .default([]),
  connections: z
    .array(
      z.object({
        id: z.string().optional(),
        sourcePersonId: z.string(),
        targetPersonId: z.string(),
        typeId: z.string(),
        direction: connectionDirectionSchema,
        description: z.string().default(''),
        properties: z.record(propertyValueSchema).default({}),
      }),
    )
    .default([]),
});

export type CreateGraphInput = z.infer<typeof createGraphSchema>;
export type UpdateGraphInput = z.infer<typeof updateGraphSchema>;
export type CreatePersonInput = z.infer<typeof createPersonSchema>;
export type UpdatePersonInput = z.infer<typeof updatePersonSchema>;
export type BatchPositionsInput = z.infer<typeof batchPositionsSchema>;
export type CreateConnectionTypeInput = z.infer<typeof createConnectionTypeSchema>;
export type UpdateConnectionTypeInput = z.infer<typeof updateConnectionTypeSchema>;
export type DeleteConnectionTypeOptions = z.infer<typeof deleteConnectionTypeOptionsSchema>;
export type CreateConnectionInput = z.infer<typeof createConnectionSchema>;
export type UpdateConnectionInput = z.infer<typeof updateConnectionSchema>;
export type CreatePersonPropertyDefInput = z.infer<typeof createPersonPropertyDefSchema>;
export type UpdatePersonPropertyDefInput = z.infer<typeof updatePersonPropertyDefSchema>;
export type ImportGraphInput = z.infer<typeof importGraphSchema>;
export type RequestMagicLinkInput = z.infer<typeof requestMagicLinkSchema>;
export type VerifyMagicLinkInput = z.infer<typeof verifyMagicLinkSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type UpdateGraphAccessInput = z.infer<typeof updateGraphAccessSchema>;
export type InviteGraphMemberInput = z.infer<typeof inviteGraphMemberSchema>;
export type UpdateGraphMemberRoleInput = z.infer<typeof updateGraphMemberRoleSchema>;
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type AddWorkspaceMemberInput = z.infer<typeof addWorkspaceMemberSchema>;
