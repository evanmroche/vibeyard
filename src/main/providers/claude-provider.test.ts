import { vi } from 'vitest';
import * as path from 'path';

const isWin = process.platform === 'win32';

vi.mock('fs', () => ({
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
  readdirSync: vi.fn(),
  renameSync: vi.fn(),
  copyFileSync: vi.fn(),
  unlinkSync: vi.fn(),
  rmdirSync: vi.fn(),
  writeFileSync: vi.fn(),
}));

vi.mock('../worktree-manager', () => ({
  ensureExcludeEntry: vi.fn(),
}));

vi.mock('os', () => ({
  homedir: () => '/mock/home',
}));

vi.mock('child_process', () => ({
  execSync: vi.fn(),
  execFile: vi.fn(),
}));

vi.mock('../pty-manager', () => ({
  getFullPath: vi.fn(() => isWin ? '/usr/local/bin;/usr/bin' : '/usr/local/bin:/usr/bin'),
}));

vi.mock('../hook-status', () => ({
  getStatusLineScriptPath: vi.fn(() => '/tmp/vibeyard/statusline.sh'),
  installStatusLineScript: vi.fn(),
  cleanupAll: vi.fn(),
}));

vi.mock('../claude-cli', () => ({
  installHooks: vi.fn(),
  getClaudeConfig: vi.fn(),
}));

import * as fs from 'fs';
import { execSync, execFile } from 'child_process';
import { ClaudeProvider, _resetCachedPath, resolveGuardrailHookPath } from './claude-provider';

const mockExistsSync = vi.mocked(fs.existsSync);
const mockExecSync = vi.mocked(execSync);
const mockExecFile = vi.mocked(execFile);

let provider: ClaudeProvider;

beforeEach(() => {
  vi.clearAllMocks();
  _resetCachedPath();
  provider = new ClaudeProvider();
});

describe('meta', () => {
  it('has correct id, displayName, and binaryName', () => {
    expect(provider.meta.id).toBe('claude');
    expect(provider.meta.displayName).toBe('Claude Code');
    expect(provider.meta.binaryName).toBe('claude');
  });

  it('has all capabilities set to true', () => {
    const caps = provider.meta.capabilities;
    expect(caps.sessionResume).toBe(true);
    expect(caps.costTracking).toBe(true);
    expect(caps.contextWindow).toBe(true);
    expect(caps.hookStatus).toBe(true);
    expect(caps.configReading).toBe(true);
    expect(caps.shiftEnterNewline).toBe(true);
    expect(caps.pendingPromptTrigger).toBe('startup-arg');
    expect(caps.planModeArg).toBe('--permission-mode plan');
    expect(caps.interruptKey).toBe('Escape');
  });

  it('has defaultContextWindowSize of 200,000', () => {
    expect(provider.meta.defaultContextWindowSize).toBe(200_000);
  });
});

describe('resolveBinaryPath', () => {
  const firstCandidate = isWin
    ? path.join('/mock/home', 'AppData', 'Roaming', 'npm', 'claude.cmd')
    : '/usr/local/bin/claude';

  it('returns candidate path when existsSync returns true', () => {
    mockExistsSync.mockImplementation((p) => p === firstCandidate);
    expect(provider.resolveBinaryPath()).toBe(firstCandidate);
  });

  it(`falls back to ${isWin ? 'where' : 'which'} claude when no candidate exists`, () => {
    mockExistsSync.mockReturnValue(false);
    mockExecSync.mockReturnValue('/some/other/path/claude\n' as any);
    expect(provider.resolveBinaryPath()).toBe('/some/other/path/claude');
  });

  it('falls back to bare "claude" when both candidate and which fail', () => {
    mockExistsSync.mockReturnValue(false);
    mockExecSync.mockImplementation(() => { throw new Error('not found'); });
    expect(provider.resolveBinaryPath()).toBe('claude');
  });

  it('caches result on subsequent calls', () => {
    mockExistsSync.mockImplementation((p) => p === firstCandidate);
    provider.resolveBinaryPath();
    mockExistsSync.mockReturnValue(false); // change behavior
    // Should still return cached value
    expect(provider.resolveBinaryPath()).toBe(firstCandidate);
  });
});

