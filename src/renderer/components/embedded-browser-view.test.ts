import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../session-cost.js', () => ({
  getCost: vi.fn().mockReturnValue(null),
  restoreCost: vi.fn(),
}));

vi.mock('../session-context.js', () => ({
  restoreContext: vi.fn(),
}));

import { appState, _resetForTesting } from '../state';
import {
  isBrowserViewActive,
  toggleBrowserView,
  clearBrowserView,
  findLinkedHiddenBrowser,
  _resetForTesting as resetEmbedded,
} from './embedded-browser-view';
import type { SessionRecord } from '../../shared/types.js';
import {
  mockLoad as _mockLoad,
  mockSave as _mockSave,
  resetUuidCounter,
  addProject,
} from '../state.test-helpers';

// Keep helper imports alive for tree-shaking (test-helpers stubs globals on import).
void _mockLoad;
void _mockSave;

beforeEach(() => {
  vi.clearAllMocks();
  resetUuidCounter();
  _resetForTesting();
  resetEmbedded();
});

function makeWorktreeSessionWithDetectedUrl(): { projectId: string; cliId: string } {
  const project = addProject();
  const cli = appState.addSession(project.id, 'CLI')!;
  const p = appState.projects.find((q) => q.id === project.id)!;
  const s = p.sessions.find((q) => q.id === cli.id)! as SessionRecord;
  s.worktreePath = '/proj/.vibeyard-worktrees/wt1';
  s.worktreeBranch = 'vibeyard/cli-test';
  s.worktreeBaseBranch = 'main';
  appState.setDetectedDevServerUrl(cli.id, 'http://localhost:3000');
  return { projectId: project.id, cliId: cli.id };
}

describe('embedded-browser-view', () => {
  it('starts with all sessions inactive', () => {
    expect(isBrowserViewActive('any-id')).toBe(false);
  });

  it('toggleBrowserView flips the active flag on and off', () => {
    const { projectId, cliId } = makeWorktreeSessionWithDetectedUrl();

    toggleBrowserView(projectId, cliId);
    expect(isBrowserViewActive(cliId)).toBe(true);

    toggleBrowserView(projectId, cliId);
    expect(isBrowserViewActive(cliId)).toBe(false);
  });

  it('toggleBrowserView is a no-op when no hidden linked browser exists', () => {
    const project = addProject();
    const cli = appState.addSession(project.id, 'CLI')!;
    // No setDetectedDevServerUrl call — no hidden browser sibling exists.

    toggleBrowserView(project.id, cli.id);
    expect(isBrowserViewActive(cli.id)).toBe(false);
  });

  it('clearBrowserView resets the active flag', () => {
    const { projectId, cliId } = makeWorktreeSessionWithDetectedUrl();
    toggleBrowserView(projectId, cliId);
    expect(isBrowserViewActive(cliId)).toBe(true);

    clearBrowserView(cliId);
    expect(isBrowserViewActive(cliId)).toBe(false);
  });

  it('findLinkedHiddenBrowser returns only hidden sessions linked to the CLI id', () => {
    const { projectId, cliId } = makeWorktreeSessionWithDetectedUrl();
    const project = appState.projects.find((p) => p.id === projectId)!;

    const linked = findLinkedHiddenBrowser(project, cliId);
    expect(linked).toBeDefined();
    expect(linked!.hiddenFromTabBar).toBe(true);
    expect(linked!.linkedCliSessionId).toBe(cliId);
  });

  it('toggleBrowserView emits session-changed so layout + tab-bar re-render', () => {
    const { projectId, cliId } = makeWorktreeSessionWithDetectedUrl();
    const spy = vi.fn();
    appState.on('session-changed', spy);

    toggleBrowserView(projectId, cliId);
    expect(spy).toHaveBeenCalled();
  });
});
