import type { ProjectRecord, SessionRecord } from '../../shared/types.js';
import type { StateContext } from './defaults.js';

/** CLI sessions (Claude or any session without an explicit non-CLI type) feed the swarm grid. */
function isCliSession(session: SessionRecord): boolean {
  return !session.type || session.type === 'claude';
}

function rebuildSwarmPanes(project: ProjectRecord): void {
  project.layout.splitPanes = project.sessions.filter(isCliSession).map((s) => s.id);
}

export function toggleSwarmImpl(ctx: StateContext): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project) return;

  if (project.layout.mode === 'swarm') {
    project.layout.mode = 'tabs';
    // Intentionally leave splitPanes in place so swarm order is restored on re-toggle.
  } else {
    project.layout.mode = 'swarm';
    rebuildSwarmPanes(project);
  }
  ctx.persist();
  ctx.emit('layout-changed');
}

export function cycleSessionImpl(ctx: StateContext, direction: 1 | -1): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project) return;
  const count = project.sessions.length;
  if (count === 0) return;
  const idx = project.sessions.findIndex((s) => s.id === project.activeSessionId);
  const base = idx === -1 ? 0 : idx;
  const next = (base + direction + count) % count;
  project.activeSessionId = project.sessions[next].id;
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

  // Reordering a non-CLI tab can't affect the filtered splitPanes order, so skip the rebuild.
  if (project.layout.splitPanes.length > 0 && isCliSession(moved)) {
    rebuildSwarmPanes(project);
  }
  ctx.persist();
  ctx.emit('session-changed');
}
