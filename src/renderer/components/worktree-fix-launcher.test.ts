import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PreservedWorktreeRecord, SessionRecord, ProjectRecord } from '../../shared/types.js';

const mocks = vi.hoisted(() => ({
  setPendingPrompt: vi.fn(),
  appState: {
    activeProjectId: 'p1' as string | null,
    projects: [] as ProjectRecord[],
    updatePreservedWorktree: vi.fn(),
    removePreservedWorktree: vi.fn(),
    setActiveProject: vi.fn(),
    setActiveSession: vi.fn(),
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

function fakeProject(sessions: SessionRecord[] = []): ProjectRecord {
  return {
    id: 'p1',
    name: 'proj',
    path: '/proj',
    sessions,
    activeSessionId: null,
    layout: { mode: 'swarm', splitPanes: [], splitDirection: 'horizontal' },
  };
}

beforeEach(() => {
  mocks.appState.activeProjectId = 'p1';
  mocks.appState.projects = [fakeProject()];
  mocks.appState.updatePreservedWorktree.mockReset();
  mocks.appState.removePreservedWorktree.mockReset();
  mocks.appState.setActiveProject.mockReset();
  mocks.appState.setActiveSession.mockReset();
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

  it('instructs the agent to try the merge before falling back to manual resolution', () => {
    const prompt = buildConflictFixPrompt(fixRecord());
    // The prompt must tell Claude to attempt `git merge <base>` first and
    // only resolve conflicts if that attempt still produces them.
    expect(prompt).toContain('git merge --no-edit main');
    expect(/only if conflicts remain/i.test(prompt)).toBe(true);
  });
});

describe('launchConflictFix', () => {
  it('does NOT remove the preserved record — persistence contract', () => {
    mocks.appState.addConflictFixSession.mockReturnValue(fakeSession());

    launchConflictFix(fixRecord());

    expect(mocks.appState.removePreservedWorktree).not.toHaveBeenCalled();
  });

  it('links the new fix session back to the preserved record', () => {
    const session = fakeSession('new-id-123');
    mocks.appState.addConflictFixSession.mockReturnValue(session);

    launchConflictFix(fixRecord());

    expect(mocks.appState.updatePreservedWorktree).toHaveBeenCalledWith(
      'orig-session',
      expect.objectContaining({
        activeFixSessionId: 'new-id-123',
        resolvedAt: undefined,
      }),
    );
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

  it('does not switch projects when the record belongs to the active project', () => {
    mocks.appState.activeProjectId = 'p1';
    mocks.appState.addConflictFixSession.mockReturnValue(fakeSession());

    launchConflictFix(fixRecord({ projectId: 'p1' }));

    expect(mocks.appState.setActiveProject).not.toHaveBeenCalled();
  });

  it('switches projects when the record is from a non-active project', () => {
    mocks.appState.activeProjectId = 'p1';
    // Ensure the p2 project exists in the mock so the dedupe lookup is valid
    // (even though no session id links back to it yet).
    mocks.appState.projects = [fakeProject()];
    mocks.appState.addConflictFixSession.mockReturnValue(fakeSession());

    launchConflictFix(fixRecord({ projectId: 'p2' }));

    expect(mocks.appState.setActiveProject).toHaveBeenCalledWith('p2');
  });

  it('activates an existing fix session instead of creating a duplicate', () => {
    const existing = fakeSession('existing-fix');
    mocks.appState.projects = [fakeProject([existing])];

    launchConflictFix(fixRecord({ activeFixSessionId: 'existing-fix' }));

    expect(mocks.appState.addConflictFixSession).not.toHaveBeenCalled();
    expect(mocks.appState.setActiveSession).toHaveBeenCalledWith('p1', 'existing-fix');
    expect(mocks.setPendingPrompt).not.toHaveBeenCalled();
  });

  it('clears stale activeFixSessionId and creates a new session when the linked fix tab is gone', () => {
    // Record points at 'stale-fix' but the project has no such session.
    mocks.appState.projects = [fakeProject([])];
    const newSession = fakeSession('fresh-fix');
    mocks.appState.addConflictFixSession.mockReturnValue(newSession);

    launchConflictFix(fixRecord({ activeFixSessionId: 'stale-fix' }));

    // The stale link is cleared first, then the new session is linked.
    expect(mocks.appState.updatePreservedWorktree).toHaveBeenCalledWith(
      'orig-session',
      { activeFixSessionId: undefined },
    );
    expect(mocks.appState.addConflictFixSession).toHaveBeenCalledTimes(1);
    expect(mocks.appState.updatePreservedWorktree).toHaveBeenCalledWith(
      'orig-session',
      expect.objectContaining({ activeFixSessionId: 'fresh-fix' }),
    );
  });

  it('bails silently when addConflictFixSession returns undefined', () => {
    mocks.appState.addConflictFixSession.mockReturnValue(undefined);

    expect(() => launchConflictFix(fixRecord())).not.toThrow();
    // Record is NOT removed — the user still sees the conflict in the topbar.
    expect(mocks.appState.removePreservedWorktree).not.toHaveBeenCalled();
    expect(mocks.setPendingPrompt).not.toHaveBeenCalled();
  });
});
