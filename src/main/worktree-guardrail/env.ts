/**
 * Shared contract between the main process (which spawns the Claude Code
 * PTY) and the PreToolUse hook script (which runs as a child process on
 * every Bash tool call). The main process writes these env vars onto the
 * PTY; the hook reads them back to reason about the session's worktree.
 *
 * Keeping the var names in one module means a rename can't silently break
 * the hook — the compiler catches any drift between writer and reader.
 */

export interface WorktreeContext {
  /** Absolute path to the session's worktree directory. */
  worktreePath: string;
  /** e.g. `vibeyard/abc12345-my-session`. */
  worktreeBranch: string;
  /** Branch the worktree was forked from, e.g. `main`. */
  baseBranch: string;
  /** Absolute path to the parent repo root that owns the worktree. */
  projectPath: string;
}

const WORKTREE_ENV_KEYS = {
  worktreePath: 'VIBEYARD_WORKTREE_PATH',
  worktreeBranch: 'VIBEYARD_WORKTREE_BRANCH',
  baseBranch: 'VIBEYARD_BASE_BRANCH',
  projectPath: 'VIBEYARD_PROJECT_PATH',
} as const;

export function buildWorktreeEnv(ctx: WorktreeContext): Record<string, string> {
  return {
    [WORKTREE_ENV_KEYS.worktreePath]: ctx.worktreePath,
    [WORKTREE_ENV_KEYS.worktreeBranch]: ctx.worktreeBranch,
    [WORKTREE_ENV_KEYS.baseBranch]: ctx.baseBranch,
    [WORKTREE_ENV_KEYS.projectPath]: ctx.projectPath,
  };
}

export function readWorktreeContextFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): WorktreeContext {
  return {
    worktreePath: env[WORKTREE_ENV_KEYS.worktreePath] ?? '',
    worktreeBranch: env[WORKTREE_ENV_KEYS.worktreeBranch] ?? '',
    baseBranch: env[WORKTREE_ENV_KEYS.baseBranch] ?? 'main',
    projectPath: env[WORKTREE_ENV_KEYS.projectPath] ?? '',
  };
}
