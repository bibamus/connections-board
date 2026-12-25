import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  FolderKanban,
  GitFork,
  Globe,
  Lock,
  LogIn,
  Moon,
  Network,
  Plus,
  Share2,
  Sun,
  Trash2,
  Users,
} from 'lucide-react';
import {
  type GraphSummary,
  type LinkAccess,
  canManageGraphAccess,
} from '@connections/shared';
import { apiClient } from '../api/client.js';
import { useGraphStore } from '../store/graphStore.js';
import { useAuthStore } from '../store/authStore.js';
import { AccountMenu } from './AccountMenu.js';
import { NotificationBell } from './comments/NotificationBell.js';
import ui from './ui.module.css';
import styles from './GraphHome.module.css';

interface GraphHomeProps {
  onOpenGraph: (slug: string) => void;
  onNavigate?: (path: string) => void;
}

type HomeTab = 'all' | 'mine' | 'shared' | 'workspaces';

export function GraphHome({ onOpenGraph, onNavigate }: GraphHomeProps) {
  const theme = useGraphStore((s) => s.theme);
  const setTheme = useGraphStore((s) => s.setTheme);
  const pushToast = useGraphStore((s) => s.pushToast);

  const user = useAuthStore((s) => s.user);
  const authStatus = useAuthStore((s) => s.authStatus);
  const authRequired = useAuthStore((s) => s.authRequired);
  const allowGuestGraphs = useAuthStore((s) => s.allowGuestGraphs);
  const workspaces = useAuthStore((s) => s.workspaces);
  const createWorkspace = useAuthStore((s) => s.createWorkspace);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const [activeTab, setActiveTab] = useState<HomeTab>('all');
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>('');
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [creatingWs, setCreatingWs] = useState(false);

  const [graphs, setGraphs] = useState<GraphSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [createWorkspaceId, setCreateWorkspaceId] = useState<string>('');
  const [createLinkAccess, setCreateLinkAccess] = useState<LinkAccess>(user ? 'private' : 'edit');
  const [seedStarterData, setSeedStarterData] = useState(true);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setCreateLinkAccess(user ? 'private' : 'edit');
  }, [user]);

  useEffect(() => {
    if (activeTab === 'workspaces' && workspaces.length > 0 && !selectedWorkspaceId) {
      setSelectedWorkspaceId(workspaces[0]!.id);
    }
  }, [activeTab, workspaces, selectedWorkspaceId]);

  const fetchGraphs = useCallback(async () => {
    if (authStatus === 'loading') return;
    if (activeTab === 'workspaces' && !selectedWorkspaceId) {
      setGraphs([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const list = await apiClient.listGraphs(
        activeTab === 'workspaces'
          ? { scope: 'workspace', workspaceId: selectedWorkspaceId }
          : { scope: activeTab },
      );
      setGraphs(list);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load graphs');
    } finally {
      setLoading(false);
    }
  }, [activeTab, selectedWorkspaceId, authStatus, pushToast]);

  useEffect(() => {
    void fetchGraphs();
  }, [fetchGraphs, user?.id]);

  const canCreateGraph = Boolean(user) || (!authRequired && allowGuestGraphs);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (!canCreateGraph) {
      openAuthModal('/');
      return;
    }

    setCreating(true);
    try {
      const created = await apiClient.createGraph({
        name: name.trim(),
        description: description.trim(),
        seedStarterData,
        workspaceId: createWorkspaceId || null,
        linkAccess: createLinkAccess,
      });
      setName('');
      setDescription('');
      onOpenGraph(created.slug);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to create graph');
    } finally {
      setCreating(false);
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWorkspaceName.trim()) return;
    setCreatingWs(true);
    try {
      const ws = await createWorkspace(newWorkspaceName.trim());
      setNewWorkspaceName('');
      setSelectedWorkspaceId(ws.id);
      setActiveTab('workspaces');
      pushToast('success', `Created workspace "${ws.name}"`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to create workspace');
    } finally {
      setCreatingWs(false);
    }
  };

  const handleDelete = async (g: GraphSummary) => {
    if (!window.confirm(`Delete graph "${g.name}" and all its people and connections?`)) return;
    try {
      await apiClient.deleteGraph(g.id);
      setGraphs((prev) => prev.filter((item) => item.id !== g.id));
      pushToast('info', `Deleted "${g.name}"`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to delete graph');
    }
  };

  return (
    <div className={styles.page}>
      <div className={styles.container}>
        <div className={styles.hero}>
          <div className={styles.brand}>
            <div className={styles.logoBox}>
              <Network size={22} />
            </div>
            <div>
              <h1 className={styles.title}>Connections</h1>
              <p className={styles.subtitle}>
                Real-time collaborative graphs of how people are connected.
              </p>
            </div>
          </div>

          <div className={styles.heroActions}>
            <button
              type="button"
              className={ui.btn}
              onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
            >
              {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
              {theme === 'light' ? 'Dark Mode' : 'Light Mode'}
            </button>
            <NotificationBell onNavigate={onNavigate} />
            <AccountMenu />
          </div>
        </div>

        {canCreateGraph ? (
          <form className={styles.createCard} onSubmit={handleCreate}>
            <strong style={{ fontSize: 15 }}>Create a New People Graph</strong>
            <div className={styles.createFormRow}>
              <div className={ui.field}>
                <label className={ui.fieldLabel}>Graph Name</label>
                <input
                  className={ui.input}
                  placeholder="e.g., Product Org, Conference Network, Family Tree"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className={ui.field}>
                <label className={ui.fieldLabel}>Description (Optional)</label>
                <input
                  className={ui.input}
                  placeholder="What is this network mapping?"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <button
                type="submit"
                className={`${ui.btn} ${ui.btnPrimary}`}
                disabled={creating || !name.trim()}
              >
                <Plus size={15} /> {creating ? 'Creating...' : 'Create Graph'}
              </button>
            </div>

            <div className={ui.rowBetween} style={{ flexWrap: 'wrap' }}>
              <label className={ui.row} style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={seedStarterData}
                  onChange={(e) => setSeedStarterData(e.target.checked)}
                />
                Include sample people &amp; starter connections
              </label>

              {user && (
                <div className={ui.row} style={{ flexWrap: 'wrap' }}>
                  <select
                    className={ui.select}
                    style={{ width: 175 }}
                    value={createLinkAccess}
                    onChange={(e) => setCreateLinkAccess(e.target.value as LinkAccess)}
                    aria-label="Initial visibility"
                  >
                    <option value="private">Private (only invited)</option>
                    <option value="view">Link: Anyone can view</option>
                    <option value="edit">Link: Anyone can edit</option>
                  </select>

                  {workspaces.length > 0 && (
                    <select
                      className={ui.select}
                      style={{ width: 175 }}
                      value={createWorkspaceId}
                      onChange={(e) => setCreateWorkspaceId(e.target.value)}
                      aria-label="Workspace"
                    >
                      <option value="">Personal (No Workspace)</option>
                      {workspaces.map((ws) => (
                        <option key={ws.id} value={ws.id}>
                          Workspace: {ws.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}
            </div>
          </form>
        ) : (
          <div className={styles.createCard}>
            <div className={ui.rowBetween} style={{ flexWrap: 'wrap' }}>
              <div>
                <strong style={{ fontSize: 15 }}>Sign in to create and manage private graphs</strong>
                <p className={ui.muted} style={{ marginTop: 4 }}>
                  Passwordless email magic link login — stay signed in for 30 days.
                </p>
              </div>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnPrimary}`}
                onClick={() => openAuthModal('/')}
              >
                <LogIn size={15} /> Sign In with Magic Link
              </button>
            </div>
          </div>
        )}

        <div>
          <div className={styles.tabsRow} style={{ marginBottom: 14 }}>
            <div className={styles.tabGroup}>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSm} ${activeTab === 'all' ? ui.btnActive : ''}`}
                onClick={() => setActiveTab('all')}
              >
                All Graphs
              </button>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSm} ${activeTab === 'mine' ? ui.btnActive : ''}`}
                onClick={() => setActiveTab('mine')}
              >
                My Graphs
              </button>
              {user && (
                <>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnSm} ${activeTab === 'shared' ? ui.btnActive : ''}`}
                    onClick={() => setActiveTab('shared')}
                  >
                    <Share2 size={13} /> Shared with Me
                  </button>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnSm} ${activeTab === 'workspaces' ? ui.btnActive : ''}`}
                    onClick={() => setActiveTab('workspaces')}
                  >
                    <FolderKanban size={13} /> Workspaces ({workspaces.length})
                  </button>
                </>
              )}
            </div>
            <span className={ui.muted}>{graphs.length} graph(s)</span>
          </div>

          {activeTab === 'workspaces' && user && (
            <div className={styles.workspaceBar} style={{ marginBottom: 16 }}>
              <div className={ui.row} style={{ flexWrap: 'wrap' }}>
                {workspaces.length > 0 ? (
                  workspaces.map((ws) => (
                    <button
                      key={ws.id}
                      type="button"
                      className={`${ui.btn} ${ui.btnSm} ${
                        selectedWorkspaceId === ws.id ? ui.btnActive : ''
                      }`}
                      onClick={() => setSelectedWorkspaceId(ws.id)}
                    >
                      <FolderKanban size={13} /> {ws.name} ({ws.graphCount})
                    </button>
                  ))
                ) : (
                  <span className={ui.muted}>Create a workspace to organize team graphs.</span>
                )}
              </div>

              <form onSubmit={handleCreateWorkspace} className={ui.row}>
                <input
                  className={ui.input}
                  style={{ width: 190 }}
                  placeholder="New workspace name..."
                  value={newWorkspaceName}
                  onChange={(e) => setNewWorkspaceName(e.target.value)}
                />
                <button
                  type="submit"
                  className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
                  disabled={creatingWs || !newWorkspaceName.trim()}
                >
                  <Plus size={13} /> Add
                </button>
              </form>
            </div>
          )}

          {loading ? (
            <p className={ui.muted}>Loading graphs...</p>
          ) : graphs.length === 0 ? (
            <p className={ui.muted}>
              {activeTab === 'shared'
                ? 'No graphs have been shared with you yet.'
                : activeTab === 'workspaces'
                  ? 'No graphs in this workspace yet.'
                  : 'No graphs yet — create your first one above.'}
            </p>
          ) : (
            <div className={styles.grid}>
              {graphs.map((g) => (
                <div key={g.id} className={styles.graphCard}>
                  <div className={ui.rowBetween}>
                    <div className={styles.cardTitle}>{g.name}</div>
                    <div className={styles.cardBadges}>
                      <span className={ui.badge}>
                        {g.linkAccess === 'private' ? <Lock size={10} /> : <Globe size={10} />}
                        {g.linkAccess === 'private'
                          ? 'Private'
                          : g.linkAccess === 'view'
                            ? 'Link View'
                            : g.linkAccess === 'comment'
                              ? 'Link Comment'
                              : 'Link Edit'}
                      </span>
                      <span className={ui.badge}>{g.currentUserRole}</span>
                    </div>
                  </div>
                  <div className={styles.cardDesc}>
                    {g.description || 'Collaborative people connections graph.'}
                  </div>
                  <div className={styles.cardMeta}>
                    <span className={ui.row}>
                      <Users size={13} /> {g.peopleCount} people
                    </span>
                    <span className={ui.row}>
                      <GitFork size={13} /> {g.connectionsCount} connections
                    </span>
                  </div>
                  <div className={styles.cardActions}>
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnPrimary}`}
                      onClick={() => onOpenGraph(g.slug)}
                    >
                      Open Graph <ArrowRight size={14} />
                    </button>
                    {canManageGraphAccess(g.currentUserRole) && (
                      <button
                        type="button"
                        className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
                        onClick={() => void handleDelete(g)}
                        title="Delete graph"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
