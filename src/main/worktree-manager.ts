import * as fs from 'fs';
import * as path from 'path';
import type { ProviderId, WorktreeCreateResult, WorktreeCloseResult, WorktreeRebaseResult } from '../shared/types';
import { getProvider } from './providers/registry';
import { getGitFiles } from './git-status';
import { readDirSafe, fileExists, dirExists } from './fs-utils';
import { runGit, type GitRun } from './git-runner';
import {
  installWorktreeSymlink,
  readLog,
  recordConflict,
  recordResolution,
  summarizeResolution,
} from './merge-conflict-log-store';
import { loadState } from './store';

export type { WorktreeCreateResult, WorktreeCloseResult, WorktreeRebaseResult } from '../shared/types';
export { runGit, resolveAllowedWorktreePath, ensureExcludeEntry } from './git-runner';
export type { GitRun } from './git-runner';
import { ensureExcludeEntry } from './git-runner';

/**
 * Best-effort version of runGit — never throws, returns null on failure.
 * Used for cleanup paths where we want to keep going regardless.
 */
async function tryGit(cwd: string, args: string[]): Promise<GitRun | null> {
  try {
    return await runGit(cwd, args);
  } catch {
    return null;
  }
}

// Hard-coded thresholds for the destructive-WIP guard. Tuned conservatively
// to avoid false positives on normal refactors while still catching the
// "worktree was empty, committed mass deletions" failure mode.
const DESTRUCTIVE_FILE_DELETE_THRESHOLD = 5;
const DESTRUCTIVE_LINE_DELETE_THRESHOLD = 500;
const DESTRUCTIVE_LINE_RATIO = 10;

interface StagedDiffStats {
  filesDeleted: number;
  filesAdded: number;
  linesAdded: number;
  linesRemoved: number;
}

/**
 * Read the currently-staged diff in the worktree and return file/line
 * counts. Returns null on any git failure — callers treat null as
 * "unknown" and should preserve the worktree to stay on the safe side.
 */
async function readStagedDiffStats(worktreePath: string): Promise<StagedDiffStats | null> {
  try {
    const [nameStatus, shortstat] = await Promise.all([
      runGit(worktreePath, ['diff', '--cached', '--name-status']),
      runGit(worktreePath, ['diff', '--cached', '--shortstat']),
    ]);

    let filesDeleted = 0;
    let filesAdded = 0;
    for (const line of nameStatus.stdout.split('\n')) {
      if (!line) continue;
      const code = line[0];
      if (code === 'D') filesDeleted += 1;
      else if (code === 'A') filesAdded += 1;
    }

    // Parses lines like " 5 files changed, 10 insertions(+), 25 deletions(-)"
    let linesAdded = 0;
    let linesRemoved = 0;
    const addMatch = shortstat.stdout.match(/(\d+)\s+insertion/);
    const delMatch = shortstat.stdout.match(/(\d+)\s+deletion/);
    if (addMatch) linesAdded = parseInt(addMatch[1], 10);
    if (delMatch) linesRemoved = parseInt(delMatch[1], 10);

    return { filesDeleted, filesAdded, linesAdded, linesRemoved };
  } catch {
    return null;
  }
}

/**
 * Classify a staged diff as destructive vs. acceptable for auto-commit.
 * Returns a reason string when destructive; `null` when safe.
 *
 * Destructive triggers:
 *   - >= DESTRUCTIVE_FILE_DELETE_THRESHOLD files fully deleted, with zero
 *     files added (the "worktree was emptied" pattern).
 *   - line-level deletions >= DESTRUCTIVE_LINE_DELETE_THRESHOLD and
 *     deletions dominate additions by at least DESTRUCTIVE_LINE_RATIO:1
 *     (catches mass-deletion refactors where files were emptied but not
 *     unlinked).
 */
function classifyDestructiveWip(stats: StagedDiffStats): string | null {
  if (
    stats.filesDeleted >= DESTRUCTIVE_FILE_DELETE_THRESHOLD &&
    stats.filesAdded === 0
  ) {
    return `auto-commit would delete ${stats.filesDeleted} tracked files — review before merging`;
  }
  if (
    stats.linesRemoved >= DESTRUCTIVE_LINE_DELETE_THRESHOLD &&
    stats.linesRemoved > DESTRUCTIVE_LINE_RATIO * Math.max(stats.linesAdded, 1)
  ) {
    return `auto-commit would remove ${stats.linesRemoved} lines with almost no additions — review before merging`;
  }
  return null;
}

