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
import { MAX_RECENTLY_CLOSED_TABS } from './state/defaults.js';
import {
  mockLoad,
  mockSave,
  resetUuidCounter,
  addProject,
  addProjectWithSessions,
} from './state.test-helpers';

const mockGetCost = vi.mocked(getCost);

beforeEach(() => {
  vi.clearAllMocks();
  resetUuidCounter();
  mockGetCost.mockReturnValue(null);
  _resetForTesting();
});

// ─── Snapshot capture on close ────────────────────────────────────────────────

describe('removeSession() — recently-closed snapshot', () => {
  it('closing a CLI session pushes a snapshot to recentlyClosedTabs', () => {
    const project = addProject();
    const session = appState.addSession(project.id, 'My Tab')!;
    appState.removeSession(project.id, session.id);

    const p = appState.projects.find((p) => p.id === project.id)!;
    expect(p.recentlyClosedTabs).toHaveLength(1);
    expect(p.recentlyClosedTabs![0].session.name).toBe('My Tab');
    expect(p.recentlyClosedTabs![0].closedAt).toBeDefined();
  });

  it('closing a remote-terminal session does NOT push a snapshot', () => {
    const project = addProject();
    const session = appState.addRemoteSession(project.id, 'rt-id', 'Host', 'readonly')!;
    appState.removeSession(project.id, session.id);

    const p = appState.projects.find((p) => p.id === project.id)!;
    expect(p.recentlyClosedTabs ?? []).toHaveLength(0);
  });

  it('snapshot strips cost, contextWindow, and detectedDevServerUrl', () => {
    const project = addProject();
    const session = appState.addSession(project.id, 'S1')!;

    // Set runtime-only fields directly
    const p = appState.projects.find((q) => q.id === project.id)!;
    const s = p.sessions.find((s) => s.id === session.id)!;
    s.cost = {
      totalCostUsd: 1.23,
      totalInputTokens: 100,
      totalOutputTokens: 50,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalDurationMs: 1000,
      totalApiDurationMs: 800,
    };
    s.contextWindow = { totalTokens: 5000, contextWindowSize: 200000, usedPercentage: 2.5 };
    s.detectedDevServerUrl = 'http://localhost:3000/';

    appState.removeSession(project.id, session.id);

    const snap = p.recentlyClosedTabs![0].session;
    expect(snap.cost).toBeUndefined();
    expect(snap.contextWindow).toBeUndefined();
    expect(snap.detectedDevServerUrl).toBeUndefined();
  });

  it('stack is capped at MAX_RECENTLY_CLOSED_TABS — oldest entry is evicted', () => {
    const project = addProject();

    // Add and remove MAX_RECENTLY_CLOSED_TABS + 1 sessions
    for (let i = 0; i < MAX_RECENTLY_CLOSED_TABS + 1; i++) {
      const s = appState.addSession(project.id, `Tab ${i}`)!;
      appState.removeSession(project.id, s.id);
    }

    const p = appState.projects.find((p) => p.id === project.id)!;
    expect(p.recentlyClosedTabs).toHaveLength(MAX_RECENTLY_CLOSED_TABS);
    // Oldest entry ("Tab 0") was evicted; the stack should start from "Tab 1"
    expect(p.recentlyClosedTabs![0].session.name).toBe('Tab 1');
  });

  it('evicted entries are included in the session-removed event as evictedClosedTabs', () => {
    const project = addProject();

    // Fill the stack to capacity
    for (let i = 0; i < MAX_RECENTLY_CLOSED_TABS; i++) {
      const s = appState.addSession(project.id, `Tab ${i}`)!;
      appState.removeSession(project.id, s.id);
    }

    // Listen for the next session-removed event (the one that triggers eviction)
    const removedCb = vi.fn();
    appState.on('session-removed', removedCb);

    const overflow = appState.addSession(project.id, 'Overflow')!;
    appState.removeSession(project.id, overflow.id);

    expect(removedCb).toHaveBeenCalledTimes(1);
    const payload = removedCb.mock.calls[0][0] as { evictedClosedTabs?: { session: { name: string } }[] };
    expect(payload.evictedClosedTabs).toBeDefined();
    expect(payload.evictedClosedTabs).toHaveLength(1);
    expect(payload.evictedClosedTabs![0].session.name).toBe('Tab 0');
  });

  it('session-removed payload has NO evictedClosedTabs when stack is not at capacity', () => {
    const project = addProject();
    const session = appState.addSession(project.id, 'S1')!;

    const removedCb = vi.fn();
    appState.on('session-removed', removedCb);
    appState.removeSession(project.id, session.id);

    const payload = removedCb.mock.calls[0][0] as { evictedClosedTabs?: unknown };
    expect(payload.evictedClosedTabs).toBeUndefined();
  });

  it('session-removed for a snapshotable session omits worktree path/branch fields (deferred cleanup)', () => {
    const project = addProject();
    const session = appState.addSession(project.id, 'S1')!;
    // Give it worktree fields directly
    const p = appState.projects.find((q) => q.id === project.id)!;
    const s = p.sessions.find((s) => s.id === session.id)!;
    s.worktreePath = '/proj/.vibeyard-worktrees/wt1';
    s.worktreeBranch = 'vibeyard/s1-feature';
    s.worktreeBaseBranch = 'main';

    const removedCb = vi.fn();
    appState.on('session-removed', removedCb);
    appState.removeSession(project.id, session.id);

    const payload = removedCb.mock.calls[0][0] as Record<string, unknown>;
    // Worktree path/branch MUST NOT be in the event — snapshot owns them now
    expect(payload.worktreePath).toBeUndefined();
    expect(payload.worktreeBranch).toBeUndefined();
    expect(payload.worktreeBaseBranch).toBeUndefined();
    // But name and providerId are always present
    expect(payload.sessionName).toBe('S1');
    expect(payload.providerId).toBeDefined();
  });

  it('session-removed for a remote-terminal session INCLUDES worktree fields (immediate cleanup)', () => {
    const project = addProject();
    const session = appState.addRemoteSession(project.id, 'rt-id', 'Host', 'readonly')!;
    // Give it worktree fields
    const p = appState.projects.find((q) => q.id === project.id)!;
    const s = p.sessions.find((s) => s.id === session.id)!;
    s.worktreePath = '/proj/.vibeyard-worktrees/rt';
    s.worktreeBranch = 'vibeyard/rt';
    s.worktreeBaseBranch = 'main';

    const removedCb = vi.fn();
    appState.on('session-removed', removedCb);
    appState.removeSession(project.id, session.id);

    const payload = removedCb.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.worktreePath).toBe('/proj/.vibeyard-worktrees/rt');
    expect(payload.worktreeBranch).toBe('vibeyard/rt');
    expect(payload.worktreeBaseBranch).toBe('main');
  });

  /** Set up a Fix session linked to a preserved worktree record. */
  function addFixSession() {
    const project = addProject();
    const session = appState.addSession(project.id, 'Fix: feature')!;
    const p = appState.projects.find((q) => q.id === project.id)!;
    const s = p.sessions.find((q) => q.id === session.id)!;
    s.worktreePath = '/proj/.vibeyard-worktrees/fix1';
    s.worktreeBranch = 'vibeyard/fix1-feature';
    s.worktreeBaseBranch = 'main';

    appState.addPreservedWorktree({
      sessionId: 'orig-conflict',
      projectId: project.id,
      sessionName: 'feature',
      worktreePath: '/proj/.vibeyard-worktrees/fix1',
      branchName: 'vibeyard/fix1-feature',
      baseBranch: 'main',
      reason: 'merge conflict',
      preservedAt: new Date().toISOString(),
      activeFixSessionId: session.id,
    });

    return { project, session, projectRecord: p };
  }

  it('session-removed for a Fix session INCLUDES worktree fields (immediate cleanup)', () => {
    const { project, session } = addFixSession();

    const removedCb = vi.fn();
    appState.on('session-removed', removedCb);
    appState.removeSession(project.id, session.id);

    const payload = removedCb.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.worktreePath).toBe('/proj/.vibeyard-worktrees/fix1');
    expect(payload.worktreeBranch).toBe('vibeyard/fix1-feature');
    expect(payload.worktreeBaseBranch).toBe('main');
  });

  it('Fix session close does NOT push a snapshot to recentlyClosedTabs', () => {
    const { project, session, projectRecord } = addFixSession();

    appState.removeSession(project.id, session.id);

    expect(projectRecord.recentlyClosedTabs ?? []).toHaveLength(0);
  });

  it('Fix session close does NOT emit recently-closed-changed', () => {
    const { project, session } = addFixSession();

    const cb = vi.fn();
    appState.on('recently-closed-changed', cb);
    appState.removeSession(project.id, session.id);

    expect(cb).not.toHaveBeenCalled();
  });

  it('emits recently-closed-changed for snapshotable sessions', () => {
    const project = addProject();
    const session = appState.addSession(project.id, 'S1')!;

    const cb = vi.fn();
    appState.on('recently-closed-changed', cb);
    appState.removeSession(project.id, session.id);

    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(project.id);
  });

  it('does NOT emit recently-closed-changed for remote-terminal sessions', () => {
    const project = addProject();
    const session = appState.addRemoteSession(project.id, 'rt-id', 'Host', 'readonly')!;

    const cb = vi.fn();
    appState.on('recently-closed-changed', cb);
    appState.removeSession(project.id, session.id);

    expect(cb).not.toHaveBeenCalled();
  });
});

