import { spawn, type ChildProcess } from 'child_process';
import { getProvider } from './providers/registry';
import { getFullPath } from './pty-manager';
import { runGit } from './git-runner';

/**
 * Shells out to the Claude CLI (`claude -p`) to generate a short commit
 * message from the currently-staged diff. Mirrors worktree-description.ts
 * but with a commit-specific prompt and a staged-diff stdin payload.
 */

const GENERATION_TIMEOUT_MS = 60_000;
const MAX_CHILD_OUTPUT_BYTES = 256 * 1024;
const MAX_DIFF_BYTES = 128 * 1024;

interface ActiveRequest {
  child: ChildProcess;
  cancelled: boolean;
}

const active = new Map<string, ActiveRequest>();

const PROMPT = [
  'You are generating a git commit message from the staged diff shown on stdin.',
  'Output plain text only: a single concise subject line under 72 characters,',
  'written in the imperative mood (e.g. "add", "fix", "rename"),',
  'optionally followed by a blank line and a short body paragraph (1–3 sentences)',
  'that explains the WHY of the change when it is non-obvious.',
  'No preamble, no markdown headings, no backticks, no quotes around the subject.',
  'Stay faithful to what the diff actually shows — do not fabricate files or behavior.',
].join(' ');

interface GenerateArgs {
  cwd: string;
  requestId: string;
}

export async function generateCommitMessage(
  args: GenerateArgs,
): Promise<{ message: string }> {
  const { cwd, requestId } = args;

  // Fresh request — tear down any prior request reusing this id.
  cancelGeneration(requestId);

  // Load the staged diff. Cap the buffer so a pathological diff doesn't blow
  // up the child's stdin; the CLI can still produce a reasonable subject from
  // a truncated prefix.
  let diffText: string;
  try {
    const { stdout } = await runGit(cwd, ['diff', '--cached'], 15_000, MAX_DIFF_BYTES);
    diffText = stdout;
  } catch {
    throw new Error('Unable to read staged diff');
  }

  if (!diffText.trim()) {
    throw new Error('No staged changes to describe');
  }

  const provider = getProvider('claude');
  const binary = provider.resolveBinaryPath();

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
      const message = stdout.trim();
      if (!message) {
        reject(new Error('claude CLI returned an empty response'));
        return;
      }
      resolve({ message });
    });

    child.stdin?.end(diffText);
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