/**
 * Parse `git status --porcelain` v1 into a set of dirty paths. Both sides
 * of a rename row (`R  old -> new`) are included because a fast-forward
 * read-tree swap touches both paths.
 */
function parseDirtyPaths(porcelain: string): Set<string> {
  const paths = new Set<string>();
  for (const line of porcelain.split('\n')) {
    if (line.length < 4) continue;
    const payload = line.slice(3);
    const arrowIdx = payload.indexOf(' -> ');
    if (arrowIdx >= 0) {
      paths.add(payload.slice(0, arrowIdx).trim());
      paths.add(payload.slice(arrowIdx + 4).trim());
    } else {
      paths.add(payload.trim());
    }
  }
  paths.delete('');
  return paths;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

function deriveWorktreeIdentity(
  projectPath: string,
  sessionId: string,
  sessionName: string,
): { branchName: string; worktreePath: string } {
  const slug = slugify(sessionName);
  const idShort = sessionId.slice(0, 8);
  const branchName = slug ? `vibeyard/${idShort}-${slug}` : `vibeyard/${idShort}`;
  const worktreePath = path.join(projectPath, '.vibeyard-worktrees', sessionId);
  return { branchName, worktreePath };
}

async function setupWorktreeSidecar(
  projectPath: string,
  worktreePath: string,
  linkModules: boolean,
): Promise<void> {
  copyEnvFiles(projectPath, worktreePath);
  if (linkModules) {
    await linkNodeModules(projectPath, worktreePath);
  }
  installWorktreeSymlink(projectPath, worktreePath);
}

/**
 * Best-effort: symlink `node_modules` from the project root into the worktree
 * so the session can immediately run `npm test` / `npm run build` without
 * reinstalling deps. Creates an absolute symlink. Only runs when:
 *   - source exists in the project root and is a directory
 *   - destination does not already exist in the worktree
 *   - the path is gitignored in the worktree (`git check-ignore -q`)
 *
 * The gitignore gate is defense-in-depth: if the user's project doesn't
 * ignore node_modules we skip rather than risk the auto-merge step trying
 * to stage the symlink. Cleanup is trivial: `git worktree remove --force`
 * unlinks the symlink without following into the base dir.
 *
 * Footgun to be aware of: `rm -rf node_modules` (no trailing slash) only
 * unlinks the symlink, but `rm -rf node_modules/` with a trailing slash
 * would recurse into the base dir. The existing guardrail in
 * `worktree-guardrail/rules.ts` already allows destructive rms targeting
 * paths inside the worktree and we don't tighten that here.
 */
async function linkNodeModules(projectPath: string, worktreePath: string): Promise<void> {
  const src = path.join(projectPath, 'node_modules');
  const dest = path.join(worktreePath, 'node_modules');

  if (!dirExists(src)) return;

  // lstat (not stat) so an already-present dangling symlink still counts as
  // "destination exists" — otherwise symlinkSync would throw EEXIST on the
  // next attempt.
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) return;

  const ignoreCheck = await tryGit(worktreePath, ['check-ignore', '-q', 'node_modules']);
  if (ignoreCheck === null) return;

  try {
    fs.symlinkSync(src, dest, 'dir');
  } catch (err) {
    console.warn('[worktree] failed to symlink node_modules into worktree:', err);
  }
}

/**
 * Best-effort copy of `.env*` files from the project root into the worktree.
 * Only copies top-level files named exactly `.env` or starting with `.env.`
 * (e.g. `.env.local`, `.env.development`). Uses COPYFILE_EXCL to atomically
 * skip files that already exist at the destination. Never throws.
 */
