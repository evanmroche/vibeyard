import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PreservedWorktreeRecord, ProjectRecord } from '../../shared/types.js';

const mocks = vi.hoisted(() => ({
  appState: {
    projects: [] as ProjectRecord[],
    removePreservedWorktree: vi.fn(),
  },
  worktreeClose: vi.fn<() => Promise<unknown>>(),
  mergeLogMarkAbandoned: vi.fn<() => Promise<unknown>>(),
}));

vi.mock('../state.js', () => ({
  appState: mocks.appState,
}));

// Stub window.vibeyard.worktree.close + mergeLog.markAbandoned
Object.defineProperty(globalThis, 'window', {
  value: {
    vibeyard: {
      worktree: {
        close: mocks.worktreeClose,
      },
      mergeLog: {
        markAbandoned: mocks.mergeLogMarkAbandoned,
      },
    },
  },
  writable: true,
});

import { dismissPreservedWorktree } from './worktree-dismiss.js';

function record(overrides: Partial<PreservedWorktreeRecord> = {}): PreservedWorktreeRecord {
  return {
    sessionId: 'orig-session',
    projectId: 'p1',
    sessionName: 'feature work',
    worktreePath: '/proj/.vibeyard-worktrees/orig-session',
    branchName: 'vibeyard/orig-session-feature',
    baseBranch: 'main',
    reason: 'unresolvable merge conflict',
    preservedAt: '2026-04-09T12:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.appState.projects = [];
  mocks.worktreeClose.mockResolvedValue({ status: 'merged', reason: 'ok' });
  mocks.mergeLogMarkAbandoned.mockResolvedValue({ ok: true });
});

describe('dismissPreservedWorktree', () => {
  it('removes the preserved record from state', () => {
    mocks.appState.projects = [{ id: 'p1', path: '/proj' } as ProjectRecord];
    dismissPreservedWorktree(record());
    expect(mocks.appState.removePreservedWorktree).toHaveBeenCalledWith('orig-session');
  });

  it('calls worktree.close with correct arguments when project exists', () => {
    mocks.appState.projects = [{ id: 'p1', path: '/proj' } as ProjectRecord];
    dismissPreservedWorktree(record());
    expect(mocks.worktreeClose).toHaveBeenCalledWith(
      '/proj',
      '/proj/.vibeyard-worktrees/orig-session',
      'vibeyard/orig-session-feature',
      'main',
      'feature work',
    );
  });

  it('skips worktree.close when the project is not found', () => {
    mocks.appState.projects = [];
    dismissPreservedWorktree(record());
    expect(mocks.appState.removePreservedWorktree).toHaveBeenCalledWith('orig-session');
    expect(mocks.worktreeClose).not.toHaveBeenCalled();
    expect(mocks.mergeLogMarkAbandoned).not.toHaveBeenCalled();
  });

  it('marks the merge-log entry abandoned when dismissing', () => {
    mocks.appState.projects = [{ id: 'p1', path: '/proj' } as ProjectRecord];
    dismissPreservedWorktree(record());
    expect(mocks.mergeLogMarkAbandoned).toHaveBeenCalledWith('/proj', 'orig-session');
  });

  it('still removes the record even if worktree.close rejects', async () => {
    mocks.appState.projects = [{ id: 'p1', path: '/proj' } as ProjectRecord];
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.worktreeClose.mockRejectedValue(new Error('git not found'));

    dismissPreservedWorktree(record());

    // Record removal is synchronous — already done
    expect(mocks.appState.removePreservedWorktree).toHaveBeenCalledWith('orig-session');
    // Let the rejected promise settle
    await vi.waitFor(() => expect(consoleWarn).toHaveBeenCalled());
    consoleWarn.mockRestore();
  });
});