// ─── Reopen closed tab ────────────────────────────────────────────────────────

describe('reopenClosedTab()', () => {
  it('returns undefined when the stack is empty', () => {
    const project = addProject();
    expect(appState.reopenClosedTab(project.id)).toBeUndefined();
  });

  it('returns undefined for a nonexistent project', () => {
    expect(appState.reopenClosedTab('nonexistent')).toBeUndefined();
  });

  it('pops the most recent entry (LIFO)', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'First')!;
    appState.removeSession(project.id, s1.id);
    const s2 = appState.addSession(project.id, 'Second')!;
    appState.removeSession(project.id, s2.id);

    const reopened = appState.reopenClosedTab(project.id)!;
    expect(reopened.name).toBe('Second');

    const p = appState.projects.find((p) => p.id === project.id)!;
    expect(p.recentlyClosedTabs).toHaveLength(1);
    expect(p.recentlyClosedTabs![0].session.name).toBe('First');
  });

  it('reopened session gets a new UUID', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'S1')!;
    const originalId = s1.id;
    appState.removeSession(project.id, s1.id);

    const reopened = appState.reopenClosedTab(project.id)!;
    expect(reopened.id).not.toBe(originalId);
  });

  it('preserves name, providerId, args, cliSessionId from snapshot', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'Preserved', '--flag')!;
    s1.providerId = 'codex';
    appState.updateSessionCliId(project.id, s1.id, 'cli-preserved');
    appState.removeSession(project.id, s1.id);

    const reopened = appState.reopenClosedTab(project.id)!;
    expect(reopened.name).toBe('Preserved');
    expect(reopened.providerId).toBe('codex');
    expect(reopened.args).toBe('--flag');
    expect(reopened.cliSessionId).toBe('cli-preserved');
  });

  it('preserves worktree fields from snapshot', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'Worktree Session')!;
    // Set worktree fields on the live session before close
    const p = appState.projects.find((q) => q.id === project.id)!;
    const s = p.sessions.find((s) => s.id === s1.id)!;
    s.worktreePath = '/proj/.vibeyard-worktrees/wt-snap';
    s.worktreeBranch = 'vibeyard/wt-snap-feature';
    s.worktreeBaseBranch = 'main';

    appState.removeSession(project.id, s1.id);
    const reopened = appState.reopenClosedTab(project.id)!;

    expect(reopened.worktreePath).toBe('/proj/.vibeyard-worktrees/wt-snap');
    expect(reopened.worktreeBranch).toBe('vibeyard/wt-snap-feature');
    expect(reopened.worktreeBaseBranch).toBe('main');
  });

  it('deduplicates: if cliSessionId already open, activates existing tab', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'S1')!;
    appState.updateSessionCliId(project.id, s1.id, 'cli-dup-test');
    appState.removeSession(project.id, s1.id);

    // Manually re-add a session with the same cliSessionId (simulates "already open")
    const s2 = appState.addSession(project.id, 'S2-already-open')!;
    appState.updateSessionCliId(project.id, s2.id, 'cli-dup-test');

    // Add a third tab so we can tell if active changes
    appState.addSession(project.id, 'S3');

    const reopened = appState.reopenClosedTab(project.id)!;
    // Should have returned the already-open session
    expect(reopened.id).toBe(s2.id);
    // Should have become the active session
    expect(appState.activeProject!.activeSessionId).toBe(s2.id);
    // No new session should have been created
    expect(appState.activeProject!.sessions).toHaveLength(2); // s2 + S3 (s1 was removed)
  });

  it('dedup path does not emit session-added', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'S1')!;
    appState.updateSessionCliId(project.id, s1.id, 'cli-dedup-event');
    appState.removeSession(project.id, s1.id);

    const s2 = appState.addSession(project.id, 'S2-open')!;
    appState.updateSessionCliId(project.id, s2.id, 'cli-dedup-event');

    const addedCb = vi.fn();
    appState.on('session-added', addedCb);
    appState.reopenClosedTab(project.id);

    expect(addedCb).not.toHaveBeenCalled();
  });

  it('emits session-added, session-changed, and recently-closed-changed on normal reopen', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'S1')!;
    appState.removeSession(project.id, s1.id);

    const addedCb = vi.fn();
    const changedCb = vi.fn();
    const closedCb = vi.fn();
    appState.on('session-added', addedCb);
    appState.on('session-changed', changedCb);
    appState.on('recently-closed-changed', closedCb);

    appState.reopenClosedTab(project.id);

    expect(addedCb).toHaveBeenCalledTimes(1);
    expect(changedCb).toHaveBeenCalledTimes(1);
    expect(closedCb).toHaveBeenCalledWith(project.id);
  });

  it('reopened session is set as the active session', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'ToReopen')!;
    appState.removeSession(project.id, s1.id);

    // Add another session so active isn't vacuum-filled
    appState.addSession(project.id, 'Other');

    const reopened = appState.reopenClosedTab(project.id)!;
    expect(appState.activeProject!.activeSessionId).toBe(reopened.id);
  });

  it('persists after reopening', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'S1')!;
    appState.removeSession(project.id, s1.id);

    mockSave.mockClear();
    appState.reopenClosedTab(project.id);
    expect(mockSave).toHaveBeenCalled();
  });
});