function copyEnvFiles(projectPath: string, worktreePath: string): void {
  for (const name of readDirSafe(projectPath)) {
    if (name !== '.env' && !name.startsWith('.env.')) continue;
    if (!fileExists(path.join(projectPath, name))) continue;

    try {
      fs.copyFileSync(
        path.join(projectPath, name),
        path.join(worktreePath, name),
        fs.constants.COPYFILE_EXCL,
      );
    } catch (err: any) {
      if (err?.code === 'EEXIST') continue;
      console.warn(`[worktree] failed to copy ${name} into worktree:`, err);
    }
  }
}

/**
 * Create a per-session worktree under `<projectPath>/.vibeyard-worktrees/<sessionId>`
 * on a new `vibeyard/<slug>` branch based off the project's current HEAD.
 * Returns null if the project isn't a git repo, HEAD is detached, or the
 * worktree creation fails for any reason.
 */
export async function createSessionWorktree(
  projectPath: string,
  sessionId: string,
  sessionName: string,
  options: { linkNodeModules?: boolean } = {},
): Promise<WorktreeCreateResult | null> {
  // 1. Verify git repo and determine base branch (fails on detached HEAD)
  let baseBranch: string;
  try {
    const [, symRefResult] = await Promise.all([
      runGit(projectPath, ['rev-parse', '--is-inside-work-tree']),
      runGit(projectPath, ['symbolic-ref', '--short', 'HEAD']),
    ]);
    baseBranch = symRefResult.stdout.trim();
    if (!baseBranch) return null;
  } catch {
    return null;
  }

  const { branchName, worktreePath } = deriveWorktreeIdentity(projectPath, sessionId, sessionName);

  // 3. Idempotently add the container to .git/info/exclude
  ensureExcludeEntry(projectPath, '.vibeyard-worktrees/');

  // 4. Create the worktree with a new branch from HEAD
  try {
    await runGit(projectPath, ['worktree', 'add', '-b', branchName, worktreePath]);
  } catch (err) {
    console.warn('[worktree] git worktree add failed:', err);
    // Best-effort cleanup in case a partial worktree was created
    await tryGit(projectPath, ['worktree', 'remove', '--force', worktreePath]);
    await tryGit(projectPath, ['branch', '-D', branchName]);
    return null;
  }

  await setupWorktreeSidecar(projectPath, worktreePath, options.linkNodeModules !== false);

  return { worktreePath, branchName, baseBranch };
}

/**
 * Recreate a per-session worktree at a previously-captured branch tip SHA.
 * Used by the Session History resume flow: after a session has been merged
 * and its branch deleted, the commits are still reachable via the merge
 * commit on base, so we can resurrect a new branch pointing at the tip and
 * spin up a fresh worktree with the exact file state the user saw at close.
 *
 * Returns null if the SHA is unreachable (e.g. aggressively GC'd, or the
 * original commits were rewritten by a force-push over the merge commit),
 * the project isn't a git repo, or any worktree creation step fails. On
 * mid-flow failure, rolls back any partial branch + worktree creation.
 */
