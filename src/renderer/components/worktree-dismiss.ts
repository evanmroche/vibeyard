import { appState } from '../state.js';
import type { PreservedWorktreeRecord } from '../../shared/types.js';

/**
 * Dismiss a preserved worktree record: remove from state (immediate UI
 * response), then fire-and-forget cleanup of the worktree directory and
 * branch on disk. Errors from the IPC call are swallowed — the user
 * explicitly asked to dismiss, and the quit handler will retry cleanup if
 * needed.
 */
export function dismissPreservedWorktree(entry: PreservedWorktreeRecord): void {
  appState.removePreservedWorktree(entry.sessionId);

  const project = appState.projects.find(p => p.id === entry.projectId);
  if (!project) return;

  window.vibeyard.mergeLog
    .markAbandoned(project.path, entry.sessionId)
    .catch(err => {
      console.warn('[merge-log] markAbandoned failed:', err);
    });

  window.vibeyard.worktree
    .close(
      project.path,
      entry.worktreePath,
      entry.branchName,
      entry.baseBranch,
      entry.sessionName,
    )
    .catch(err => {
      console.warn('[worktree] dismiss cleanup failed:', err);
    });
}
