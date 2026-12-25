import crypto from 'node:crypto';
import type { AppDatabase } from './index.js';
import { connectionTypes, connections, people, personPropertyDefs } from './schema.js';

export async function seedGraphStarterTypesAndProps(
  db: AppDatabase,
  graphId: string,
  includeSamplePeople = false,
): Promise<void> {
  await db.insert(personPropertyDefs).values([
    {
      graphId,
      key: 'role',
      label: 'Role',
      fieldType: 'text',
      required: false,
      sortOrder: 0,
    },
    {
      graphId,
      key: 'organization',
      label: 'Organization',
      fieldType: 'text',
      required: false,
      sortOrder: 1,
    },
    {
      graphId,
      key: 'location',
      label: 'Location',
      fieldType: 'text',
      required: false,
      sortOrder: 2,
    },
  ]);

  const insertedTypes = await db
    .insert(connectionTypes)
    .values([
      {
        graphId,
        name: 'Friend',
        description: 'Personal friendship',
        color: '#10b981',
        lineStyle: 'solid',
        defaultDirection: 'bidirectional',
        propertySchema: [
          {
            id: crypto.randomUUID(),
            key: 'since',
            label: 'Friends Since',
            fieldType: 'date',
            required: false,
            sortOrder: 0,
          },
          {
            id: crypto.randomUUID(),
            key: 'closeness',
            label: 'Closeness (1-5)',
            fieldType: 'number',
            required: false,
            defaultValue: 4,
            sortOrder: 1,
          },
        ],
      },
      {
        graphId,
        name: 'Colleague',
        description: 'Work or project collaborator',
        color: '#3b82f6',
        lineStyle: 'solid',
        defaultDirection: 'bidirectional',
        propertySchema: [
          {
            id: crypto.randomUUID(),
            key: 'organization',
            label: 'Organization',
            fieldType: 'text',
            required: false,
            sortOrder: 0,
          },
          {
            id: crypto.randomUUID(),
            key: 'active',
            label: 'Currently Working Together',
            fieldType: 'boolean',
            required: false,
            defaultValue: true,
            sortOrder: 1,
          },
        ],
      },
      {
        graphId,
        name: 'Mentors',
        description: 'Unidirectional mentorship or guidance',
        color: '#8b5cf6',
        lineStyle: 'dashed',
        defaultDirection: 'unidirectional',
        propertySchema: [
          {
            id: crypto.randomUUID(),
            key: 'topic',
            label: 'Focus Area',
            fieldType: 'text',
            required: false,
            sortOrder: 0,
          },
          {
            id: crypto.randomUUID(),
            key: 'active',
            label: 'Active Mentorship',
            fieldType: 'boolean',
            required: false,
            defaultValue: true,
            sortOrder: 1,
          },
        ],
      },
      {
        graphId,
        name: 'Family',
        description: 'Family relationship',
        color: '#f59e0b',
        lineStyle: 'solid',
        defaultDirection: 'bidirectional',
        propertySchema: [
          {
            id: crypto.randomUUID(),
            key: 'relation',
            label: 'Relation',
            fieldType: 'select',
            options: ['Partner', 'Parent', 'Child', 'Sibling', 'Relative'],
            required: false,
            sortOrder: 0,
          },
        ],
      },
    ])
    .returning();

  if (!includeSamplePeople) return;

  const byName = new Map(insertedTypes.map((t) => [t.name, t.id]));
  const friendTypeId = byName.get('Friend')!;
  const colleagueTypeId = byName.get('Colleague')!;
  const mentorsTypeId = byName.get('Mentors')!;
  const familyTypeId = byName.get('Family')!;

  const insertedPeople = await db
    .insert(people)
    .values([
      {
        graphId,
        name: 'Elena Vance',
        description: 'Product designer who loves graph interfaces and systems thinking.',
        avatarColor: '#6366f1',
        tags: ['Design', 'Core Team'],
        properties: { role: 'Lead Designer', organization: 'Studio North', location: 'Berlin' },
        x: -180,
        y: -80,
      },
      {
        graphId,
        name: 'Marcus Chen',
        description: 'Distributed systems engineer focusing on real-time collaboration.',
        avatarColor: '#0ea5e9',
        tags: ['Engineering', 'Core Team'],
        properties: { role: 'Staff Engineer', organization: 'Studio North', location: 'Zurich' },
        x: 160,
        y: -110,
      },
      {
        graphId,
        name: 'Sofia Morales',
        description: 'Community organizer and engineering coach.',
        avatarColor: '#10b981',
        tags: ['Coaching', 'Community'],
        properties: { role: 'Advisor', organization: 'Open Guild', location: 'Madrid' },
        x: 0,
        y: 130,
      },
      {
        graphId,
        name: 'Liam O’Connor',
        description: 'Frontend architect exploring creative canvas visualizations.',
        avatarColor: '#f59e0b',
        tags: ['Engineering'],
        properties: { role: 'Frontend Engineer', organization: 'Studio North', location: 'Dublin' },
        x: 240,
        y: 120,
      },
      {
        graphId,
        name: 'Nora Lindqvist',
        description: 'Researcher studying social network topologies.',
        avatarColor: '#ec4899',
        tags: ['Research', 'Community'],
        properties: { role: 'Network Scientist', organization: 'Nordic Lab', location: 'Stockholm' },
        x: -230,
        y: 130,
      },
    ])
    .returning();

  const [elena, marcus, sofia, liam, nora] = insertedPeople;
  if (!elena || !marcus || !sofia || !liam || !nora) return;

  await db.insert(connections).values([
    {
      graphId,
      sourcePersonId: elena.id,
      targetPersonId: marcus.id,
      typeId: colleagueTypeId,
      direction: 'bidirectional',
      description: 'Co-leading the collaborative graph project at Studio North.',
      properties: { organization: 'Studio North', active: true },
    },
    {
      graphId,
      sourcePersonId: elena.id,
      targetPersonId: marcus.id,
      typeId: friendTypeId,
      direction: 'bidirectional',
      description: 'Met at a design systems conference in 2022.',
      properties: { since: '2022-06-14', closeness: 5 },
    },
    {
      graphId,
      sourcePersonId: sofia.id,
      targetPersonId: elena.id,
      typeId: mentorsTypeId,
      direction: 'unidirectional',
      description: 'Mentors Elena on team leadership and workshop facilitation.',
      properties: { topic: 'Design Leadership', active: true },
    },
    {
      graphId,
      sourcePersonId: marcus.id,
      targetPersonId: liam.id,
      typeId: mentorsTypeId,
      direction: 'unidirectional',
      description: 'Guides Liam on real-time sync protocols and performance profiling.',
      properties: { topic: 'Realtime Systems', active: true },
    },
    {
      graphId,
      sourcePersonId: marcus.id,
      targetPersonId: liam.id,
      typeId: colleagueTypeId,
      direction: 'bidirectional',
      description: 'Same engineering squad at Studio North.',
      properties: { organization: 'Studio North', active: true },
    },
    {
      graphId,
      sourcePersonId: nora.id,
      targetPersonId: sofia.id,
      typeId: friendTypeId,
      direction: 'bidirectional',
      description: 'Long-time collaborators on open research meetups.',
      properties: { since: '2020-03-01', closeness: 4 },
    },
    {
      graphId,
      sourcePersonId: nora.id,
      targetPersonId: elena.id,
      typeId: familyTypeId,
      direction: 'bidirectional',
      description: 'Cousins who frequently trade book recommendations.',
      properties: { relation: 'Relative' },
    },
  ]);
}
