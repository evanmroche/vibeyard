import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  stdin = {
    end: vi.fn<(payload?: string) => void>(),
  };
  killed = false;
  kill = vi.fn((_signal?: string) => {
    this.killed = true;
    return true;
  });
}

let lastChild: FakeChild | null = null;
let spawnCalls: Array<{ cmd: string; args: string[] }> = [];
let runGitImpl: (args: string[]) => Promise<{ stdout: string; stderr: string }>;

vi.mock('child_process', () => ({
  spawn: vi.fn((cmd: string, args: string[]) => {
    spawnCalls.push({ cmd, args });
    lastChild = new FakeChild();
    return lastChild;
  }),
}));

vi.mock('./providers/registry', () => ({
  getProvider: () => ({ resolveBinaryPath: () => '/fake/claude' }),
}));

vi.mock('./pty-manager', () => ({
  getFullPath: () => '/usr/bin:/usr/local/bin',
}));

vi.mock('./git-runner', () => ({
  runGit: vi.fn((_cwd: string, args: string[]) => runGitImpl(args)),
}));

import {
  generateCommitMessage,
  cancelGeneration,
  _resetForTesting,
} from './commit-message-generator';

function currentChild(): FakeChild {
  if (!lastChild) throw new Error('no child spawned yet');
  return lastChild;
}

beforeEach(() => {
  _resetForTesting();
  lastChild = null;
  spawnCalls = [];
  runGitImpl = async () => ({ stdout: 'diff --git a/foo b/foo\n+hello\n', stderr: '' });
});

afterEach(() => {
  _resetForTesting();
});

describe('generateCommitMessage', () => {
  it('reads the staged diff via git-runner and pipes it to stdin', async () => {
    const gitArgs: string[][] = [];
    runGitImpl = async (args) => {
      gitArgs.push(args);
      return { stdout: 'diff --git a/foo b/foo\n+hello\n', stderr: '' };
    };

    const promise = generateCommitMessage({ cwd: '/repo', requestId: 'req-1' });

    // Let the git-runner microtask resolve so the child gets spawned.
    await Promise.resolve();
    await Promise.resolve();

    expect(gitArgs[0]).toEqual(['diff', '--cached']);
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0].cmd).toBe('/fake/claude');
    expect(spawnCalls[0].args[0]).toBe('-p');

    const child = currentChild();
    expect(child.stdin.end).toHaveBeenCalledOnce();
    const payload = child.stdin.end.mock.calls[0][0] as string;
    expect(payload).toContain('diff --git a/foo b/foo');

    child.stdout.emit('data', 'feat: greet the world');
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual({ message: 'feat: greet the world' });
  });

  it('rejects when the staged diff is empty', async () => {
    runGitImpl = async () => ({ stdout: '   \n', stderr: '' });
    await expect(
      generateCommitMessage({ cwd: '/repo', requestId: 'req-empty' }),
    ).rejects.toThrow(/No staged changes/);
    expect(spawnCalls).toHaveLength(0);
  });

  it('rejects when git-runner itself fails', async () => {
    runGitImpl = async () => { throw new Error('not a repo'); };
    await expect(
      generateCommitMessage({ cwd: '/repo', requestId: 'req-fail' }),
    ).rejects.toThrow(/Unable to read staged diff/);
  });

  it('rejects with timeout message when SIGTERM is delivered by the timer', async () => {
    const promise = generateCommitMessage({ cwd: '/repo', requestId: 'req-timeout' });
    await Promise.resolve();
    await Promise.resolve();
    currentChild().emit('exit', null, 'SIGTERM');
    await expect(promise).rejects.toThrow(/timed out/);
  });

  it('rejects with cancel message when cancelGeneration is called', async () => {
    const promise = generateCommitMessage({ cwd: '/repo', requestId: 'req-cancel' });
    await Promise.resolve();
    await Promise.resolve();
    const child = currentChild();

    cancelGeneration('req-cancel');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');

    child.emit('exit', null, 'SIGTERM');
    await expect(promise).rejects.toThrow(/cancelled/);
  });

  it('rejects with stderr tail on non-zero exit', async () => {
    const promise = generateCommitMessage({ cwd: '/repo', requestId: 'req-err' });
    await Promise.resolve();
    await Promise.resolve();
    const child = currentChild();
    child.stderr.emit('data', 'boom: broken\n');
    child.emit('exit', 1, null);
    await expect(promise).rejects.toThrow(/exited with code 1/);
  });

  it('rejects when stdout is empty on success', async () => {
    const promise = generateCommitMessage({ cwd: '/repo', requestId: 'req-empty-stdout' });
    await Promise.resolve();
    await Promise.resolve();
    currentChild().emit('exit', 0, null);
    await expect(promise).rejects.toThrow(/empty response/);
  });

  it('cancelGeneration is a no-op for unknown request ids', () => {
    expect(() => cancelGeneration('does-not-exist')).not.toThrow();
  });
});
