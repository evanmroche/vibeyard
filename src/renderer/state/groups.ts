import type { ProjectRecord, SessionGroup, SessionRecord } from '../../shared/types.js';

/**
 * Group helpers. Every project has at least one group (enforced by
 * `ensureDefaultGroup` in migrations). These helpers keep the group data
 * structures in sync as sessions are added, removed, moved, or the group
 * itself is mutated.
 *
 * Invariant: every session ID in `project.sessions` belongs to exactly one
 * group's `sessionIds` at all times.
 *
 * Active-group mirroring: while a group is active, the project-level
 * `layout.mode`, `layout.splitDirection`, and `activeSessionId` fields are
 * kept in lockstep with the active group's fields. Existing consumers that
 * read `project.layout.*` / `project.activeSessionId` continue to work
 * without any refactor.
 */

export function createDefaultGroup(mode: ProjectRecord['layout']['mode'] = 'tabs'): SessionGroup {
  return {
    id: crypto.randomUUID(),
    sessionIds: [],
    layoutMode: mode,
    splitDirection: 'horizontal',
    activeSessionId: null,
  };
}

/** Look up the active group. Falls back to the first group if the stored ID is stale. */
export function getActiveGroup(project: ProjectRecord): SessionGroup {
  return project.groups.find((g) => g.id === project.activeGroupId) ?? project.groups[0];
}

/** Find the group that contains the given session id, or undefined. */
export function findGroupBySession(project: ProjectRecord, sessionId: string): SessionGroup | undefined {
  return project.groups.find((g) => g.sessionIds.includes(sessionId));
}

/** Append a session id to the active group (deduped). */
export function addSessionToActiveGroup(project: ProjectRecord, sessionId: string): void {
  const group = getActiveGroup(project);
  if (!group.sessionIds.includes(sessionId)) {
    group.sessionIds.push(sessionId);
  }
}

/**
 * Remove a session id from whichever group contains it. Picks the "previous"
 * sibling (idx - 1) as the group's new active session — matches the legacy
 * tab-close behavior where closing a middle tab activates the one to its left.
 */
export function removeSessionFromGroups(project: ProjectRecord, sessionId: string): void {
  for (const group of project.groups) {
    const idx = group.sessionIds.indexOf(sessionId);
    if (idx !== -1) {
      group.sessionIds.splice(idx, 1);
      if (group.activeSessionId === sessionId) {
        const newIdx = idx > 0 ? idx - 1 : 0;
        group.activeSessionId = group.sessionIds[newIdx] ?? null;
      }
    }
  }
}

/**
 * Derive a display name for a group. User-overridden `name` wins, otherwise
 * derive from group contents: type-specific singles ("Browser", "File"),
 * homogeneous CLI ("4 agents"), or fallback ("N tabs" / "Empty").
 */
export function deriveGroupName(group: SessionGroup, sessions: SessionRecord[]): string {
  if (group.name) return group.name;

  const resolved = group.sessionIds
    .map((id) => sessions.find((s) => s.id === id))
    .filter((s): s is SessionRecord => s !== undefined);

  if (resolved.length === 0) return 'Empty';

  if (resolved.length === 1) {
    const s = resolved[0];
    switch (s.type) {
      case 'browser-tab': return 'Browser';
      case 'file-reader': return 'File';
      case 'diff-viewer': return 'Diff';
      case 'mcp-inspector': return 'MCP';
      case 'remote-terminal': return 'Remote';
      default: return s.name; // claude / undefined
    }
  }

  const allCli = resolved.every((s) => !s.type || s.type === 'claude');
  if (allCli) return `${resolved.length} agents`;

  const firstType = resolved[0].type;
  const allSameType = resolved.every((s) => s.type === firstType);
  if (allSameType) {
    switch (firstType) {
      case 'browser-tab': return `${resolved.length} browsers`;
      case 'file-reader': return `${resolved.length} files`;
      case 'diff-viewer': return `${resolved.length} diffs`;
      case 'mcp-inspector': return `${resolved.length} MCP`;
      case 'remote-terminal': return `${resolved.length} remotes`;
      default: return `${resolved.length} tabs`;
    }
  }

  return `${resolved.length} tabs`;
}

/**
 * Rebuild `project.layout.splitPanes` from the active group's CLI sessions.
 * The result matches the group's `sessionIds` order (CLI-filtered), so
 * reordering tabs within a group is reflected in the swarm grid order.
 */
export function rebuildActiveSplitPanes(project: ProjectRecord): void {
  const group = getActiveGroup(project);
  project.layout.splitPanes = group.sessionIds.filter((id) => {
    const session = project.sessions.find((s) => s.id === id);
    return session !== undefined && (!session.type || session.type === 'claude');
  });
}

/**
 * Swap the active group out: stash current project-level layout + active
 * session into the old group, load the new group's state into the project.
 * Must be called whenever `activeGroupId` changes.
 */
export function applyActiveGroupChange(project: ProjectRecord, newGroupId: string): void {
  const oldGroup = getActiveGroup(project);
  // Save current state into the outgoing group.
  oldGroup.layoutMode = project.layout.mode;
  oldGroup.splitDirection = project.layout.splitDirection;
  oldGroup.activeSessionId = project.activeSessionId;

  const newGroup = project.groups.find((g) => g.id === newGroupId);
  if (!newGroup) return;

  project.activeGroupId = newGroupId;
  project.layout.mode = newGroup.layoutMode;
  project.layout.splitDirection = newGroup.splitDirection;
  project.activeSessionId = newGroup.activeSessionId;
  rebuildActiveSplitPanes(project);
}
