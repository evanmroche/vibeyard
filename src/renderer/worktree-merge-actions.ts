import { appState } from './state.js';
import { decidePreservedCloseAction, type PreservedCloseAction } from '../shared/worktree-preserved.js';
import {
  startMerge as startMergeTracker,
  completeMerge as completeMergeTracker,
} from './worktree-merge-tracker.js';
import { getStatus as getSessionStatus } from './session-activity.js';
import { showAlertBanner } from './components/alert-banner.js';
import type { ProviderId, WorktreeCloseResult } from '../shared/types.js';

/**
 * Which surface triggered a manual (or auto) merge. Drives post-merge
 * side-effects:
 *  - 'session-removed' — the existing tab-close path. Session is already
 *    gone from state; we just need to sweep the worktree.
 *  - 'context-menu' — user clicked "Merge worktree now" on an active tab.
 *    On success we clear the session's worktree fields and show an in-pane
 *    banner telling the user to restart the tab to resume in project root.
 *  - 'indicator-snapshot' — merge from the topbar indicator's Pending
 *    group, targeting a recently-closed-tab snapshot. On success we drop
 *    the snapshot entry; the tab is gone, no banner.
 */
export type MergeSource =
  | 'session-removed'
  | 'context-menu'
  | 'indicator-snapshot';

export interface PerformManualMergeInput {
  projectId: string;
  projectPath: string;
  /**
   * Stable id used for the in-flight tracker and the preserved record.
   * For active sessions this is the session id; for closed-tab snapshots
   * it's the original session id stored on the snapshot.
   */
  sessionId: string;
  /**
   * CLI session id (if any) so the archived history entry can be updated
   * with worktree metadata after the close resolves. Optional — when
   * absent, history revival is skipped for this merge.
   */
  cliSessionId?: string | null;
  sessionName: string;
  providerId: ProviderId;
  worktreePath: string;
  worktreeBranch: string;
  worktreeBaseBranch: string;
  agentWasRunning: boolean;
  source: MergeSource;
}

/**
 * Single code path for every "close & merge this worktree" trigger in the
 * renderer. Runs the in-flight tracker, calls `window.vibeyard.worktree.close`,
 * dispatches the preserved-record action, kicks off sibling rebases on
 * success, and applies source-specific side effects (clearing session
 * worktree fields, dropping snapshots, etc.).
 *
 * Never throws — IPC errors are logged and returned as a synthesized
 * `preserved` result so callers can react uniformly.
 */
