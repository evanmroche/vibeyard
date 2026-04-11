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
import { mockLoad, mockSave, resetUuidCounter, addProject } from './state.test-helpers';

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

describe('clearSessionWorktree', () => {
  it('strips worktree fields from an active session and emits session-changed', () => {
    const project = addProject();
    const session = appState.addSession(project.id, 'feature work')!;
    appState.updateSessionWorktree(
      project.id,
      session.id,
      '/proj/.vibeyard-worktrees/abc',
      'vibeyard/abc-feature',
      'main',
    );
    const cb = vi.fn();
    appState.on('session-changed', cb);
    mockSave.mockClear();

    appState.clearSessionWorktree(project.id, session.id);

    const p = appState.projects.find(p => p.id === project.id)!;
    const s = p.sessions.find(s => s.id === session.id)!;
    expect(s.worktreePath).toBeUndefined();
    expect(s.worktreeBranch).toBeUndefined();
    expect(s.worktreeBaseBranch).toBeUndefined();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('no-ops when the session already has no worktree fields', () => {
    const project = addProject();
    const session = appState.addSession(project.id, 'feature work')!;
    mockSave.mockClear();
    const cb = vi.fn();
    appState.on('session-changed', cb);

    appState.clearSessionWorktree(project.id, session.id);

    expect(mockSave).not.toHaveBeenCalled();
    expect(cb).not.toHaveBeenCalled();
  });

  it('no-ops when the session does not exist', () => {
    const project = addProject();
    mockSave.mockClear();
    appState.clearSessionWorktree(project.id, 'ghost');
    expect(mockSave).not.toHaveBeenCalled();
  });
});

describe('addAdoptedWorktreeSession', () => {
  it('creates a session pre-populated with the adopted worktree fields and emits session-added', () => {
    const project = addProject();
    const addedCb = vi.fn();
    appState.on('session-added', addedCb);
    mockSave.mockClear();

    const session = appState.addAdoptedWorktreeSession({
      projectId: project.id,
      worktreePath: '/proj/.vibeyard-worktrees/abc',
      branchName: 'vibeyard/abc12345-feature',
      baseBranch: 'main',
      displayName: 'feature',
    });

    expect(session).toBeDefined();
    expect(session!.worktreePath).toBe('/proj/.vibeyard-worktrees/abc');
    expect(session!.worktreeBranch).toBe('vibeyard/abc12345-feature');
    expect(session!.worktreeBaseBranch).toBe('main');
    expect(session!.name).toBe('feature');
    expect(session!.cliSessionId).toBeNull();

    // Session was appended to the project and marked active
    const p = appState.projects.find(p => p.id === project.id)!;
    expect(p.sessions.some(s => s.id === session!.id)).toBe(true);
    expect(p.activeSessionId).toBe(session!.id);

    expect(addedCb).toHaveBeenCalledTimes(1);
    expect(mockSave).toHaveBeenCalled();
  });

  it('returns undefined when the project does not exist', () => {
    const session = appState.addAdoptedWorktreeSession({
      projectId: 'ghost',
      worktreePath: '/proj/.vibeyard-worktrees/abc',
      branchName: 'vibeyard/abc-feature',
      baseBranch: 'main',
      displayName: 'feature',
    });
    expect(session).toBeUndefined();
  });
});

describe('removeRecentlyClosedTab', () => {
  it('removes a snapshot by its original session id', () => {
    const project = addProject();
    const session = appState.addSession(project.id, 'feature work')!;
    // Attach a worktree so the close path still snapshots the session
    appState.updateSessionWorktree(
      project.id,
      session.id,
      '/proj/.vibeyard-worktrees/abc',
      'vibeyard/abc-feature',
      'main',
    );
    const origId = session.id;
    appState.removeSession(project.id, session.id);

    const pBefore = appState.projects.find(p => p.id === project.id)!;
    expect(pBefore.recentlyClosedTabs).toHaveLength(1);

    const cb = vi.fn();
    appState.on('recently-closed-changed', cb);
    mockSave.mockClear();

    appState.removeRecentlyClosedTab(project.id, origId);

    const pAfter = appState.projects.find(p => p.id === project.id)!;
    expect(pAfter.recentlyClosedTabs).toHaveLength(0);
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('no-ops when the snapshot is not found', () => {
    const project = addProject();
    mockSave.mockClear();
    appState.removeRecentlyClosedTab(project.id, 'ghost');
    expect(mockSave).not.toHaveBeenCalled();
  });
});
