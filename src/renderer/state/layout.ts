import type { ProjectRecord } from '../../shared/types.js';
import type { StateContext } from './defaults.js';

/**
 * Rebuild `project.layout.splitPanes` from the project's CLI sessions, in
 * `project.sessions` order. Called when toggling into swarm mode and when
 * reorder changes the canonical session order.
 */
function rebuildSplitPanes(project: ProjectRecord): void {
  project.layout.splitPanes = project.sessions
    .filter((s) => !s.type || s.type === 'claude')
    .map((s) => s.id);
}

export function toggleSwarmImpl(ctx: StateContext): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project) return;

  if (project.layout.mode === 'swarm') {
    project.layout.mode = 'tabs';
    // Keep splitPanes as-is so order is preserved when switching back
  } else {
    project.layout.mode = 'swarm';
    rebuildSplitPanes(project);
  }
  ctx.persist();
  ctx.emit('layout-changed');
}

export function cycleSessionImpl(ctx: StateContext, direction: 1 | -1): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project) return;
  if (project.sessions.length === 0) return;
  const ids = project.sessions.map((s) => s.id);
  const idx = ids.indexOf(project.activeSessionId ?? '');
  const base = idx === -1 ? 0 : idx;
  const next = (base + direction + ids.length) % ids.length;
  project.activeSessionId = ids[next];
  ctx.pushNav(project.activeSessionId);
  ctx.persist();
  ctx.emit('session-changed');
}

export function gotoSessionImpl(ctx: StateContext, index: number): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project) return;
  if (index >= project.sessions.length) return;
  project.activeSessionId = project.sessions[index].id;
  ctx.pushNav(project.activeSessionId);
  ctx.persist();
  ctx.emit('session-changed');
}

export function reorderSessionImpl(ctx: StateContext, projectId: string, sessionId: string, toIndex: number): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;

  const fromIndex = project.sessions.findIndex((s) => s.id === sessionId);
  if (fromIndex === -1 || fromIndex === toIndex) return;
  const [moved] = project.sessions.splice(fromIndex, 1);
  project.sessions.splice(toIndex, 0, moved);

  // Keep splitPanes in sync with session order
  if (project.layout.splitPanes.length > 0) {
    rebuildSplitPanes(project);
  }
  ctx.persist();
  ctx.emit('session-changed');
}
