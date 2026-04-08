import type { StateContext } from './defaults.js';
import { getActiveGroup, rebuildActiveSplitPanes } from './groups.js';

/**
 * All layout / navigation operations are scoped to the currently active group.
 * The active group's `layoutMode` / `splitDirection` / `activeSessionId` are
 * mirrored onto the project-level `layout` / `activeSessionId` fields so
 * existing consumers keep working without change.
 */

export function toggleSwarmImpl(ctx: StateContext): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project) return;

  const group = getActiveGroup(project);

  if (project.layout.mode === 'swarm') {
    project.layout.mode = 'tabs';
    group.layoutMode = 'tabs';
    // Keep splitPanes as-is so order is preserved when switching back
  } else {
    project.layout.mode = 'swarm';
    group.layoutMode = 'swarm';
    // Rebuild the swarm grid from the active group's CLI sessions.
    rebuildActiveSplitPanes(project);
  }
  ctx.persist();
  ctx.emit('layout-changed');
}

export function cycleSessionImpl(ctx: StateContext, direction: 1 | -1): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project) return;
  const group = getActiveGroup(project);
  if (group.sessionIds.length === 0) return;
  const idx = group.sessionIds.indexOf(project.activeSessionId ?? '');
  const base = idx === -1 ? 0 : idx;
  const next = (base + direction + group.sessionIds.length) % group.sessionIds.length;
  project.activeSessionId = group.sessionIds[next];
  group.activeSessionId = project.activeSessionId;
  ctx.pushNav(project.activeSessionId);
  ctx.persist();
  ctx.emit('session-changed');
}

export function gotoSessionImpl(ctx: StateContext, index: number): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project) return;
  const group = getActiveGroup(project);
  if (index >= group.sessionIds.length) return;
  project.activeSessionId = group.sessionIds[index];
  group.activeSessionId = project.activeSessionId;
  ctx.pushNav(project.activeSessionId);
  ctx.persist();
  ctx.emit('session-changed');
}

export function reorderSessionImpl(ctx: StateContext, projectId: string, sessionId: string, toIndex: number): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;

  // Reorder within the session's containing group (by default the active one).
  const group = project.groups.find((g) => g.sessionIds.includes(sessionId));
  if (!group) return;

  const fromIndex = group.sessionIds.indexOf(sessionId);
  if (fromIndex === -1 || fromIndex === toIndex) return;
  const [moved] = group.sessionIds.splice(fromIndex, 1);
  group.sessionIds.splice(toIndex, 0, moved);

  // Keep `project.sessions` order consistent with the flattened group order.
  // This only matters for single-group projects (tab-bar / consumers that
  // iterate `project.sessions` directly).
  const orderedIds = project.groups.flatMap((g) => g.sessionIds);
  project.sessions.sort((a, b) => orderedIds.indexOf(a.id) - orderedIds.indexOf(b.id));

  // Keep splitPanes in sync with group order
  if (project.layout.splitPanes.length > 0) {
    rebuildActiveSplitPanes(project);
  }
  ctx.persist();
  ctx.emit('session-changed');
}
