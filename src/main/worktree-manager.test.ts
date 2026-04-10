import { vi } from 'vitest';
import type { ExecFileException } from 'child_process';

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('fs', () => ({
  existsSync: vi.fn(),
  statSync: vi.fn(),
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  readdirSync: vi.fn(),
  copyFileSync: vi.fn(),
  constants: { COPYFILE_EXCL: 1 },
}));

import { execFile } from 'child_process';
import * as fs from 'fs';
import { createSessionWorktree, closeSessionWorktree, rebaseSiblingWorktree } from './worktree-manager';

const mockExecFile = vi.mocked(execFile);
const mockFs = vi.mocked(fs);

type ExecCall = { args: string[]; cwd: string };
let calls: ExecCall[] = [];

/**
 * Queue a git call response. The matcher inspects the next expected call's
 * arg-array (by deep equality against the first N elements) and fires the
 * callback with the given (err, stdout).
 *
 * Because the production code issues calls in a deterministic order, we just
 * pop from a FIFO — each test declares the sequence of expected outputs.
 */
interface Response { err: ExecFileException | null; stdout: string }
let queue: Response[] = [];

function queueResponse(err: ExecFileException | null, stdout: string): void {
  queue.push({ err, stdout });
}

function fail(message: string): ExecFileException {
  const e = new Error(message) as ExecFileException;
  return e;
}

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  queue = [];
  mockExecFile.mockImplementation(((cmd: string, args: string[], opts: { cwd: string }, cb: (err: ExecFileException | null, stdout: string) => void) => {
    calls.push({ args, cwd: opts.cwd });
    const resp = queue.shift();
    if (!resp) {
      cb(fail(`unexpected extra call: git ${args.join(' ')} (in ${opts.cwd})`), '');
      return undefined as never;
    }
    cb(resp.err, resp.stdout);
    return undefined as never;
  }) as unknown as typeof execFile);

  // Default fs mocks — tests override as needed
  mockFs.existsSync.mockReturnValue(false);
  mockFs.statSync.mockImplementation(() => ({ isDirectory: () => true, isFile: () => false }) as unknown as fs.Stats);
  mockFs.readFileSync.mockReturnValue('');
  mockFs.writeFileSync.mockReturnValue(undefined);
  mockFs.mkdirSync.mockReturnValue(undefined);
  mockFs.readdirSync.mockReturnValue([] as any);
  mockFs.copyFileSync.mockReturnValue(undefined);
});

