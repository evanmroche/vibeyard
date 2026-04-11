import { execFile } from 'child_process';
import * as fs from 'fs';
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
 * Ensure `.git/info/exclude` contains an entry for the given path. Handles
 * both a regular `.git` directory and a `.git` file (gitlink, used by
 * submodules and worktrees). Non-fatal: if the exclude file is unreachable,
 * just skips the update.
 */
export function ensureExcludeEntry(projectPath: string, entry: string): void {
  const dotGit = path.join(projectPath, '.git');
  let gitDir: string;
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) {
      gitDir = dotGit;
    } else if (stat.isFile()) {
      const content = fs.readFileSync(dotGit, 'utf-8');
      const match = content.match(/^gitdir:\s*(.+)$/m);
      if (!match) return;
      const resolved = match[1].trim();
      gitDir = path.isAbsolute(resolved) ? resolved : path.resolve(projectPath, resolved);
    } else {
      return;
    }
  } catch {
    return;
  }

  const infoDir = path.join(gitDir, 'info');
  const excludeFile = path.join(infoDir, 'exclude');
  try {
    if (!fs.existsSync(infoDir)) fs.mkdirSync(infoDir, { recursive: true });
    let current = '';
    if (fs.existsSync(excludeFile)) {
      current = fs.readFileSync(excludeFile, 'utf-8');
      const lines = current.split(/\r?\n/).map(l => l.trim());
      if (lines.includes(entry) || lines.includes(entry.replace(/\/$/, ''))) {
        return;
      }
    }
    const needsNewline = current.length > 0 && !current.endsWith('\n');
    fs.writeFileSync(excludeFile, current + (needsNewline ? '\n' : '') + entry + '\n', 'utf-8');
  } catch {
    /* non-fatal */
  }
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
