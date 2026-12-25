import { describe, expect, it } from 'vitest';
import {
  commentBodyToPlainText,
  createThreadSchema,
  extractStructuredMentions,
  formatPersonMentionToken,
  formatUserMentionToken,
  tokenizeCommentBody,
  updateCommentSchema,
  updateThreadSchema,
} from '../index.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const PERSON_ID = '22222222-2222-4222-8222-222222222222';

describe('FEAT-07 shared mention parsing & schemas', () => {
  it('extracts structured user and person mentions without duplicates', () => {
    const body = `Hey ${formatUserMentionToken('Alice', USER_ID)}, is ${formatPersonMentionToken('Maya Lin', PERSON_ID)} still mentoring? cc ${formatUserMentionToken('Alice', USER_ID)}`;
    const parsed = extractStructuredMentions(body);
    expect(parsed.userIds).toEqual([USER_ID]);
    expect(parsed.personIds).toEqual([PERSON_ID]);
  });

  it('tokenizes markdown and mention tokens safely without interpreting HTML', () => {
    const body = `Check **bold**, *italic*, \`code\`, ${formatUserMentionToken('Bob', USER_ID)}, ${formatPersonMentionToken('Priya', PERSON_ID)}, and <script>alert(1)</script>`;
    const tokens = tokenizeCommentBody(body);

    expect(tokens).toContainEqual({ type: 'bold', text: 'bold' });
    expect(tokens).toContainEqual({ type: 'italic', text: 'italic' });
    expect(tokens).toContainEqual({ type: 'code', text: 'code' });
    expect(tokens).toContainEqual({ type: 'user_mention', userId: USER_ID, label: 'Bob' });
    expect(tokens).toContainEqual({ type: 'person_mention', personId: PERSON_ID, label: 'Priya' });
    expect(tokens.some((t) => t.type === 'text' && t.text.includes('<script>alert(1)</script>'))).toBe(true);
  });

  it('converts bodies with tokens into clean plain text snippets', () => {
    const body = `**Ping** ${formatUserMentionToken('Sam', USER_ID)} about ${formatPersonMentionToken('Jordan', PERSON_ID)}`;
    expect(commentBodyToPlainText(body)).toBe('Ping @Sam about #Jordan');
    expect(commentBodyToPlainText(body, 12)).toBe('Ping @Sam a…');
  });

  it('validates thread and comment schemas strictly', () => {
    expect(
      createThreadSchema.safeParse({
        anchorType: 'person',
        personId: PERSON_ID,
        body: 'Looks good!',
      }).success,
    ).toBe(true);

    expect(
      createThreadSchema.safeParse({
        anchorType: 'person',
        body: 'Missing personId',
      }).success,
    ).toBe(false);

    expect(
      createThreadSchema.safeParse({
        anchorType: 'canvas',
        x: 120,
        y: -45,
        body: 'Pinned note',
      }).success,
    ).toBe(true);

    expect(updateThreadSchema.safeParse({}).success).toBe(false);
    expect(updateThreadSchema.safeParse({ status: 'resolved' }).success).toBe(true);
    expect(updateCommentSchema.safeParse({ toggleReaction: '👍' }).success).toBe(true);
    expect(updateCommentSchema.safeParse({}).success).toBe(false);
  });
});
