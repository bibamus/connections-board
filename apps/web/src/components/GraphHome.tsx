import { useEffect, useState } from 'react';
import {
  ArrowRight,
  GitFork,
  Moon,
  Network,
  Plus,
  Sun,
  Trash2,
  Users,
} from 'lucide-react';
import type { GraphSummary } from '@connections/shared';
import { apiClient } from '../api/client.js';
import { useGraphStore } from '../store/graphStore.js';
import ui from './ui.module.css';
import styles from './GraphHome.module.css';

interface GraphHomeProps {
  onOpenGraph: (slug: string) => void;
}

export function GraphHome({ onOpenGraph }: GraphHomeProps) {
  const theme = useGraphStore((s) => s.theme);
  const setTheme = useGraphStore((s) => s.setTheme);
  const pushToast = useGraphStore((s) => s.pushToast);

  const [graphs, setGraphs] = useState<GraphSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [seedStarterData, setSeedStarterData] = useState(true);
  const [creating, setCreating] = useState(false);

  const fetchGraphs = async () => {
    setLoading(true);
    try {
      const list = await apiClient.listGraphs();
      setGraphs(list);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load graphs');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchGraphs();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      const created = await apiClient.createGraph({
        name: name.trim(),
        description: description.trim(),
        seedStarterData,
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

          <button
            type="button"
            className={ui.btn}
            onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
          >
            {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
            {theme === 'light' ? 'Dark Mode' : 'Light Mode'}
          </button>
        </div>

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
          <label className={ui.row} style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            <input
              type="checkbox"
              checked={seedStarterData}
              onChange={(e) => setSeedStarterData(e.target.checked)}
            />
            Include sample people &amp; starter connections (starter connection types are always
            included)
          </label>
        </form>

        <div>
          <div className={ui.rowBetween} style={{ marginBottom: 12 }}>
            <h2 style={{ fontSize: 16, fontWeight: 700 }}>Your Graphs ({graphs.length})</h2>
          </div>

          {loading ? (
            <p className={ui.muted}>Loading graphs...</p>
          ) : graphs.length === 0 ? (
            <p className={ui.muted}>No graphs yet — create your first one above.</p>
          ) : (
            <div className={styles.grid}>
              {graphs.map((g) => (
                <div key={g.id} className={styles.graphCard}>
                  <div className={styles.cardTitle}>{g.name}</div>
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
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
                      onClick={() => void handleDelete(g)}
                      title="Delete graph"
                    >
                      <Trash2 size={14} />
                    </button>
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