describe('createSessionWorktree', () => {
  it('creates a worktree on the current branch with a slugified name', async () => {
    queueResponse(null, '');                 // rev-parse --is-inside-work-tree
    queueResponse(null, 'main\n');           // symbolic-ref --short HEAD
    queueResponse(null, '');                 // worktree add

    mockFs.existsSync.mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      if (s.endsWith('/.git')) return true;
      if (s.endsWith('/info')) return true;
      if (s.endsWith('/exclude')) return false;
      return false;
    });

    const result = await createSessionWorktree('/repo', 'abcdef1234-5678-90ab-cdef', 'Fix Login Bug');

    expect(result).not.toBeNull();
    expect(result!.baseBranch).toBe('main');
    expect(result!.worktreePath).toBe('/repo/.vibeyard-worktrees/abcdef1234-5678-90ab-cdef');
    expect(result!.branchName).toBe('vibeyard/abcdef12-fix-login-bug');

    // Verify the worktree add call
    const addCall = calls.find(c => c.args[0] === 'worktree' && c.args[1] === 'add');
    expect(addCall).toBeDefined();
    expect(addCall!.args).toEqual([
      'worktree',
      'add',
      '-b',
      'vibeyard/abcdef12-fix-login-bug',
      '/repo/.vibeyard-worktrees/abcdef1234-5678-90ab-cdef',
    ]);

    // Verify exclude file was written
    expect(mockFs.writeFileSync).toHaveBeenCalled();
    const writeArgs = mockFs.writeFileSync.mock.calls[0];
    expect(String(writeArgs[1])).toContain('.vibeyard-worktrees/');
  });

  it('returns null when the project is not a git repo', async () => {
    queueResponse(fail('not a git repo'), '');
    const result = await createSessionWorktree('/notarepo', 'id', 'name');
    expect(result).toBeNull();
  });

  it('returns null when HEAD is detached', async () => {
    queueResponse(null, '');                             // rev-parse --is-inside-work-tree OK
    queueResponse(fail('fatal: ref HEAD is not a symbolic ref'), '');  // symbolic-ref fails
    const result = await createSessionWorktree('/repo', 'id', 'name');
    expect(result).toBeNull();
  });

  it('falls back to id-only branch when name slug is empty', async () => {
    queueResponse(null, '');
    queueResponse(null, 'main\n');
    queueResponse(null, '');
    mockFs.existsSync.mockReturnValue(true);
    mockFs.readFileSync.mockReturnValue('');

    const result = await createSessionWorktree('/repo', '12345678-aaaa', '___');
    expect(result!.branchName).toBe('vibeyard/12345678');
  });

  it('idempotently skips exclude write when entry already present', async () => {
    queueResponse(null, '');
    queueResponse(null, 'main\n');
    queueResponse(null, '');

    mockFs.existsSync.mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      return s.endsWith('/.git') || s.endsWith('/info') || s.endsWith('/exclude');
    });
    mockFs.readFileSync.mockReturnValue('.vibeyard-worktrees/\n');

    await createSessionWorktree('/repo', 'id', 'name');
    expect(mockFs.writeFileSync).not.toHaveBeenCalled();
  });

  it('cleans up and returns null if worktree add fails', async () => {
    queueResponse(null, '');                          // rev-parse
    queueResponse(null, 'main\n');                    // symbolic-ref
    queueResponse(fail('worktree add failed'), '');   // worktree add fails
    queueResponse(null, '');                          // cleanup worktree remove
    queueResponse(null, '');                          // cleanup branch -D
    mockFs.existsSync.mockReturnValue(true);
    mockFs.readFileSync.mockReturnValue('.vibeyard-worktrees/\n');

    const result = await createSessionWorktree('/repo', 'id12345-aaaa', 'name');
    expect(result).toBeNull();
  });

  it('copies .env and .env.* files into the worktree after creation', async () => {
    queueResponse(null, '');           // rev-parse
    queueResponse(null, 'main\n');     // symbolic-ref
    queueResponse(null, '');           // worktree add

    mockFs.existsSync.mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      if (s.endsWith('/.git')) return true;
      if (s.endsWith('/info')) return true;
      if (s.endsWith('/exclude')) return false;
      return false; // dest files don't exist yet
    });

    mockFs.readdirSync.mockReturnValue([
      '.env', '.env.local', '.env.development', 'package.json', 'src',
    ] as any);
    mockFs.statSync.mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      if (s.includes('.env')) return { isDirectory: () => false, isFile: () => true } as unknown as fs.Stats;
      return { isDirectory: () => true, isFile: () => false } as unknown as fs.Stats;
    });

    const result = await createSessionWorktree('/repo', 'abcdef1234', 'test');
    expect(result).not.toBeNull();
    const wt = '/repo/.vibeyard-worktrees/abcdef1234';
    expect(mockFs.copyFileSync).toHaveBeenCalledTimes(3);
    expect(mockFs.copyFileSync).toHaveBeenCalledWith('/repo/.env', `${wt}/.env`, 1);
    expect(mockFs.copyFileSync).toHaveBeenCalledWith('/repo/.env.local', `${wt}/.env.local`, 1);
    expect(mockFs.copyFileSync).toHaveBeenCalledWith('/repo/.env.development', `${wt}/.env.development`, 1);
  });

  it('skips non-file entries like directories named .env-something', async () => {
    queueResponse(null, '');
    queueResponse(null, 'main\n');
    queueResponse(null, '');
    mockFs.existsSync.mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      if (s.endsWith('/.git')) return true;
      if (s.endsWith('/info')) return true;
      return false;
    });
    mockFs.readdirSync.mockReturnValue(['.env', '.env.backups'] as any);
    mockFs.statSync.mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      // .env is a file, .env.backups is a directory
      if (s.endsWith('.env')) return { isDirectory: () => false, isFile: () => true } as unknown as fs.Stats;
      return { isDirectory: () => true, isFile: () => false } as unknown as fs.Stats;
    });

    await createSessionWorktree('/repo', 'abcdef1234', 'test');
    expect(mockFs.copyFileSync).toHaveBeenCalledTimes(1);
    expect(mockFs.copyFileSync).toHaveBeenCalledWith(
      '/repo/.env',
      '/repo/.vibeyard-worktrees/abcdef1234/.env',
      1,
    );
  });

  it('skips .env files that already exist in the worktree via COPYFILE_EXCL', async () => {
    queueResponse(null, '');
    queueResponse(null, 'main\n');
    queueResponse(null, '');
    mockFs.existsSync.mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      if (s.endsWith('/.git')) return true;
      if (s.endsWith('/info')) return true;
      return false;
    });
    mockFs.readdirSync.mockReturnValue(['.env', '.env.local'] as any);
    mockFs.statSync.mockImplementation(() => ({ isDirectory: () => false, isFile: () => true }) as unknown as fs.Stats);
    // First file already exists — COPYFILE_EXCL throws EEXIST
    const eexist = Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
    mockFs.copyFileSync
      .mockImplementationOnce(() => { throw eexist; })
      .mockImplementationOnce(() => undefined);

    await createSessionWorktree('/repo', 'abcdef1234', 'test');
    // Both attempted, but first was skipped via EEXIST
    expect(mockFs.copyFileSync).toHaveBeenCalledTimes(2);
    expect(mockFs.copyFileSync).toHaveBeenCalledWith(
      '/repo/.env.local',
      '/repo/.vibeyard-worktrees/abcdef1234/.env.local',
      1,
    );
  });

  it('continues when an individual .env copy fails', async () => {
    queueResponse(null, '');
    queueResponse(null, 'main\n');
    queueResponse(null, '');
    mockFs.existsSync.mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      if (s.endsWith('/.git')) return true;
      if (s.endsWith('/info')) return true;
      return false;
    });
    mockFs.readdirSync.mockReturnValue(['.env', '.env.local'] as any);
    mockFs.statSync.mockImplementation(() => ({ isDirectory: () => false, isFile: () => true }) as unknown as fs.Stats);
    mockFs.copyFileSync
      .mockImplementationOnce(() => { throw new Error('EACCES'); })
      .mockImplementationOnce(() => undefined);

    const result = await createSessionWorktree('/repo', 'abcdef1234', 'test');
    expect(result).not.toBeNull();
    expect(mockFs.copyFileSync).toHaveBeenCalledTimes(2);
  });

  it('handles unreadable project directory gracefully during env copy', async () => {
    queueResponse(null, '');
    queueResponse(null, 'main\n');
    queueResponse(null, '');
    mockFs.existsSync.mockImplementation((p: fs.PathLike) => {
      const s = String(p);
      if (s.endsWith('/.git')) return true;
      if (s.endsWith('/info')) return true;
      return false;
    });
    mockFs.readdirSync.mockImplementation(() => { throw new Error('EACCES'); });

    const result = await createSessionWorktree('/repo', 'abcdef1234', 'test');
    expect(result).not.toBeNull();
    expect(mockFs.copyFileSync).not.toHaveBeenCalled();
  });
});