export async function reviveSessionWorktreeFromSha(
  projectPath: string,
  sessionId: string,
  sessionName: string,
  baseBranch: string,
  tipSha: string,
  options: { linkNodeModules?: boolean } = {},
): Promise<WorktreeCreateResult | null> {
  try {
    await runGit(projectPath, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    return null;
  }
  const reachable = await tryGit(projectPath, ['cat-file', '-e', `${tipSha}^{commit}`]);
  if (reachable === null) return null;

  const { branchName, worktreePath } = deriveWorktreeIdentity(projectPath, sessionId, sessionName);

  ensureExcludeEntry(projectPath, '.vibeyard-worktrees/');

  try {
    await runGit(projectPath, ['branch', branchName, tipSha]);
  } catch (err) {
    console.warn('[worktree] revive: git branch failed:', err);
    return null;
  }

  try {
    await runGit(projectPath, ['worktree', 'add', worktreePath, branchName]);
  } catch (err) {
    console.warn('[worktree] revive: git worktree add failed:', err);
    await tryGit(projectPath, ['branch', '-D', branchName]);
    return null;
  }

  await setupWorktreeSidecar(projectPath, worktreePath, options.linkNodeModules !== false);

  return { worktreePath, branchName, baseBranch };
}

/**
 * Fails safe to `false` on any git error so callers default to the
 * existing deferred-merge path rather than risk pruning something we
 * couldn't measure.
 */
export async function isWorktreeEmpty(
  worktreePath: string,
  baseBranch: string,
): Promise<boolean> {
  try {
    const status = await runGit(worktreePath, ['status', '--porcelain']);
    if (status.stdout.trim().length > 0) return false;
    const ahead = await runGit(worktreePath, [
      'rev-list',
      '--count',
      `${baseBranch}..HEAD`,
    ]);
    return (parseInt(ahead.stdout.trim(), 10) || 0) === 0;
  } catch {
    return false;
  }
}

/**
 * Close a per-session worktree: auto-commit any WIP, merge into base branch,
 * and prune both the worktree and the branch. On any merge conflict — OR if
 * the base branch can't be safely advanced — the worktree is preserved on
 * disk so the user can resolve via the Fix-agent flow.
 *
 * Do not reintroduce a `-X ours` retry on conflict: it silently discards any
 * base-side changes on lines the session also touched, losing bugfixes with
 * no indication to the user.
 *
 * If `agentWasRunning` is true and the worktree has uncommitted changes,
 * the worktree is preserved without auto-committing so the user can review
 * mid-turn agent edits before they get merged.
 *
 * If the worktree has unresolved merge/rebase/cherry-pick/revert state, it
 * is preserved untouched (see the inline comment at the guard below for why
 * auto-committing on top of unmerged entries is unsafe).
 */
export interface CloseSessionWorktreeOptions {
  sessionId: string;
  parentPreservedSessionId?: string;
}

export async function closeSessionWorktree(
  projectPath: string,
  worktreePath: string,
  branchName: string,
  baseBranch: string,
  sessionName: string,
  providerId: ProviderId = 'claude',
  agentWasRunning = false,
  opts: CloseSessionWorktreeOptions = { sessionId: '' },
): Promise<WorktreeCloseResult> {
  const { sessionId, parentPreservedSessionId } = opts;
  // 1. Worktree gone? Clean up any orphan branch and skip.
  if (!fs.existsSync(worktreePath)) {
    await tryGit(projectPath, ['branch', '-D', branchName]);
    return { status: 'skipped', reason: 'worktree already gone' };
  }

  // 2. Inspect dirty state (separated from auto-commit so the agent-running
  // gate below can short-circuit before any writes touch the worktree).
  let hasUncommittedChanges = false;
  let hasUnmergedEntries = false;
  try {
    const { stdout } = await runGit(worktreePath, ['status', '--porcelain']);
    hasUncommittedChanges = stdout.trim().length > 0;
    // Detect unresolved merge/rebase/cherry-pick/revert state. Two-letter
    // status codes from `git status --porcelain` for unmerged paths are:
    // DD (both deleted), AU (added by us), UD (deleted by them), UA (added
    // by them), DU (deleted by us), AA (both added), UU (both modified).
    hasUnmergedEntries = stdout
      .split('\n')
      .some(line => /^(DD|AU|UD|UA|DU|AA|UU) /.test(line));
  } catch (err) {
    console.warn('[worktree] status check failed:', err);
    return {
      status: 'preserved',
      reason: 'could not read worktree status',
      worktreePath,
    };
  }

  // Refuse to auto-commit while files are in conflict from an in-progress
  // merge/rebase/cherry-pick/revert. Running `git add -A && git commit` on
  // top of unmerged entries stages the conflict markers as "resolved" and
  // the later step that fast-forwards base would silently ship `<<<<<<<`
  // markers into the user's main branch. Preserve the worktree and surface
  // the specific reason so the user can resolve manually.
  if (hasUnmergedEntries) {
    return {
      status: 'preserved',
      reason: 'worktree has unresolved merge conflicts — resolve before closing the session',
      worktreePath,
    };
  }

  // If the agent was still running when the tab closed and there are
  // uncommitted changes, bail out before auto-committing so the user can
  // review WIP. The topbar warning indicator surfaces this via
  // appState.preservedWorktrees.
  if (agentWasRunning && hasUncommittedChanges) {
    return {
      status: 'preserved',
      reason: 'agent was still running with uncommitted changes — review before merging',
      worktreePath,
    };
  }

  // Otherwise, auto-commit any uncommitted changes. Before committing, we
  // inspect the staged diff to refuse obviously-destructive WIP (e.g., a
  // worktree that was emptied by an errant cleanup script). The commit is
  // gated on classifyDestructiveWip returning null.
  if (hasUncommittedChanges) {
    try {
      await runGit(worktreePath, ['add', '-A']);
    } catch (err) {
      console.warn('[worktree] auto-commit failed:', err);
      return {
        status: 'preserved',
        reason: 'could not auto-commit session changes',
        worktreePath,
      };
    }

    const stats = await readStagedDiffStats(worktreePath);
    if (stats === null) {
      // Fail closed: can't see what's staged → don't commit blind.
      await tryGit(worktreePath, ['reset']);
      return {
        status: 'preserved',
        reason: 'could not inspect staged diff before auto-commit',
        worktreePath,
      };
    }

    const destructiveReason = classifyDestructiveWip(stats);
    if (destructiveReason) {
      await tryGit(worktreePath, ['reset']);
      return {
        status: 'preserved',
        reason: destructiveReason,
        worktreePath,
      };
    }

    try {
      await runGit(worktreePath, [
        'commit',
        '-m',
        `[vibeyard] Session: ${sessionName}`,
      ]);
    } catch (err) {
      console.warn('[worktree] auto-commit failed:', err);
      return {
        status: 'preserved',
        reason: 'could not auto-commit session changes',
        worktreePath,
      };
    }
  }

  // 3. Count commits ahead of base. If none, just prune.
  let commitsAhead = 0;
  try {
    const { stdout } = await runGit(worktreePath, [
      'rev-list',
      '--count',
      `${baseBranch}..HEAD`,
    ]);
    commitsAhead = parseInt(stdout.trim(), 10) || 0;
  } catch (err) {
    console.warn('[worktree] rev-list failed:', err);
    return {
      status: 'preserved',
      reason: 'could not compare against base branch',
      worktreePath,
    };
  }

  if (commitsAhead === 0) {
    relocateProviderSessionFiles(providerId, worktreePath, projectPath);
    await tryGit(projectPath, ['worktree', 'remove', '--force', worktreePath]);
    await tryGit(projectPath, ['branch', '-D', branchName]);
    return { status: 'merged', reason: 'no changes' };
  }

  // 4. Merge base into session branch (brings in any base updates).
  // On any conflict we preserve *without* aborting — the merge failure
  // leaves MERGE_HEAD + conflict markers on disk, which is exactly what the
  // Fix-agent flow needs to resolve. Aborting would give the fix-agent a
  // clean tree and it would report "nothing to do".
  try {
    await runGit(worktreePath, ['merge', '--no-edit', baseBranch]);
  } catch {
    if (sessionId) {
      try {
        const files = await getConflictFiles(worktreePath);
        recordConflict(projectPath, {
          id: sessionId,
          branch: branchName,
          base: baseBranch,
          sessionName,
          detectedAt: new Date().toISOString(),
          files,
          status: 'unresolved',
        });
      } catch (err) {
        console.warn('[merge-log] failed to record conflict:', err);
      }
    }
    return {
      status: 'preserved',
      reason: 'merge conflict — resolve via Fix session before merging',
      worktreePath,
    };
  }

  // 5. Advance the base branch ref to include session commits
  let projectHead: string | null = null;
  try {
    const { stdout } = await runGit(projectPath, ['symbolic-ref', '--short', 'HEAD']);
    projectHead = stdout.trim() || null;
  } catch {
    projectHead = null; // detached
  }

  if (projectHead === baseBranch) {
    // Base branch is checked out at the project root. `git merge --ff-only`
    // is safe as long as no file the merge needs to update is currently dirty
    // (or blocked by an untracked file), so preserve only when the two sets
    // actually overlap — a bare `status.porcelain !== ''` check blocks the
    // merge on unrelated WIP, which is the false positive this fixes.
    let dirtyPaths: Set<string>;
    try {
      const { stdout } = await runGit(projectPath, ['status', '--porcelain']);
      dirtyPaths = parseDirtyPaths(stdout);
    } catch (err) {
      console.warn('[worktree] project root status check failed:', err);
      return {
        status: 'preserved',
        reason: 'could not check project root status',
        worktreePath,
      };
    }

    if (dirtyPaths.size > 0) {
      // Step 4 already merged baseBranch into the session branch inside the
      // worktree, so `diff baseBranch..branchName` (run from the worktree)
      // is exactly the set of paths a ff-merge would rewrite at the project
      // root. `--no-renames` gives both sides of any rename, matching how
      // read-tree touches both paths during a tree swap.
      let mergePaths: Set<string>;
      try {
        const { stdout } = await runGit(worktreePath, [
          'diff',
          '--name-only',
          '--no-renames',
          `${baseBranch}..${branchName}`,
        ]);
        mergePaths = new Set(
          stdout.split('\n').map(p => p.trim()).filter(p => p.length > 0),
        );
      } catch (err) {
        console.warn('[worktree] diff for overlap check failed:', err);
        return {
          status: 'preserved',
          reason: 'could not compute merged file set for overlap check',
          worktreePath,
        };
      }

      const conflicts: string[] = [];
      for (const p of dirtyPaths) {
        if (mergePaths.has(p)) conflicts.push(p);
      }

      if (conflicts.length > 0) {
        const shown = conflicts.slice(0, 3).join(', ');
        const more = conflicts.length > 3 ? ` and ${conflicts.length - 3} more` : '';
        return {
          status: 'preserved',
          reason: `project root has local changes to ${shown}${more} that conflict with this merge — commit or stash them and rerun`,
          worktreePath,
        };
      }
    }

    try {
      await runGit(projectPath, ['merge', '--ff-only', branchName]);
    } catch {
      return {
        status: 'preserved',
        reason: 'non-fast-forward against base branch',
        worktreePath,
      };
    }
  } else {
    // Base branch is not checked out at the project root — we can update
    // the ref directly, but guard against two races that the naive
    // `update-ref <ref> <new>` form would silently ignore:
    //   1. `sessionHead` is not a descendant of the current base tip
    //      (would overwrite base history — effectively a force push).
    //   2. Another process advanced the base tip between our read and our
    //      write. The four-arg `update-ref <ref> <new> <old>` form makes
    //      the write a compare-and-swap that git rejects on mismatch.
    let sessionHead: string;
    try {
      const { stdout } = await runGit(worktreePath, ['rev-parse', 'HEAD']);
      sessionHead = stdout.trim();
    } catch (err) {
      console.warn('[worktree] rev-parse HEAD failed:', err);
      return {
        status: 'preserved',
        reason: 'could not read session HEAD',
        worktreePath,
      };
    }

    let baseTipBefore: string;
    try {
      const { stdout } = await runGit(projectPath, ['rev-parse', `refs/heads/${baseBranch}`]);
      baseTipBefore = stdout.trim();
    } catch (err) {
      console.warn('[worktree] rev-parse base tip failed:', err);
      return {
        status: 'preserved',
        reason: 'could not read base branch tip',
        worktreePath,
      };
    }

    const ancestryCheck = await tryGit(projectPath, [
      'merge-base', '--is-ancestor', baseTipBefore, sessionHead,
    ]);
    if (ancestryCheck === null) {
      return {
        status: 'preserved',
        reason: `session HEAD is not a descendant of ${baseBranch} — would overwrite base history`,
        worktreePath,
      };
    }

    try {
      await runGit(projectPath, [
        'update-ref',
        `refs/heads/${baseBranch}`,
        sessionHead,
        baseTipBefore,
      ]);
    } catch (err) {
      console.warn('[worktree] update-ref failed:', err);
      return {
        status: 'preserved',
        reason: `${baseBranch} advanced concurrently — rerun close manually`,
        worktreePath,
      };
    }
  }

  if (parentPreservedSessionId) {
    try {
      const entry = readLog(projectPath).find(e => e.id === parentPreservedSessionId);
      if (entry) {
        let mergeCommit = '';
        try {
          const { stdout } = await runGit(projectPath, ['rev-parse', baseBranch]);
          mergeCommit = stdout.trim();
        } catch {
          /* ignore */
        }
        const aiEnabled =
          loadState().preferences?.worktreeAiDescription !== false;
        const resolution = await summarizeResolution({
          provider: getProvider(providerId),
          projectPath,
          mergeCommit,
          conflictFiles: entry.files,
          aiEnabled,
        });
        recordResolution(projectPath, parentPreservedSessionId, {
          resolvedAt: new Date().toISOString(),
          resolution,
          mergeCommit: mergeCommit || undefined,
        });
      }
    } catch (err) {
      console.warn('[merge-log] failed to record resolution:', err);
    }
  }

  // Capture the session branch tip before deletion so the history-resume
  // revive flow can recreate the exact file state later. The commits remain
  // reachable via the merge commit on base, so `git branch <new> <sha>` after
  // the fact will still work even though the original branch name is gone.
  let tipSha: string | undefined;
  try {
    const { stdout } = await runGit(projectPath, ['rev-parse', branchName]);
    tipSha = stdout.trim() || undefined;
  } catch {
    tipSha = undefined;
  }

  relocateProviderSessionFiles(providerId, worktreePath, projectPath);
  await tryGit(projectPath, ['worktree', 'remove', '--force', worktreePath]);
  await tryGit(projectPath, ['branch', '-D', branchName]);

  return {
    status: 'merged',
    reason: `${commitsAhead} commit${commitsAhead === 1 ? '' : 's'} merged into ${baseBranch}`,
    tipSha,
  };
}

/**
 * Rebase a sibling session's worktree onto the updated base branch after
 * another session has merged into it. Safety-first: skips if the worktree
 * has uncommitted changes, is already up-to-date, or if the rebase hits
 * conflicts (in which case `git rebase --abort` restores the prior state).
 */
export async function rebaseSiblingWorktree(
  worktreePath: string,
  branchName: string,
  baseBranch: string,
): Promise<WorktreeRebaseResult> {
  if (!fs.existsSync(worktreePath)) {
    return { status: 'skipped', reason: 'worktree not found' };
  }

  try {
    const { stdout } = await runGit(worktreePath, ['status', '--porcelain']);
    if (stdout.trim().length > 0) {
      return { status: 'skipped', reason: 'uncommitted changes' };
    }
  } catch {
    return { status: 'skipped', reason: 'could not read worktree status' };
  }

  // Already up-to-date when merge-base matches the base branch tip
  try {
    const mbResult = await runGit(worktreePath, ['merge-base', branchName, baseBranch]);
    const btResult = await runGit(worktreePath, ['rev-parse', baseBranch]);
    if (mbResult.stdout.trim() === btResult.stdout.trim()) {
      return { status: 'skipped', reason: 'already up-to-date' };
    }
  } catch {
    return { status: 'skipped', reason: 'could not determine merge-base' };
  }

  try {
    await runGit(worktreePath, ['rebase', baseBranch], 30000);
    return { status: 'rebased', reason: 'rebased onto updated base' };
  } catch {
    await tryGit(worktreePath, ['rebase', '--abort']);
    return { status: 'failed', reason: 'rebase conflicts — aborted' };
  }
}

/**
 * Return the list of paths currently in an unmerged state inside a
 * preserved worktree (the files the user needs to resolve). Delegates to
 * `getGitFiles` in git-status.ts, which already runs porcelain v2 and
 * surfaces unmerged entries as `{ area: 'conflicted' }`. Best-effort:
 * returns `[]` on any failure (worktree gone, git unreachable, etc.).
 */
export async function getConflictFiles(worktreePath: string): Promise<string[]> {
  try {
    const entries = await getGitFiles(worktreePath);
    const seen = new Set<string>();
    for (const e of entries) {
      if (e.area === 'conflicted') seen.add(e.path);
    }
    return [...seen];
  } catch {
    return [];
  }
}

/**
 * Ask the provider to relocate any CLI session files from the worktree's cwd
 * to the project root's cwd, so resume-from-history can find them after the
 * worktree is pruned. Best-effort and provider-optional.
 */
function relocateProviderSessionFiles(providerId: ProviderId, fromCwd: string, toCwd: string): void {
  try {
    const provider = getProvider(providerId);
    provider.relocateSessionFiles?.(fromCwd, toCwd);
  } catch (err) {
    console.warn('[worktree] relocateSessionFiles failed:', err);
  }
}
