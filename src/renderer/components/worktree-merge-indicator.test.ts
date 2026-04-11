import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PreservedWorktreeRecord } from '../../shared/types.js';

/**
 * The indicator module touches the DOM at init time via getElementById /
 * createElement / insertBefore. The project convention (see tab-bar.test.ts)
 * is to stub `document` with minimal fakes rather than pull in jsdom. This
 * test file deliberately does NOT assert on rendered DOM — it verifies the
 * subscription contract (which events wake the indicator up) via mock
 * call-counts on appState.getPreservedWorktrees. That's the behavior the
 * regression guard needs: after the state-loaded bug fix, the indicator
 * must re-read preserved worktrees when state loads, not only when it
 * changes.
 */

const mocks = vi.hoisted(() => {
  const handlers: Record<string, Array<() => void>> = {};
  const preserved: PreservedWorktreeRecord[] = [];
  return {
    handlers,
    preserved,
    appState: {
      // The indicator scopes all groups to the active project. The test
      // matches the projectId used by preservedRecord() below so every
      // mock record falls inside the scope. Both fields are mutable so
      // the project-switch test can flip them at runtime.
      activeProjectId: 'p1' as string | null,
      projects: [{ id: 'p1', sessions: [] as Array<{ id: string }>, recentlyClosedTabs: [] as Array<{ session: { id: string } }> }],
      on: vi.fn((event: string, handler: () => void) => {
        (handlers[event] ||= []).push(handler);
        return () => {
          handlers[event] = (handlers[event] || []).filter(h => h !== handler);
        };
      }),
      getPreservedWorktrees: vi.fn(() => preserved),
      removePreservedWorktree: vi.fn(),
    },
    merge: {
      onChange: vi.fn((_handler: () => void) => () => {}),
      getInFlight: vi.fn(() => [] as Array<{
        sessionId: string;
        sessionName: string;
        targetBranch: string;
      }>),
      hasInFlight: vi.fn(() => false),
    },
    launchConflictFix: vi.fn(),
  };
});

vi.mock('../state.js', () => ({ appState: mocks.appState }));
vi.mock('../worktree-merge-tracker.js', () => ({
  onChange: mocks.merge.onChange,
  getInFlight: mocks.merge.getInFlight,
  hasInFlight: mocks.merge.hasInFlight,
}));
vi.mock('./worktree-fix-launcher.js', () => ({
  launchConflictFix: mocks.launchConflictFix,
}));

// Minimal DOM stub — same shape as tab-bar.test.ts. Individual element
// methods are no-ops; the indicator under test doesn't read back any DOM
// state, so nothing here needs to round-trip.
function makeFakeElement(): Record<string, unknown> {
  return {
    id: '',
    className: '',
    textContent: '',
    title: '',
    style: {},
    classList: {
      add: () => {},
      remove: () => {},
      contains: () => false,
      toggle: () => {},
    },
    setAttribute: () => {},
    removeAttribute: () => {},
    getAttribute: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    appendChild: () => {},
    insertBefore: () => {},
    replaceChildren: () => {},
    remove: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  };
}

vi.stubGlobal('document', {
  getElementById: () => makeFakeElement(),
  createElement: () => makeFakeElement(),
  addEventListener: () => {},
  removeEventListener: () => {},
  body: { appendChild: () => {} },
});

import {
  initWorktreeMergeIndicator,
  _resetForTesting,
  getPending,
} from './worktree-merge-indicator.js';