describe('validatePrerequisites', () => {
  const validateCandidate = isWin
    ? path.join('/mock/home', 'AppData', 'Roaming', 'npm', 'claude.cmd')
    : '/opt/homebrew/bin/claude';

  it('returns ok when binary found via existsSync', () => {
    mockExistsSync.mockImplementation((p) => p === validateCandidate);
    expect(provider.validatePrerequisites()).toEqual({ ok: true, message: '' });
  });

  it('returns ok when binary found via which', () => {
    mockExistsSync.mockReturnValue(false);
    mockExecSync.mockReturnValue('/resolved/claude\n' as any);
    expect(provider.validatePrerequisites()).toEqual({ ok: true, message: '' });
  });

  it('returns not ok when binary not found anywhere', () => {
    mockExistsSync.mockReturnValue(false);
    mockExecSync.mockImplementation(() => { throw new Error('not found'); });
    const result = provider.validatePrerequisites();
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Claude Code CLI not found');
  });
});

describe('buildEnv', () => {
  it('sets CLAUDE_IDE_SESSION_ID to the session ID', () => {
    const env = provider.buildEnv('sess-123', {});
    expect(env.CLAUDE_IDE_SESSION_ID).toBe('sess-123');
  });

  it('sets PATH to the augmented PATH', () => {
    const env = provider.buildEnv('sess-123', {});
    expect(env.PATH).toBe(isWin ? '/usr/local/bin;/usr/bin' : '/usr/local/bin:/usr/bin');
  });

  it('deletes CLAUDE_CODE from env if present', () => {
    const env = provider.buildEnv('sess-123', { CLAUDE_CODE: '1', OTHER: 'val' });
    expect(env.CLAUDE_CODE).toBeUndefined();
    expect(env.OTHER).toBe('val');
  });
});

describe('buildArgs', () => {
  it('returns ["-r", id] when isResume=true with cliSessionId', () => {
    const args = provider.buildArgs({ cliSessionId: 'sid-1', isResume: true, extraArgs: '' });
    expect(args).toEqual(['-r', 'sid-1']);
  });

  it('returns ["--session-id", id] when isResume=false with cliSessionId', () => {
    const args = provider.buildArgs({ cliSessionId: 'sid-1', isResume: false, extraArgs: '' });
    expect(args).toEqual(['--session-id', 'sid-1']);
  });

  it('returns [] when cliSessionId is null', () => {
    const args = provider.buildArgs({ cliSessionId: null, isResume: false, extraArgs: '' });
    expect(args).toEqual([]);
  });

  it('splits extraArgs on whitespace and appends', () => {
    const args = provider.buildArgs({ cliSessionId: null, isResume: false, extraArgs: '--verbose  --debug' });
    expect(args).toEqual(['--verbose', '--debug']);
  });

  it('combines session args and extra args', () => {
    const args = provider.buildArgs({ cliSessionId: 'sid-1', isResume: true, extraArgs: '--verbose' });
    expect(args).toEqual(['-r', 'sid-1', '--verbose']);
  });

  it('passes initialPrompt as positional arg', () => {
    const args = provider.buildArgs({ cliSessionId: null, isResume: false, extraArgs: '', initialPrompt: 'fix the linter' });
    expect(args).toEqual(['fix the linter']);
  });

  it('passes initialPrompt after session-id args', () => {
    const args = provider.buildArgs({ cliSessionId: 'sid-1', isResume: false, extraArgs: '', initialPrompt: 'fix the linter' });
    expect(args).toEqual(['--session-id', 'sid-1', 'fix the linter']);
  });

  it('appends --dangerously-skip-permissions when superYolo=true', () => {
    const args = provider.buildArgs({ cliSessionId: null, isResume: false, extraArgs: '', superYolo: true });
    expect(args).toEqual(['--dangerously-skip-permissions']);
  });

  it('does not append --dangerously-skip-permissions when superYolo is falsy', () => {
    const args = provider.buildArgs({ cliSessionId: null, isResume: false, extraArgs: '' });
    expect(args).not.toContain('--dangerously-skip-permissions');
  });

  it('places --dangerously-skip-permissions after session id and before initialPrompt', () => {
    const args = provider.buildArgs({
      cliSessionId: 'sid-1',
      isResume: false,
      extraArgs: '--debug',
      initialPrompt: 'fix the linter',
      superYolo: true,
    });
    expect(args).toEqual([
      '--session-id',
      'sid-1',
      '--dangerously-skip-permissions',
      'fix the linter',
      '--debug',
    ]);
  });
});

describe('getShiftEnterSequence', () => {
  it('returns the kitty keyboard protocol sequence', () => {
    expect(provider.getShiftEnterSequence()).toBe('\x1b[13;2u');
  });
});

