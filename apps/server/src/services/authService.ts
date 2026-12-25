import crypto from 'node:crypto';
import { and, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import type { AuthUser, UpdateProfileInput, UserSession } from '@connections/shared';
import type { AppDatabase } from '../db/index.js';
import { magicLinkTokens, sessions, users } from '../db/schema.js';
import type { EmailService } from './emailService.js';
import { AppError } from './errors.js';

export const SESSION_COOKIE_NAME = 'connections_session';
export const SESSION_TTL_DAYS = 30;
export const SESSION_MAX_AGE_SECONDS = SESSION_TTL_DAYS * 24 * 60 * 60; // 2,592,000s (30 days)
export const SESSION_TTL_MS = SESSION_MAX_AGE_SECONDS * 1000;
export const MAGIC_LINK_TTL_MINUTES = 15;
export const MAGIC_LINK_TTL_MS = MAGIC_LINK_TTL_MINUTES * 60 * 1000;

const USER_COLORS = [
  '#6366f1',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
  '#ef4444',
  '#14b8a6',
];

export function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function buildSessionCookie(
  token: string,
  options: { secure: boolean; maxAgeSeconds?: number },
): string {
  const maxAge = options.maxAgeSeconds ?? SESSION_MAX_AGE_SECONDS;
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookie(options: { secure: boolean }): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function sanitizeRedirectPath(redirectTo: string | undefined): string | null {
  if (!redirectTo) return null;
  const trimmed = redirectTo.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return null;
  }
  return trimmed.slice(0, 500);
}

function toIso(d: Date | string): string {
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function defaultDisplayNameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? 'User';
  const cleaned = local
    .replace(/[._+-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
  return (cleaned || 'User').slice(0, 60);
}

function deterministicColor(email: string): string {
  let hash = 0;
  for (let i = 0; i < email.length; i++) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  return USER_COLORS[hash % USER_COLORS.length] ?? '#6366f1';
}

export function mapAuthUser(row: typeof users.$inferSelect): AuthUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    color: row.color,
    emailVerifiedAt: row.emailVerifiedAt ? toIso(row.emailVerifiedAt) : null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export interface AuthServiceOptions {
  appUrl: string;
  exposeDevMagicLink?: boolean;
  rateLimitMaxPerEmail?: number;
  rateLimitMaxPerIp?: number;
  rateLimitWindowMs?: number;
}

export class AuthService {
  private readonly emailAttempts = new Map<string, number[]>();
  private readonly ipAttempts = new Map<string, number[]>();
  private readonly rateLimitMaxPerEmail: number;
  private readonly rateLimitMaxPerIp: number;
  private readonly rateLimitWindowMs: number;
  private readonly exposeDevMagicLink: boolean;

  constructor(
    private readonly db: AppDatabase,
    private readonly emailService: EmailService,
    private readonly options: AuthServiceOptions,
  ) {
    this.rateLimitMaxPerEmail = options.rateLimitMaxPerEmail ?? 6;
    this.rateLimitMaxPerIp = options.rateLimitMaxPerIp ?? 25;
    this.rateLimitWindowMs = options.rateLimitWindowMs ?? 15 * 60 * 1000;
    this.exposeDevMagicLink =
      options.exposeDevMagicLink ??
      (process.env.NODE_ENV !== 'production' && emailService.isDevConsoleTransport);
  }

  getAppUrl(): string {
    return this.options.appUrl.replace(/\/+$/, '');
  }

  private checkRateLimit(bucket: Map<string, number[]>, key: string, max: number): void {
    const now = Date.now();
    const cutoff = now - this.rateLimitWindowMs;
    const recent = (bucket.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= max) {
      throw new AppError(429, 'Too many sign-in link requests. Please wait a few minutes and try again.');
    }
    recent.push(now);
    bucket.set(key, recent);
  }

  async requestMagicLink(params: {
    email: string;
    redirectTo?: string;
    ipAddress?: string;
  }): Promise<{
    ok: true;
    message: string;
    expiresInMinutes: number;
    devMagicLink?: string;
  }> {
    const normalizedEmail = params.email.trim().toLowerCase();
    const ip = params.ipAddress?.trim() || 'unknown';

    this.checkRateLimit(this.emailAttempts, normalizedEmail, this.rateLimitMaxPerEmail);
    if (ip !== 'unknown') {
      this.checkRateLimit(this.ipAttempts, ip, this.rateLimitMaxPerIp);
    }

    const rawToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS);
    const safeRedirect = sanitizeRedirectPath(params.redirectTo);

    await this.db.insert(magicLinkTokens).values({
      email: normalizedEmail,
      tokenHash,
      redirectTo: safeRedirect,
      expiresAt,
      requestedIp: ip,
    });

    const magicLinkUrl = `${this.getAppUrl()}/auth/verify?token=${encodeURIComponent(rawToken)}`;

    await this.emailService.sendMagicLinkEmail({
      to: normalizedEmail,
      magicLinkUrl,
      expiresMinutes: MAGIC_LINK_TTL_MINUTES,
    });

    return {
      ok: true,
      message: 'Check your email for your sign-in link.',
      expiresInMinutes: MAGIC_LINK_TTL_MINUTES,
      ...(this.exposeDevMagicLink ? { devMagicLink: magicLinkUrl } : {}),
    };
  }

  async verifyMagicLink(params: {
    token: string;
    userAgent?: string;
    ipAddress?: string;
  }): Promise<{
    user: AuthUser;
    sessionId: string;
    sessionToken: string;
    expiresAt: Date;
    redirectTo: string | null;
  }> {
    const tokenHash = sha256Hex(params.token.trim());
    const now = new Date();

    // Atomic single-use consumption: only succeeds if not consumed and not expired
    const [consumed] = await this.db
      .update(magicLinkTokens)
      .set({ consumedAt: now })
      .where(
        and(
          eq(magicLinkTokens.tokenHash, tokenHash),
          isNull(magicLinkTokens.consumedAt),
          gt(magicLinkTokens.expiresAt, now),
        ),
      )
      .returning();

    if (!consumed) {
      throw new AppError(400, 'This sign-in link is invalid, expired, or has already been used.');
    }

    const normalizedEmail = consumed.email.toLowerCase();
    let [userRow] = await this.db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail));

    if (!userRow) {
      const [created] = await this.db
        .insert(users)
        .values({
          email: normalizedEmail,
          displayName: defaultDisplayNameFromEmail(normalizedEmail),
          color: deterministicColor(normalizedEmail),
          emailVerifiedAt: now,
        })
        .returning();
      if (!created) {
        throw new AppError(500, 'Failed to create user account');
      }
      userRow = created;
    } else if (!userRow.emailVerifiedAt) {
      const [verified] = await this.db
        .update(users)
        .set({ emailVerifiedAt: now, updatedAt: now })
        .where(eq(users.id, userRow.id))
        .returning();
      if (verified) userRow = verified;
    }

    const sessionToken = generateOpaqueToken(32);
    const sessionTokenHash = sha256Hex(sessionToken);
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

    const [sessionRow] = await this.db
      .insert(sessions)
      .values({
        userId: userRow.id,
        tokenHash: sessionTokenHash,
        userAgent: (params.userAgent ?? '').slice(0, 300),
        ipAddress: (params.ipAddress ?? '').slice(0, 100),
        expiresAt,
      })
      .returning();

    if (!sessionRow) {
      throw new AppError(500, 'Failed to create session');
    }

    return {
      user: mapAuthUser(userRow),
      sessionId: sessionRow.id,
      sessionToken,
      expiresAt,
      redirectTo: sanitizeRedirectPath(consumed.redirectTo ?? undefined),
    };
  }

  async getSessionUser(rawToken: string | undefined): Promise<{
    user: AuthUser;
    sessionId: string;
    expiresAt: string;
  } | null> {
    if (!rawToken) return null;
    const tokenHash = sha256Hex(rawToken);
    const now = new Date();

    const rows = await this.db
      .select({
        sessionId: sessions.id,
        expiresAt: sessions.expiresAt,
        user: users,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
      .limit(1);

    const match = rows[0];
    if (!match) return null;

    return {
      user: mapAuthUser(match.user),
      sessionId: match.sessionId,
      expiresAt: toIso(match.expiresAt),
    };
  }

  async revokeSessionByToken(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    const tokenHash = sha256Hex(rawToken);
    await this.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
  }

  async listUserSessions(userId: string, currentSessionId: string | null): Promise<UserSession[]> {
    const now = new Date();
    const rows = await this.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
      .orderBy(desc(sessions.createdAt));

    return rows.map((row) => ({
      id: row.id,
      userAgent: row.userAgent || 'Browser session',
      ipAddress: row.ipAddress || '',
      expiresAt: toIso(row.expiresAt),
      createdAt: toIso(row.createdAt),
      isCurrent: row.id === currentSessionId,
    }));
  }

  async revokeSessionById(userId: string, sessionId: string): Promise<void> {
    const [deleted] = await this.db
      .delete(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
      .returning({ id: sessions.id });
    if (!deleted) {
      throw new AppError(404, 'Session not found');
    }
  }

  async revokeOtherSessions(userId: string, currentSessionId: string): Promise<number> {
    const deleted = await this.db
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)))
      .returning({ id: sessions.id });
    return deleted.length;
  }

  async updateProfile(userId: string, patch: UpdateProfileInput): Promise<AuthUser> {
    const [existing] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!existing) {
      throw new AppError(404, 'User not found');
    }

    const [updated] = await this.db
      .update(users)
      .set({
        displayName: patch.displayName ?? existing.displayName,
        avatarUrl: patch.avatarUrl !== undefined ? patch.avatarUrl : existing.avatarUrl,
        color: patch.color ?? existing.color,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();

    if (!updated) throw new AppError(404, 'User not found');
    return mapAuthUser(updated);
  }
}