function preservedRecord(
  overrides: Partial<PreservedWorktreeRecord> = {},
): PreservedWorktreeRecord {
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

function emit(event: string): void {
  (mocks.handlers[event] || []).forEach(h => h());
}

beforeEach(() => {
  for (const key of Object.keys(mocks.handlers)) delete mocks.handlers[key];
  mocks.preserved.length = 0;
  // Tests may reassign these to exercise project-switch behavior; reset
  // to the canonical "p1 is active with one empty project" baseline so
  // the default preservedRecord() projectId matches the active project.
  mocks.appState.activeProjectId = 'p1';
  mocks.appState.projects = [{ id: 'p1', sessions: [], recentlyClosedTabs: [] }];
  mocks.appState.on.mockClear();
  mocks.appState.getPreservedWorktrees.mockClear();
  mocks.merge.onChange.mockClear();
  mocks.merge.getInFlight.mockClear();
});

afterEach(() => {
  _resetForTesting();
});

describe('initWorktreeMergeIndicator subscriptions', () => {
  it('subscribes to state-loaded, preserved-worktrees-changed, and merge-tracker', () => {
    initWorktreeMergeIndicator();

    const events = mocks.appState.on.mock.calls.map(call => call[0]);
    expect(events).toContain('state-loaded');
    expect(events).toContain('preserved-worktrees-changed');
    expect(mocks.merge.onChange).toHaveBeenCalledTimes(1);
  });

  // Regression guard for the "warning disappears on restart" bug. At app
  // startup, initWorktreeMergeIndicator() runs BEFORE appState.load()
  // resolves (see renderer/index.ts), so the first getPreservedWorktrees()
  // call sees an empty list. If the indicator only subscribes to
  // 'preserved-worktrees-changed', nothing wakes it up after state loads
  // and persisted conflicts stay hidden. The fix: also subscribe to
  // 'state-loaded'. This test pins that.
  it('re-reads preserved worktrees when state-loaded fires', () => {
    initWorktreeMergeIndicator();
    const callsAfterInit = mocks.appState.getPreservedWorktrees.mock.calls.length;
    expect(callsAfterInit).toBeGreaterThan(0);

    // Simulate persisted state arriving after init.
    mocks.preserved.push(preservedRecord());
    emit('state-loaded');

    expect(mocks.appState.getPreservedWorktrees.mock.calls.length)
      .toBeGreaterThan(callsAfterInit);
  });

  it('re-reads preserved worktrees when preserved-worktrees-changed fires', () => {
    initWorktreeMergeIndicator();
    const callsAfterInit = mocks.appState.getPreservedWorktrees.mock.calls.length;

    mocks.preserved.push(preservedRecord());
    emit('preserved-worktrees-changed');

    expect(mocks.appState.getPreservedWorktrees.mock.calls.length)
      .toBeGreaterThan(callsAfterInit);
  });

  it('subscribes to project-changed so it re-renders on project switch', () => {
    initWorktreeMergeIndicator();
    expect(mocks.handlers['project-changed']?.length).toBe(1);

    // Flipping the active project and firing project-changed should wake
    // the indicator up, which re-reads preserved worktrees.
    const callsAfterInit = mocks.appState.getPreservedWorktrees.mock.calls.length;
    mocks.appState.activeProjectId = 'p2';
    mocks.appState.projects = [
      { id: 'p2', sessions: [], recentlyClosedTabs: [] },
    ];
    emit('project-changed');

    expect(mocks.appState.getPreservedWorktrees.mock.calls.length)
      .toBeGreaterThan(callsAfterInit);
  });
});

describe('getPending', () => {
  // Pending rows should only come from recently-closed-tab snapshots. A
  // live open session with worktree fields is "in use", not "pending" —
  // the user can merge it via the tab right-click context menu, but it
  // must never appear in the indicator's Pending group.
  it('excludes live open sessions — only closed-tab snapshots appear', () => {
    mocks.appState.projects = [{
      id: 'p1',
      path: '/proj',
      sessions: [{
        id: 'live-1',
        name: 'live feature',
        providerId: 'claude',
        worktreePath: '/proj/.vibeyard-worktrees/live-1',
        worktreeBranch: 'vibeyard/live-1-feat',
        worktreeBaseBranch: 'main',
      }],
      recentlyClosedTabs: [{
        session: {
          id: 'closed-1',
          name: 'closed feature',
          providerId: 'claude',
          worktreePath: '/proj/.vibeyard-worktrees/closed-1',
          worktreeBranch: 'vibeyard/closed-1-feat',
          worktreeBaseBranch: 'main',
        },
      }],
    }];

    const pending = getPending();
    expect(pending).toHaveLength(1);
    expect(pending[0].sessionId).toBe('closed-1');
    expect(pending[0].sessionName).toBe('closed feature');
  });

  it('returns empty when there is no active project', () => {
    mocks.appState.activeProjectId = null;
    expect(getPending()).toEqual([]);
  });

  it('skips snapshots without worktree fields', () => {
    mocks.appState.projects = [{
      id: 'p1',
      path: '/proj',
      sessions: [],
      recentlyClosedTabs: [
        { session: { id: 'no-wt', name: 'plain', providerId: 'claude' } },
        {
          session: {
            id: 'has-wt',
            name: 'has worktree',
            providerId: 'claude',
            worktreePath: '/proj/.vibeyard-worktrees/has-wt',
            worktreeBranch: 'vibeyard/has-wt',
            worktreeBaseBranch: 'main',
          },
        },
      ],
    }];

    const pending = getPending();
    expect(pending).toHaveLength(1);
    expect(pending[0].sessionId).toBe('has-wt');
  });

  it('dedupes snapshots already tracked as preserved or in-flight', () => {
    mocks.appState.projects = [{
      id: 'p1',
      path: '/proj',
      sessions: [],
      recentlyClosedTabs: [
        {
          session: {
            id: 'dup',
            name: 'already preserved',
            providerId: 'claude',
            worktreePath: '/proj/.vibeyard-worktrees/dup',
            worktreeBranch: 'vibeyard/dup',
            worktreeBaseBranch: 'main',
          },
        },
      ],
    }];
    mocks.preserved.push(preservedRecord({ sessionId: 'dup' }));

    expect(getPending()).toEqual([]);
  });
});

describe('_resetForTesting', () => {
  it('unsubscribes the state-loaded listener so a second init does not double-fire', () => {
    initWorktreeMergeIndicator();
    expect(mocks.handlers['state-loaded']?.length).toBe(1);

    _resetForTesting();
    expect(mocks.handlers['state-loaded']?.length ?? 0).toBe(0);
  });

  it('unsubscribes the preserved-worktrees-changed listener', () => {
    initWorktreeMergeIndicator();
    expect(mocks.handlers['preserved-worktrees-changed']?.length).toBe(1);

    _resetForTesting();
    expect(mocks.handlers['preserved-worktrees-changed']?.length ?? 0).toBe(0);
  });
});
