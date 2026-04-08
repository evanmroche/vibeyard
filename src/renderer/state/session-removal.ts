import type { ContextWindowInfo, CostInfo, SessionRecord } from '../../shared/types.js';
import { getCost } from '../session-cost.js';
import { MAX_SESSION_NAME_LENGTH, type StateContext } from './defaults.js';
import { archiveSessionImpl } from './session-history.js';
import {
  removeSessionFromGroups,
  findGroupBySession,
  getActiveGroup,
  applyActiveGroupChange,
} from './groups.js';

export function findSessionByIdImpl(ctx: StateContext, sessionId: string): SessionRecord | undefined {
  for (const project of ctx.state.projects) {
    const session = project.sessions.find((s) => s.id === sessionId);
    if (session) return session;
  }
  return undefined;
}

export function removeSessionImpl(ctx: StateContext, projectId: string, sessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;

  // Archive CLI sessions before removing (cost data must be captured before session-removed triggers destroyTerminal)
  const session = project.sessions.find((s) => s.id === sessionId);
  if (session && (!session.type || session.type === 'claude') && ctx.state.preferences.sessionHistoryEnabled) {
    // Skip archiving empty sessions (no CLI activity)
    if (session.cliSessionId || getCost(session.id) !== null) {
      archiveSessionImpl(ctx, project, session);
    }
  }

  // Capture worktree fields before deletion so the session-removed listener can clean up
  const worktreeFields = session
    ? {
        worktreePath: session.worktreePath,
        worktreeBranch: session.worktreeBranch,
        worktreeBaseBranch: session.worktreeBaseBranch,
        sessionName: session.name,
        providerId: session.providerId,
      }
    : {};

  project.sessions = project.sessions.filter((s) => s.id !== sessionId);
  ctx.pruneNav(sessionId);
  removeSessionFromGroups(project, sessionId);
  if (project.activeSessionId === sessionId) {
    const activeGroup = getActiveGroup(project);
    project.activeSessionId = activeGroup.activeSessionId ?? activeGroup.sessionIds[0] ?? null;
    if (project.activeSessionId) {
      ctx.pushNav(project.activeSessionId);
    } else {
      // Active group is now empty — fall back to the first non-empty group.
      const nonEmpty = project.groups.find((g) => g.sessionIds.length > 0);
      if (nonEmpty && nonEmpty.id !== project.activeGroupId) {
        applyActiveGroupChange(project, nonEmpty.id);
        if (project.activeSessionId) ctx.pushNav(project.activeSessionId);
        ctx.emit('active-group-changed', { projectId, groupId: nonEmpty.id });
      }
    }
  }
  project.layout.splitPanes = project.layout.splitPanes.filter((id) => id !== sessionId);
  ctx.persist();
  ctx.emit('session-removed', { projectId, sessionId, ...worktreeFields });
  ctx.emit('session-changed');
}

export function removeAllSessionsImpl(ctx: StateContext, projectId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const ids = project.sessions.map((s) => s.id);
  for (const id of ids) removeSessionImpl(ctx, projectId, id);
}

/**
 * Close every session to the right of `sessionId` *within the session's
 * containing group*. Closing operates on the group's visual order (what the
 * user sees in the tab bar), not the flat `project.sessions` list.
 */
export function removeSessionsFromRightImpl(ctx: StateContext, projectId: string, sessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const group = findGroupBySession(project, sessionId);
  const sourceIds = group?.sessionIds ?? project.sessions.map((s) => s.id);
  const idx = sourceIds.indexOf(sessionId);
  if (idx === -1) return;
  const ids = sourceIds.slice(idx + 1);
  for (const id of ids) removeSessionImpl(ctx, projectId, id);
}

export function removeSessionsFromLeftImpl(ctx: StateContext, projectId: string, sessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const group = findGroupBySession(project, sessionId);
  const sourceIds = group?.sessionIds ?? project.sessions.map((s) => s.id);
  const idx = sourceIds.indexOf(sessionId);
  if (idx === -1) return;
  const ids = sourceIds.slice(0, idx);
  for (const id of ids) removeSessionImpl(ctx, projectId, id);
}

