import type { PreservedWorktreeRecord, ProjectRecord, ProviderId, SessionRecord } from '../../shared/types.js';
import { getProviderCapabilities } from '../provider-availability.js';
import type { StateContext } from './defaults.js';

/**
 * Common tail of every session-creation factory: append the session to the
 * project, mark it active, push to nav history, optionally add to swarm,
 * persist, and emit the standard add+change events.
 */
function commitNewSession(ctx: StateContext, project: ProjectRecord, session: SessionRecord, addToSwarm = false): void {
  project.sessions.push(session);
  project.activeSessionId = session.id;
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
 */
function activateExisting(ctx: StateContext, project: ProjectRecord, session: SessionRecord): SessionRecord {
  project.activeSessionId = session.id;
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
 * Shared builder for session factories that adopt an existing on-disk
 * worktree. Pre-sets `worktreePath`/`worktreeBranch`/`worktreeBaseBranch` on
 * the record before commit, which is load-bearing: `split-layout.ts` reads
 * `session.worktreePath` synchronously in its `session-added` handler and
 * skips the `worktree:create` IPC when it's set.
 */
function createWorktreeBackedSession(
  ctx: StateContext,
  input: {
    projectId: string;
    name: string;
    worktreePath: string;
    branchName: string;
    baseBranch: string;
    providerId?: ProviderId;
  },
): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === input.projectId);
  if (!project) return undefined;

  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name: input.name,
    providerId: input.providerId ?? ctx.state.preferences.defaultProvider ?? 'claude',
    cliSessionId: null,
    createdAt: new Date().toISOString(),
    worktreePath: input.worktreePath,
    worktreeBranch: input.branchName,
    worktreeBaseBranch: input.baseBranch,
  };
  commitNewSession(ctx, project, session, true);
  return session;
}

export function addConflictFixSessionImpl(
  ctx: StateContext,
  record: PreservedWorktreeRecord,
): SessionRecord | undefined {
  return createWorktreeBackedSession(ctx, {
    projectId: record.projectId,
    name: `Fix: ${record.sessionName}`,
    worktreePath: record.worktreePath,
    branchName: record.branchName,
    baseBranch: record.baseBranch,
  });
}

export interface AdoptedWorktreeInput {
  projectId: string;
  worktreePath: string;
  branchName: string;
  baseBranch: string;
  displayName: string;
  providerId?: ProviderId;
}

export function addAdoptedWorktreeSessionImpl(
  ctx: StateContext,
  input: AdoptedWorktreeInput,
): SessionRecord | undefined {
  return createWorktreeBackedSession(ctx, {
    projectId: input.projectId,
    name: input.displayName,
    worktreePath: input.worktreePath,
    branchName: input.branchName,
    baseBranch: input.baseBranch,
    providerId: input.providerId,
  });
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

/**
 * Find the `browser-tab` session (if any) that's following `cliSessionId`'s
 * dev server. Shared by the auto-create path, cascade-removal, and the
 * embedded-browser toggle.
 */
export function findLinkedBrowserTab(
  project: ProjectRecord,
  cliSessionId: string,
): SessionRecord | undefined {
  return project.sessions.find(
    (s) => s.type === 'browser-tab' && s.linkedCliSessionId === cliSessionId,
  );
}

/**
 * Create a hidden linked browser-tab session that silently follows `cliSession`'s
 * dev server. Not shown in the tab bar — the user reveals it via the 🌐 toggle
 * on the CLI tab, which flips embedded-browser-view's visible set. Does not
 * activate the session, push nav history, or steal focus.
 */
export function createLinkedBrowserTabSilentImpl(
  ctx: StateContext,
  project: ProjectRecord,
  cliSession: SessionRecord,
  url: string,
): SessionRecord {
  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name: `Browser: ${cliSession.name}`,
    type: 'browser-tab',
    browserTabUrl: url,
    linkedCliSessionId: cliSession.id,
    hiddenFromTabBar: true,
    cliSessionId: null,
    createdAt: new Date().toISOString(),
  };
  project.sessions.push(session);
  ctx.persist();
  ctx.emit('session-added', { projectId: project.id, session });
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

export function reopenClosedTabImpl(
  ctx: StateContext,
  projectId: string,
): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project?.recentlyClosedTabs?.length) return undefined;

  const snapshot = project.recentlyClosedTabs.pop()!;
  const old = snapshot.session;

  // If a tab with the same cliSessionId is already open, just activate it
  if (old.cliSessionId) {
    const existing = project.sessions.find((s) => s.cliSessionId === old.cliSessionId);
    if (existing) return activateExisting(ctx, project, existing);
  }

  // Clone all fields from the snapshot, only overriding id and createdAt.
  // Runtime-only fields (cost, contextWindow, detectedDevServerUrl) were
  // already stripped when the snapshot was created in removeSessionImpl.
  const { id: _id, createdAt: _ca, ...rest } = old;
  const session: SessionRecord = {
    ...rest,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };

  commitNewSession(ctx, project, session, true);
  ctx.emit('recently-closed-changed', projectId);
  return session;
}

