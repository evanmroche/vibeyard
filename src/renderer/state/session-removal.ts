import type { ClosedTabSnapshot, ContextWindowInfo, CostInfo, ProjectRecord, SessionRecord } from '../../shared/types.js';
import { getCost } from '../session-cost.js';
import { isStaleLocalUrl } from '../components/browser-tab/navigation.js';
import { MAX_RECENTLY_CLOSED_TABS, MAX_SESSION_NAME_LENGTH, type StateContext } from './defaults.js';
import { archiveSessionImpl } from './session-history.js';
import { createLinkedBrowserTabSilentImpl, findLinkedBrowserTab } from './sessions.js';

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

  const closedIndex = project.sessions.findIndex((s) => s.id === sessionId);
  if (closedIndex === -1) return;
  const session = project.sessions[closedIndex];

  // Archive CLI sessions before removing — cost data must be captured before
  // session-removed triggers destroyTerminal. Skip empty sessions (no CLI activity).
  if ((!session.type || session.type === 'claude') && ctx.state.preferences.sessionHistoryEnabled) {
    if (session.cliSessionId || getCost(session.id) !== null) {
      archiveSessionImpl(ctx, project, session);
    }
  }

  // Snapshot the session for recently-closed stack (skip remote-terminal — ephemeral).
  // Also skip Fix sessions: they adopt an existing preserved worktree, so
  // snapshotting them would strip the worktree fields from session-removed,
  // preventing the preserved-record update from firing. Reopening a resolved
  // Fix session is meaningless anyway — the worktree may already be pruned.
  const isSnapshotable = session.type !== 'remote-terminal';
  const isFixSession = !!ctx.state.preservedWorktrees?.find(
    r => r.activeFixSessionId === session.id,
  );
  const shouldSnapshot = isSnapshotable && !isFixSession;
  let evictedClosedTabs: ClosedTabSnapshot[] | undefined;
  if (shouldSnapshot) {
    if (!project.recentlyClosedTabs) project.recentlyClosedTabs = [];
    // Strip runtime-only fields that are meaningless after reopen
    const { cost: _c, contextWindow: _cw, detectedDevServerUrl: _d, assignedDevPort: _p, ...snapshotFields } = session;
    project.recentlyClosedTabs.push({
      session: { ...snapshotFields },
      closedAt: new Date().toISOString(),
    });
    // Evict oldest entries beyond the cap — their worktrees need cleanup
    if (project.recentlyClosedTabs.length > MAX_RECENTLY_CLOSED_TABS) {
      evictedClosedTabs = [];
      while (project.recentlyClosedTabs.length > MAX_RECENTLY_CLOSED_TABS) {
        evictedClosedTabs.push(project.recentlyClosedTabs.shift()!);
      }
    }
  }

  // When the session is snapshotted, omit worktree fields from the event so
  // the session-removed handler defers cleanup. The snapshot now owns the
  // worktree. For non-snapshotable sessions (and Fix sessions), pass fields
  // for immediate cleanup.
  const worktreeFields = shouldSnapshot
    ? { sessionName: session.name, providerId: session.providerId, cliSessionId: session.cliSessionId ?? null }
    : {
        worktreePath: session.worktreePath,
        worktreeBranch: session.worktreeBranch,
        worktreeBaseBranch: session.worktreeBaseBranch,
        sessionName: session.name,
        providerId: session.providerId,
        cliSessionId: session.cliSessionId ?? null,
      };

  // Sibling browser-tab sessions following this CLI session's dev server:
  //  - Hidden ones (auto-created for the 🌐 toggle) are fully removed.
  //  - Visible (user-created) ones are just unlinked — the user may still
  //    want whatever URL they had loaded.
  const hiddenLinkedBrowserIds: string[] = [];
  for (const sibling of project.sessions) {
    if (sibling.type !== 'browser-tab' || sibling.linkedCliSessionId !== sessionId) continue;
    if (sibling.hiddenFromTabBar) {
      hiddenLinkedBrowserIds.push(sibling.id);
    } else {
      sibling.linkedCliSessionId = undefined;
    }
  }

  project.sessions.splice(closedIndex, 1);
  ctx.pruneNav(sessionId);
  if (project.activeSessionId === sessionId) {
    // Hidden sessions (e.g. embedded browsers) must never become active:
    // prefer the nearest visible session before the closed index, else
    // the first visible session after it.
    let fallback: SessionRecord | undefined;
    for (let i = closedIndex - 1; i >= 0 && !fallback; i--) {
      if (!project.sessions[i].hiddenFromTabBar) fallback = project.sessions[i];
    }
    for (let i = closedIndex; i < project.sessions.length && !fallback; i++) {
      if (!project.sessions[i].hiddenFromTabBar) fallback = project.sessions[i];
    }
    if (fallback) {
      project.activeSessionId = fallback.id;
      ctx.pushNav(project.activeSessionId);
    } else {
      project.activeSessionId = null;
    }
  }
  project.layout.splitPanes = project.layout.splitPanes.filter((id) => id !== sessionId);
  ctx.persist();
  ctx.emit('session-removed', { projectId, sessionId, ...worktreeFields, evictedClosedTabs });
  ctx.emit('session-changed');
  if (shouldSnapshot) ctx.emit('recently-closed-changed', projectId);

  // Inline removal (not via removeSessionImpl) so hidden siblings never
  // land in `recentlyClosedTabs` — they only exist while the CLI session
  // that owns them is alive.
  for (const hiddenId of hiddenLinkedBrowserIds) {
    const idx = project.sessions.findIndex((s) => s.id === hiddenId);
    if (idx === -1) continue;
    project.sessions.splice(idx, 1);
    ctx.pruneNav(hiddenId);
    project.layout.splitPanes = project.layout.splitPanes.filter((id) => id !== hiddenId);
    ctx.emit('session-removed', { projectId, sessionId: hiddenId });
  }
  if (hiddenLinkedBrowserIds.length > 0) {
    ctx.persist();
    ctx.emit('session-changed');
  }
}

