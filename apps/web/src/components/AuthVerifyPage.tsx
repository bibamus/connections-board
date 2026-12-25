import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Network } from 'lucide-react';
import { useAuthStore } from '../store/authStore.js';
import type { MagicLinkVerifyResponse } from '../api/client.js';
import { MagicLinkForm } from './MagicLinkForm.js';
import ui from './ui.module.css';
import styles from './Auth.module.css';

// Deduplicate token verification calls across React StrictMode double-mounts
const inFlightVerifications = new Map<string, Promise<MagicLinkVerifyResponse>>();

interface AuthVerifyPageProps {
  token: string | null;
  onNavigate: (path: string) => void;
}

export function AuthVerifyPage({ token, onNavigate }: AuthVerifyPageProps) {
  const verifyMagicLink = useAuthStore((s) => s.verifyMagicLink);

  const [status, setStatus] = useState<'verifying' | 'success' | 'error'>('verifying');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [targetPath, setTargetPath] = useState<string>('/');

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setErrorMessage('Missing sign-in token in link.');
      return;
    }

    let cancelled = false;
    let promise = inFlightVerifications.get(token);
    if (!promise) {
      promise = verifyMagicLink(token);
      inFlightVerifications.set(token, promise);
    }

    promise
      .then((res) => {
        if (cancelled) return;
        const next = res.redirectTo || '/';
        setTargetPath(next);
        setStatus('success');
        setTimeout(() => {
          onNavigate(next);
        }, 650);
      })
      .catch((err) => {
        if (cancelled) return;
        setStatus('error');
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'This sign-in link is invalid, expired, or has already been used.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [token, verifyMagicLink, onNavigate]);

  return (
    <div className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brandRow}>
          <div className={styles.logoBox}>
            <Network size={20} />
          </div>
          <h1 className={styles.heading}>Connections</h1>
        </div>

        {status === 'verifying' && (
          <div className={ui.row} style={{ padding: '12px 0', color: 'var(--text-secondary)' }}>
            <Loader2 size={18} />
            <span>Verifying your magic sign-in link...</span>
          </div>
        )}

        {status === 'success' && (
          <div className={styles.sentBox}>
            <div className={ui.row}>
              <CheckCircle2 size={18} style={{ color: 'var(--success)' }} />
              <strong>Signed in!</strong>
            </div>
            <div>Your 30-day session is active. Redirecting...</div>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
              onClick={() => onNavigate(targetPath)}
            >
              Continue now
            </button>
          </div>
        )}

        {status === 'error' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className={ui.row} style={{ color: 'var(--danger)' }}>
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <strong>{errorMessage}</strong>
            </div>
            <p className={styles.subtext}>Request a fresh magic sign-in link below:</p>
            <MagicLinkForm onNavigate={onNavigate} />
          </div>
        )}
      </div>
    </div>
  );
}