export async function resumeFromHistoryImpl(
  ctx: StateContext,
  projectId: string,
  archivedSessionId: string,
): Promise<SessionRecord | undefined> {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return undefined;

  const archived = project.sessionHistory?.find((a) => a.id === archivedSessionId);
  if (!archived || !archived.cliSessionId) return undefined;

  // If a tab with the same cliSessionId is already open, just activate it
  const existing = project.sessions.find((s) => s.cliSessionId === archived.cliSessionId);
  if (existing) return activateExisting(ctx, project, existing);

  const newSessionId = crypto.randomUUID();
  const prefs = ctx.state.preferences;
  const reviveEnabled =
    prefs.worktreePerSession === true
    && prefs.worktreeReviveOnHistoryResume !== false;

  // Populated by one of the revive branches below. split-layout.ts's
  // `shouldCreateWorktree` guard short-circuits when worktreePath is set,
  // so a revived session skips the fresh-worktree creation path.
  let worktreeFields: {
    worktreePath?: string;
    worktreeBranch?: string;
    worktreeBaseBranch?: string;
  } = {};

  if (reviveEnabled) {
    // Case 1: session closed with a conflict and its preserved worktree is
    // still on disk. Adopt it in place so both the CLI context and the
    // filesystem state match the session record. Mirrors addConflictFixSessionImpl.
    if (archived.preservedSessionId) {
      const preserved = ctx.state.preservedWorktrees?.find(
        (r) => r.sessionId === archived.preservedSessionId && r.projectId === projectId,
      );
      if (preserved) {
        worktreeFields = {
          worktreePath: preserved.worktreePath,
          worktreeBranch: preserved.branchName,
          worktreeBaseBranch: preserved.baseBranch,
        };
      }
    }

    // Case 2: session was merged and pruned. Resurrect a fresh worktree at
    // the captured branch tip SHA. Commits remain reachable via the merge
    // commit, so `git branch <new> <sha>` succeeds unless the history was
    // aggressively GC'd. On failure, fall through to the current behavior.
    if (
      !worktreeFields.worktreePath
      && archived.worktreeBranch
      && archived.worktreeBaseBranch
      && archived.worktreeTipSha
    ) {
      try {
        const result = await window.vibeyard.worktree.reviveFromSha(
          project.path,
          newSessionId,
          archived.name,
          archived.worktreeBaseBranch,
          archived.worktreeTipSha,
        );
        if (result) {
          worktreeFields = {
            worktreePath: result.worktreePath,
            worktreeBranch: result.branchName,
            worktreeBaseBranch: result.baseBranch,
          };
        }
      } catch (err) {
        console.warn('[worktree] reviveFromSha failed:', err);
      }
    }
  }

  const session: SessionRecord = {
    id: newSessionId,
    name: archived.name,
    providerId: archived.providerId,
    cliSessionId: archived.cliSessionId,
    createdAt: new Date().toISOString(),
    ...worktreeFields,
  };
  commitNewSession(ctx, project, session, true);
  return session;
}