describe('closeSessionWorktree', () => {
  const wt = '/repo/.vibeyard-worktrees/sess1';

  it('returns skipped when worktree directory is missing', async () => {
    mockFs.existsSync.mockReturnValue(false);
    queueResponse(null, ''); // best-effort branch -D

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('skipped');
    expect(result.reason).toContain('already gone');
  });

  it('prunes cleanly when there are no commits ahead of base', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');         // status --porcelain (empty)
    queueResponse(null, '0\n');      // rev-list --count
    queueResponse(null, '');         // worktree remove
    queueResponse(null, '');         // branch -D

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('merged');
    expect(result.reason).toBe('no changes');
  });

  it('auto-commits WIP and merges cleanly when base branch is checked out in project root', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, ' M file.ts\n'); // status --porcelain (dirty)
    queueResponse(null, '');             // add -A
    queueResponse(null, '');             // commit
    queueResponse(null, '2\n');          // rev-list --count
    queueResponse(null, '');             // merge baseBranch (clean)
    queueResponse(null, 'main\n');       // symbolic-ref --short HEAD (project root)
    queueResponse(null, '');             // status --porcelain (project root clean)
    queueResponse(null, '');             // merge --ff-only
    queueResponse(null, '');             // worktree remove
    queueResponse(null, '');             // branch -D

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('merged');
    expect(result.reason).toContain('2 commits merged into main');
  });

  it('falls back to -X ours when first merge attempt conflicts', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');           // status (clean)
    queueResponse(null, '1\n');        // rev-list
    queueResponse(fail('CONFLICT'), ''); // merge (fails)
    queueResponse(null, '');           // merge --abort
    queueResponse(null, '');           // merge -X ours (succeeds)
    queueResponse(null, 'main\n');     // symbolic-ref HEAD
    queueResponse(null, '');           // status (project root clean)
    queueResponse(null, '');           // merge --ff-only
    queueResponse(null, '');           // worktree remove
    queueResponse(null, '');           // branch -D

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('merged');
    expect(result.reason).toContain('1 commit merged into main');
    expect(result.reason).toContain('conflicts auto-resolved favoring session work');
    expect(result.reason).toContain('-X ours');
  });

  it('preserves when -X ours also fails, leaving merge state intact for the fix-agent', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');
    queueResponse(null, '1\n');
    queueResponse(fail('CONFLICT'), '');
    queueResponse(null, '');             // abort
    queueResponse(fail('CONFLICT'), ''); // -X ours also fails

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('preserved');
    expect(result.reason).toContain('unresolvable merge conflict');
    expect(result.worktreePath).toBe(wt);

    // Regression: the failed -X ours attempt must NOT be aborted. Aborting
    // would wipe MERGE_HEAD / conflict markers, and the fix-agent launched
    // from the preserved worktree dropdown would find a clean tree with
    // nothing to resolve.
    const mergeCalls = calls.filter(c => c.args[0] === 'merge');
    expect(mergeCalls.map(c => c.args)).toEqual([
      ['merge', '--no-edit', 'main'],
      ['merge', '--abort'],              // only the first-strategy abort
      ['merge', '--no-edit', '-X', 'ours', 'main'],
    ]);
  });

  it('preserves when project root has uncommitted changes on base branch', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');          // status (clean)
    queueResponse(null, '1\n');       // rev-list
    queueResponse(null, '');          // merge baseBranch
    queueResponse(null, 'main\n');    // symbolic-ref HEAD
    queueResponse(null, ' M other.ts\n'); // project root status (dirty)

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('preserved');
    expect(result.reason).toContain('project root has uncommitted changes');
  });

  it('uses update-ref path when base branch is not checked out in project root', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');          // status
    queueResponse(null, '3\n');       // rev-list
    queueResponse(null, '');          // merge baseBranch
    queueResponse(null, 'feature\n'); // symbolic-ref HEAD (not main)
    queueResponse(null, 'deadbeef1234\n'); // rev-parse HEAD of worktree
    queueResponse(null, '');          // update-ref
    queueResponse(null, '');          // worktree remove
    queueResponse(null, '');          // branch -D

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('merged');

    // Verify update-ref was called with the correct args
    const updateRefCall = calls.find(c => c.args[0] === 'update-ref');
    expect(updateRefCall).toBeDefined();
    expect(updateRefCall!.args).toEqual(['update-ref', 'refs/heads/main', 'deadbeef1234']);
  });

  it('preserves when auto-commit fails', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, ' M file.ts\n'); // status (dirty)
    queueResponse(fail('index lock'), ''); // add -A fails

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('preserved');
    expect(result.reason).toContain('auto-commit');
  });

  it('preserves the worktree when the agent was running with uncommitted changes', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, ' M file.ts\n'); // status --porcelain (dirty)

    const result = await closeSessionWorktree(
      '/repo',
      wt,
      'vibeyard/abc',
      'main',
      'test',
      'claude',
      true,
    );
    expect(result.status).toBe('preserved');
    expect(result.reason).toContain('agent was still running');
    expect(result.worktreePath).toBe(wt);

    // Bail-out happens before auto-commit — only the status check should run.
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(['status', '--porcelain']);
  });

  it('does not trigger the agent-running bail-out when the worktree is clean', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');         // status --porcelain (clean)
    queueResponse(null, '0\n');      // rev-list --count
    queueResponse(null, '');         // worktree remove
    queueResponse(null, '');         // branch -D

    const result = await closeSessionWorktree(
      '/repo',
      wt,
      'vibeyard/abc',
      'main',
      'test',
      'claude',
      true,
    );
    // agentWasRunning alone is not enough — only fires alongside dirty state.
    expect(result.status).toBe('merged');
    expect(result.reason).toBe('no changes');
  });

  it('preserves with a specific reason when the worktree has unresolved merge conflicts', async () => {
    // Repro for the primary bug: user ran `git merge main` in the worktree,
    // it conflicted, they closed the tab. Without this guard, `git add -A`
    // would stage the conflict markers as resolved and the later
    // fast-forward would ship `<<<<<<<` markers into main.
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, 'UU file.ts\n'); // status --porcelain with unmerged entry

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('preserved');
    expect(result.reason).toContain('unresolved merge conflicts');
    expect(result.worktreePath).toBe(wt);

    // Auto-commit must NEVER run — only the single status read should fire.
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(['status', '--porcelain']);
  });

  it('preserves on every flavor of unmerged porcelain status code', async () => {
    // Regression guard against future regex narrowing. Every two-letter
    // unmerged code from git-status(1) must trigger the bail-out.
    const codes = ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'];

    for (const code of codes) {
      calls = [];
      queue = [];
      mockFs.existsSync.mockReturnValue(true);
      queueResponse(null, `${code} file.ts\n`);

      const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
      expect(result.status, `code ${code} should preserve`).toBe('preserved');
      expect(result.reason, `code ${code} should mention unresolved conflicts`).toContain(
        'unresolved merge conflicts',
      );
      expect(calls, `code ${code} should not trigger auto-commit`).toHaveLength(1);
    }
  });

  it('takes precedence over the agent-running bail-out for unmerged paths', async () => {
    // If both the agent was running AND the worktree has unresolved
    // conflicts, the more specific conflict reason should win — the user
    // needs to know the tree is in a bad merge state, not just "review WIP".
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, 'UU file.ts\n');

    const result = await closeSessionWorktree(
      '/repo',
      wt,
      'vibeyard/abc',
      'main',
      'test',
      'claude',
      true,
    );
    expect(result.status).toBe('preserved');
    expect(result.reason).toContain('unresolved merge conflicts');
    expect(result.reason).not.toContain('agent was still running');
  });

  it('reports merge --abort failure separately when -X ours also fails', async () => {
    // If the first merge conflicts AND `git merge --abort` itself fails
    // (corrupt index, lock file, etc.), the `-X ours` retry is doomed
    // because the merge state is still in place. Reason should blame the
    // broken abort, not the conflict.
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');              // status (clean)
    queueResponse(null, '1\n');           // rev-list
    queueResponse(fail('CONFLICT'), '');  // merge baseBranch fails
    queueResponse(fail('abort failed'), ''); // merge --abort fails
    queueResponse(fail('CONFLICT'), '');  // merge -X ours also fails

    const result = await closeSessionWorktree('/repo', wt, 'vibeyard/abc', 'main', 'test');
    expect(result.status).toBe('preserved');
    expect(result.reason).toContain('merge --abort failed');
    expect(result.reason).toContain('inconsistent merge state');
  });
});