// ─── hasClosedTabs ────────────────────────────────────────────────────────────

describe('hasClosedTabs()', () => {
  it('returns false when the stack is empty', () => {
    const project = addProject();
    expect(appState.hasClosedTabs(project.id)).toBe(false);
  });

  it('returns false for a nonexistent project', () => {
    expect(appState.hasClosedTabs('nonexistent')).toBe(false);
  });

  it('returns true after a session is closed', () => {
    const project = addProject();
    const s = appState.addSession(project.id, 'S1')!;
    appState.removeSession(project.id, s.id);
    expect(appState.hasClosedTabs(project.id)).toBe(true);
  });

  it('returns false after the only closed tab is reopened', () => {
    const project = addProject();
    const s = appState.addSession(project.id, 'S1')!;
    appState.removeSession(project.id, s.id);
    appState.reopenClosedTab(project.id);
    expect(appState.hasClosedTabs(project.id)).toBe(false);
  });

  it('returns true when entries remain after a partial reopen', () => {
    const project = addProject();
    const s1 = appState.addSession(project.id, 'S1')!;
    appState.removeSession(project.id, s1.id);
    const s2 = appState.addSession(project.id, 'S2')!;
    appState.removeSession(project.id, s2.id);

    appState.reopenClosedTab(project.id); // pops S2
    expect(appState.hasClosedTabs(project.id)).toBe(true); // S1 still there
  });
});

