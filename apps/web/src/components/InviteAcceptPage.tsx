import { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, Loader2, Network, UserPlus } from 'lucide-react';
import type { GraphInvitePreview } from '@connections/shared';
import { apiClient } from '../api/client.js';
import { useAuthStore } from '../store/authStore.js';
import { useGraphStore } from '../store/graphStore.js';
import { MagicLinkForm } from './MagicLinkForm.js';
import ui from './ui.module.css';
import styles from './Auth.module.css';

interface InviteAcceptPageProps {
  token: string;
  onNavigate: (path: string) => void;
}

export function InviteAcceptPage({ token, onNavigate }: InviteAcceptPageProps) {
  const user = useAuthStore((s) => s.user);
  const authStatus = useAuthStore((s) => s.authStatus);
  const pushToast = useGraphStore((s) => s.pushToast);

  const [preview, setPreview] = useState<GraphInvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void apiClient
      .getInvitePreview(token)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Invitation not found');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleAccept = async () => {
    setAccepting(true);
    setError(null);
    try {
      const res = await apiClient.acceptInvite(token);
      pushToast('success', `Joined graph as ${res.role}`);
      onNavigate(`/g/${encodeURIComponent(res.slug)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not accept invitation');
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brandRow}>
          <div className={styles.logoBox}>
            <Network size={20} />
          </div>
          <h1 className={styles.heading}>Graph Invitation</h1>
        </div>

        {loading || authStatus === 'loading' ? (
          <div className={ui.row} style={{ color: 'var(--text-secondary)' }}>
            <Loader2 size={18} /> Loading invitation...
          </div>
        ) : error && !preview ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className={ui.row} style={{ color: 'var(--danger)' }}>
              <AlertCircle size={18} />
              <strong>{error}</strong>
            </div>
            <button type="button" className={ui.btn} onClick={() => onNavigate('/')}>
              Back to All Graphs
            </button>
          </div>
        ) : preview ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className={styles.infoBanner}>
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4 }}>
                {preview.graphName}
              </div>
              <div>
                You&apos;ve been invited with <strong>{preview.role}</strong> access.
                {preview.email ? ` (Restricted to ${preview.email})` : ''}
              </div>
            </div>

            {preview.expired || preview.exhausted ? (
              <div className={ui.row} style={{ color: 'var(--danger)' }}>
                <AlertCircle size={18} />
                <strong>
                  {preview.expired
                    ? 'This invitation link has expired.'
                    : 'This invitation link has reached its maximum number of uses.'}
                </strong>
              </div>
            ) : user ? (
              <>
                {error && <p className={ui.errorText}>{error}</p>}
                <div className={ui.row} style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  <CheckCircle2 size={15} style={{ color: 'var(--success)' }} />
                  Signed in as <strong>{user.email}</strong>
                </div>
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnPrimary}`}
                  disabled={accepting}
                  onClick={() => void handleAccept()}
                >
                  <UserPlus size={15} />
                  {accepting ? 'Joining...' : `Accept & Open ${preview.graphName}`}
                  <ArrowRight size={14} />
                </button>
              </>
            ) : (
              <>
                <p className={styles.subtext}>
                  Sign in with your email magic link to accept this invitation:
                </p>
                <MagicLinkForm
                  initialEmail={preview.email ?? ''}
                  redirectTo={`/invite/${encodeURIComponent(token)}`}
                  onNavigate={onNavigate}
                />
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
