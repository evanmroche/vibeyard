import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WorktreeCloseResult } from '../shared/types.js';
import type { PerformManualMergeInput } from './worktree-merge-actions.js';

const mocks = vi.hoisted(() => ({
  appState: {
    preferences: { autoClearResolvedConflicts: true },
    projects: [] as Array<{
      id: string;
      sessions: Array<{
        id: string;
        name: string;
        worktreePath?: string;
        worktreeBranch?: string;
        worktreeBaseBranch?: string;
      }>;
    }>,
    findPreservedByFixSessionId: vi.fn(() => undefined),
    addPreservedWorktree: vi.fn(),
    updatePreservedWorktree: vi.fn(),
    removePreservedWorktree: vi.fn(),
    clearSessionWorktree: vi.fn(),
    removeRecentlyClosedTab: vi.fn(),
  },
  tracker: {
    startMerge: vi.fn(),
    completeMerge: vi.fn(),
  },
  getSessionStatus: vi.fn(() => 'idle' as const),
  showAlertBanner: vi.fn(),
  worktreeClose: vi.fn<() => Promise<WorktreeCloseResult>>(),
  worktreeRebaseSibling: vi.fn(() => Promise.resolve({ status: 'skipped', reason: 'stubbed' })),
}));

vi.mock('./state.js', () => ({ appState: mocks.appState }));
vi.mock('./worktree-merge-tracker.js', () => ({
  startMerge: mocks.tracker.startMerge,
  completeMerge: mocks.tracker.completeMerge,
}));
vi.mock('./session-activity.js', () => ({
  getStatus: mocks.getSessionStatus,
}));
vi.mock('./components/alert-banner.js', () => ({
  showAlertBanner: mocks.showAlertBanner,
}));

Object.defineProperty(globalThis, 'window', {
  value: {
    vibeyard: {
      worktree: {
        close: mocks.worktreeClose,
        rebaseSibling: mocks.worktreeRebaseSibling,
      },
    },
  },
  writable: true,
});

import { performManualMerge } from './worktree-merge-actions.js';

function baseInput(overrides: Partial<PerformManualMergeInput> = {}): PerformManualMergeInput {
  return {
    projectId: 'p1',
    projectPath: '/proj',
    sessionId: 's1',
    sessionName: 'feature work',
    providerId: 'claude',
    worktreePath: '/proj/.vibeyard-worktrees/s1',
    worktreeBranch: 'vibeyard/s1-feature',
    worktreeBaseBranch: 'main',
    agentWasRunning: false,
    source: 'context-menu',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.appState.projects = [];
  mocks.appState.findPreservedByFixSessionId.mockReturnValue(undefined);
  mocks.worktreeClose.mockResolvedValue({ status: 'merged', reason: '1 commit merged into main' });
});