describe('rebaseSiblingWorktree', () => {
  const wt = '/repo/.vibeyard-worktrees/sibling';

  it('skips when worktree directory does not exist', async () => {
    mockFs.existsSync.mockReturnValue(false);
    const result = await rebaseSiblingWorktree(wt, 'vibeyard/abc', 'main');
    expect(result.status).toBe('skipped');
    expect(result.reason).toContain('not found');
  });

  it('skips when worktree has uncommitted changes', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, ' M file.ts\n'); // status --porcelain (dirty)

    const result = await rebaseSiblingWorktree(wt, 'vibeyard/abc', 'main');
    expect(result.status).toBe('skipped');
    expect(result.reason).toContain('uncommitted changes');
  });

  it('skips when git status fails', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(fail('git error'), '');

    const result = await rebaseSiblingWorktree(wt, 'vibeyard/abc', 'main');
    expect(result.status).toBe('skipped');
    expect(result.reason).toContain('could not read worktree status');
  });

  it('skips when already up-to-date (merge-base equals base tip)', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');              // status (clean)
    queueResponse(null, 'abc123\n');      // merge-base
    queueResponse(null, 'abc123\n');      // rev-parse baseBranch (same)

    const result = await rebaseSiblingWorktree(wt, 'vibeyard/abc', 'main');
    expect(result.status).toBe('skipped');
    expect(result.reason).toContain('already up-to-date');
  });

  it('skips when merge-base check fails', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');                 // status (clean)
    queueResponse(fail('unknown ref'), '');  // merge-base fails

    const result = await rebaseSiblingWorktree(wt, 'vibeyard/abc', 'main');
    expect(result.status).toBe('skipped');
    expect(result.reason).toContain('could not determine merge-base');
  });

  it('rebases successfully when behind base branch', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');              // status (clean)
    queueResponse(null, 'aaa111\n');      // merge-base
    queueResponse(null, 'bbb222\n');      // rev-parse baseBranch (different)
    queueResponse(null, '');              // rebase baseBranch (success)

    const result = await rebaseSiblingWorktree(wt, 'vibeyard/abc', 'main');
    expect(result.status).toBe('rebased');

    const rebaseCall = calls.find(c => c.args[0] === 'rebase');
    expect(rebaseCall).toBeDefined();
    expect(rebaseCall!.args).toEqual(['rebase', 'main']);
    expect(rebaseCall!.cwd).toBe(wt);
  });

  it('aborts and reports failure on rebase conflicts', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');                    // status (clean)
    queueResponse(null, 'aaa111\n');            // merge-base
    queueResponse(null, 'bbb222\n');            // rev-parse baseBranch
    queueResponse(fail('CONFLICT'), '');        // rebase fails
    queueResponse(null, '');                    // rebase --abort

    const result = await rebaseSiblingWorktree(wt, 'vibeyard/abc', 'main');
    expect(result.status).toBe('failed');
    expect(result.reason).toContain('rebase conflicts');

    const abortCall = calls.find(c => c.args[0] === 'rebase' && c.args[1] === '--abort');
    expect(abortCall).toBeDefined();
  });

  it('still reports failure even if rebase --abort itself fails', async () => {
    mockFs.existsSync.mockReturnValue(true);
    queueResponse(null, '');                          // status (clean)
    queueResponse(null, 'aaa111\n');                  // merge-base
    queueResponse(null, 'bbb222\n');                  // rev-parse baseBranch
    queueResponse(fail('CONFLICT'), '');              // rebase fails
    queueResponse(fail('abort failed too'), '');      // rebase --abort also fails

    const result = await rebaseSiblingWorktree(wt, 'vibeyard/abc', 'main');
    expect(result.status).toBe('failed');
    expect(result.reason).toContain('rebase conflicts');
  });
});