// ─── Migration: recentlyClosedTabs stripped on load ───────────────────────────

describe('migrateLoadedState() — recentlyClosedTabs', () => {
  it('strips recentlyClosedTabs from loaded state', async () => {
    mockLoad.mockResolvedValue({
      version: 1,
      projects: [
        {
          id: 'p1',
          name: 'Project',
          path: '/proj',
          sessions: [],
          activeSessionId: null,
          layout: { mode: 'tabs', splitPanes: [], splitDirection: 'horizontal' },
          recentlyClosedTabs: [
            {
              session: {
                id: 's-stale',
                name: 'Stale Tab',
                cliSessionId: null,
                createdAt: '2026-01-01T00:00:00.000Z',
              },
              closedAt: '2026-01-01T01:00:00.000Z',
            },
          ],
        },
      ],
      activeProjectId: 'p1',
      preferences: {},
    });

    await appState.load();

    const project = appState.projects.find((p) => p.id === 'p1')!;
    expect(project.recentlyClosedTabs).toBeUndefined();
    expect(appState.hasClosedTabs('p1')).toBe(false);
  });

  it('does not crash when recentlyClosedTabs is absent from loaded state', async () => {
    mockLoad.mockResolvedValue({
      version: 1,
      projects: [
        {
          id: 'p1',
          name: 'Project',
          path: '/proj',
          sessions: [],
          activeSessionId: null,
          layout: { mode: 'tabs', splitPanes: [], splitDirection: 'horizontal' },
        },
      ],
      activeProjectId: 'p1',
      preferences: {},
    });

    await expect(appState.load()).resolves.not.toThrow();
    expect(appState.hasClosedTabs('p1')).toBe(false);
  });
});