export function removeAllSessionsImpl(ctx: StateContext, projectId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const ids = project.sessions.map((s) => s.id);
  for (const id of ids) removeSessionImpl(ctx, projectId, id);
}

export function removeSessionsFromRightImpl(ctx: StateContext, projectId: string, sessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const sourceIds = project.sessions.map((s) => s.id);
  const idx = sourceIds.indexOf(sessionId);
  if (idx === -1) return;
  const toClose = sourceIds.slice(idx + 1);
  for (const id of toClose) removeSessionImpl(ctx, projectId, id);
}

export function removeSessionsFromLeftImpl(ctx: StateContext, projectId: string, sessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const sourceIds = project.sessions.map((s) => s.id);
  const idx = sourceIds.indexOf(sessionId);
  if (idx === -1) return;
  const toClose = sourceIds.slice(0, idx);
  for (const id of toClose) removeSessionImpl(ctx, projectId, id);
}

export function removeOtherSessionsImpl(ctx: StateContext, projectId: string, sessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  const ids = project.sessions.map((s) => s.id).filter((id) => id !== sessionId);
  for (const id of ids) removeSessionImpl(ctx, projectId, id);
}

export function setActiveSessionImpl(ctx: StateContext, projectId: string, sessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  project.activeSessionId = sessionId;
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

/**
 * Strip the three worktree fields from any session-shaped record. Returns
 * true if anything was actually removed so callers can decide whether to
 * persist + emit. Central so the field list only lives in one place.
 */
function stripWorktreeFields(s: SessionRecord): boolean {
  if (
    s.worktreePath === undefined
    && s.worktreeBranch === undefined
    && s.worktreeBaseBranch === undefined
  ) {
    return false;
  }
  delete s.worktreePath;
  delete s.worktreeBranch;
  delete s.worktreeBaseBranch;
  return true;
}

/**
 * The session record stays alive so the terminal pane can keep running —
 * its cwd still points at the now-gone worktree path, so the user will
 * need to restart the tab to continue in the project root.
 */
export function clearSessionWorktreeImpl(
  ctx: StateContext,
  projectId: string,
  sessionId: string,
): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  const session = project?.sessions.find((s) => s.id === sessionId);
  if (!session) return;
  if (!stripWorktreeFields(session)) return;
  ctx.persist();
  ctx.emit('session-changed');
}

