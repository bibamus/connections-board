import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Clock, Copy, GitCompare, RotateCcw, X } from 'lucide-react';
import { canEditGraph } from '@connections/shared';
import { useGraphStore } from '../store/graphStore.js';
import { useHistoryStore } from '../store/historyStore.js';
import ui from './ui.module.css';
import styles from './HistoryPreviewBanner.module.css';

interface HistoryPreviewBannerProps {
  onOpenGraph: (slug: string) => void;
}

export function HistoryPreviewBanner({ onOpenGraph }: HistoryPreviewBannerProps) {
  const graph = useGraphStore((s) => s.graph);
  const previewRevision = useHistoryStore((s) => s.previewRevision);
  const previewLabel = useHistoryStore((s) => s.previewLabel);
  const previewLoading = useHistoryStore((s) => s.previewLoading);
  const showDiff = useHistoryStore((s) => s.showDiff);
  const diffOverlay = useHistoryStore((s) => s.diffOverlay);
  const restoring = useHistoryStore((s) => s.restoring);
  const branching = useHistoryStore((s) => s.branching);
  const setShowDiff = useHistoryStore((s) => s.setShowDiff);
  const exitPreview = useHistoryStore((s) => s.exitPreview);
  const restorePreviewRevision = useHistoryStore((s) => s.restorePreviewRevision);
  const branchPreviewRevision = useHistoryStore((s) => s.branchPreviewRevision);

  const [branchPopoverOpen, setBranchPopoverOpen] = useState(false);
  const [branchName, setBranchName] = useState('');

  if (!graph || previewRevision === null) return null;

  const editable = canEditGraph(graph.currentUserRole);
  const addedCount =
    (diffOverlay?.summary.addedPeopleCount ?? 0) +
    (diffOverlay?.summary.addedConnectionsCount ?? 0);
  const modifiedCount =
    (diffOverlay?.summary.modifiedPeopleCount ?? 0) +
    (diffOverlay?.summary.modifiedConnectionsCount ?? 0);
  const removedCount =
    (diffOverlay?.summary.removedPeopleCount ?? 0) +
    (diffOverlay?.summary.removedConnectionsCount ?? 0);

  const handleOpenBranch = (open: boolean) => {
    setBranchPopoverOpen(open);
    if (open) {
      setBranchName(`${graph.name} (rev #${previewRevision})`);
    }
  };

  const handleSubmitBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = branchName.trim();
    if (!clean) return;
    const branched = await branchPreviewRevision(graph.id, clean);
    if (branched) {
      setBranchPopoverOpen(false);
      onOpenGraph(branched.slug);
    }
  };

  return (
    <div className={styles.banner} role="status" aria-live="polite">
      <div className={styles.info}>
        <span className={styles.badge}>
          <Clock size={12} />
          {previewLoading ? 'Loading...' : `Preview #${previewRevision}`}
        </span>
        {previewLabel && (
          <span className={styles.title} title={previewLabel}>
            {previewLabel}
          </span>
        )}
      </div>

      {showDiff && diffOverlay && (
        <div className={styles.diffStats} title="Changes from this revision to current live graph">
          <span className={styles.diffAdd}>+{addedCount}</span>
          <span className={styles.diffMod}>~{modifiedCount}</span>
          <span className={styles.diffRem}>-{removedCount}</span>
        </div>
      )}

      <div className={styles.actions}>
        <button
          type="button"
          className={`${ui.btn} ${ui.btnSm} ${showDiff ? ui.btnActive : ''}`}
          disabled={previewLoading}
          onClick={() => setShowDiff(!showDiff)}
          title="Highlight nodes and edges added, modified, or removed since this revision"
        >
          <GitCompare size={13} /> Show Changes Since Then
        </button>

        {editable && (
          <button
            type="button"
            className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
            disabled={previewLoading || restoring}
            onClick={() => void restorePreviewRevision(graph.id)}
            title="Restore this revision as a new forward revision without erasing history"
          >
            <RotateCcw size={13} /> {restoring ? 'Restoring...' : 'Restore'}
          </button>
        )}

        <Popover.Root open={branchPopoverOpen} onOpenChange={handleOpenBranch}>
          <Popover.Trigger asChild>
            <button
              type="button"
              className={`${ui.btn} ${ui.btnSm}`}
              disabled={previewLoading || branching}
              title="Copy this historical revision as a brand-new graph"
            >
              <Copy size={13} /> Copy as New Graph
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className={ui.popoverContent} sideOffset={8} align="end">
              <form
                onSubmit={handleSubmitBranch}
                style={{ display: 'flex', flexDirection: 'column', gap: 10, width: 260 }}
              >
                <strong style={{ fontSize: 13 }}>Branch Revision #{previewRevision}</strong>
                <div className={ui.field}>
                  <label className={ui.fieldLabel}>New Graph Name</label>
                  <input
                    className={ui.input}
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                    autoFocus
                    required
                  />
                </div>
                <div className={ui.row} style={{ justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnSm}`}
                    onClick={() => setBranchPopoverOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}
                    disabled={branching || !branchName.trim()}
                  >
                    {branching ? 'Creating...' : 'Create Branch'}
                  </button>
                </div>
              </form>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <button
          type="button"
          className={`${ui.btn} ${ui.btnGhost} ${ui.btnSm}`}
          onClick={exitPreview}
          title="Exit history preview and return to live graph (Esc)"
        >
          <X size={13} /> Exit
        </button>
      </div>
    </div>
  );
}
