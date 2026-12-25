export type CommentBodyToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string }
  | { type: 'user_mention'; userId: string; label: string }
  | { type: 'person_mention'; personId: string; label: string };

const USER_MENTION_RE = /@\[([^\]\r\n]{1,120})\]\(user:([0-9a-fA-F-]{36})\)/g;
const PERSON_MENTION_RE = /#\[([^\]\r\n]{1,120})\]\(person:([0-9a-fA-F-]{36})\)/g;

const COMBINED_TOKEN_RE =
  /@\[([^\]\r\n]{1,120})\]\(user:([0-9a-fA-F-]{36})\)|#\[([^\]\r\n]{1,120})\]\(person:([0-9a-fA-F-]{36})\)|`([^`\r\n]{1,200})`|\*\*([^*\r\n]{1,400})\*\*|\*([^*\r\n]{1,400})\*/g;

export function formatUserMentionToken(displayName: string, userId: string): string {
  const safeLabel = displayName.replace(/[\]\r\n]/g, '').trim() || 'User';
  return `@[${safeLabel}](user:${userId})`;
}

export function formatPersonMentionToken(personName: string, personId: string): string {
  const safeLabel = personName.replace(/[\]\r\n]/g, '').trim() || 'Person';
  return `#[${safeLabel}](person:${personId})`;
}

/**
 * Extracts structured `@[Name](user:uuid)` and `#[Name](person:uuid)` references from a comment body.
 */
export function extractStructuredMentions(body: string): {
  userIds: string[];
  personIds: string[];
} {
  const userIds = new Set<string>();
  const personIds = new Set<string>();

  for (const match of body.matchAll(USER_MENTION_RE)) {
    const id = match[2];
    if (id) userIds.add(id.toLowerCase());
  }
  for (const match of body.matchAll(PERSON_MENTION_RE)) {
    const id = match[2];
    if (id) personIds.add(id.toLowerCase());
  }

  return {
    userIds: Array.from(userIds),
    personIds: Array.from(personIds),
  };
}

/**
 * Converts a comment body containing structured mention tokens into clean plain text
 * suitable for notification snippets or activity previews.
 */
export function commentBodyToPlainText(body: string, maxLength?: number): string {
  const cleaned = body
    .replace(USER_MENTION_RE, '@$1')
    .replace(PERSON_MENTION_RE, '#$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (maxLength !== undefined && cleaned.length > maxLength) {
    return `${cleaned.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
  }
  return cleaned;
}

/**
 * Tokenizes a comment body into safe inline segments for XSS-free React rendering.
 */
export function tokenizeCommentBody(body: string): CommentBodyToken[] {
  const tokens: CommentBodyToken[] = [];
  let lastIndex = 0;

  for (const match of body.matchAll(COMBINED_TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      tokens.push({ type: 'text', text: body.slice(lastIndex, index) });
    }

    if (match[1] !== undefined && match[2] !== undefined) {
      tokens.push({ type: 'user_mention', label: match[1], userId: match[2].toLowerCase() });
    } else if (match[3] !== undefined && match[4] !== undefined) {
      tokens.push({ type: 'person_mention', label: match[3], personId: match[4].toLowerCase() });
    } else if (match[5] !== undefined) {
      tokens.push({ type: 'code', text: match[5] });
    } else if (match[6] !== undefined) {
      tokens.push({ type: 'bold', text: match[6] });
    } else if (match[7] !== undefined) {
      tokens.push({ type: 'italic', text: match[7] });
    }

    lastIndex = index + match[0].length;
  }

  if (lastIndex < body.length) {
    tokens.push({ type: 'text', text: body.slice(lastIndex) });
  }

  return tokens;
}