export async function performManualMerge(
  input: PerformManualMergeInput,
): Promise<WorktreeCloseResult> {
  const parent = appState.findPreservedByFixSessionId(input.sessionId);
  startMergeTracker(input.sessionId, input.sessionName, input.worktreeBaseBranch);

  let result: WorktreeCloseResult;
  try {
    result = await window.vibeyard.worktree.close(
      input.projectPath,
      input.worktreePath,
      input.worktreeBranch,
      input.worktreeBaseBranch,
      input.sessionName,
      input.providerId,
      input.agentWasRunning,
      input.sessionId,
      parent?.sessionId,
    );
  } catch (err) {
    console.warn('[worktree] close failed:', err);
    completeMergeTracker(input.sessionId);
    return {
      status: 'preserved',
      reason: err instanceof Error ? err.message : 'close IPC failed',
      worktreePath: input.worktreePath,
    };
  }

  const action = decidePreservedCloseAction({
    parent,
    result,
    autoClearOnMerged: appState.preferences.autoClearResolvedConflicts !== false,
    closingSessionId: input.sessionId,
    closingSessionName: input.sessionName,
    closingProjectId: input.projectId,
    worktreeBranch: input.worktreeBranch,
    worktreeBaseBranch: input.worktreeBaseBranch,
    worktreePath: input.worktreePath,
  });
  applyPreservedAction(action);
  completeMergeTracker(input.sessionId);

  const merged = result.status === 'merged';
  if (merged && result.reason !== 'no changes') {
    console.info(`[worktree] ${result.reason}`);
    void rebaseSiblings(input.projectId, input.sessionId, input.worktreeBaseBranch);
  }

  // Patch history metadata so a later "resume from history" can revive
  // the worktree. Merged → store tipSha; preserved → store a pointer to
  // the preserved record so resume adopts the still-existing worktree.
  if (input.cliSessionId) {
    if (merged && result.tipSha) {
      appState.updateHistoryWorktreeMetadata(input.projectId, input.cliSessionId, {
        worktreeBranch: input.worktreeBranch,
        worktreeBaseBranch: input.worktreeBaseBranch,
        worktreeTipSha: result.tipSha,
      });
    } else if (result.status === 'preserved') {
      appState.updateHistoryWorktreeMetadata(input.projectId, input.cliSessionId, {
        worktreeBranch: input.worktreeBranch,
        worktreeBaseBranch: input.worktreeBaseBranch,
        preservedSessionId: input.sessionId,
      });
    }
  }

  if (merged || result.status === 'skipped') {
    // Source-specific cleanup after a successful (or no-op) merge. The
    // preserved path handles itself via the action dispatched above.
    if (input.source === 'context-menu') {
      appState.clearSessionWorktree(input.projectId, input.sessionId);
      showRestartTabBanner(input.worktreeBaseBranch);
    } else if (input.source === 'indicator-snapshot') {
      appState.removeRecentlyClosedTab(input.projectId, input.sessionId);
    }
  }

  return result;
}

/** Dispatch a PreservedCloseAction to appState so events fire correctly. */
function applyPreservedAction(action: PreservedCloseAction): void {
  switch (action.kind) {
    case 'add':
      appState.addPreservedWorktree(action.record);
      break;
    case 'update':
      appState.updatePreservedWorktree(action.sessionId, action.patch);
      break;
    case 'remove':
      appState.removePreservedWorktree(action.sessionId);
      break;
  }
}

/**
 * After a session merges into the base branch, rebase all sibling sessions
 * in the same project that share the same base branch. Fire-and-forget —
 * does not block the caller. Sequential to avoid concurrent git operations.
 */
async function rebaseSiblings(
  projectId: string,
  closedSessionId: string,
  baseBranch: string,
): Promise<void> {
  const project = appState.projects.find(p => p.id === projectId);
  if (!project) return;

  const siblings = project.sessions.filter(s =>
    s.id !== closedSessionId
    && s.worktreePath
    && s.worktreeBranch
    && s.worktreeBaseBranch === baseBranch
  );
  if (siblings.length === 0) return;

  for (const sibling of siblings) {
    const { worktreePath, worktreeBranch } = sibling;
    if (!worktreePath || !worktreeBranch) continue;
    // Skip sessions with running agents — rebasing under a working agent is unsafe
    if (getSessionStatus(sibling.id) === 'working') {
      console.info(`[worktree] skipping rebase for "${sibling.name}": agent is running`);
      continue;
    }
    try {
      const result = await window.vibeyard.worktree.rebaseSibling(
        worktreePath, worktreeBranch, baseBranch,
      );
      if (result.status === 'rebased') {
        console.info(`[worktree] rebased "${sibling.name}"`);
      } else if (result.status === 'failed') {
        console.warn(`[worktree] rebase failed for "${sibling.name}": ${result.reason}`);
      }
    } catch (err) {
      console.warn(`[worktree] rebase error for "${sibling.name}":`, err);
    }
  }
}

/**
 * Per-session alert banner shown after a manual merge of an active tab.
 * The terminal's cwd still points at the now-pruned worktree path, so the
 * user needs to restart the tab to resume working in the project root.
 */
function showRestartTabBanner(baseBranch: string): void {
  showAlertBanner({
    className: 'insight-alert-info',
    icon: '\u2713',
    message: `Merged into ${baseBranch}. Restart the tab to continue in the project root.`,
  });
}
