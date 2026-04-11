import { appState } from '../state.js';
import type { PreservedWorktreeRecord } from '../../shared/types.js';
import { setPendingPrompt } from './terminal-pane.js';

export function buildConflictFixPrompt(entry: PreservedWorktreeRecord): string {
  return `This git worktree is from a previous session (\`${entry.sessionName}\`) that couldn't be auto-merged. Reason: ${entry.reason}.

First, run \`git status\` to see the current state. Then **try the merge before assuming it still conflicts** — conditions may have changed since the original failure:

1. If there's an in-progress merge (\`MERGE_HEAD\` present, unmerged index entries), check whether all conflicts are trivially resolvable, or try \`git merge --abort\` and re-run \`git merge --no-edit ${entry.baseBranch}\` to see if a fresh attempt now succeeds cleanly.
2. If the worktree is clean, run \`git merge --no-edit ${entry.baseBranch}\` directly.
3. If the merge succeeds, commit (if needed) and you're done — this branch (\`${entry.branchName}\`) is ready to merge back into \`${entry.baseBranch}\`.
4. **Only if conflicts remain** after trying the merge, resolve them and commit the resolution.`;
}

/**
 * Launch (or re-activate) a Fix session for a preserved merge conflict.
 *
 * Does **not** remove the preserved record — that only happens on explicit
 * user dismiss or when a subsequent merge succeeds with
 * `autoClearResolvedConflicts` left at its default. If `activeFixSessionId`
 * already points at a live session, that tab is activated instead of
 * creating a duplicate.
 */
export function launchConflictFix(entry: PreservedWorktreeRecord): void {
  if (appState.activeProjectId !== entry.projectId) {
    appState.setActiveProject(entry.projectId);
  }

  // Dedupe: activate an existing Fix session if one is already open for this
  // record. Fall through to creation if the session was closed externally.
  if (entry.activeFixSessionId) {
    const project = appState.projects.find(p => p.id === entry.projectId);
    const existing = project?.sessions.find(s => s.id === entry.activeFixSessionId);
    if (existing) {
      appState.setActiveSession(entry.projectId, existing.id);
      return;
    }
    // Stale link — clear it so the create path below gets a clean slot.
    appState.updatePreservedWorktree(entry.sessionId, {
      activeFixSessionId: undefined,
    });
  }

  const session = appState.addConflictFixSession(entry);
  if (!session) return;

  // Link the new Fix session back to the preserved record so future clicks
  // dedupe to it and the indicator can render a "Resolving…" chip.
  appState.updatePreservedWorktree(entry.sessionId, {
    activeFixSessionId: session.id,
    resolvedAt: undefined, // any stale resolved marker is now invalid
  });

  setPendingPrompt(session.id, buildConflictFixPrompt(entry));
}
