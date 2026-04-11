import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * Script the git invocations expected by each test, matched by argv.
 * The first command whose args prefix-match an entry wins, the entry is
 * removed, and its result is returned (stdout/stderr on success, or
 * throws with a `stderr` field on failure).
 */
type Scripted =
  | { match: string[]; stdout?: string; stderr?: string }
  | { match: string[]; error: { message: string; stderr?: string } };

let queue: Scripted[] = [];
let calls: string[][] = [];

vi.mock('child_process', () => ({
  execFile: (
    _cmd: string,
    args: string[],
    _opts: unknown,
    cb: (
      err: (Error & { stderr?: string }) | null,
      stdout: string,
      stderr: string,
    ) => void,
  ) => {
    calls.push(args);
    const idx = queue.findIndex((q) =>
      q.match.every((m, i) => args[i] === m),
    );
    if (idx === -1) {
      cb(
        Object.assign(new Error(`unscripted git ${args.join(' ')}`), { stderr: '' }),
        '',
        '',
      );
      return;
    }
    const entry = queue.splice(idx, 1)[0];
    if ('error' in entry) {
      const err = Object.assign(new Error(entry.error.message), {
        stderr: entry.error.stderr ?? '',
      });
      cb(err, '', entry.error.stderr ?? '');
    } else {
      cb(null, entry.stdout ?? '', entry.stderr ?? '');
    }
  },
}));

import { syncRepo } from './git-sync';

beforeEach(() => {
  queue = [];
  calls = [];
});

describe('syncRepo', () => {
  it('returns skipped:no-remote when the repo has no remote', async () => {
    queue.push({ match: ['remote'], stdout: '' });

    const result = await syncRepo('/proj');

    expect(result.skipped).toBe('no-remote');
    expect(result.fetched).toBe(false);
    expect(result.pushed).toBe(false);
  });

  it('fetches and pushes the current branch when an upstream exists', async () => {
    queue.push({ match: ['remote'], stdout: 'origin\n' });
    queue.push({ match: ['fetch', '--all', '--prune'], stdout: '' });
    queue.push({ match: ['rev-parse', '--abbrev-ref', 'HEAD'], stdout: 'main\n' });
    queue.push({
      match: ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      stdout: 'origin/main\n',
    });
    queue.push({ match: ['push'], stdout: '', stderr: 'Everything up-to-date' });

    const result = await syncRepo('/proj');

    expect(result.fetched).toBe(true);
    expect(result.pushed).toBe(true);
    expect(result.branch).toBe('main');
    expect(calls.some((c) => c[0] === 'fetch')).toBe(true);
    expect(calls.some((c) => c[0] === 'push' && c.length === 1)).toBe(true);
  });

  it('sets upstream on push when no upstream is configured', async () => {
    queue.push({ match: ['remote'], stdout: 'origin\n' });
    queue.push({ match: ['fetch', '--all', '--prune'], stdout: '' });
    queue.push({ match: ['rev-parse', '--abbrev-ref', 'HEAD'], stdout: 'feature\n' });
    queue.push({
      match: ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      error: { message: 'no upstream', stderr: 'fatal: no upstream configured' },
    });
    queue.push({ match: ['push', '--set-upstream', 'origin', 'feature'], stdout: '' });

    const result = await syncRepo('/proj');

    expect(result.pushed).toBe(true);
    expect(result.branch).toBe('feature');
    expect(
      calls.some(
        (c) =>
          c[0] === 'push' &&
          c[1] === '--set-upstream' &&
          c[2] === 'origin' &&
          c[3] === 'feature',
      ),
    ).toBe(true);
  });

  it('skips push when the project root is on a live-session branch', async () => {
    queue.push({ match: ['remote'], stdout: 'origin\n' });
    queue.push({ match: ['fetch', '--all', '--prune'], stdout: '' });
    queue.push({
      match: ['rev-parse', '--abbrev-ref', 'HEAD'],
      stdout: 'vibeyard/abc-123\n',
    });

    const result = await syncRepo('/proj', {
      liveBranches: ['vibeyard/abc-123', 'vibeyard/def-456'],
    });

    expect(result.fetched).toBe(true);
    expect(result.pushed).toBe(false);
    expect(result.skipped).toBe('live-session-branch');
    expect(calls.some((c) => c[0] === 'push')).toBe(false);
  });

  it('returns skipped:detached-head when rev-parse returns HEAD', async () => {
    queue.push({ match: ['remote'], stdout: 'origin\n' });
    queue.push({ match: ['fetch', '--all', '--prune'], stdout: '' });
    queue.push({ match: ['rev-parse', '--abbrev-ref', 'HEAD'], stdout: 'HEAD\n' });

    const result = await syncRepo('/proj');

    expect(result.fetched).toBe(true);
    expect(result.skipped).toBe('detached-head');
    expect(result.pushed).toBe(false);
  });

  it('reports fetch errors without attempting a push or branch lookup', async () => {
    queue.push({ match: ['remote'], stdout: 'origin\n' });
    queue.push({
      match: ['fetch', '--all', '--prune'],
      error: { message: 'network', stderr: 'fatal: unable to access origin' },
    });

    const result = await syncRepo('/proj');

    expect(result.fetched).toBe(false);
    expect(result.pushed).toBe(false);
    expect(result.branch).toBeNull();
    expect(result.error).toMatch(/unable to access/);
    expect(calls.some((c) => c[0] === 'push')).toBe(false);
    expect(calls.some((c) => c[0] === 'rev-parse')).toBe(false);
  });

  it('reports push errors with stderr', async () => {
    queue.push({ match: ['remote'], stdout: 'origin\n' });
    queue.push({ match: ['fetch', '--all', '--prune'], stdout: '' });
    queue.push({ match: ['rev-parse', '--abbrev-ref', 'HEAD'], stdout: 'main\n' });
    queue.push({
      match: ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      stdout: 'origin/main\n',
    });
    queue.push({
      match: ['push'],
      error: { message: 'rejected', stderr: '! [rejected] main -> main (non-fast-forward)' },
    });

    const result = await syncRepo('/proj');

    expect(result.pushed).toBe(false);
    expect(result.fetched).toBe(true);
    expect(result.error).toMatch(/rejected/);
  });
});
