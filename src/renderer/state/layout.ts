import type { StateContext } from './defaults.js';

export function toggleSwarmImpl(ctx: StateContext): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project) return;

  if (project.layout.mode === 'swarm') {
    project.layout.mode = 'tabs';
    // Keep splitPanes as-is so order is preserved when switching back
  } else {
    const cliSessions = project.sessions.filter((s) => !s.type || s.type === 'claude');
    project.layout.mode = 'swarm';

    // Remove stale IDs (deleted sessions)
    project.layout.splitPanes = project.layout.splitPanes.filter(
      (id) => cliSessions.some((s) => s.id === id),
    );

    for (const s of cliSessions) {
      if (!project.layout.splitPanes.includes(s.id)) {
        project.layout.splitPanes.push(s.id);
      }
    }
  }
  ctx.persist();
  ctx.emit('layout-changed');
}

export function cycleSessionImpl(ctx: StateContext, direction: 1 | -1): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project || project.sessions.length === 0) return;
  const idx = project.sessions.findIndex((s) => s.id === project.activeSessionId);
  const next = (idx + direction + project.sessions.length) % project.sessions.length;
  project.activeSessionId = project.sessions[next].id;
  ctx.pushNav(project.activeSessionId);
  ctx.persist();
  ctx.emit('session-changed');
}

export function gotoSessionImpl(ctx: StateContext, index: number): void {
  const project = ctx.state.projects.find((p) => p.id === ctx.state.activeProjectId);
  if (!project || index >= project.sessions.length) return;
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
  const [session] = project.sessions.splice(fromIndex, 1);
  project.sessions.splice(toIndex, 0, session);
  // Keep splitPanes in sync with sessions order
  if (project.layout.splitPanes.length > 0) {
    project.layout.splitPanes = project.sessions
      .filter((s) => project.layout.splitPanes.includes(s.id))
      .map((s) => s.id);
  }
  ctx.persist();
  ctx.emit('session-changed');
}
