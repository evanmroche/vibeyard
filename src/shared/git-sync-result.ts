/**
 * Result of `git:syncRepo`. Shared between main (which produces it) and
 * renderer (which formats it for the topbar sync button).
 */
export interface SyncRepoResult {
  branch: string | null;
  fetched: boolean;
  pushed: boolean;
  skipped?: 'detached-head' | 'live-session-branch' | 'no-remote';
  error?: string;
  output: string;
}

export interface FormattedSyncResult {
  level: 'success' | 'error' | 'idle';
  message: string;
}

const MAX_ERROR_LINE = 200;

export function formatSyncResult(result: SyncRepoResult): FormattedSyncResult {
  if (result.error) {
    const firstLine = result.error.split('\n')[0].slice(0, MAX_ERROR_LINE);
    return { level: 'error', message: `Sync failed: ${firstLine}` };
  }
  if (result.skipped === 'no-remote') {
    return { level: 'error', message: 'No git remote configured' };
  }
  if (result.skipped === 'detached-head') {
    return { level: 'error', message: 'Detached HEAD \u2014 nothing to push' };
  }
  if (result.skipped === 'live-session-branch') {
    return { level: 'error', message: `Skipped: ${result.branch} is in a live session` };
  }
  if (result.pushed) {
    return { level: 'success', message: `Fetched & pushed ${result.branch}` };
  }
  if (result.fetched) {
    return { level: 'success', message: 'Fetched (nothing to push)' };
  }
  return { level: 'idle', message: '' };
}
