import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PreservedWorktreeRecord, SessionRecord } from '../../shared/types.js';

const mocks = vi.hoisted(() => ({
  setPendingPrompt: vi.fn(),
  appState: {
    activeProjectId: 'p1' as string | null,
    removePreservedWorktree: vi.fn(),
    setActiveProject: vi.fn(),
    addConflictFixSession: vi.fn<(record: PreservedWorktreeRecord) => SessionRecord | undefined>(),
  },
}));

vi.mock('./terminal-pane.js', () => ({
  setPendingPrompt: mocks.setPendingPrompt,
}));

vi.mock('../state.js', () => ({
  appState: mocks.appState,
}));

import { buildConflictFixPrompt, launchConflictFix } from './worktree-fix-launcher.js';

function fixRecord(overrides: Partial<PreservedWorktreeRecord> = {}): PreservedWorktreeRecord {
  return {
    sessionId: 'orig-session',
    projectId: 'p1',
    sessionName: 'feature work',
    worktreePath: '/proj/.vibeyard-worktrees/orig-session',
    branchName: 'vibeyard/orig-session-feature',
    baseBranch: 'main',
    reason: 'unresolvable merge conflict in src/foo.ts',
    preservedAt: '2026-04-09T12:00:00.000Z',
    ...overrides,
  };
}

function fakeSession(id = 'new-session-id'): SessionRecord {
  return {
    id,
    name: 'Fix: feature work',
    providerId: 'claude',
    cliSessionId: null,
    createdAt: '2026-04-09T12:00:00.000Z',
    worktreePath: '/proj/.vibeyard-worktrees/orig-session',
    worktreeBranch: 'vibeyard/orig-session-feature',
    worktreeBaseBranch: 'main',
  };
}

beforeEach(() => {
  mocks.appState.activeProjectId = 'p1';
  mocks.appState.removePreservedWorktree.mockReset();
  mocks.appState.setActiveProject.mockReset();
  mocks.appState.addConflictFixSession.mockReset();
  mocks.setPendingPrompt.mockReset();
});

describe('buildConflictFixPrompt', () => {
  it('embeds sessionName, reason, branchName, and baseBranch', () => {
    const prompt = buildConflictFixPrompt(fixRecord());
    expect(prompt).toContain('`feature work`');
    expect(prompt).toContain('unresolvable merge conflict in src/foo.ts');
    expect(prompt).toContain('`vibeyard/orig-session-feature`');
    expect(prompt).toContain('`main`');
  });

  it('asks the agent to run git status and commit a resolution', () => {
    const prompt = buildConflictFixPrompt(fixRecord());
    expect(prompt).toContain('git status');
    expect(prompt).toContain('commit');
  });
});

describe('launchConflictFix', () => {
  it('removes the preserved record before creating the session', () => {
    mocks.appState.addConflictFixSession.mockReturnValue(fakeSession());

    launchConflictFix(fixRecord());

    // Removal must happen before session creation to dedupe rage-clicks.
    const removeOrder = mocks.appState.removePreservedWorktree.mock.invocationCallOrder[0];
    const createOrder = mocks.appState.addConflictFixSession.mock.invocationCallOrder[0];
    expect(removeOrder).toBeLessThan(createOrder);
    expect(mocks.appState.removePreservedWorktree).toHaveBeenCalledWith('orig-session');
  });

  it('creates a fix session and sets the pending prompt on it', () => {
    const session = fakeSession('new-id-123');
    mocks.appState.addConflictFixSession.mockReturnValue(session);

    launchConflictFix(fixRecord());

    expect(mocks.appState.addConflictFixSession).toHaveBeenCalledTimes(1);
    expect(mocks.setPendingPrompt).toHaveBeenCalledTimes(1);
    expect(mocks.setPendingPrompt).toHaveBeenCalledWith(
      'new-id-123',
      expect.stringContaining('`feature work`'),
    );
  });

  it('does not switch projects when the record already belongs to the active project', () => {
    mocks.appState.activeProjectId = 'p1';
    mocks.appState.addConflictFixSession.mockReturnValue(fakeSession());

    launchConflictFix(fixRecord({ projectId: 'p1' }));

    expect(mocks.appState.setActiveProject).not.toHaveBeenCalled();
  });

  it('switches projects when the record is from a non-active project', () => {
    mocks.appState.activeProjectId = 'p1';
    mocks.appState.addConflictFixSession.mockReturnValue(fakeSession());

    launchConflictFix(fixRecord({ projectId: 'p2' }));

    expect(mocks.appState.setActiveProject).toHaveBeenCalledWith('p2');
  });

  it('is a safe no-op on the second of two rapid clicks', () => {
    // Second click: simulates addConflictFixSession returning undefined
    // because removePreservedWorktree just wiped the record.
    mocks.appState.addConflictFixSession.mockReturnValueOnce(fakeSession('first'));
    mocks.appState.addConflictFixSession.mockReturnValueOnce(undefined);

    launchConflictFix(fixRecord());
    launchConflictFix(fixRecord());

    expect(mocks.setPendingPrompt).toHaveBeenCalledTimes(1);
  });

  it('bails silently when the target project no longer exists', () => {
    mocks.appState.addConflictFixSession.mockReturnValue(undefined);

    expect(() => launchConflictFix(fixRecord())).not.toThrow();
    // Record is still removed — graceful degradation.
    expect(mocks.appState.removePreservedWorktree).toHaveBeenCalled();
    // But no prompt is set because there's no session.
    expect(mocks.setPendingPrompt).not.toHaveBeenCalled();
  });
});
