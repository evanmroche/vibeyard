import type { PreservedWorktreeRecord, ProjectRecord, ProviderId, SessionRecord } from '../../shared/types.js';
import { getProviderCapabilities } from '../provider-availability.js';
import type { StateContext } from './defaults.js';
import {
  addSessionToActiveGroup,
  getActiveGroup,
  findGroupBySession,
  applyActiveGroupChange,
} from './groups.js';

/**
 * Common tail of every session-creation factory: append the session to the
 * project, mark it active, push to nav history, optionally add to swarm,
 * persist, and emit the standard add+change events.
 *
 * New sessions always land in the active group; the active group's
 * `sessionIds` + `activeSessionId` are kept in lockstep with the project-level
 * `sessions` and `activeSessionId` fields.
 */
function commitNewSession(ctx: StateContext, project: ProjectRecord, session: SessionRecord, addToSwarm = false): void {
  project.sessions.push(session);
  project.activeSessionId = session.id;
  addSessionToActiveGroup(project, session.id);
  const activeGroup = getActiveGroup(project);
  activeGroup.activeSessionId = session.id;
  ctx.pushNav(session.id);
  if (addToSwarm && project.layout.mode === 'swarm') {
    project.layout.splitPanes.push(session.id);
  }
  ctx.persist();
  ctx.emit('session-added', { projectId: project.id, session });
  ctx.emit('session-changed');
}

/**
 * Activate an existing session in the project (used by factories that
 * dedupe by URL/file path/cli session id). Pushes to nav history,
 * persists, and emits `session-changed` only.
 *
 * If the existing session lives in a non-active group, the containing group
 * becomes active (stashing / loading layout state via the groups helpers).
 */
function activateExisting(ctx: StateContext, project: ProjectRecord, session: SessionRecord): SessionRecord {
  const containingGroup = findGroupBySession(project, session.id);
  if (containingGroup && containingGroup.id !== project.activeGroupId) {
    applyActiveGroupChange(project, containingGroup.id);
    ctx.emit('active-group-changed', { projectId: project.id, groupId: containingGroup.id });
    ctx.emit('layout-changed');
  }
  project.activeSessionId = session.id;
  const activeGroup = getActiveGroup(project);
  activeGroup.activeSessionId = session.id;
  ctx.pushNav(session.id);
  ctx.persist();
  ctx.emit('session-changed');
  return session;
}

export function addSessionImpl(
  ctx: StateContext,
  projectId: string,
  name: string,
  args?: string,
  providerId?: ProviderId,
): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return undefined;

  const effectiveArgs = args ?? project.defaultArgs;
  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name,
    providerId: providerId ?? ctx.state.preferences.defaultProvider ?? 'claude',
    ...(effectiveArgs ? { args: effectiveArgs } : {}),
    cliSessionId: null,
    createdAt: new Date().toISOString(),
  };
  commitNewSession(ctx, project, session, true);
  return session;
}

/**
 * Adopts an existing preserved worktree by pre-setting worktreePath/Branch on
 * the session record before commit. This is load-bearing: split-layout.ts
 * reads session.worktreePath synchronously to skip the auto-create-worktree
 * branch in its `session-added` handler.
 */
export function addConflictFixSessionImpl(
  ctx: StateContext,
  record: PreservedWorktreeRecord,
): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === record.projectId);
  if (!project) return undefined;

  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name: `Fix: ${record.sessionName}`,
    providerId: ctx.state.preferences.defaultProvider ?? 'claude',
    cliSessionId: null,
    createdAt: new Date().toISOString(),
    worktreePath: record.worktreePath,
    worktreeBranch: record.branchName,
    worktreeBaseBranch: record.baseBranch,
  };
  commitNewSession(ctx, project, session, true);
  return session;
}

export function addPlanSessionImpl(ctx: StateContext, projectId: string, name: string): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return undefined;
  const activeSession = project.sessions.find((s) => s.id === project.activeSessionId);
  const providerId = activeSession?.providerId ?? ctx.state.preferences.defaultProvider ?? 'claude';
  const caps = getProviderCapabilities(providerId);
  const planArg = caps?.planModeArg ?? '';
  const base = project.defaultArgs ?? '';
  const args = [base, planArg].filter(Boolean).join(' ').trim() || undefined;
  return addSessionImpl(ctx, projectId, name, args, providerId);
}