// ─── clearClosedTabWorktree ──────────────────────────────────────────────────

describe('clearClosedTabWorktree()', () => {
  function snapshotWithWorktree() {
    const project = addProject();
    const session = appState.addSession(project.id, 'S1')!;
    const p = appState.projects.find((q) => q.id === project.id)!;
    const s = p.sessions.find((q) => q.id === session.id)!;
    s.worktreePath = '/proj/.vibeyard-worktrees/wt1';
    s.worktreeBranch = 'vibeyard/s1-feature';
    s.worktreeBaseBranch = 'main';
    appState.removeSession(project.id, session.id);
    return { projectId: project.id, sessionId: session.id, project: p };
  }

  it('strips worktree fields from the matching snapshot', () => {
    const { projectId, sessionId, project } = snapshotWithWorktree();

    appState.clearClosedTabWorktree(projectId, sessionId);

    const entry = project.recentlyClosedTabs!.find((e) => e.session.id === sessionId)!;
    expect(entry).toBeDefined();
    expect(entry.session.worktreePath).toBeUndefined();
    expect(entry.session.worktreeBranch).toBeUndefined();
    expect(entry.session.worktreeBaseBranch).toBeUndefined();
  });

  it('emits recently-closed-changed', () => {
    const { projectId, sessionId } = snapshotWithWorktree();
    const cb = vi.fn();
    appState.on('recently-closed-changed', cb);

    appState.clearClosedTabWorktree(projectId, sessionId);

    expect(cb).toHaveBeenCalledWith(projectId);
  });

  it('no-op when snapshot is missing', () => {
    const project = addProject();
    const cb = vi.fn();
    appState.on('recently-closed-changed', cb);

    appState.clearClosedTabWorktree(project.id, 'nonexistent');

    expect(cb).not.toHaveBeenCalled();
  });

  it('no-op when snapshot already has no worktree fields', () => {
    const project = addProject();
    const session = appState.addSession(project.id, 'S1')!;
    appState.removeSession(project.id, session.id); // no worktree fields

    const cb = vi.fn();
    appState.on('recently-closed-changed', cb);

    appState.clearClosedTabWorktree(project.id, session.id);

    expect(cb).not.toHaveBeenCalled();
  });
});