/**
 * The snapshot itself stays so the user can still reopen the tab — it
 * just won't appear in the "Pending merge" dropdown anymore.
 */
export function clearClosedTabWorktreeImpl(
  ctx: StateContext,
  projectId: string,
  originalSessionId: string,
): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  const entry = project?.recentlyClosedTabs?.find(
    (e) => e.session.id === originalSessionId,
  );
  if (!entry) return;
  if (!stripWorktreeFields(entry.session)) return;
  ctx.persist();
  ctx.emit('recently-closed-changed', projectId);
}

/**
 * Drop a recently-closed tab snapshot (by original session id) after its
 * worktree has been manually merged or can no longer be reopened usefully.
 * No-op if the snapshot isn't found.
 */
export function removeRecentlyClosedTabImpl(
  ctx: StateContext,
  projectId: string,
  originalSessionId: string,
): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project?.recentlyClosedTabs?.length) return;
  const before = project.recentlyClosedTabs.length;
  project.recentlyClosedTabs = project.recentlyClosedTabs.filter(
    (entry) => entry.session.id !== originalSessionId,
  );
  if (project.recentlyClosedTabs.length === before) return;
  ctx.persist();
  ctx.emit('recently-closed-changed', projectId);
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

/**
 * Called from the `session:devServerDetected` IPC handler. Records the
 * detected URL on the CLI session and, if a sibling browser-tab session is
 * linked to it, updates that browser's URL. Emits `session-changed` exactly
 * once even when the linked browser is also updated, so the tab bar doesn't
 * re-render twice per detection.
 *
 * Note: `detectedDevServerUrl` does get written to disk as part of the state
 * tree — `migrations.ts` strips it on load since dev servers don't survive
 * restarts.
 */
export function setDetectedDevServerUrlImpl(
  ctx: StateContext,
  sessionId: string,
  url: string,
): void {
  if (ctx.state.preferences.autoDetectDevServer === false) return;

  let targetProject: ProjectRecord | undefined;
  let cliSession: SessionRecord | undefined;
  for (const project of ctx.state.projects) {
    const match = project.sessions.find((s) => s.id === sessionId);
    if (match) {
      cliSession = match;
      targetProject = project;
      break;
    }
  }
  if (!cliSession || !targetProject) return;
  if (cliSession.detectedDevServerUrl === url) return;

  cliSession.detectedDevServerUrl = url;

  const linked = findLinkedBrowserTab(targetProject, sessionId);
  if (linked) {
    if (isStaleLocalUrl(linked.browserTabUrl) && linked.browserTabUrl !== url) {
      linked.browserTabUrl = url;
      ctx.persist();
      ctx.emit('linked-browser-url-changed', { sessionId: linked.id, url });
    }
  } else if (
    cliSession.worktreePath &&
    ctx.state.preferences.worktreeAutoOpenBrowser !== false
  ) {
    createLinkedBrowserTabSilentImpl(ctx, targetProject, cliSession, url);
  }

  ctx.emit('session-changed');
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
  if (userRenamed) {
    session.userRenamed = true;
    // A manual rename wipes any auto-generated name and permanently
    // opts this session out of future regenerations. The user's intent
    // always wins over the provider's guess.
    delete session.derivedName;
    delete session.derivedNameUpdatedAt;
    session.derivedNameLocked = true;
  }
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

/**
 * Apply an auto-generated display name to a session, returning without
 * changes if the session is already locked (user renamed it) or the new
 * name is identical to the current one. Called from the IPC handler that
 * listens on `session:derivedNameChanged`.
 */
export function applyDerivedNameImpl(
  ctx: StateContext,
  sessionId: string,
  derivedName: string,
  updatedAt: string,
): void {
  const trimmed = derivedName.trim().slice(0, MAX_SESSION_NAME_LENGTH);
  if (!trimmed) return;
  const session = findSessionByIdImpl(ctx, sessionId);
  if (!session || session.derivedNameLocked) return;
  if (session.derivedName === trimmed && session.derivedNameUpdatedAt === updatedAt) return;
  session.derivedName = trimmed;
  session.derivedNameUpdatedAt = updatedAt;
  ctx.persist();
  ctx.emit('session-changed');
}
