import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Monitor, Save, Trash2, X } from 'lucide-react';
import type { UserSession } from '@connections/shared';
import { useAuthStore } from '../store/authStore.js';
import { useGraphStore } from '../store/graphStore.js';
import { apiClient } from '../api/client.js';
import { COLLABORATOR_COLORS } from '../realtime/identity.js';
import ui from './ui.module.css';
import styles from './Auth.module.css';

export function ProfileModal() {
  const user = useAuthStore((s) => s.user);
  const open = useAuthStore((s) => s.profileModalOpen);
  const close = useAuthStore((s) => s.closeProfileModal);
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const pushToast = useGraphStore((s) => s.pushToast);

  const [displayName, setDisplayName] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [color, setColor] = useState('#6366f1');
  const [saving, setSaving] = useState(false);

  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);

  useEffect(() => {
    if (!open || !user) return;
    setDisplayName(user.displayName);
    setAvatarUrl(user.avatarUrl ?? '');
    setColor(user.color);

    setLoadingSessions(true);
    void apiClient
      .listSessions()
      .then(setSessions)
      .catch(() => setSessions([]))
      .finally(() => setLoadingSessions(false));
  }, [open, user]);

  if (!user) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    setSaving(true);
    try {
      await updateProfile({
        displayName: displayName.trim(),
        avatarUrl: avatarUrl.trim() ? avatarUrl.trim() : null,
        color,
      });
      pushToast('success', 'Profile updated');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    try {
      await apiClient.revokeSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      pushToast('info', 'Session revoked');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to revoke session');
    }
  };

  const handleRevokeOthers = async () => {
    try {
      const count = await apiClient.revokeOtherSessions();
      setSessions((prev) => prev.filter((s) => s.isCurrent));
      pushToast('info', `Revoked ${count} other session(s)`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to revoke sessions');
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className={ui.dialogOverlay} />
        <Dialog.Content className={`${ui.dialogContent} ${ui.dialogContentSm}`}>
          <div className={ui.dialogHeader}>
            <Dialog.Title className={ui.dialogTitle}>Account &amp; Sessions</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}>
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className={ui.dialogBody}>
            <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className={ui.field}>
                <label className={ui.fieldLabel}>Email</label>
                <input className={ui.input} value={user.email} disabled />
              </div>

              <div className={ui.field}>
                <label className={ui.fieldLabel}>Display Name</label>
                <input
                  className={ui.input}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                />
              </div>

              <div className={ui.field}>
                <label className={ui.fieldLabel}>Avatar URL (Optional)</label>
                <input
                  type="url"
                  className={ui.input}
                  placeholder="https://..."
                  value={avatarUrl}
                  onChange={(e) => setAvatarUrl(e.target.value)}
                />
              </div>

              <div className={ui.field}>
                <span className={ui.fieldLabel}>Collaborator Color</span>
                <div className={styles.swatches}>
                  {COLLABORATOR_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`${styles.swatch} ${color === c ? styles.swatchActive : ''}`}
                      style={{ background: c }}
                      onClick={() => setColor(c)}
                    />
                  ))}
                </div>
              </div>

              <div>
                <button type="submit" className={`${ui.btn} ${ui.btnPrimary}`} disabled={saving}>
                  <Save size={14} /> {saving ? 'Saving...' : 'Save Profile'}
                </button>
              </div>
            </form>

            <hr className={ui.divider} />

            <div className={ui.rowBetween}>
              <strong style={{ fontSize: 13 }}>Active 30-Day Sessions</strong>
              {sessions.length > 1 && (
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                  onClick={() => void handleRevokeOthers()}
                >
                  Revoke Others
                </button>
              )}
            </div>

            {loadingSessions ? (
              <p className={ui.muted}>Loading sessions...</p>
            ) : (
              <div className={styles.sessionList}>
                {sessions.map((s) => (
                  <div key={s.id} className={styles.sessionItem}>
                    <div className={styles.sessionMeta}>
                      <div className={ui.row}>
                        <Monitor size={13} />
                        <span className={styles.sessionAgent}>{s.userAgent}</span>
                        {s.isCurrent && <span className={ui.badge}>Current</span>}
                      </div>
                      <span className={ui.muted}>
                        Expires {new Date(s.expiresAt).toLocaleDateString()}
                        {s.ipAddress ? ` · ${s.ipAddress}` : ''}
                      </span>
                    </div>
                    {!s.isCurrent && (
                      <button
                        type="button"
                        className={`${ui.btn} ${ui.btnDanger} ${ui.btnIcon}`}
                        onClick={() => void handleRevokeSession(s.id)}
                        title="Revoke session"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
