import { runGit, extractGitError } from './git-runner.js';
import type { SyncRepoResult } from '../shared/git-sync-result.js';

export type { SyncRepoResult } from '../shared/git-sync-result.js';

export interface SyncRepoOptions {
  /**
   * Branches currently checked out by live-session worktrees. Guards
   * against the project root somehow sitting on one of those branches;
   * the handler normally can't land there since worktrees live in
   * separate checkout dirs.
   */
  liveBranches?: string[];
}

async function getCurrentBranch(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = stdout.trim();
    if (!branch || branch === 'HEAD') return null;
    return branch;
  } catch {
    return null;
  }
}

async function hasAnyRemote(cwd: string): Promise<boolean> {
  try {
    const { stdout } = await runGit(cwd, ['remote']);
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

async function hasUpstream(cwd: string): Promise<boolean> {
  try {
    await runGit(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Fetch all remotes (with prune) and push the current branch of the
 * project root. Session worktree branches are excluded by construction
 * — we run from the project root, not a worktree — and by the
 * `liveBranches` guard.
 */
export async function syncRepo(
  projectPath: string,
  options: SyncRepoOptions = {},
): Promise<SyncRepoResult> {
  const liveBranches = new Set(options.liveBranches ?? []);
  const log: string[] = [];

  if (!(await hasAnyRemote(projectPath))) {
    return {
      branch: null,
      fetched: false,
      pushed: false,
      skipped: 'no-remote',
      output: 'No git remote configured for this repository.',
    };
  }

  let fetched = false;
  try {
    const { stdout, stderr } = await runGit(
      projectPath,
      ['fetch', '--all', '--prune'],
      60_000,
    );
    fetched = true;
    if (stdout.trim()) log.push(stdout.trim());
    if (stderr.trim()) log.push(stderr.trim());
  } catch (err) {
    return {
      branch: null,
      fetched: false,
      pushed: false,
      error: extractGitError(err, 'git fetch failed'),
      output: log.join('\n'),
    };
  }

  // Fetch doesn't touch HEAD or upstream config, so these are independent.
  const [branch, upstream] = await Promise.all([
    getCurrentBranch(projectPath),
    hasUpstream(projectPath),
  ]);

  if (!branch) {
    return {
      branch: null,
      fetched,
      pushed: false,
      skipped: 'detached-head',
      output: log.join('\n'),
    };
  }

  if (liveBranches.has(branch)) {
    return {
      branch,
      fetched,
      pushed: false,
      skipped: 'live-session-branch',
      output: log.join('\n'),
    };
  }

  const pushArgs = upstream
    ? ['push']
    : ['push', '--set-upstream', 'origin', branch];

  try {
    const { stdout, stderr } = await runGit(projectPath, pushArgs, 120_000);
    if (stdout.trim()) log.push(stdout.trim());
    if (stderr.trim()) log.push(stderr.trim());
    return {
      branch,
      fetched,
      pushed: true,
      output: log.join('\n'),
    };
  } catch (err) {
    return {
      branch,
      fetched,
      pushed: false,
      error: extractGitError(err, 'git push failed'),
      output: log.join('\n'),
    };
  }
}