/**
 * Close every session except `sessionId` within the containing group. Other
 * groups are untouched.
 */
export function removeOtherSessionsImpl(ctx: StateContext, projectId: string, sessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const group = findGroupBySession(project, sessionId);
  const sourceIds = group?.sessionIds ?? project.sessions.map((s) => s.id);
  const ids = sourceIds.filter((id) => id !== sessionId);
  for (const id of ids) removeSessionImpl(ctx, projectId, id);
}

export function setActiveSessionImpl(ctx: StateContext, projectId: string, sessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;

  // If the session lives in a non-active group, switch active groups first so
  // the project-level layout/activeSessionId mirror the correct group state.
  const containingGroup = findGroupBySession(project, sessionId);
  if (containingGroup && containingGroup.id !== project.activeGroupId) {
    applyActiveGroupChange(project, containingGroup.id);
    ctx.emit('active-group-changed', { projectId, groupId: containingGroup.id });
    ctx.emit('layout-changed');
  }

  project.activeSessionId = sessionId;
  getActiveGroup(project).activeSessionId = sessionId;
  ctx.pushNav(sessionId);
  ctx.persist();
  ctx.emit('session-changed');
}

export function updateSessionCliIdImpl(ctx: StateContext, projectId: string, sessionId: string, cliSessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const session = project.sessions.find((s) => s.id === sessionId);
  if (!session) return;

  // If session already had a different cliSessionId (e.g., /clear was used),
  // archive the previous session and reset the tab name
  if (session.cliSessionId && session.cliSessionId !== cliSessionId) {
    archiveSessionImpl(ctx, project, session);
    session.name = `Session ${project.sessions.length + (project.sessionHistory?.length || 0)}`;
    session.userRenamed = false;
    ctx.emit('cli-session-cleared', { sessionId });
  }

  session.cliSessionId = cliSessionId;
  ctx.persist();
  ctx.emit('session-changed');
}

export function updateSessionWorktreeImpl(
  ctx: StateContext,
  projectId: string,
  sessionId: string,
  worktreePath: string,
  branch: string,
  baseBranch: string,
): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  const session = project?.sessions.find((s) => s.id === sessionId);
  if (!session) return;
  session.worktreePath = worktreePath;
  session.worktreeBranch = branch;
  session.worktreeBaseBranch = baseBranch;
  ctx.persist();
}

export function updateSessionCostImpl(ctx: StateContext, sessionId: string, cost: CostInfo): void {
  const session = findSessionByIdImpl(ctx, sessionId);
  if (!session) return;
  session.cost = { ...cost };
  ctx.persist();
}

export function updateSessionContextImpl(ctx: StateContext, sessionId: string, context: ContextWindowInfo): void {
  const session = findSessionByIdImpl(ctx, sessionId);
  if (!session) return;
  session.contextWindow = { ...context };
  ctx.persist();
}

export function updateSessionBrowserTabUrlImpl(ctx: StateContext, sessionId: string, url: string): void {
  const session = findSessionByIdImpl(ctx, sessionId);
  if (!session || session.browserTabUrl === url) return;
  session.browserTabUrl = url;
  ctx.persist();
}

export function renameSessionImpl(
  ctx: StateContext,
  projectId: string,
  sessionId: string,
  name: string,
  userRenamed?: boolean,
): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const session = project.sessions.find((s) => s.id === sessionId);
  if (!session) return;
  session.name = name.slice(0, MAX_SESSION_NAME_LENGTH);
  if (userRenamed) session.userRenamed = true;
  // Keep history entry in sync if this session was resumed from history
  if (session.cliSessionId && project.sessionHistory) {
    const historyEntry = project.sessionHistory.find((a) => a.cliSessionId === session.cliSessionId);
    if (historyEntry) {
      historyEntry.name = session.name;
      ctx.emit('history-changed', project.id);
    }
  }
  ctx.persist();
  ctx.emit('session-changed');
}
