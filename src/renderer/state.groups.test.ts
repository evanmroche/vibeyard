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
import {
  mockLoad,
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

describe('tab groups', () => {
  describe('addProject', () => {
    it('creates a default group containing no sessions', () => {
      const project = addProject();
      expect(project.groups).toHaveLength(1);
      expect(project.activeGroupId).toBe(project.groups[0].id);
      expect(project.groups[0].sessionIds).toEqual([]);
      expect(project.groups[0].layoutMode).toBe('swarm');
    });

    it('new sessions land in the active group', () => {
      const { project, sessions } = addProjectWithSessions(3);
      const group = project.groups[0];
      expect(group.sessionIds).toEqual(sessions.map(s => s.id));
      expect(group.activeSessionId).toBe(sessions[2].id);
    });
  });

  describe('addGroup', () => {
    it('creates an empty group and activates it', () => {
      const { project } = addProjectWithSessions(2);
      const newGroup = appState.addGroup(project.id)!;
      expect(newGroup).toBeDefined();
      expect(project.groups).toHaveLength(2);
      expect(project.activeGroupId).toBe(newGroup.id);
      expect(newGroup.sessionIds).toEqual([]);
      // Project-level layout/activeSessionId mirror the new empty group
      expect(project.activeSessionId).toBeNull();
      expect(project.layout.splitPanes).toEqual([]);
    });

    it('emits group-added and active-group-changed', () => {
      const project = addProject();
      const addedCb = vi.fn();
      const activeCb = vi.fn();
      appState.on('group-added', addedCb);
      appState.on('active-group-changed', activeCb);
      appState.addGroup(project.id);
      expect(addedCb).toHaveBeenCalledTimes(1);
      expect(activeCb).toHaveBeenCalledTimes(1);
    });
  });

  describe('setActiveGroup', () => {
    it('swaps project.layout and activeSessionId to match new group', () => {
      const { project, sessions } = addProjectWithSessions(2);
      const groupA = project.groups[0];
      const groupB = appState.addGroup(project.id)!;
      // In groupB now, empty
      expect(project.activeSessionId).toBeNull();
      // Switch back to groupA
      appState.setActiveGroup(project.id, groupA.id);
      expect(project.activeGroupId).toBe(groupA.id);
      expect(project.activeSessionId).toBe(sessions[1].id);
      expect(project.layout.splitPanes.length).toBe(2);
      // Switch to empty groupB again
      appState.setActiveGroup(project.id, groupB.id);
      expect(project.activeGroupId).toBe(groupB.id);
      expect(project.activeSessionId).toBeNull();
    });

    it('no-op when already active', () => {
      const { project } = addProjectWithSessions(1);
      const groupId = project.groups[0].id;
      const cb = vi.fn();
      appState.on('active-group-changed', cb);
      appState.setActiveGroup(project.id, groupId);
      expect(cb).not.toHaveBeenCalled();
    });
  });

  describe('removeGroup', () => {
    it('refuses to remove the last group', () => {
      const { project } = addProjectWithSessions(2);
      appState.removeGroup(project.id, project.groups[0].id);
      expect(project.groups).toHaveLength(1);
    });

    it('closes sessions inside the group', () => {
      const { project, sessions } = addProjectWithSessions(2);
      const groupB = appState.addGroup(project.id)!;
      // Move a session into groupB
      appState.moveSessionToGroup(project.id, sessions[1].id, groupB.id);
      expect(groupB.sessionIds).toEqual([sessions[1].id]);
      expect(project.sessions).toHaveLength(2);
      // Now remove groupB
      appState.removeGroup(project.id, groupB.id);
      expect(project.groups).toHaveLength(1);
      expect(project.sessions).toHaveLength(1);
      expect(project.sessions[0].id).toBe(sessions[0].id);
    });
  });

  describe('moveSessionToGroup', () => {
    it('moves session between groups and updates activeSessionId', () => {
      const { project, sessions } = addProjectWithSessions(3);
      const groupA = project.groups[0];
      const groupB = appState.addGroup(project.id)!;
      // Switch back to A, then move sessions[1] to B
      appState.setActiveGroup(project.id, groupA.id);
      appState.moveSessionToGroup(project.id, sessions[1].id, groupB.id);
      expect(groupA.sessionIds).toEqual([sessions[0].id, sessions[2].id]);
      expect(groupB.sessionIds).toEqual([sessions[1].id]);
      expect(groupB.activeSessionId).toBe(sessions[1].id);
    });

    it('no-op when target === source', () => {
      const { project, sessions } = addProjectWithSessions(2);
      appState.moveSessionToGroup(project.id, sessions[0].id, project.groups[0].id);
      expect(project.groups[0].sessionIds).toEqual(sessions.map(s => s.id));
    });
  });

  describe('moveSessionToNewGroup', () => {
    it('creates a new group with the session and activates it', () => {
      const { project, sessions } = addProjectWithSessions(3);
      appState.moveSessionToNewGroup(project.id, sessions[1].id);
      expect(project.groups).toHaveLength(2);
      const newGroup = project.groups[1];
      expect(newGroup.sessionIds).toEqual([sessions[1].id]);
      expect(project.activeGroupId).toBe(newGroup.id);
      expect(project.activeSessionId).toBe(sessions[1].id);
      // Source group no longer contains it
      expect(project.groups[0].sessionIds).toEqual([sessions[0].id, sessions[2].id]);
    });

    it('refuses when source is the only group AND has only one session', () => {
      const { project, sessions } = addProjectWithSessions(1);
      appState.moveSessionToNewGroup(project.id, sessions[0].id);
      expect(project.groups).toHaveLength(1);
    });
  });

  describe('renameGroup / deriveGroupName', () => {
    it('auto-derives "N agents" for all-CLI groups', () => {
      const { project } = addProjectWithSessions(4);
      const name = appState.deriveGroupName(project.id, project.groups[0].id);
      expect(name).toBe('4 agents');
    });

    it('auto-derives "Empty" for an empty group', () => {
      const project = addProject();
      const group = appState.addGroup(project.id)!;
      expect(appState.deriveGroupName(project.id, group.id)).toBe('Empty');
    });

    it('user override wins over auto-derivation', () => {
      const { project } = addProjectWithSessions(3);
      const id = project.groups[0].id;
      appState.renameGroup(project.id, id, 'Backend');
      expect(appState.deriveGroupName(project.id, id)).toBe('Backend');
    });

    it('empty string rename clears the override', () => {
      const { project } = addProjectWithSessions(3);
      const id = project.groups[0].id;
      appState.renameGroup(project.id, id, 'Backend');
      appState.renameGroup(project.id, id, '   ');
      expect(appState.deriveGroupName(project.id, id)).toBe('3 agents');
    });
  });

  describe('cycleGroup', () => {
    it('wraps through multiple groups', () => {
      const { project } = addProjectWithSessions(1);
      appState.addGroup(project.id);
      appState.addGroup(project.id);
      const groups = [...project.groups];
      // Currently active: groups[2] (the last-added)
      expect(project.activeGroupId).toBe(groups[2].id);
      appState.cycleGroup(1);
      expect(project.activeGroupId).toBe(groups[0].id);
      appState.cycleGroup(1);
      expect(project.activeGroupId).toBe(groups[1].id);
      appState.cycleGroup(-1);
      expect(project.activeGroupId).toBe(groups[0].id);
    });

    it('no-op when only one group exists', () => {
      addProjectWithSessions(2);
      const cb = vi.fn();
      appState.on('active-group-changed', cb);
      appState.cycleGroup(1);
      expect(cb).not.toHaveBeenCalled();
    });
  });

  describe('migration', () => {
    it('wraps a legacy project (no groups) into a default group', async () => {
      const persisted = {
        version: 1,
        projects: [
          {
            id: 'p1',
            name: 'Legacy',
            path: '/legacy',
            sessions: [
              { id: 's1', name: 'S1', cliSessionId: null, createdAt: '2024-01-01T00:00:00Z' },
              { id: 's2', name: 'S2', cliSessionId: null, createdAt: '2024-01-01T00:00:00Z' },
            ],
            activeSessionId: 's1',
            layout: { mode: 'tabs' as const, splitPanes: [], splitDirection: 'horizontal' as const },
          },
        ],
        activeProjectId: 'p1',
        preferences: {},
      };
      mockLoad.mockResolvedValue(persisted);
      await appState.load();

      const project = appState.activeProject!;
      expect(project.groups).toHaveLength(1);
      expect(project.activeGroupId).toBe(project.groups[0].id);
      expect(project.groups[0].sessionIds).toEqual(['s1', 's2']);
      expect(project.groups[0].layoutMode).toBe('tabs');
      expect(project.groups[0].activeSessionId).toBe('s1');
    });

    it('heals orphan sessions (not in any group) into the first group', async () => {
      const persisted = {
        version: 1,
        projects: [
          {
            id: 'p1',
            name: 'Test',
            path: '/test',
            sessions: [
              { id: 's1', name: 'S1', cliSessionId: null, createdAt: '2024-01-01T00:00:00Z' },
              { id: 's2', name: 'S2', cliSessionId: null, createdAt: '2024-01-01T00:00:00Z' },
              { id: 's3', name: 'S3', cliSessionId: null, createdAt: '2024-01-01T00:00:00Z' }, // orphan
            ],
            activeSessionId: 's1',
            layout: { mode: 'swarm' as const, splitPanes: [], splitDirection: 'horizontal' as const },
            groups: [
              {
                id: 'g1',
                sessionIds: ['s1', 's2'], // missing s3
                layoutMode: 'swarm' as const,
                splitDirection: 'horizontal' as const,
                activeSessionId: 's1',
              },
            ],
            activeGroupId: 'g1',
          },
        ],
        activeProjectId: 'p1',
        preferences: {},
      };
      mockLoad.mockResolvedValue(persisted);
      await appState.load();

      const project = appState.activeProject!;
      expect(project.groups).toHaveLength(1);
      expect(project.groups[0].sessionIds).toEqual(['s1', 's2', 's3']);
    });

    it('dedupes session ids appearing in multiple groups (first wins)', async () => {
      const persisted = {
        version: 1,
        projects: [
          {
            id: 'p1',
            name: 'Test',
            path: '/test',
            sessions: [
              { id: 's1', name: 'S1', cliSessionId: null, createdAt: '2024-01-01T00:00:00Z' },
            ],
            activeSessionId: 's1',
            layout: { mode: 'swarm' as const, splitPanes: [], splitDirection: 'horizontal' as const },
            groups: [
              { id: 'g1', sessionIds: ['s1'], layoutMode: 'swarm' as const, splitDirection: 'horizontal' as const, activeSessionId: 's1' },
              { id: 'g2', sessionIds: ['s1'], layoutMode: 'tabs' as const, splitDirection: 'horizontal' as const, activeSessionId: 's1' },
            ],
            activeGroupId: 'g1',
          },
        ],
        activeProjectId: 'p1',
        preferences: {},
      };
      mockLoad.mockResolvedValue(persisted);
      await appState.load();

      const project = appState.activeProject!;
      expect(project.groups[0].sessionIds).toEqual(['s1']);
      expect(project.groups[1].sessionIds).toEqual([]);
    });

    it('resets stale activeGroupId to the first group', async () => {
      const persisted = {
        version: 1,
        projects: [
          {
            id: 'p1',
            name: 'Test',
            path: '/test',
            sessions: [],
            activeSessionId: null,
            layout: { mode: 'swarm' as const, splitPanes: [], splitDirection: 'horizontal' as const },
            groups: [
              { id: 'g1', sessionIds: [], layoutMode: 'swarm' as const, splitDirection: 'horizontal' as const, activeSessionId: null },
            ],
            activeGroupId: 'nonexistent',
          },
        ],
        activeProjectId: 'p1',
        preferences: {},
      };
      mockLoad.mockResolvedValue(persisted);
      await appState.load();

      const project = appState.activeProject!;
      expect(project.activeGroupId).toBe('g1');
    });
  });

  describe('removeSession with groups', () => {
    it('removes session from its containing group', () => {
      const { project, sessions } = addProjectWithSessions(3);
      const groupB = appState.addGroup(project.id)!;
      appState.moveSessionToGroup(project.id, sessions[1].id, groupB.id);
      // Active group is now groupB (new group is activated on creation)
      appState.removeSession(project.id, sessions[1].id);
      expect(groupB.sessionIds).toEqual([]);
      expect(project.sessions).toHaveLength(2);
      expect(project.groups[0].sessionIds).toEqual([sessions[0].id, sessions[2].id]);
    });
  });
});
