import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ExecFileException } from 'child_process';

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

import { execFile } from 'child_process';
import { getWorktreeDiff, __TEST__ } from './worktree-diff';

const mockExecFile = vi.mocked(execFile);

interface CallResponse { stdout: string; err?: ExecFileException | null }
const responses = new Map<string, CallResponse>();

function keyFor(args: string[]): string {
  // Key on the git subcommand + flags, ignoring positional args beyond them.
  // e.g. ['diff', '--numstat', 'main'] → 'diff --numstat'
  return args.filter(a => a === 'diff' || a.startsWith('--')).join(' ');
}

beforeEach(() => {
  vi.clearAllMocks();
  responses.clear();
  mockExecFile.mockImplementation(((
    _cmd: string,
    args: string[],
    _opts: { cwd: string },
    cb: (err: ExecFileException | null, stdout: string, stderr: string) => void,
  ) => {
    const key = keyFor(args);
    const resp = responses.get(key);
    if (!resp) {
      cb(new Error(`unexpected git call: ${args.join(' ')}`) as ExecFileException, '', '');
      return undefined as never;
    }
    cb(resp.err ?? null, resp.stdout, '');
    return undefined as never;
  }) as unknown as typeof execFile);
});

describe('getWorktreeDiff', () => {
  it('parses numstat + name-status into file entries', async () => {
    responses.set('diff --numstat', {
      stdout: [
        '12\t3\tsrc/a.ts',
        '0\t5\tsrc/b.ts',
        '7\t0\tsrc/c.ts',
        '',
      ].join('\n'),
    });
    responses.set('diff --name-status', {
      stdout: [
        'M\tsrc/a.ts',
        'D\tsrc/b.ts',
        'A\tsrc/c.ts',
        '',
      ].join('\n'),
    });
    responses.set('diff', { stdout: 'diff --git a/src/a.ts b/src/a.ts\n...' });

    const result = await getWorktreeDiff('/proj/.vibeyard-worktrees/wt', 'main');

    expect(result.files).toHaveLength(3);
    expect(result.files[0]).toMatchObject({ path: 'src/a.ts', status: 'modified', additions: 12, deletions: 3, binary: false });
    expect(result.files[1]).toMatchObject({ path: 'src/b.ts', status: 'deleted', additions: 0, deletions: 5 });
    expect(result.files[2]).toMatchObject({ path: 'src/c.ts', status: 'added', additions: 7, deletions: 0 });
    expect(result.totalFiles).toBe(3);
    expect(result.totalAdditions).toBe(19);
    expect(result.totalDeletions).toBe(8);
    expect(result.truncated).toBe(false);
  });

  it('handles binary files with "-\\t-" numstat rows', async () => {
    responses.set('diff --numstat', { stdout: '-\t-\tassets/logo.png\n' });
    responses.set('diff --name-status', { stdout: 'M\tassets/logo.png\n' });
    responses.set('diff', { stdout: '' });

    const result = await getWorktreeDiff('/proj/.vibeyard-worktrees/wt', 'main');
    expect(result.files[0].binary).toBe(true);
    expect(result.files[0].additions).toBe(0);
    expect(result.files[0].deletions).toBe(0);
  });

  it('captures rename entries with oldPath', async () => {
    responses.set('diff --numstat', { stdout: '3\t1\tsrc/new.ts\n' });
    responses.set('diff --name-status', { stdout: 'R100\tsrc/old.ts\tsrc/new.ts\n' });
    responses.set('diff', { stdout: '' });

    const result = await getWorktreeDiff('/proj/.vibeyard-worktrees/wt', 'main');
    expect(result.files[0]).toMatchObject({
      status: 'renamed',
      path: 'src/new.ts',
      oldPath: 'src/old.ts',
      additions: 3,
      deletions: 1,
    });
  });

  it('truncates patches over the byte cap', async () => {
    responses.set('diff --numstat', { stdout: '1\t0\ta.ts\n' });
    responses.set('diff --name-status', { stdout: 'M\ta.ts\n' });
    // 300KB patch > 200KB cap
    const bigPatch = 'x'.repeat(__TEST__.MAX_PATCH_BYTES + 100_000);
    responses.set('diff', { stdout: bigPatch });

    const result = await getWorktreeDiff('/proj/.vibeyard-worktrees/wt', 'main');
    expect(result.truncated).toBe(true);
    expect(result.patch.length).toBeLessThan(bigPatch.length);
    expect(result.patch).toContain('[patch truncated');
  });

  it('returns empty files list when diff is empty', async () => {
    responses.set('diff --numstat', { stdout: '' });
    responses.set('diff --name-status', { stdout: '' });
    responses.set('diff', { stdout: '' });

    const result = await getWorktreeDiff('/proj/.vibeyard-worktrees/wt', 'main');
    expect(result.files).toHaveLength(0);
    expect(result.totalFiles).toBe(0);
    expect(result.totalAdditions).toBe(0);
    expect(result.totalDeletions).toBe(0);
    expect(result.truncated).toBe(false);
  });

  it('rejects when git fails', async () => {
    responses.set('diff --numstat', { stdout: '', err: new Error('bad base') as ExecFileException });
    responses.set('diff --name-status', { stdout: '' });
    responses.set('diff', { stdout: '' });

    await expect(getWorktreeDiff('/proj/.vibeyard-worktrees/wt', 'bad')).rejects.toThrow(/bad base/);
  });
});
