import { describe, expect, it } from 'vitest';
import {
  propertyDefinitionSchema,
  validatePropertiesAgainstSchema,
} from './domain.js';
import type { PropertyDefinition } from '../types/domain.js';

describe('validatePropertiesAgainstSchema', () => {
  const schema: PropertyDefinition[] = [
    {
      id: '1',
      key: 'organization',
      label: 'Organization',
      fieldType: 'text',
      required: true,
      sortOrder: 0,
    },
    {
      id: '2',
      key: 'closeness',
      label: 'Closeness',
      fieldType: 'number',
      required: false,
      defaultValue: 3,
      sortOrder: 1,
    },
    {
      id: '3',
      key: 'active',
      label: 'Active',
      fieldType: 'boolean',
      required: false,
      defaultValue: true,
      sortOrder: 2,
    },
    {
      id: '4',
      key: 'since',
      label: 'Since',
      fieldType: 'date',
      required: false,
      sortOrder: 3,
    },
    {
      id: '5',
      key: 'relation',
      label: 'Relation',
      fieldType: 'select',
      options: ['Parent', 'Sibling', 'Partner'],
      required: false,
      sortOrder: 4,
    },
    {
      id: '6',
      key: 'channels',
      label: 'Channels',
      fieldType: 'multiselect',
      options: ['Email', 'Slack', 'Phone'],
      required: false,
      sortOrder: 5,
    },
    {
      id: '7',
      key: 'website',
      label: 'Website',
      fieldType: 'url',
      required: false,
      sortOrder: 6,
    },
  ];

  it('validates and applies defaults when applyDefaults is true', () => {
    const res = validatePropertiesAgainstSchema(
      {
        organization: 'Acme Corp',
        since: '2024-05-10',
        relation: 'Partner',
        channels: ['Email', 'Slack'],
        website: 'https://example.com',
      },
      schema,
      { applyDefaults: true },
    );

    expect(res.valid).toBe(true);
    expect(res.errors).toHaveLength(0);
    expect(res.sanitized.closeness).toBe(3);
    expect(res.sanitized.active).toBe(true);
  });

  it('rejects missing required fields and invalid values', () => {
    const res = validatePropertiesAgainstSchema(
      {
        closeness: 'not-a-number',
        since: '10/05/2024',
        relation: 'Unknown',
        channels: ['Email', 'CarrierPigeon'],
        website: 'ftp://invalid.example.com',
      },
      schema,
    );

    expect(res.valid).toBe(false);
    expect(res.errors.map((e) => e.key)).toEqual([
      'organization',
      'closeness',
      'since',
      'relation',
      'channels',
      'website',
    ]);
  });

  it('preserves historical/extra keys non-destructively', () => {
    const res = validatePropertiesAgainstSchema(
      {
        organization: 'Acme',
        legacyNote: 'kept intact',
      },
      schema,
    );

    expect(res.valid).toBe(true);
    expect(res.sanitized.legacyNote).toBe('kept intact');
  });

  it('prevents creating a custom property named description', () => {
    const parsed = propertyDefinitionSchema.safeParse({
      id: 'desc',
      key: 'description',
      label: 'Description',
      fieldType: 'text',
      required: false,
      sortOrder: 0,
    });
    expect(parsed.success).toBe(false);
  });
});
