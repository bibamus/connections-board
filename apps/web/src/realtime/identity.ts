import type { CollaboratorIdentity } from '@connections/shared';

const STORAGE_KEY = 'connections_collaborator_identity_v1';

const ADJECTIVES = ['Swift', 'Bright', 'Calm', 'Clever', 'Vivid', 'Solar', 'Nordic', 'Curious'];
const NOUNS = ['Fox', 'Owl', 'Lynx', 'Heron', 'Otter', 'Falcon', 'Bear', 'Finch'];
export const COLLABORATOR_COLORS = [
  '#6366f1',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
  '#ef4444',
  '#14b8a6',
];

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `client-${Math.random().toString(36).slice(2, 10)}`;
}

export function loadOrCreateIdentity(): CollaboratorIdentity {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CollaboratorIdentity>;
      if (parsed.clientId && parsed.name && parsed.color) {
        return {
          clientId: parsed.clientId,
          name: parsed.name,
          color: parsed.color,
        };
      }
    }
  } catch {
    // ignore storage failures
  }

  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)] ?? 'Swift';
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)] ?? 'Fox';
  const color =
    COLLABORATOR_COLORS[Math.floor(Math.random() * COLLABORATOR_COLORS.length)] ?? '#6366f1';

  const identity: CollaboratorIdentity = {
    clientId: randomId(),
    name: `${adj} ${noun}`,
    color,
  };
  saveIdentity(identity);
  return identity;
}

export function saveIdentity(identity: CollaboratorIdentity): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // ignore storage failures
  }
}