describe('buildArgs defensive resume log', () => {
  it('warns when isResume=true and the expected jsonl is missing for cwd', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockExistsSync.mockReturnValue(false); // jsonl not on disk
    provider.buildArgs({
      cliSessionId: 'sid-9',
      isResume: true,
      extraArgs: '',
      cwd: '/Users/me/proj',
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [msg, expectedPath] = warnSpy.mock.calls[0];
    expect(msg).toMatch(/expected jsonl is missing/);
    // /Users/me/proj → -Users-me-proj  (Claude maps both '/' and '.' to '-')
    expect(expectedPath).toBe(path.join('/mock/home', '.claude', 'projects', '-Users-me-proj', 'sid-9.jsonl'));
    warnSpy.mockRestore();
  });

  it('does not warn when expected jsonl exists', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockExistsSync.mockReturnValue(true);
    provider.buildArgs({
      cliSessionId: 'sid-9',
      isResume: true,
      extraArgs: '',
      cwd: '/Users/me/proj',
    });
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('does not warn when cwd is not provided', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockExistsSync.mockReturnValue(false);
    provider.buildArgs({ cliSessionId: 'sid-9', isResume: true, extraArgs: '' });
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe('relocateSessionFiles', () => {
  const fromCwd = '/Users/me/proj/.vibeyard-worktrees/abc-123';
  const toCwd = '/Users/me/proj';
  // Claude maps both '/' and '.' to '-'
  const fromDir = path.join('/mock/home', '.claude', 'projects', '-Users-me-proj--vibeyard-worktrees-abc-123');
  const toDir = path.join('/mock/home', '.claude', 'projects', '-Users-me-proj');

  const mockMkdirSync = vi.mocked(fs.mkdirSync);
  const mockReaddirSync = vi.mocked(fs.readdirSync);
  const mockRenameSync = vi.mocked(fs.renameSync);
  const mockCopyFileSync = vi.mocked(fs.copyFileSync);
  const mockUnlinkSync = vi.mocked(fs.unlinkSync);
  const mockRmdirSync = vi.mocked(fs.rmdirSync);

  it('no-ops when source dir does not exist', () => {
    mockExistsSync.mockReturnValue(false);
    provider.relocateSessionFiles(fromCwd, toCwd);
    expect(mockMkdirSync).not.toHaveBeenCalled();
    expect(mockReaddirSync).not.toHaveBeenCalled();
    expect(mockRenameSync).not.toHaveBeenCalled();
  });

  it('no-ops when fromCwd === toCwd', () => {
    provider.relocateSessionFiles(toCwd, toCwd);
    expect(mockExistsSync).not.toHaveBeenCalled();
  });

  it('renames every .jsonl from source dir to dest dir', () => {
    // existsSync: true for fromDir, false for each dest file
    mockExistsSync.mockImplementation((p) => p === fromDir);
    mockReaddirSync.mockReturnValueOnce(['sid-1.jsonl', 'sid-2.jsonl', 'README.md'] as unknown as fs.Dirent[])
                   .mockReturnValueOnce([] as unknown as fs.Dirent[]); // post-move readdir for empty check

    provider.relocateSessionFiles(fromCwd, toCwd);

    expect(mockMkdirSync).toHaveBeenCalledWith(toDir, { recursive: true });
    expect(mockRenameSync).toHaveBeenCalledTimes(2);
    expect(mockRenameSync).toHaveBeenCalledWith(path.join(fromDir, 'sid-1.jsonl'), path.join(toDir, 'sid-1.jsonl'));
    expect(mockRenameSync).toHaveBeenCalledWith(path.join(fromDir, 'sid-2.jsonl'), path.join(toDir, 'sid-2.jsonl'));
  });

  it('skips non-.jsonl entries', () => {
    mockExistsSync.mockImplementation((p) => p === fromDir);
    mockReaddirSync.mockReturnValueOnce(['NOTES.md', 'data.json', 'sid-1.jsonl'] as unknown as fs.Dirent[])
                   .mockReturnValueOnce([] as unknown as fs.Dirent[]);

    provider.relocateSessionFiles(fromCwd, toCwd);

    expect(mockRenameSync).toHaveBeenCalledTimes(1);
    expect(mockRenameSync).toHaveBeenCalledWith(path.join(fromDir, 'sid-1.jsonl'), path.join(toDir, 'sid-1.jsonl'));
  });

  it('does not clobber a file that already exists at the destination', () => {
    const existingDest = path.join(toDir, 'sid-1.jsonl');
    mockExistsSync.mockImplementation((p) => p === fromDir || p === existingDest);
    mockReaddirSync.mockReturnValueOnce(['sid-1.jsonl', 'sid-2.jsonl'] as unknown as fs.Dirent[])
                   .mockReturnValueOnce([] as unknown as fs.Dirent[]);

    provider.relocateSessionFiles(fromCwd, toCwd);

    // sid-1 skipped, sid-2 moved
    expect(mockRenameSync).toHaveBeenCalledTimes(1);
    expect(mockRenameSync).toHaveBeenCalledWith(path.join(fromDir, 'sid-2.jsonl'), path.join(toDir, 'sid-2.jsonl'));
  });

  it('falls back to copy + unlink when rename throws (cross-device)', () => {
    mockExistsSync.mockImplementation((p) => p === fromDir);
    mockReaddirSync.mockReturnValueOnce(['sid-1.jsonl'] as unknown as fs.Dirent[])
                   .mockReturnValueOnce([] as unknown as fs.Dirent[]);
    mockRenameSync.mockImplementationOnce(() => { throw new Error('EXDEV'); });

    provider.relocateSessionFiles(fromCwd, toCwd);

    expect(mockCopyFileSync).toHaveBeenCalledWith(path.join(fromDir, 'sid-1.jsonl'), path.join(toDir, 'sid-1.jsonl'));
    expect(mockUnlinkSync).toHaveBeenCalledWith(path.join(fromDir, 'sid-1.jsonl'));
  });

  it('removes the source dir when it ends up empty', () => {
    mockExistsSync.mockImplementation((p) => p === fromDir);
    mockReaddirSync.mockReturnValueOnce(['sid-1.jsonl'] as unknown as fs.Dirent[])
                   .mockReturnValueOnce([] as unknown as fs.Dirent[]); // empty after move

    provider.relocateSessionFiles(fromCwd, toCwd);

    expect(mockRmdirSync).toHaveBeenCalledWith(fromDir);
  });

  it('does not remove the source dir if files remain', () => {
    mockExistsSync.mockImplementation((p) => p === fromDir);
    mockReaddirSync.mockReturnValueOnce(['sid-1.jsonl', 'leftover.bin'] as unknown as fs.Dirent[])
                   .mockReturnValueOnce(['leftover.bin'] as unknown as fs.Dirent[]); // not empty

    provider.relocateSessionFiles(fromCwd, toCwd);

    expect(mockRmdirSync).not.toHaveBeenCalled();
  });

  it('swallows readdir errors without throwing', () => {
    mockExistsSync.mockImplementation((p) => p === fromDir);
    mockReaddirSync.mockImplementationOnce(() => { throw new Error('EACCES'); });
    expect(() => provider.relocateSessionFiles(fromCwd, toCwd)).not.toThrow();
  });
});

describe('installWorktreeGuardrails', () => {
  const opts = {
    worktreePath: '/proj/.vibeyard-worktrees/abc123',
    worktreeBranch: 'vibeyard/abc12345-x',
    baseBranch: 'main',
    projectPath: '/proj',
  };

  const mockMkdirSync = vi.mocked(fs.mkdirSync);
  const mockWriteFileSync = vi.mocked(fs.writeFileSync);

  it('creates the .claude dir inside the worktree', () => {
    provider.installWorktreeGuardrails(opts);
    expect(mockMkdirSync).toHaveBeenCalledWith(
      path.join(opts.worktreePath, '.claude'),
      { recursive: true },
    );
  });

  it('writes settings.local.json with a PreToolUse Bash hook', () => {
    provider.installWorktreeGuardrails(opts);
    expect(mockWriteFileSync).toHaveBeenCalledTimes(1);
    const [filePath, contents] = mockWriteFileSync.mock.calls[0] as [string, string, unknown];
    expect(filePath).toBe(path.join(opts.worktreePath, '.claude', 'settings.local.json'));
    const parsed = JSON.parse(contents);
    expect(parsed.hooks.PreToolUse).toHaveLength(1);
    expect(parsed.hooks.PreToolUse[0].matcher).toBe('Bash');
    expect(parsed.hooks.PreToolUse[0].hooks[0].type).toBe('command');
    expect(parsed.hooks.PreToolUse[0].hooks[0].command).toMatch(/^node .+worktree-guardrail[\/\\]hook\.js$/);
  });

  it('adds the settings file to the worktree git exclude list', async () => {
    const { ensureExcludeEntry } = await import('../worktree-manager');
    const mockEnsureExclude = vi.mocked(ensureExcludeEntry);
    mockEnsureExclude.mockClear();
    provider.installWorktreeGuardrails(opts);
    expect(mockEnsureExclude).toHaveBeenCalledWith(opts.worktreePath, '.claude/settings.local.json');
  });

  it('swallows filesystem errors without throwing', () => {
    mockWriteFileSync.mockImplementationOnce(() => { throw new Error('EACCES'); });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(() => provider.installWorktreeGuardrails(opts)).not.toThrow();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});

describe('resolveGuardrailHookPath', () => {
  const sep = path.sep;
  const asarFrom = `${sep}Applications${sep}Vibeyard.app${sep}Contents${sep}Resources${sep}app.asar${sep}dist${sep}main${sep}main${sep}providers`;
  const unpackedExpected = `${sep}Applications${sep}Vibeyard.app${sep}Contents${sep}Resources${sep}app.asar.unpacked${sep}dist${sep}main${sep}main${sep}worktree-guardrail${sep}hook.js`;
  const devFrom = `${sep}repo${sep}dist${sep}main${sep}main${sep}providers`;
  const devExpected = `${sep}repo${sep}dist${sep}main${sep}main${sep}worktree-guardrail${sep}hook.js`;

  it('rewrites app.asar to app.asar.unpacked when running from the packaged app', () => {
    expect(resolveGuardrailHookPath(asarFrom)).toBe(unpackedExpected);
  });

  it('leaves the path unchanged in an unpacked dev build', () => {
    expect(resolveGuardrailHookPath(devFrom)).toBe(devExpected);
  });

  it('does not touch paths that merely contain app.asar as a substring', () => {
    // No separators around `app.asar` — should not be rewritten.
    const weird = `${sep}tmp${sep}thisapp.asarish${sep}providers`;
    expect(resolveGuardrailHookPath(weird)).toBe(
      `${sep}tmp${sep}thisapp.asarish${sep}worktree-guardrail${sep}hook.js`,
    );
  });
});

describe('parseCostFromOutput', () => {
  it('extracts last $X.XX match from text', () => {
    const result = provider.parseCostFromOutput('Total cost: $1.23');
    expect(result).toEqual({ totalCostUsd: 1.23 });
  });

  it('returns null when no cost pattern found', () => {
    expect(provider.parseCostFromOutput('no costs here')).toBeNull();
  });

  it('handles multiple cost values and picks last one', () => {
    const result = provider.parseCostFromOutput('Cost: $0.50 then $1.75 then $3.20');
    expect(result).toEqual({ totalCostUsd: 3.20 });
  });
});

describe('runHeadlessQuery', () => {
  beforeEach(() => {
    // Pretend claude is on PATH for binary resolution.
    mockExistsSync.mockReturnValue(true);
  });

  it('spawns claude -p with the prompt and returns trimmed stdout', async () => {
    mockExecFile.mockImplementation(((
      _bin: string,
      _args: readonly string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      cb(null, '  My synthesized title  \n', '');
      return {} as unknown as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);

    const result = await provider.runHeadlessQuery('summarize this', '/some/worktree');
    expect(result).toBe('My synthesized title');
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    const call = mockExecFile.mock.calls[0];
    expect(call[1]).toEqual(['-p', 'summarize this']);
    // execFile options are the third arg.
    expect((call[2] as { cwd: string }).cwd).toBe('/some/worktree');
  });

  it('returns null when execFile yields an error', async () => {
    mockExecFile.mockImplementation(((
      _bin: string,
      _args: readonly string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      cb(new Error('boom'), '', '');
      return {} as unknown as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);

    const result = await provider.runHeadlessQuery('prompt', '/cwd');
    expect(result).toBeNull();
  });

  it('returns null when stdout is empty', async () => {
    mockExecFile.mockImplementation(((
      _bin: string,
      _args: readonly string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      cb(null, '   \n  ', '');
      return {} as unknown as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);

    const result = await provider.runHeadlessQuery('prompt', '/cwd');
    expect(result).toBeNull();
  });

  it('honors the requested timeoutMs', async () => {
    mockExecFile.mockImplementation(((
      _bin: string,
      _args: readonly string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      cb(null, 'title', '');
      return {} as unknown as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);

    await provider.runHeadlessQuery('p', '/cwd', { timeoutMs: 5000 });
    const opts = mockExecFile.mock.calls[0][2] as { timeout: number };
    expect(opts.timeout).toBe(5000);
  });
});
