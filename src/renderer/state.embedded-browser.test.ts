import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./session-cost.js', () => ({
  getCost: vi.fn().mockReturnValue(null),
  restoreCost: vi.fn(),
}));

vi.mock('./session-context.js', () => ({
  restoreContext: vi.fn(),
}));

import { appState, _resetForTesting } from './state';
import type { SessionRecord } from '../shared/types.js';
import { mockLoad, resetUuidCounter, addProject } from './state.test-helpers';

beforeEach(() => {
  vi.clearAllMocks();
  resetUuidCounter();
  _resetForTesting();
});

function addWorktreeSession(projectId: string, name = 'CLI'): SessionRecord {
  const session = appState.addSession(projectId, name)!;
  const p = appState.projects.find((q) => q.id === projectId)!;
  const s = p.sessions.find((q) => q.id === session.id)!;
  s.worktreePath = '/proj/.vibeyard-worktrees/wt1';
  s.worktreeBranch = 'vibeyard/cli-test';
  s.worktreeBaseBranch = 'main';
  return s;
}

describe('setDetectedDevServerUrl() — auto-create embedded browser', () => {
  it('creates a hidden linked browser session for a worktree CLI session', () => {
    const project = addProject();
    const cli = addWorktreeSession(project.id);

    appState.setDetectedDevServerUrl(cli.id, 'http://localhost:3000');

    const p = appState.projects.find((q) => q.id === project.id)!;
    const linked = p.sessions.find(
      (s) => s.type === 'browser-tab' && s.linkedCliSessionId === cli.id,
    );
    expect(linked).toBeDefined();
    expect(linked!.hiddenFromTabBar).toBe(true);
    expect(linked!.browserTabUrl).toBe('http://localhost:3000');
  });

  it('does not create a hidden browser when worktreeAutoOpenBrowser is false', () => {
    const project = addProject();
    appState.setPreference('worktreeAutoOpenBrowser', false);
    const cli = addWorktreeSession(project.id);

    appState.setDetectedDevServerUrl(cli.id, 'http://localhost:3000');

    const p = appState.projects.find((q) => q.id === project.id)!;
    expect(p.sessions.some((s) => s.type === 'browser-tab')).toBe(false);
  });

  it('does not activate or steal focus when the hidden browser is created', () => {
    const project = addProject();
    const cli = addWorktreeSession(project.id);
    const priorActive = project.activeSessionId;

    appState.setDetectedDevServerUrl(cli.id, 'http://localhost:3000');

    const p = appState.projects.find((q) => q.id === project.id)!;
    expect(p.activeSessionId).toBe(priorActive);
  });
});

describe('removeSession() — cascade-removes hidden linked browser', () => {
  it('removing the CLI session also removes its hidden linked browser sibling', () => {
    const project = addProject();
    const cli = addWorktreeSession(project.id);
    appState.setDetectedDevServerUrl(cli.id, 'http://localhost:3000');
    const p = appState.projects.find((q) => q.id === project.id)!;
    const hidden = p.sessions.find((s) => s.hiddenFromTabBar);
    expect(hidden).toBeDefined();

    appState.removeSession(project.id, cli.id);

    const p2 = appState.projects.find((q) => q.id === project.id)!;
    expect(p2.sessions.find((s) => s.id === cli.id)).toBeUndefined();
    expect(p2.sessions.find((s) => s.id === hidden!.id)).toBeUndefined();
  });

  it('removing the CLI session only unlinks visible (user-created) browser-tab siblings', () => {
    const project = addProject();
    const cli = appState.addSession(project.id, 'CLI')!;
    // Manual browser-tab — not hidden, not auto-created.
    const manual = appState.addBrowserTabSession(project.id, 'http://example.com')!;
    // Link it by hand to simulate a user-linked tab.
    const p = appState.projects.find((q) => q.id === project.id)!;
    p.sessions.find((s) => s.id === manual.id)!.linkedCliSessionId = cli.id;

    appState.removeSession(project.id, cli.id);

    const p2 = appState.projects.find((q) => q.id === project.id)!;
    const stillThere = p2.sessions.find((s) => s.id === manual.id);
    expect(stillThere).toBeDefined();
    expect(stillThere!.linkedCliSessionId).toBeUndefined();
  });

  it('active-session fallback skips hidden sessions', () => {
    const project = addProject();
    const a = appState.addSession(project.id, 'A')!;
    const cli = addWorktreeSession(project.id, 'CLI');
    appState.setDetectedDevServerUrl(cli.id, 'http://localhost:3000');

    // Hidden browser was appended after CLI at the end of the array. Close
    // the CLI while it's active and ensure fallback lands on A, not the
    // hidden browser that sits at index 1 after the splice.
    appState.setActiveSession(project.id, cli.id);
    appState.removeSession(project.id, cli.id);

    const p = appState.projects.find((q) => q.id === project.id)!;
    expect(p.activeSessionId).toBe(a.id);
  });
});

describe('migrateLoadedState() — embedded browser', () => {
  it('hides pre-upgrade linked browser-tab sessions on load', async () => {
    mockLoad.mockResolvedValue({
      version: 1,
      projects: [
        {
          id: 'p1',
          name: 'Project',
          path: '/proj',
          sessions: [
            { id: 'cli-1', name: 'CLI', cliSessionId: null, createdAt: '2026-01-01T00:00:00.000Z' },
            {
              id: 'br-1',
              name: 'Browser: CLI',
              type: 'browser-tab',
              linkedCliSessionId: 'cli-1',
              browserTabUrl: 'http://localhost:3000',
              cliSessionId: null,
              createdAt: '2026-01-01T00:01:00.000Z',
            },
          ],
          activeSessionId: 'br-1',
          layout: { mode: 'tabs', splitPanes: ['br-1', 'cli-1'], splitDirection: 'horizontal' },
        },
      ],
      activeProjectId: 'p1',
      preferences: {},
    });

    await appState.load();

    const project = appState.projects.find((p) => p.id === 'p1')!;
    const br = project.sessions.find((s) => s.id === 'br-1')!;
    expect(br.hiddenFromTabBar).toBe(true);
    // activeSessionId was pointing at the now-hidden browser; should redirect to its linked CLI.
    expect(project.activeSessionId).toBe('cli-1');
    // splitPanes should no longer contain the hidden session.
    expect(project.layout.splitPanes).toEqual(['cli-1']);
  });

  it('leaves unlinked (user-created) browser-tabs visible', async () => {
    mockLoad.mockResolvedValue({
      version: 1,
      projects: [
        {
          id: 'p1',
          name: 'Project',
          path: '/proj',
          sessions: [
            {
              id: 'br-user',
              name: 'Docs',
              type: 'browser-tab',
              browserTabUrl: 'https://example.com',
              cliSessionId: null,
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          ],
          activeSessionId: 'br-user',
          layout: { mode: 'tabs', splitPanes: [], splitDirection: 'horizontal' },
        },
      ],
      activeProjectId: 'p1',
      preferences: {},
    });

    await appState.load();

    const project = appState.projects.find((p) => p.id === 'p1')!;
    expect(project.sessions[0].hiddenFromTabBar).toBeUndefined();
    expect(project.activeSessionId).toBe('br-user');
  });
});
