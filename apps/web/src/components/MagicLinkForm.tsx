import { useState } from 'react';
import { ArrowRight, CheckCircle2, Mail, Sparkles } from 'lucide-react';
import { useAuthStore } from '../store/authStore.js';
import ui from './ui.module.css';
import styles from './Auth.module.css';

interface MagicLinkFormProps {
  redirectTo?: string;
  initialEmail?: string;
  onNavigate?: (path: string) => void;
}

export function MagicLinkForm({ redirectTo, initialEmail = '', onNavigate }: MagicLinkFormProps) {
  const requestMagicLink = useAuthStore((s) => s.requestMagicLink);

  const [email, setEmail] = useState(initialEmail);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [expiresInMinutes, setExpiresInMinutes] = useState(15);
  const [devMagicLink, setDevMagicLink] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = email.trim();
    if (!clean) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await requestMagicLink(clean, redirectTo);
      setSentTo(clean);
      setExpiresInMinutes(res.expiresInMinutes);
      setDevMagicLink(res.devMagicLink ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send sign-in link');
    } finally {
      setSubmitting(false);
    }
  };

  if (sentTo) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className={styles.sentBox}>
          <div className={ui.row}>
            <CheckCircle2 size={18} style={{ color: 'var(--success)', flexShrink: 0 }} />
            <strong>Check your inbox</strong>
          </div>
          <div>
            We sent a single-use magic sign-in link to <strong>{sentTo}</strong>. It expires in{' '}
            {expiresInMinutes} minutes. Once verified, your session stays active for{' '}
            <strong>30 days</strong>.
          </div>
        </div>

        {devMagicLink && (
          <div className={styles.devBox}>
            <div className={ui.row}>
              <Sparkles size={14} style={{ color: 'var(--accent)' }} />
              <strong>Local Dev Email Transport</strong>
            </div>
            <span className={styles.devUrl}>{devMagicLink}</span>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
              onClick={() => {
                try {
                  const parsed = new URL(devMagicLink);
                  const rel = `${parsed.pathname}${parsed.search}`;
                  if (onNavigate) {
                    onNavigate(rel);
                  } else {
                    window.location.href = rel;
                  }
                } catch {
                  window.location.href = devMagicLink;
                }
              }}
            >
              Open Magic Link Now <ArrowRight size={13} />
            </button>
          </div>
        )}

        <button
          type="button"
          className={ui.btn}
          onClick={() => {
            setSentTo(null);
            setDevMagicLink(null);
          }}
        >
          Use a different email
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className={ui.field}>
        <label className={ui.fieldLabel} htmlFor="magic-link-email">
          Email Address
        </label>
        <input
          id="magic-link-email"
          type="email"
          className={ui.input}
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          autoFocus
        />
      </div>

      {error && <p className={ui.errorText}>{error}</p>}

      <button
        type="submit"
        className={`${ui.btn} ${ui.btnPrimary}`}
        disabled={submitting || !email.trim()}
      >
        <Mail size={15} />
        {submitting ? 'Sending magic link...' : 'Email me a magic sign-in link'}
      </button>

      <div className={styles.infoBanner}>
        No passwords required. We&apos;ll email you a single-use login link and keep you signed in
        for <strong>30 days</strong>.
      </div>
    </form>
  );
}
