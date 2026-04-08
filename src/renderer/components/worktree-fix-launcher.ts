import { appState } from '../state.js';
import type { PreservedWorktreeRecord } from '../../shared/types.js';
import { setPendingPrompt } from './terminal-pane.js';

export function buildConflictFixPrompt(entry: PreservedWorktreeRecord): string {
  return `There's an unresolved merge conflict in this git worktree from a previous session (\`${entry.sessionName}\`). It was preserved because: ${entry.reason}. Please run \`git status\`, resolve the conflicts, and commit the resolution so this branch (\`${entry.branchName}\`) can be merged back into \`${entry.baseBranch}\`.`;
}

export function launchConflictFix(entry: PreservedWorktreeRecord): void {
  // Remove the preserved record FIRST so rage-clicks can't double-launch:
  // a second click finds nothing in preserved state to act on.
  appState.removePreservedWorktree(entry.sessionId);

  if (appState.activeProjectId !== entry.projectId) {
    appState.setActiveProject(entry.projectId);
  }

  const session = appState.addConflictFixSession(entry);
  if (!session) return;

  setPendingPrompt(session.id, buildConflictFixPrompt(entry));
}
