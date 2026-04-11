import { describe, it, expect, vi, beforeAll } from 'vitest';
import type { Preferences } from '../../shared/types.js';

vi.mock('../state.js', () => ({
  appState: { on: vi.fn(), preferences: {}, activeProject: null },
  MAX_SESSION_NAME_LENGTH: 60,
}));
vi.mock('./modal.js', () => ({ showModal: vi.fn(), closeModal: vi.fn(), setModalError: vi.fn() }));
vi.mock('../session-activity.js', () => ({ onChange: vi.fn(), getStatus: vi.fn(() => 'idle') }));
vi.mock('../git-status.js', () => ({
  onChange: vi.fn(), getGitStatus: vi.fn(), getActiveGitPath: vi.fn(), refreshGitStatus: vi.fn(),
}));
vi.mock('../session-unread.js', () => ({ isUnread: vi.fn(() => false), onChange: vi.fn() }));
vi.mock('./help-dialog.js', () => ({ showHelpDialog: vi.fn() }));
vi.mock('./share-dialog.js', () => ({ showShareDialog: vi.fn() }));
vi.mock('./join-dialog.js', () => ({ showJoinDialog: vi.fn() }));
vi.mock('../sharing/peer-host.js', () => ({ isSharing: vi.fn(() => false) }));
vi.mock('../sharing/share-manager.js', () => ({ endShare: vi.fn(), onShareChange: vi.fn() }));
vi.mock('./session-inspector.js', () => ({
  openInspector: vi.fn(), isInspectorOpen: vi.fn(() => false),
  getInspectedSessionId: vi.fn(), closeInspector: vi.fn(),
}));
vi.mock('../provider-availability.js', () => ({
  loadProviderAvailability: vi.fn(() => Promise.resolve()),
  hasMultipleAvailableProviders: vi.fn(() => false),
  getProviderAvailabilitySnapshot: vi.fn(() => null),
  getProviderCapabilities: vi.fn(() => ({})),
}));
vi.mock('./worktree-merge-indicator.js', () => ({ initWorktreeMergeIndicator: vi.fn() }));

// tab-bar.ts reads DOM at module load via document.getElementById() — stub
// the elements so the import doesn't crash under jsdom-free test runs.
// vi.stubGlobal is NOT hoisted, so we stub before the dynamic import below.
vi.stubGlobal('document', {
  getElementById: () => ({
    addEventListener: () => {},
    classList: { toggle: () => {}, add: () => {}, remove: () => {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: () => {},
    innerHTML: '',
    style: {},
  }),
  addEventListener: () => {},
  createElement: () => ({
    className: '',
    style: {},
    classList: { add: () => {}, remove: () => {}, toggle: () => {} },
    addEventListener: () => {},
    appendChild: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  }),
});

let computeTopbarVisibility: (items: Preferences['topbarItems'] | undefined) => Record<string, boolean>;
let tabIdFromEventTarget: (target: Element) => string | null;

beforeAll(async () => {
  const mod = await import('./tab-bar.js');
  computeTopbarVisibility = mod.computeTopbarVisibility;
  tabIdFromEventTarget = mod.tabIdFromEventTarget;
});

/**
 * Builds a minimal Element-shaped fake whose `closest()` returns a
 * pre-computed value per selector. Vitest runs under `environment: 'node'`
 * so there's no real DOM; faking `closest()` is enough for this helper.
 */
function makeTarget(closestMap: Record<string, unknown>): Element {
  return {
    closest: (sel: string) => closestMap[sel] ?? null,
  } as unknown as Element;
}

describe('computeTopbarVisibility', () => {
  it('returns all-visible when items is undefined', () => {
    const vis = computeTopbarVisibility(undefined);
    expect(vis).toEqual({
      'git-status': true,
      'btn-sync-repo': true,
      'btn-help': true,
      'btn-usage-stats': true,
      'btn-toggle-terminal': true,
      'btn-add-mcp-inspector': true,
      'btn-toggle-swarm': true,
      'btn-add-session': true,
    });
  });

  it('maps each pref key to the correct element id', () => {
    const vis = computeTopbarVisibility({
      gitStatus: false,
      syncRepo: true,
      help: true,
      usageStats: false,
      toggleTerminal: true,
      mcpInspector: false,
      toggleSwarm: true,
      newSession: false,
    });
    expect(vis['git-status']).toBe(false);
    expect(vis['btn-sync-repo']).toBe(true);
    expect(vis['btn-help']).toBe(true);
    expect(vis['btn-usage-stats']).toBe(false);
    expect(vis['btn-toggle-terminal']).toBe(true);
    expect(vis['btn-add-mcp-inspector']).toBe(false);
    expect(vis['btn-toggle-swarm']).toBe(true);
    expect(vis['btn-add-session']).toBe(false);
  });

  it('falls back to true for missing individual keys', () => {
    // Partial object — simulates forward-compat with an older persisted state.
    const vis = computeTopbarVisibility({ gitStatus: false });
    expect(vis['git-status']).toBe(false);
    expect(vis['btn-help']).toBe(true);
    expect(vis['btn-add-session']).toBe(true);
  });
});

describe('tabIdFromEventTarget', () => {
  it('returns the session id when the target is inside a .tab-item', () => {
    const tab = { dataset: { sessionId: 's123' } };
    const target = makeTarget({ '.tab-item': tab });
    expect(tabIdFromEventTarget(target)).toBe('s123');
  });

  it('returns null when the click lands on the close button', () => {
    const tab = { dataset: { sessionId: 's123' } };
    const target = makeTarget({ '.tab-close': {}, '.tab-item': tab });
    expect(tabIdFromEventTarget(target)).toBeNull();
  });

  it('returns null when the click lands on the rename input', () => {
    const tab = { dataset: { sessionId: 's123' } };
    const target = makeTarget({ '.tab-name input': {}, '.tab-item': tab });
    expect(tabIdFromEventTarget(target)).toBeNull();
  });

  it('returns null when the pointer is not over any tab', () => {
    expect(tabIdFromEventTarget(makeTarget({}))).toBeNull();
  });

  it('returns null when the matched tab has no session id', () => {
    const tab = { dataset: {} };
    const target = makeTarget({ '.tab-item': tab });
    expect(tabIdFromEventTarget(target)).toBeNull();
  });
});
