import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('./providers/registry', () => ({
  getProvider: vi.fn(),
}));

import { execFile } from 'child_process';
import { getProvider } from './providers/registry';
import {
  buildSummaryPrompt,
  collectGitMaterial,
  normalizeSummary,
  summarizeWorktree,
} from './worktree-summary';

const mockExecFile = vi.mocked(execFile);
const mockGetProvider = vi.mocked(getProvider);

function mockGitLog(logStdout: string, diffstatStdout: string = ''): void {
  // execFile is called twice — once for `git log`, once for `git diff --stat`.
  let call = 0;
  mockExecFile.mockImplementation(((
    _bin: string,
    args: readonly string[],
    _opts: unknown,
    cb: (err: Error | null, stdout: string, stderr: string) => void,
  ) => {
    call += 1;
    const stdout = args[0] === 'log' ? logStdout : diffstatStdout;
    cb(null, stdout, '');
    return {} as unknown as ReturnType<typeof execFile>;
  }) as unknown as typeof execFile);
  return;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('normalizeSummary', () => {
  it('trims whitespace', () => {
    expect(normalizeSummary('  hello world  ')).toBe('hello world');
  });

  it('strips wrapping quotes', () => {
    expect(normalizeSummary('"Fix header overflow"')).toBe('Fix header overflow');
    expect(normalizeSummary("'Fix header overflow'")).toBe('Fix header overflow');
    expect(normalizeSummary('`Fix header overflow`')).toBe('Fix header overflow');
    expect(normalizeSummary('\u201CFix header overflow\u201D')).toBe('Fix header overflow');
  });

  it('strips trailing punctuation', () => {
    expect(normalizeSummary('Fix header overflow.')).toBe('Fix header overflow');
    expect(normalizeSummary('Fix header overflow,')).toBe('Fix header overflow');
  });

  it('prefers the last non-empty line when multiline', () => {
    expect(normalizeSummary("Here's the title:\n\nFix header overflow")).toBe('Fix header overflow');
  });

  it('truncates overly long summaries with an ellipsis', () => {
    const long = 'A'.repeat(120);
    const normalized = normalizeSummary(long);
    expect(normalized.length).toBeLessThanOrEqual(60);
    expect(normalized.endsWith('\u2026')).toBe(true);
  });
});

describe('buildSummaryPrompt', () => {
  it('lists commits and the diffstat', () => {
    const prompt = buildSummaryPrompt({
      commits: ['fix: header overflow', 'test: add coverage'],
      diffstat: ' src/foo.ts | 4 ++--\n 1 file changed',
    });
    expect(prompt).toContain('- fix: header overflow');
    expect(prompt).toContain('- test: add coverage');
    expect(prompt).toContain('src/foo.ts');
    expect(prompt).toContain('concise 3 to 6 word title');
  });

  it('uses "(none)" when diffstat is empty', () => {
    const prompt = buildSummaryPrompt({ commits: ['wip'], diffstat: '' });
    expect(prompt).toContain('(none)');
  });
});

describe('collectGitMaterial', () => {
  const ctx = {
    worktreePath: '/worktree',
    worktreeBranch: 'vibeyard/session-1',
    baseBranch: 'main',
    providerId: 'claude' as const,
  };

  it('returns null when there are no commits on the branch', async () => {
    mockGitLog('');
    const res = await collectGitMaterial(ctx);
    expect(res).toBeNull();
  });

  it('filters out vibeyard WIP commits', async () => {
    mockGitLog('vibeyard: WIP checkpoint\nfix: real work\nvibeyard: another WIP');
    const res = await collectGitMaterial(ctx);
    expect(res?.commits).toEqual(['fix: real work']);
  });

  it('returns null when only WIP commits remain', async () => {
    mockGitLog('vibeyard: WIP\nvibeyard: another');
    const res = await collectGitMaterial(ctx);
    expect(res).toBeNull();
  });

  it('returns commits + diffstat when both resolve', async () => {
    mockGitLog('feat: add widget', ' src/widget.ts | 10 ++++++\n 1 file changed');
    const res = await collectGitMaterial(ctx);
    expect(res).toEqual({
      commits: ['feat: add widget'],
      diffstat: ' src/widget.ts | 10 ++++++\n 1 file changed',
    });
  });

  it('returns null when git log fails', async () => {
    mockExecFile.mockImplementation(((
      _bin: string,
      _args: readonly string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      cb(new Error('not a git repo'), '', '');
      return {} as unknown as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);
    const res = await collectGitMaterial(ctx);
    expect(res).toBeNull();
  });
});

describe('summarizeWorktree', () => {
  const ctx = {
    worktreePath: '/worktree',
    worktreeBranch: 'vibeyard/session-1',
    baseBranch: 'main',
    providerId: 'claude' as const,
  };

  it('returns null when the provider has no headless mode', async () => {
    mockGetProvider.mockReturnValue({
      // @ts-expect-error — test stub
      meta: { id: 'claude' },
    });
    mockGitLog('feat: thing');
    const result = await summarizeWorktree(ctx);
    expect(result).toBeNull();
  });

  it('returns null when git material is empty', async () => {
    const runHeadlessQuery = vi.fn();
    mockGetProvider.mockReturnValue({
      // @ts-expect-error — test stub
      meta: { id: 'claude' },
      runHeadlessQuery,
    });
    mockGitLog('');
    const result = await summarizeWorktree(ctx);
    expect(result).toBeNull();
    expect(runHeadlessQuery).not.toHaveBeenCalled();
  });

  it('returns a normalized name when the provider responds', async () => {
    const runHeadlessQuery = vi.fn().mockResolvedValue('"Fix Header Overflow On Mobile."');
    mockGetProvider.mockReturnValue({
      // @ts-expect-error — test stub
      meta: { id: 'claude' },
      runHeadlessQuery,
    });
    mockGitLog('fix: header overflow');
    const result = await summarizeWorktree(ctx);
    expect(result).toBe('Fix Header Overflow On Mobile');
    expect(runHeadlessQuery).toHaveBeenCalledTimes(1);
  });

  it('returns null when the provider throws', async () => {
    const runHeadlessQuery = vi.fn().mockRejectedValue(new Error('boom'));
    mockGetProvider.mockReturnValue({
      // @ts-expect-error — test stub
      meta: { id: 'claude' },
      runHeadlessQuery,
    });
    mockGitLog('fix: header overflow');
    const result = await summarizeWorktree(ctx);
    expect(result).toBeNull();
  });
});
