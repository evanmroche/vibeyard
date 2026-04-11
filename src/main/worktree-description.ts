import { spawn, type ChildProcess } from 'child_process';
import { getProvider } from './providers/registry';
import { getFullPath } from './pty-manager';

/**
 * Shells out to the Claude CLI (`claude -p`) to generate a PR-style markdown
 * description of a worktree diff. The diff is passed on stdin to keep the
 * prompt argv small and to avoid shell-escaping concerns.
 *
 * Cancellation is supported via a caller-chosen `requestId`: if the user
 * closes the modal mid-generation, the renderer calls `cancelGeneration` and
 * we SIGTERM the child. Requests are stored in-memory only — a main-process
 * crash wipes them, which is acceptable because the child is killed
 * alongside the app.
 */

const GENERATION_TIMEOUT_MS = 60_000;

/** Hard cap on stdout/stderr we'll buffer before tearing the child down. */
const MAX_CHILD_OUTPUT_BYTES = 256 * 1024;

interface ActiveRequest {
  child: ChildProcess;
  /** Set by `cancelGeneration` so the exit handler knows it was user-cancelled. */
  cancelled: boolean;
}

const active = new Map<string, ActiveRequest>();

const PROMPT = [
  'You are generating a PR description for the git changes shown on stdin.',
  'Output markdown only, with no preamble or trailing commentary.',
  'Format: a single concise title line under 70 characters, a blank line,',
  'then these sections: `## Summary` (1–3 sentences), `## Changes` (bullet',
  'list of notable changes, one per bullet), and — only if warranted —',
  '`## Notes` for non-obvious caveats.',
  'Do not fabricate files, functions, or behavior that are not present in',
  'the diff. Stay faithful to what the diff actually shows.',
].join(' ');

interface GenerateArgs {
  worktreePath: string;
  branchName: string;
  baseBranch: string;
  diffText: string;
  requestId: string;
}

export function generateWorktreeDescription(
  args: GenerateArgs,
): Promise<{ markdown: string }> {
  const { requestId, diffText, worktreePath, branchName, baseBranch } = args;

  // If the caller reuses a requestId, tear down the previous request so we
  // don't leak a zombie.
  cancelGeneration(requestId);

  const provider = getProvider('claude');
  const binary = provider.resolveBinaryPath();

  const contextHeader =
    `Worktree: ${worktreePath}\n` +
    `Branch: ${branchName} → ${baseBranch}\n\n`;
  const stdinPayload = contextHeader + diffText;

  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(binary, ['-p', PROMPT, '--output-format', 'text'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PATH: getFullPath() },
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const entry: ActiveRequest = { child, cancelled: false };
    active.set(requestId, entry);

    let stdout = '';
    let stderr = '';
    let overflowed = false;
    const appendWithCap = (bucket: 'stdout' | 'stderr', chunk: unknown): void => {
      if (overflowed) return;
      const s = String(chunk);
      if (bucket === 'stdout') stdout += s; else stderr += s;
      if (stdout.length + stderr.length > MAX_CHILD_OUTPUT_BYTES) {
        overflowed = true;
        if (!child.killed) child.kill('SIGTERM');
      }
    };
    child.stdout?.on('data', chunk => appendWithCap('stdout', chunk));
    child.stderr?.on('data', chunk => appendWithCap('stderr', chunk));

    const timer = setTimeout(() => {
      if (!child.killed) child.kill('SIGTERM');
    }, GENERATION_TIMEOUT_MS);

    child.on('error', err => {
      clearTimeout(timer);
      active.delete(requestId);
      reject(err);
    });

    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      active.delete(requestId);
      if (entry.cancelled) {
        reject(new Error('generation cancelled'));
        return;
      }
      if (overflowed) {
        reject(new Error('generation output exceeded buffer cap'));
        return;
      }
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        reject(new Error('generation timed out'));
        return;
      }
      if (code !== 0) {
        const tail = stderr.trim().split('\n').slice(-3).join('\n');
        reject(new Error(`claude CLI exited with code ${code}: ${tail || '(no stderr)'}`));
        return;
      }
      const markdown = stdout.trim();
      if (!markdown) {
        reject(new Error('claude CLI returned an empty response'));
        return;
      }
      resolve({ markdown });
    });

    child.stdin?.end(stdinPayload);
  });
}

export function cancelGeneration(requestId: string): void {
  const entry = active.get(requestId);
  if (!entry) return;
  entry.cancelled = true;
  if (!entry.child.killed) {
    try {
      entry.child.kill('SIGTERM');
    } catch { /* best-effort */ }
  }
}

/** @internal Test-only. */
export function _resetForTesting(): void {
  for (const entry of active.values()) {
    try { entry.child.kill('SIGKILL'); } catch { /* ignore */ }
  }
  active.clear();
}
