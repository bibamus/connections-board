import { useCallback, useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Check,
  Copy,
  Globe,
  Link2,
  Lock,
  Mail,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  type GraphInvite,
  type GraphMember,
  type GraphRole,
  type InviteRole,
  type LinkAccess,
  canManageGraphAccess,
} from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { useAuthStore } from '../store/authStore.js';
import { apiClient } from '../api/client.js';
import { getInitials } from '../engine/geometry.js';
import ui from './ui.module.css';
import styles from './ShareModal.module.css';

const LINK_ACCESS_OPTIONS: Array<{ value: LinkAccess; label: string; desc: string }> = [
  { value: 'private', label: 'Private (invited only)', desc: 'Only explicit members can open' },
  { value: 'view', label: 'Anyone with link can view', desc: 'Read-only access via URL' },
  { value: 'comment', label: 'Anyone with link can comment', desc: 'View & comment via URL' },
  { value: 'edit', label: 'Anyone with link can edit', desc: 'Full collaborative editing via URL' },
];

export function ShareModal() {
  const graph = useGraphStore((s) => s.graph);
  const open = useGraphStore((s) => s.shareModalOpen);
  const close = useGraphStore((s) => s.closeShareModal);
  const applyLinkAccessUpdated = useGraphStore((s) => s.applyLinkAccessUpdated);
  const pushToast = useGraphStore((s) => s.pushToast);

  const authUser = useAuthStore((s) => s.user);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const [members, setMembers] = useState<GraphMember[]>([]);
  const [invites, setInvites] = useState<GraphInvite[]>([]);
  const [loading, setLoading] = useState(false);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<InviteRole>('editor');
  const [inviting, setInviting] = useState(false);

  const [linkRole, setLinkRole] = useState<InviteRole>('editor');
  const [linkExpiryHours, setLinkExpiryHours] = useState<string>('168');
  const [generatedInviteUrl, setGeneratedInviteUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const isOwner = canManageGraphAccess(graph?.currentUserRole);

  const loadAccess = useCallback(async () => {
    if (!graph) return;
    setLoading(true);
    try {
      const res = await apiClient.getGraphAccess(graph.id);
      setMembers(res.members);
      setInvites(res.invites);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load sharing settings');
    } finally {
      setLoading(false);
    }
  }, [graph, pushToast]);

  useEffect(() => {
    if (!open || !graph) return;
    setGeneratedInviteUrl(null);
    void loadAccess();
  }, [open, graph?.id, loadAccess]);

  if (!graph) return null;

  const graphUrl = `${window.location.origin}/g/${encodeURIComponent(graph.slug)}`;

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
      pushToast('success', label);
    } catch {
      pushToast('info', text);
    }
  };

  const handleLinkAccessChange = async (next: LinkAccess) => {
    try {
      await apiClient.updateGraphAccess(graph.id, next);
      applyLinkAccessUpdated(next);
      pushToast('success', `Link access set to ${next}`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to update link access');
    }
  };

  const handleEmailInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setInviting(true);
    try {
      const res = await apiClient.inviteGraphMember(graph.id, {
        email: inviteEmail.trim(),
        role: inviteRole,
        expiresInHours: 168,
      });
      setInviteEmail('');
      if (res.inviteUrl) {
        setGeneratedInviteUrl(res.inviteUrl);
      }
      pushToast(
        'success',
        res.member
          ? `Added ${res.member.displayName} as ${res.member.role}`
          : 'Invitation created and emailed',
      );
      await loadAccess();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to invite collaborator');
    } finally {
      setInviting(false);
    }
  };

  const handleCreateInviteLink = async () => {
    setInviting(true);
    try {
      const hours = linkExpiryHours === 'never' ? null : Number(linkExpiryHours);
      const res = await apiClient.inviteGraphMember(graph.id, {
        role: linkRole,
        expiresInHours: hours,
      });
      if (res.inviteUrl) {
        setGeneratedInviteUrl(res.inviteUrl);
        await copyText(res.inviteUrl, 'Invite link copied to clipboard');
      }
      await loadAccess();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to create invite link');
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (memberId: string, role: GraphRole) => {
    try {
      const updated = await apiClient.updateGraphMemberRole(graph.id, memberId, role);
      setMembers((prev) => prev.map((m) => (m.id === memberId ? updated : m)));
      pushToast('success', `Updated role to ${role}`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to update member role');
    }
  };

  const handleRemoveMember = async (member: GraphMember) => {
    try {
      await apiClient.removeGraphMember(graph.id, member.id);
      setMembers((prev) => prev.filter((m) => m.id !== member.id));
      pushToast('info', `Removed ${member.displayName}`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to remove member');
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    try {
      await apiClient.revokeGraphInvite(graph.id, inviteId);
      setInvites((prev) => prev.filter((i) => i.id !== inviteId));
      pushToast('info', 'Invite revoked');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to revoke invite');
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className={ui.dialogOverlay} />
        <Dialog.Content className={ui.dialogContent} style={{ width: 'min(580px, calc(100vw - 32px))' }}>
          <div className={ui.dialogHeader}>
            <Dialog.Title className={ui.dialogTitle}>Share “{graph.name}”</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}>
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className={ui.dialogBody}>
            {/* General Link Access */}
            <div className={styles.section}>
              <span className={styles.sectionTitle}>General Link Access</span>
              <div className={styles.accessBox}>
                <div className={styles.accessInfo}>
                  <div className={styles.accessIcon}>
                    {graph.linkAccess === 'private' ? <Lock size={16} /> : <Globe size={16} />}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      {LINK_ACCESS_OPTIONS.find((o) => o.value === graph.linkAccess)?.label}
                    </div>
                    <div className={ui.muted}>
                      {LINK_ACCESS_OPTIONS.find((o) => o.value === graph.linkAccess)?.desc}
                    </div>
                  </div>
                </div>

                {isOwner ? (
                  <select
                    className={ui.select}
                    style={{ width: 210 }}
                    value={graph.linkAccess}
                    onChange={(e) => void handleLinkAccessChange(e.target.value as LinkAccess)}
                  >
                    {LINK_ACCESS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className={ui.badge}>Your role: {graph.currentUserRole}</span>
                )}
              </div>

              <div className={ui.rowBetween}>
                <span className={ui.muted} style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {graphUrl}
                </span>
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnSm}`}
                  onClick={() => void copyText(graphUrl, 'Graph link copied to clipboard')}
                >
                  {copiedUrl ? <Check size={13} /> : <Copy size={13} />} Copy Link
                </button>
              </div>
            </div>

            {isOwner && !authUser && (
              <>
                <hr className={ui.divider} />
                <div className={styles.accessBox}>
                  <div className={ui.muted}>
                    Sign in with a magic link to invite collaborators by email or manage member roles.
                  </div>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
                    onClick={() => {
                      close();
                      openAuthModal();
                    }}
                  >
                    Sign In
                  </button>
                </div>
              </>
            )}

            {isOwner && authUser && (
              <>
                <hr className={ui.divider} />

                {/* Invite by Email */}
                <form className={styles.section} onSubmit={handleEmailInvite}>
                  <span className={styles.sectionTitle}>Invite Collaborator by Email</span>
                  <div className={styles.inviteRow}>
                    <input
                      type="email"
                      className={ui.input}
                      placeholder="colleague@company.com"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                    />
                    <select
                      className={ui.select}
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value as InviteRole)}
                    >
                      <option value="editor">Editor</option>
                      <option value="commenter">Commenter</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button
                      type="submit"
                      className={`${ui.btn} ${ui.btnPrimary}`}
                      disabled={inviting || !inviteEmail.trim()}
                    >
                      <UserPlus size={14} /> Invite
                    </button>
                  </div>
                </form>

                {/* Shareable Invite Link */}
                <div className={styles.section}>
                  <span className={styles.sectionTitle}>Create Revocable Invite Link</span>
                  <div className={styles.inviteRow}>
                    <select
                      className={ui.select}
                      value={linkExpiryHours}
                      onChange={(e) => setLinkExpiryHours(e.target.value)}
                    >
                      <option value="24">Expires in 24 hours</option>
                      <option value="168">Expires in 7 days</option>
                      <option value="720">Expires in 30 days</option>
                      <option value="never">No expiration</option>
                    </select>
                    <select
                      className={ui.select}
                      value={linkRole}
                      onChange={(e) => setLinkRole(e.target.value as InviteRole)}
                    >
                      <option value="editor">Editor</option>
                      <option value="commenter">Commenter</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button
                      type="button"
                      className={ui.btn}
                      onClick={() => void handleCreateInviteLink()}
                      disabled={inviting}
                    >
                      <Link2 size={14} /> Generate
                    </button>
                  </div>

                  {generatedInviteUrl && (
                    <div className={styles.linkBox}>
                      <span className={styles.linkUrl}>{generatedInviteUrl}</span>
                      <button
                        type="button"
                        className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
                        onClick={() =>
                          void copyText(generatedInviteUrl, 'Invite link copied to clipboard')
                        }
                      >
                        <Copy size={12} /> Copy
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}

            <hr className={ui.divider} />

            {/* Members List */}
            <div className={styles.section}>
              <span className={styles.sectionTitle}>Members ({members.length})</span>
              {loading ? (
                <p className={ui.muted}>Loading members...</p>
              ) : members.length === 0 ? (
                <p className={ui.muted}>No explicit members yet.</p>
              ) : (
                <div className={styles.memberList}>
                  {members.map((m) => (
                    <div key={m.id} className={styles.memberRow}>
                      <div className={styles.memberIdentity}>
                        <span className={styles.avatar} style={{ background: m.color }}>
                          {getInitials(m.displayName)}
                        </span>
                        <div className={styles.memberText}>
                          <span className={styles.memberName}>
                            {m.displayName} {m.userId === authUser?.id ? '(You)' : ''}
                          </span>
                          <span className={styles.memberEmail}>{m.email}</span>
                        </div>
                      </div>

                      <div className={styles.memberControls}>
                        {isOwner && authUser ? (
                          <>
                            <select
                              className={ui.select}
                              style={{ width: 120 }}
                              value={m.role}
                              onChange={(e) =>
                                void handleRoleChange(m.id, e.target.value as GraphRole)
                              }
                            >
                              <option value="owner">Owner</option>
                              <option value="editor">Editor</option>
                              <option value="commenter">Commenter</option>
                              <option value="viewer">Viewer</option>
                            </select>
                            <button
                              type="button"
                              className={`${ui.btn} ${ui.btnDanger} ${ui.btnIcon}`}
                              onClick={() => void handleRemoveMember(m)}
                              title="Remove member"
                            >
                              <Trash2 size={13} />
                            </button>
                          </>
                        ) : (
                          <span className={ui.badge}>{m.role}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Pending Invites */}
            {isOwner && invites.length > 0 && (
              <>
                <hr className={ui.divider} />
                <div className={styles.section}>
                  <span className={styles.sectionTitle}>Active Invites ({invites.length})</span>
                  <div className={styles.memberList}>
                    {invites.map((inv) => (
                      <div key={inv.id} className={styles.memberRow}>
                        <div className={styles.memberIdentity}>
                          <div className={styles.accessIcon}>
                            {inv.email ? <Mail size={14} /> : <Link2 size={14} />}
                          </div>
                          <div className={styles.memberText}>
                            <span className={styles.memberName}>
                              {inv.email ?? 'Shareable invite link'}
                            </span>
                            <span className={styles.memberEmail}>
                              Role: {inv.role} · Uses: {inv.useCount}
                              {inv.maxUses ? `/${inv.maxUses}` : ''}
                              {inv.expiresAt
                                ? ` · Expires ${new Date(inv.expiresAt).toLocaleDateString()}`
                                : ''}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`${ui.btn} ${ui.btnDanger} ${ui.btnSm}`}
                          onClick={() => void handleRevokeInvite(inv.id)}
                        >
                          Revoke
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