export function addDiffViewerSessionImpl(
  ctx: StateContext,
  projectId: string,
  filePath: string,
  area: string,
  worktreePath?: string,
): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return undefined;

  // If a diff tab for this file+area+worktree already exists, just switch to it
  const existing = project.sessions.find(
    (s) => s.type === 'diff-viewer' && s.diffFilePath === filePath && s.diffArea === area && s.worktreePath === worktreePath,
  );
  if (existing) return activateExisting(ctx, project, existing);

  const name = filePath.split('/').pop() || filePath;
  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name,
    type: 'diff-viewer',
    diffFilePath: filePath,
    diffArea: area,
    ...(worktreePath ? { worktreePath } : {}),
    cliSessionId: null,
    createdAt: new Date().toISOString(),
  };
  commitNewSession(ctx, project, session);
  return session;
}

export function addRemoteSessionImpl(
  ctx: StateContext,
  projectId: string,
  sessionId: string,
  hostSessionName: string,
  shareMode: 'readonly' | 'readwrite',
): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return undefined;

  const session: SessionRecord = {
    id: sessionId,
    name: `Remote: ${hostSessionName}`,
    type: 'remote-terminal',
    remoteHostName: hostSessionName,
    shareMode,
    cliSessionId: null,
    createdAt: new Date().toISOString(),
  };
  commitNewSession(ctx, project, session);
  return session;
}

export function addBrowserTabSessionImpl(ctx: StateContext, projectId: string, url?: string): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return undefined;

  // If a browser-tab with the same URL already exists, switch to it
  if (url) {
    const existing = project.sessions.find((s) => s.type === 'browser-tab' && s.browserTabUrl === url);
    if (existing) return activateExisting(ctx, project, existing);
  }

  let name = 'Browser';
  if (url) {
    try { name = new URL(url).hostname || url; } catch { name = url; }
  }
  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name,
    type: 'browser-tab',
    browserTabUrl: url,
    cliSessionId: null,
    createdAt: new Date().toISOString(),
  };
  commitNewSession(ctx, project, session);
  return session;
}

export function addFileReaderSessionImpl(
  ctx: StateContext,
  projectId: string,
  filePath: string,
  lineNumber?: number,
): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return undefined;

  // If a file-reader tab for this path already exists, just switch to it
  const existing = project.sessions.find((s) => s.type === 'file-reader' && s.fileReaderPath === filePath);
  if (existing) {
    existing.fileReaderLine = lineNumber;
    return activateExisting(ctx, project, existing);
  }

  const name = filePath.split('/').pop() || filePath;
  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name,
    type: 'file-reader',
    fileReaderPath: filePath,
    ...(lineNumber !== undefined ? { fileReaderLine: lineNumber } : {}),
    cliSessionId: null,
    createdAt: new Date().toISOString(),
  };
  commitNewSession(ctx, project, session);
  return session;
}

export function addMcpInspectorSessionImpl(ctx: StateContext, projectId: string, name: string): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return undefined;

  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name,
    type: 'mcp-inspector',
    cliSessionId: null,
    createdAt: new Date().toISOString(),
  };
  commitNewSession(ctx, project, session);
  return session;
}

export function resumeFromHistoryImpl(
  ctx: StateContext,
  projectId: string,
  archivedSessionId: string,
): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return undefined;

  const archived = project.sessionHistory?.find((a) => a.id === archivedSessionId);
  if (!archived || !archived.cliSessionId) return undefined;

  // If a tab with the same cliSessionId is already open, just activate it
  const existing = project.sessions.find((s) => s.cliSessionId === archived.cliSessionId);
  if (existing) return activateExisting(ctx, project, existing);

  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name: archived.name,
    providerId: archived.providerId,
    cliSessionId: archived.cliSessionId,
    createdAt: new Date().toISOString(),
  };
  commitNewSession(ctx, project, session, true);
  return session;
}