describe('performManualMerge', () => {
  it('runs the in-flight tracker around the IPC call', async () => {
    await performManualMerge(baseInput());
    expect(mocks.tracker.startMerge).toHaveBeenCalledWith('s1', 'feature work', 'main');
    expect(mocks.tracker.completeMerge).toHaveBeenCalledWith('s1');
  });

  it('forwards all fields to window.vibeyard.worktree.close', async () => {
    await performManualMerge(baseInput({ agentWasRunning: true }));
    expect(mocks.worktreeClose).toHaveBeenCalledWith(
      '/proj',
      '/proj/.vibeyard-worktrees/s1',
      'vibeyard/s1-feature',
      'main',
      'feature work',
      'claude',
      true,
    );
  });

  it('clears worktree fields and shows a restart banner for context-menu merges', async () => {
    await performManualMerge(baseInput({ source: 'context-menu' }));
    expect(mocks.appState.clearSessionWorktree).toHaveBeenCalledWith('p1', 's1');
    expect(mocks.showAlertBanner).toHaveBeenCalledTimes(1);
    expect(mocks.showAlertBanner.mock.calls[0][0].message).toContain('main');
  });

  it('clears worktree fields and shows a restart banner for indicator-active merges', async () => {
    await performManualMerge(baseInput({ source: 'indicator-active' }));
    expect(mocks.appState.clearSessionWorktree).toHaveBeenCalledWith('p1', 's1');
    expect(mocks.showAlertBanner).toHaveBeenCalledTimes(1);
  });

  it('drops the recently-closed snapshot for indicator-snapshot merges', async () => {
    await performManualMerge(baseInput({ source: 'indicator-snapshot' }));
    expect(mocks.appState.removeRecentlyClosedTab).toHaveBeenCalledWith('p1', 's1');
    expect(mocks.appState.clearSessionWorktree).not.toHaveBeenCalled();
    expect(mocks.showAlertBanner).not.toHaveBeenCalled();
  });

  it('does not clear session fields for session-removed merges', async () => {
    await performManualMerge(baseInput({ source: 'session-removed' }));
    expect(mocks.appState.clearSessionWorktree).not.toHaveBeenCalled();
    expect(mocks.appState.removeRecentlyClosedTab).not.toHaveBeenCalled();
    expect(mocks.showAlertBanner).not.toHaveBeenCalled();
  });

  it('adds a preserved record when close returns preserved', async () => {
    mocks.worktreeClose.mockResolvedValue({
      status: 'preserved',
      reason: 'unresolvable merge conflict',
      worktreePath: '/proj/.vibeyard-worktrees/s1',
    });
    await performManualMerge(baseInput({ source: 'context-menu' }));
    expect(mocks.appState.addPreservedWorktree).toHaveBeenCalledTimes(1);
    expect(mocks.appState.clearSessionWorktree).not.toHaveBeenCalled();
    expect(mocks.showAlertBanner).not.toHaveBeenCalled();
  });

  it('updates an existing preserved record when one exists for the session', async () => {
    mocks.appState.findPreservedByFixSessionId.mockReturnValue({
      sessionId: 'orig',
      projectId: 'p1',
      sessionName: 'original',
      worktreePath: '/proj/.vibeyard-worktrees/orig',
      branchName: 'vibeyard/orig',
      baseBranch: 'main',
      reason: 'previous conflict',
      preservedAt: '2026-04-01T00:00:00.000Z',
    });
    mocks.worktreeClose.mockResolvedValue({
      status: 'preserved',
      reason: 'still conflicting',
      worktreePath: '/proj/.vibeyard-worktrees/orig',
    });
    await performManualMerge(baseInput());
    expect(mocks.appState.updatePreservedWorktree).toHaveBeenCalledWith('orig', expect.any(Object));
  });

  it('synthesizes a preserved result when the IPC call throws', async () => {
    mocks.worktreeClose.mockRejectedValue(new Error('git timeout'));
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await performManualMerge(baseInput({ source: 'context-menu' }));
    expect(result.status).toBe('preserved');
    expect(result.reason).toBe('git timeout');
    // Tracker still cleared, no banner shown
    expect(mocks.tracker.completeMerge).toHaveBeenCalledWith('s1');
    expect(mocks.showAlertBanner).not.toHaveBeenCalled();
    // Error path must NOT clear worktree fields — state is still dirty
    expect(mocks.appState.clearSessionWorktree).not.toHaveBeenCalled();
    consoleWarn.mockRestore();
  });

  it('kicks off sibling rebase only when merge had real commits', async () => {
    mocks.appState.projects = [{
      id: 'p1',
      sessions: [
        { id: 's1', name: 'closing', worktreePath: '/proj/.vibeyard-worktrees/s1', worktreeBranch: 'b1', worktreeBaseBranch: 'main' },
        { id: 's2', name: 'sibling', worktreePath: '/proj/.vibeyard-worktrees/s2', worktreeBranch: 'b2', worktreeBaseBranch: 'main' },
      ],
    }];

    // "no changes" path should NOT trigger rebase
    mocks.worktreeClose.mockResolvedValueOnce({ status: 'merged', reason: 'no changes' });
    await performManualMerge(baseInput({ source: 'session-removed' }));
    expect(mocks.worktreeRebaseSibling).not.toHaveBeenCalled();

    // Real merge SHOULD trigger rebase for the sibling
    mocks.worktreeClose.mockResolvedValueOnce({ status: 'merged', reason: '2 commits merged into main' });
    await performManualMerge(baseInput({ source: 'session-removed' }));
    // Allow the fire-and-forget rebase microtask to settle
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mocks.worktreeRebaseSibling).toHaveBeenCalledWith('/proj/.vibeyard-worktrees/s2', 'b2', 'main');
  });

  it('skips sibling rebase for sessions with running agents', async () => {
    mocks.appState.projects = [{
      id: 'p1',
      sessions: [
        { id: 's1', name: 'closing', worktreePath: '/proj/.vibeyard-worktrees/s1', worktreeBranch: 'b1', worktreeBaseBranch: 'main' },
        { id: 's2', name: 'busy-sibling', worktreePath: '/proj/.vibeyard-worktrees/s2', worktreeBranch: 'b2', worktreeBaseBranch: 'main' },
      ],
    }];
    mocks.getSessionStatus.mockImplementation((id: string) => (id === 's2' ? 'working' : 'idle'));
    mocks.worktreeClose.mockResolvedValueOnce({ status: 'merged', reason: '1 commit merged into main' });

    const consoleInfo = vi.spyOn(console, 'info').mockImplementation(() => {});
    await performManualMerge(baseInput({ source: 'session-removed' }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mocks.worktreeRebaseSibling).not.toHaveBeenCalled();
    consoleInfo.mockRestore();
  });
});
