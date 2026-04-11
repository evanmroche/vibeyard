import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';

/**
 * Minimal ChildProcess fake: a stdout/stderr EventEmitter pair, a
 * `stdin.end` capture, and a kill() that flips `killed`. Tests drive the
 * lifecycle by emitting 'exit' / 'error' directly.
 */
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

import {
  generateWorktreeDescription,
  cancelGeneration,
  _resetForTesting,
} from './worktree-description';

function currentChild(): FakeChild {
  if (!lastChild) throw new Error('no child spawned yet');
  return lastChild;
}

beforeEach(() => {
  _resetForTesting();
  lastChild = null;
  spawnCalls = [];
});

afterEach(() => {
  _resetForTesting();
});

describe('generateWorktreeDescription', () => {
  it('spawns claude with -p prompt and pipes diff to stdin', async () => {
    const promise = generateWorktreeDescription({
      worktreePath: '/proj/.vibeyard-worktrees/wt',
      branchName: 'feature-branch',
      baseBranch: 'main',
      diffText: 'diff --git a/foo b/foo\n',
      requestId: 'req-1',
    });

    // Let the microtask queue drain so the child exists.
    await Promise.resolve();

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0].cmd).toBe('/fake/claude');
    expect(spawnCalls[0].args[0]).toBe('-p');
    expect(spawnCalls[0].args[2]).toBe('--output-format');
    expect(spawnCalls[0].args[3]).toBe('text');

    const child = currentChild();
    expect(child.stdin.end).toHaveBeenCalledOnce();
    const payload = child.stdin.end.mock.calls[0][0] as string;
    expect(payload).toContain('Worktree: /proj/.vibeyard-worktrees/wt');
    expect(payload).toContain('Branch: feature-branch → main');
    expect(payload).toContain('diff --git a/foo b/foo');

    // Finish normally.
    child.stdout.emit('data', '# Title\n\n## Summary\nThings.');
    child.emit('exit', 0, null);
    await expect(promise).resolves.toEqual({ markdown: '# Title\n\n## Summary\nThings.' });
  });

  it('rejects with timeout message when child is SIGTERM-killed by timer', async () => {
    const promise = generateWorktreeDescription({
      worktreePath: '/proj/.vibeyard-worktrees/wt',
      branchName: 'b',
      baseBranch: 'main',
      diffText: '',
      requestId: 'req-2',
    });
    await Promise.resolve();
    const child = currentChild();

    // Simulate the timeout hitting (SIGTERM on exit, not cancelled).
    child.emit('exit', null, 'SIGTERM');
    await expect(promise).rejects.toThrow(/timed out/);
  });

  it('rejects with cancel message when cancelGeneration is called', async () => {
    const promise = generateWorktreeDescription({
      worktreePath: '/proj/.vibeyard-worktrees/wt',
      branchName: 'b',
      baseBranch: 'main',
      diffText: '',
      requestId: 'req-3',
    });
    await Promise.resolve();
    const child = currentChild();

    cancelGeneration('req-3');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');

    // Now simulate the child's exit as the OS tears it down.
    child.emit('exit', null, 'SIGTERM');
    await expect(promise).rejects.toThrow(/cancelled/);
  });

  it('rejects with stderr tail on non-zero exit', async () => {
    const promise = generateWorktreeDescription({
      worktreePath: '/proj/.vibeyard-worktrees/wt',
      branchName: 'b',
      baseBranch: 'main',
      diffText: '',
      requestId: 'req-4',
    });
    await Promise.resolve();
    const child = currentChild();
    child.stderr.emit('data', 'boom: something broke\n');
    child.emit('exit', 2, null);
    await expect(promise).rejects.toThrow(/exited with code 2/);
  });

  it('rejects when stdout is empty on success', async () => {
    const promise = generateWorktreeDescription({
      worktreePath: '/proj/.vibeyard-worktrees/wt',
      branchName: 'b',
      baseBranch: 'main',
      diffText: '',
      requestId: 'req-5',
    });
    await Promise.resolve();
    currentChild().emit('exit', 0, null);
    await expect(promise).rejects.toThrow(/empty response/);
  });

  it('cancelGeneration is a no-op for unknown request ids', () => {
    expect(() => cancelGeneration('does-not-exist')).not.toThrow();
  });
});
