import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./session-cost.js', () => ({
  getCost: vi.fn().mockReturnValue(null),
  restoreCost: vi.fn(),
}));

vi.mock('./session-context.js', () => ({
  restoreContext: vi.fn(),
}));

import { appState, _resetForTesting } from './state';
import { getCost } from './session-cost.js';
import { mockLoad, mockSave, resetUuidCounter } from './state.test-helpers';

const mockGetCost = vi.mocked(getCost);

beforeEach(() => {
  vi.clearAllMocks();
  resetUuidCounter();
  mockGetCost.mockReturnValue(null);
  _resetForTesting();
});

describe('preservedWorktrees', () => {
  function record(sessionId = 's1', overrides: Record<string, unknown> = {}) {
    return {
      sessionId,
      projectId: 'p1',
      sessionName: 'feature',
      worktreePath: `/proj/.vibeyard-worktrees/${sessionId}`,
      branchName: `vibeyard/${sessionId}-feature`,
      baseBranch: 'main',
      reason: 'unresolvable merge conflict',
      preservedAt: '2026-04-08T12:00:00.000Z',
      ...overrides,
    };
  }

  it('defaults to an empty list when state file lacks the field', async () => {
    mockLoad.mockResolvedValue({
      version: 1,
      projects: [],
      activeProjectId: null,
      preferences: {},
    });
    await appState.load();
    expect(appState.getPreservedWorktrees()).toEqual([]);
  });

  it('loads preserved worktrees from persisted state', async () => {
    mockLoad.mockResolvedValue({
      version: 1,
      projects: [],
      activeProjectId: null,
      preferences: {},
      preservedWorktrees: [record('a'), record('b')],
    });
    await appState.load();
    const got = appState.getPreservedWorktrees();
    expect(got).toHaveLength(2);
    expect(got.map(r => r.sessionId).sort()).toEqual(['a', 'b']);
  });

  it('addPreservedWorktree appends, persists, and emits', async () => {
    mockLoad.mockResolvedValue(null);
    await appState.load();
    const cb = vi.fn();
    appState.on('preserved-worktrees-changed', cb);
    mockSave.mockClear();

    appState.addPreservedWorktree(record('a'));

    expect(appState.getPreservedWorktrees()).toHaveLength(1);
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('addPreservedWorktree replaces an existing entry with the same sessionId', async () => {
    mockLoad.mockResolvedValue(null);
    await appState.load();
    appState.addPreservedWorktree(record('a', { reason: 'first' }));
    appState.addPreservedWorktree(record('a', { reason: 'second' }));
    const got = appState.getPreservedWorktrees();
    expect(got).toHaveLength(1);
    expect(got[0].reason).toBe('second');
  });

  it('removePreservedWorktree filters by sessionId and emits', async () => {
    mockLoad.mockResolvedValue(null);
    await appState.load();
    appState.addPreservedWorktree(record('a'));
    appState.addPreservedWorktree(record('b'));
    const cb = vi.fn();
    appState.on('preserved-worktrees-changed', cb);

    appState.removePreservedWorktree('a');

    const got = appState.getPreservedWorktrees();
    expect(got).toHaveLength(1);
    expect(got[0].sessionId).toBe('b');
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('removePreservedWorktree is a no-op (no emit) for unknown ids', async () => {
    mockLoad.mockResolvedValue(null);
    await appState.load();
    const cb = vi.fn();
    appState.on('preserved-worktrees-changed', cb);
    appState.removePreservedWorktree('does-not-exist');
    expect(cb).not.toHaveBeenCalled();
  });

  describe('updatePreservedWorktree', () => {
    it('applies the patch, persists, and emits', async () => {
      mockLoad.mockResolvedValue(null);
      await appState.load();
      appState.addPreservedWorktree(record('a', { reason: 'original' }));
      mockSave.mockClear();
      const cb = vi.fn();
      appState.on('preserved-worktrees-changed', cb);

      appState.updatePreservedWorktree('a', {
        reason: 'updated',
        activeFixSessionId: 'fix-1',
      });

      const got = appState.getPreservedWorktrees();
      expect(got[0].reason).toBe('updated');
      expect(got[0].activeFixSessionId).toBe('fix-1');
      expect(mockSave).toHaveBeenCalledTimes(1);
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('clears an optional field when the patch sets it to undefined', async () => {
      mockLoad.mockResolvedValue(null);
      await appState.load();
      appState.addPreservedWorktree(record('a', { activeFixSessionId: 'fix-1' } as Record<string, unknown>));

      appState.updatePreservedWorktree('a', { activeFixSessionId: undefined });

      const got = appState.getPreservedWorktrees();
      expect(got[0].activeFixSessionId).toBeUndefined();
    });

    it('is a no-op (no persist, no emit) for an unknown sessionId', async () => {
      mockLoad.mockResolvedValue(null);
      await appState.load();
      appState.addPreservedWorktree(record('a'));
      mockSave.mockClear();
      const cb = vi.fn();
      appState.on('preserved-worktrees-changed', cb);

      appState.updatePreservedWorktree('does-not-exist', { reason: 'x' });

      expect(mockSave).not.toHaveBeenCalled();
      expect(cb).not.toHaveBeenCalled();
    });

    it('does not touch unrelated records', async () => {
      mockLoad.mockResolvedValue(null);
      await appState.load();
      appState.addPreservedWorktree(record('a', { reason: 'A' }));
      appState.addPreservedWorktree(record('b', { reason: 'B' }));

      appState.updatePreservedWorktree('a', { reason: 'A2' });

      const got = appState.getPreservedWorktrees();
      const a = got.find(r => r.sessionId === 'a')!;
      const b = got.find(r => r.sessionId === 'b')!;
      expect(a.reason).toBe('A2');
      expect(b.reason).toBe('B');
    });
  });

  describe('findPreservedByFixSessionId', () => {
    it('finds a record by its activeFixSessionId', async () => {
      mockLoad.mockResolvedValue(null);
      await appState.load();
      appState.addPreservedWorktree(record('a'));
      appState.updatePreservedWorktree('a', { activeFixSessionId: 'fix-xyz' });

      const found = appState.findPreservedByFixSessionId('fix-xyz');
      expect(found?.sessionId).toBe('a');
    });

    it('returns undefined when no record is linked to the given fix session', async () => {
      mockLoad.mockResolvedValue(null);
      await appState.load();
      appState.addPreservedWorktree(record('a'));

      expect(appState.findPreservedByFixSessionId('nothing')).toBeUndefined();
    });
  });

  // Shape-parity guard: main.ts's closeAllSessionWorktreesOnQuit writes
  // PreservedWorktreeRecord directly into state.preservedWorktrees without
  // going through appState. If its constructed shape ever drifts from what
  // the renderer reads back, persisted warnings silently disappear on
  // relaunch. This test pins the exact field set main.ts emits.
  it('round-trips a record written directly by the main-process quit handler', async () => {
    const mainWritten = {
      sessionId: 's1',
      projectId: 'p1',
      sessionName: 'feature work',
      worktreePath: '/proj/.vibeyard-worktrees/s1',
      branchName: 'vibeyard/s1-feature',
      baseBranch: 'main',
      reason: 'unresolvable merge conflict',
      preservedAt: '2026-04-09T12:00:00.000Z',
    };
    mockLoad.mockResolvedValue({
      version: 1,
      projects: [],
      activeProjectId: null,
      preferences: {},
      preservedWorktrees: [mainWritten],
    });
    await appState.load();

    const got = appState.getPreservedWorktrees();
    expect(got).toHaveLength(1);
    expect(got[0]).toEqual(mainWritten);
  });
});
