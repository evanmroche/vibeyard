import { execFile } from 'child_process';
import * as path from 'path';

/**
 * Lightweight git + worktree-path helpers with no dependency on the
 * provider/electron chain. Imported by `worktree-manager.ts` (the owner
 * of the original `runGit`) and by IPC-adjacent modules like
 * `worktree-diff.ts` that need to run git without pulling in everything
 * else.
 */

export interface GitRun {
  stdout: string;
  stderr: string;
}

/**
 * Invoke git via execFile (never a shell form — arg array is safe by construction).
 * Resolves with stdout/stderr on success, rejects with the error on non-zero exit.
 */
export function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 15000,
  maxBufferBytes = 4 * 1024 * 1024,
): Promise<GitRun> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout: timeoutMs, maxBuffer: maxBufferBytes },
      (err, stdout, stderr) => {
        if (err) {
          (err as NodeJS.ErrnoException & { stderr?: string }).stderr = String(stderr || '');
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
}

/**
 * Extract a user-facing message from a failed `runGit` error. Prefers the
 * `stderr` field attached by `runGit`, then falls back to `.message`, then
 * to the given fallback. Trimmed.
 */
export function extractGitError(err: unknown, fallback = 'git command failed'): string {
  const e = err as (NodeJS.ErrnoException & { stderr?: string }) | undefined;
  return (e?.stderr || e?.message || fallback).trim();
}

/**
 * Resolve a user-supplied worktree path and verify it sits inside
 * `<projectPath>/.vibeyard-worktrees/`. Returns the resolved path on
 * success, or `null` if the path escapes the sandbox. Used by every IPC
 * handler that touches a worktree directory.
 */
export function resolveAllowedWorktreePath(projectPath: string, worktreePath: string): string | null {
  const resolvedProject = path.resolve(projectPath);
  const resolvedWorktree = path.resolve(worktreePath);
  const allowedPrefix = resolvedProject + path.sep + '.vibeyard-worktrees' + path.sep;
  return resolvedWorktree.startsWith(allowedPrefix) ? resolvedWorktree : null;
}
