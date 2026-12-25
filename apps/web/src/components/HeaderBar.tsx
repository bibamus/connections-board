import { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  ArrowLeft,
  BarChart3,
  Download,
  Eye,
  Filter,
  History,
  MessageSquare,
  Moon,
  MoreHorizontal,
  PanelRight,
  Search,
  Settings2,
  Share2,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import {
  type ConnectionDirection,
  canEditGraph,
  canManageGraphAccess,
} from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { useAnalyticsStore } from '../store/analyticsStore.js';
import { useHistoryStore } from '../store/historyStore.js';
import { useCommentsStore } from '../store/commentsStore.js';
import { useAuthStore } from '../store/authStore.js';
import { realtimeClient } from '../realtime/socketClient.js';
import { COLLABORATOR_COLORS } from '../realtime/identity.js';
import { apiClient } from '../api/client.js';
import { getInitials } from '../engine/geometry.js';
import { AccountMenu } from './AccountMenu.js';
import { NotificationBell } from './comments/NotificationBell.js';
import ui from './ui.module.css';
import styles from './HeaderBar.module.css';

interface HeaderBarProps {
  onBackHome: () => void;
  onNavigate: (path: string) => void;
  onFocusThread: (threadId: string) => void;
}

export function HeaderBar({ onBackHome, onNavigate, onFocusThread }: HeaderBarProps) {
  const graph = useGraphStore((s) => s.graph);
  const connectionStatus = useGraphStore((s) => s.connectionStatus);
  const roster = useGraphStore((s) => s.roster);
  const mySocketId = useGraphStore((s) => s.mySocketId);
  const identity = useGraphStore((s) => s.identity);
  const setIdentity = useGraphStore((s) => s.setIdentity);

  const searchQuery = useGraphStore((s) => s.searchQuery);
  const setSearchQuery = useGraphStore((s) => s.setSearchQuery);
  const filterTypeIds = useGraphStore((s) => s.filterTypeIds);
  const toggleFilterTypeId = useGraphStore((s) => s.toggleFilterTypeId);
  const filterDirection = useGraphStore((s) => s.filterDirection);
  const setFilterDirection = useGraphStore((s) => s.setFilterDirection);
  const filterTag = useGraphStore((s) => s.filterTag);
  const setFilterTag = useGraphStore((s) => s.setFilterTag);
  const clearFilters = useGraphStore((s) => s.clearFilters);

  const theme = useGraphStore((s) => s.theme);
  const setTheme = useGraphStore((s) => s.setTheme);
  const inspectorOpen = useGraphStore((s) => s.inspectorOpen);
  const setInspectorOpen = useGraphStore((s) => s.setInspectorOpen);
  const analyticsOpen = useAnalyticsStore((s) => s.panelOpen);
  const toggleAnalytics = useAnalyticsStore((s) => s.togglePanel);
  const historyOpen = useHistoryStore((s) => s.drawerOpen);
  const previewRevision = useHistoryStore((s) => s.previewRevision);
  const toggleHistory = useHistoryStore((s) => s.toggleDrawer);
  const closeHistory = useHistoryStore((s) => s.closeDrawer);
  const commentsDrawerOpen = useCommentsStore((s) => s.drawerOpen);
  const toggleCommentsDrawer = useCommentsStore((s) => s.toggleDrawer);
  const closeCommentsDrawer = useCommentsStore((s) => s.closeDrawer);
  const openThreadsCount = useCommentsStore(
    (s) => s.threads.filter((t) => t.status === 'open').length,
  );
  const openSchemaModal = useGraphStore((s) => s.openSchemaModal);
  const openShareModal = useGraphStore((s) => s.openShareModal);
  const pushToast = useGraphStore((s) => s.pushToast);

  const authUser = useAuthStore((s) => s.user);
  const openProfileModal = useAuthStore((s) => s.openProfileModal);

  const [titleDraft, setTitleDraft] = useState(graph?.name ?? '');
  const [nameDraft, setNameDraft] = useState(identity.name);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setTitleDraft(graph?.name ?? '');
  }, [graph?.name]);

  if (!graph) return null;

  const editable = canEditGraph(graph.currentUserRole);
  const isOwner = canManageGraphAccess(graph.currentUserRole);

  const allTags = Array.from(new Set(graph.people.flatMap((p) => p.tags))).sort();
  const activeFilterCount =
    filterTypeIds.length + (filterDirection !== 'all' ? 1 : 0) + (filterTag ? 1 : 0);

  const statusColor =
    connectionStatus === 'connected'
      ? 'var(--success)'
      : connectionStatus === 'reconnecting' || connectionStatus === 'connecting'
        ? 'var(--warning)'
        : 'var(--danger)';

  const handleExportJson = () => {
    const payload = {
      name: graph.name,
      description: graph.description,
      exportedAt: new Date().toISOString(),
      personPropertyDefs: graph.personPropertyDefs,
      connectionTypes: graph.connectionTypes,
      people: graph.people,
      connections: graph.connections,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${graph.slug}.json`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast('success', `Exported ${graph.slug}.json`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await apiClient.importGraph(graph.id, parsed);
      pushToast('success', 'Graph imported and synced to all collaborators');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to import JSON');
    }
  };

  return (
    <header className={styles.header}>
      <div className={styles.left}>
        <button
          type="button"
          className={`${ui.btn} ${ui.btnGhost} ${ui.btnIcon}`}
          onClick={onBackHome}
          title="All Graphs"
        >
          <ArrowLeft size={16} />
        </button>

        <span
          className={styles.statusDot}
          style={{ background: statusColor }}
          title={`Realtime status: ${connectionStatus}`}
        />

        <input
          className={styles.titleInput}
          value={titleDraft}
          readOnly={!editable}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={() => {
            if (!editable) return;
            const clean = titleDraft.trim();
            if (clean && clean !== graph.name) {
              void realtimeClient.updateGraph({ name: clean });
            } else {
              setTitleDraft(graph.name);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          aria-label="Graph name"
        />

        {!editable && (
          <span className={styles.rolePill} title={`Your access role: ${graph.currentUserRole}`}>
            <Eye size={12} />
            {graph.currentUserRole === 'commenter' ? 'Comment Only' : 'View Only'}
          </span>
        )}
      </div>

      <div className={styles.center}>
        <div className={styles.searchWrap}>
          <Search size={14} className={styles.searchIcon} />
          <input
            className={styles.searchInput}
            placeholder="Search people, tags, properties..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className={styles.clearSearch}
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <Popover.Root>
          <Popover.Trigger asChild>
            <button
              type="button"
              className={`${ui.btn} ${activeFilterCount > 0 ? ui.btnActive : ''}`}
              title="Filter graph"
            >
              <Filter size={14} />
              {activeFilterCount > 0 && (
                <span className={styles.filterCount}>{activeFilterCount}</span>
              )}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className={ui.popoverContent} sideOffset={8} align="center">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: 260 }}>
                <div className={ui.rowBetween}>
                  <strong style={{ fontSize: 13 }}>Filter Graph</strong>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
                      onClick={clearFilters}
                    >
                      Reset
                    </button>
                  )}
                </div>

                <div className={ui.field}>
                  <span className={ui.fieldLabel}>Connection Types</span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {graph.connectionTypes.map((ct) => {
                      const active = filterTypeIds.includes(ct.id);
                      return (
                        <button
                          key={ct.id}
                          type="button"
                          className={`${ui.btn} ${ui.btnSm} ${active ? ui.btnActive : ''}`}
                          onClick={() => toggleFilterTypeId(ct.id)}
                        >
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              background: ct.color,
                            }}
                          />
                          {ct.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className={ui.field}>
                  <label className={ui.fieldLabel}>Directionality</label>
                  <select
                    className={ui.select}
                    value={filterDirection}
                    onChange={(e) =>
                      setFilterDirection(e.target.value as 'all' | ConnectionDirection)
                    }
                  >
                    <option value="all">All directions</option>
                    <option value="bidirectional">Bidirectional only (↔)</option>
                    <option value="unidirectional">Unidirectional only (→)</option>
                  </select>
                </div>

                {allTags.length > 0 && (
                  <div className={ui.field}>
                    <label className={ui.fieldLabel}>Person Tag</label>
                    <select
                      className={ui.select}
                      value={filterTag ?? ''}
                      onChange={(e) => setFilterTag(e.target.value || null)}
                    >
                      <option value="">All tags</option>
                      {allTags.map((tag) => (
                        <option key={tag} value={tag}>
                          {tag}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>

      <div className={styles.right}>
        <Popover.Root>
          <Popover.Trigger asChild>
            <div className={styles.roster} title="Online collaborators — click to edit your name">
              {roster.map((user) => (
                <button
                  key={user.socketId}
                  type="button"
                  className={`${styles.avatarBtn} ${
                    user.socketId === mySocketId ? styles.avatarMe : ''
                  }`}
                  style={{ background: user.color }}
                  title={user.socketId === mySocketId ? `${user.name} (You)` : user.name}
                >
                  {getInitials(user.name)}
                </button>
              ))}
            </div>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className={ui.popoverContent} sideOffset={8} align="end">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: 250 }}>
                <strong style={{ fontSize: 13 }}>
                  Online Collaborators ({roster.length})
                </strong>
                {authUser ? (
                  <div className={ui.rowBetween} style={{ fontSize: 12 }}>
                    <span className={ui.muted}>Signed in as {authUser.displayName}</span>
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnSm}`}
                      onClick={openProfileModal}
                    >
                      Edit Profile
                    </button>
                  </div>
                ) : (
                  <>
                    <div className={ui.field}>
                      <label className={ui.fieldLabel}>Your Display Name</label>
                      <div className={ui.row}>
                        <input
                          className={ui.input}
                          value={nameDraft}
                          onChange={(e) => setNameDraft(e.target.value)}
                        />
                        <button
                          type="button"
                          className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
                          onClick={() => {
                            const updated = setIdentity({ name: nameDraft.trim() || identity.name });
                            realtimeClient.updateIdentity(updated);
                            pushToast('success', 'Updated collaborator name');
                          }}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                    <div className={ui.field}>
                      <span className={ui.fieldLabel}>Your Cursor Color</span>
                      <div className={styles.swatches}>
                        {COLLABORATOR_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            className={`${styles.swatch} ${
                              identity.color === c ? styles.swatchActive : ''
                            }`}
                            style={{ background: c }}
                            onClick={() => {
                              const updated = setIdentity({ color: c });
                              realtimeClient.updateIdentity(updated);
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  </>
                )}
                <hr className={ui.divider} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {roster.map((u) => (
                    <div key={u.socketId} className={ui.rowBetween} style={{ fontSize: 12.5 }}>
                      <div className={ui.row}>
                        <span
                          style={{
                            width: 9,
                            height: 9,
                            borderRadius: '50%',
                            background: u.color,
                          }}
                        />
                        <span>
                          {u.name} {u.socketId === mySocketId ? '(You)' : ''}
                        </span>
                      </div>
                      {u.role && <span className={ui.badge}>{u.role}</span>}
                    </div>
                  ))}
                </div>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        {editable && (
          <button
            type="button"
            className={ui.btn}
            onClick={() => openSchemaModal('connection-types')}
            title="Manage Connection Types and Properties"
          >
            <Settings2 size={14} /> Types
          </button>
        )}

        <button type="button" className={`${ui.btn} ${ui.btnPrimary}`} onClick={openShareModal}>
          <Share2 size={14} /> Share
        </button>

        <NotificationBell onNavigate={onNavigate} onFocusThread={onFocusThread} />

        <AccountMenu />

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button type="button" className={`${ui.btn} ${ui.btnIcon}`} title="More actions">
              <MoreHorizontal size={16} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className={styles.menuContent} sideOffset={6} align="end">
              <DropdownMenu.Item className={styles.menuItem} onSelect={handleExportJson}>
                <Download size={14} /> Export Graph JSON
              </DropdownMenu.Item>
              {isOwner && (
                <DropdownMenu.Item
                  className={styles.menuItem}
                  onSelect={() => fileInputRef.current?.click()}
                >
                  <Upload size={14} /> Import Graph JSON
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item
                className={styles.menuItem}
                onSelect={() => setTheme(theme === 'light' ? 'dark' : 'light')}
              >
                {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
                {theme === 'light' ? 'Dark Mode' : 'Light Mode'}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        <input
          ref={fileInputRef}
          type="file"
          accept="application/json"
          style={{ display: 'none' }}
          onChange={handleImportFile}
        />

        <button
          type="button"
          className={`${ui.btn} ${commentsDrawerOpen ? ui.btnActive : ''}`}
          style={{ padding: openThreadsCount > 0 ? '0 9px' : '0', width: openThreadsCount > 0 ? 'auto' : 34 }}
          onClick={() => {
            if (!commentsDrawerOpen) {
              setInspectorOpen(false);
              closeHistory();
            }
            toggleCommentsDrawer(graph.id);
          }}
          title="Toggle Comments & Activity Feed"
          aria-label="Toggle Comments and Activity Feed"
        >
          <MessageSquare size={15} />
          {openThreadsCount > 0 && (
            <span className={styles.filterCount}>{openThreadsCount}</span>
          )}
        </button>

        <button
          type="button"
          className={`${ui.btn} ${ui.btnIcon} ${historyOpen || previewRevision !== null ? ui.btnActive : ''}`}
          onClick={() => {
            if (!historyOpen) {
              setInspectorOpen(false);
              closeCommentsDrawer();
            }
            toggleHistory(graph.id);
          }}
          title="Toggle Version History & Snapshots"
        >
          <History size={15} />
        </button>

        <button
          type="button"
          className={`${ui.btn} ${ui.btnIcon} ${analyticsOpen ? ui.btnActive : ''}`}
          onClick={toggleAnalytics}
          title="Toggle Graph Analytics Panel"
        >
          <BarChart3 size={15} />
        </button>

        <button
          type="button"
          className={`${ui.btn} ${ui.btnIcon} ${inspectorOpen ? ui.btnActive : ''}`}
          onClick={() => {
            if (!inspectorOpen) {
              closeHistory();
              closeCommentsDrawer();
            }
            setInspectorOpen(!inspectorOpen);
          }}
          title="Toggle Inspector Panel"
        >
          <PanelRight size={15} />
        </button>
      </div>
    </header>
  );
}
