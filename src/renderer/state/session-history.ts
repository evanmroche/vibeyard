import type { ArchivedSession, ProjectRecord, ProviderId, SessionRecord } from '../../shared/types.js';
import { getCost } from '../session-cost.js';
import { getDisplayName } from '../../shared/session-display.js';
import type { StateContext } from './defaults.js';

/**
 * Archive a CLI session to the project's `sessionHistory` list. If an entry
 * with the same `cliSessionId` already exists, it is updated in place rather
 * than duplicated. The list is capped at 500 entries per project; bookmarked
 * entries are preserved when trimming.
 *
 * Note: this function does NOT call `persist()` itself — callers (`removeSession`,
 * `updateSessionCliId`) persist as part of their own commit.
 */
export function archiveSessionImpl(ctx: StateContext, project: ProjectRecord, session: SessionRecord): void {
  const costInfo = getCost(session.id);
  const archived: ArchivedSession = {
    id: crypto.randomUUID(),
    name: getDisplayName(session),
    providerId: (session.providerId || 'claude') as ProviderId,
    cliSessionId: session.cliSessionId,
    createdAt: session.createdAt,
    closedAt: new Date().toISOString(),
    cost: costInfo ? {
      totalCostUsd: costInfo.totalCostUsd,
      totalInputTokens: costInfo.totalInputTokens,
      totalOutputTokens: costInfo.totalOutputTokens,
      totalDurationMs: costInfo.totalDurationMs,
    } : null,
  };

  if (!project.sessionHistory) project.sessionHistory = [];

  // If a history entry with the same cliSessionId exists, update it instead of creating a duplicate
  const existingIndex = archived.cliSessionId
    ? project.sessionHistory.findIndex((a) => a.cliSessionId === archived.cliSessionId)
    : -1;
  if (existingIndex !== -1) {
    project.sessionHistory[existingIndex].closedAt = archived.closedAt;
    if (archived.cost) project.sessionHistory[existingIndex].cost = archived.cost;
    if (archived.name !== project.sessionHistory[existingIndex].name) {
      project.sessionHistory[existingIndex].name = archived.name;
    }
  } else {
    project.sessionHistory.push(archived);
  }

  // Cap at 500 entries per project, preserving bookmarked sessions
  if (project.sessionHistory.length > 500) {
    let nonBookmarkedToRemove = project.sessionHistory.length - 500;
    project.sessionHistory = project.sessionHistory.filter((a) => {
      if (a.bookmarked) return true;
      if (nonBookmarkedToRemove > 0) { nonBookmarkedToRemove--; return false; }
      return true;
    });
  }

  ctx.emit('history-changed', project.id);
}

export function getSessionHistoryImpl(ctx: StateContext, projectId: string): ArchivedSession[] {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  return project?.sessionHistory ?? [];
}

export function removeHistoryEntryImpl(ctx: StateContext, projectId: string, archivedSessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project?.sessionHistory) return;
  project.sessionHistory = project.sessionHistory.filter((a) => a.id !== archivedSessionId);
  ctx.persist();
  ctx.emit('history-changed', projectId);
}

export function toggleBookmarkImpl(ctx: StateContext, projectId: string, archivedSessionId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project?.sessionHistory) return;
  const entry = project.sessionHistory.find((a) => a.id === archivedSessionId);
  if (!entry) return;
  entry.bookmarked = !entry.bookmarked;
  ctx.persist();
  ctx.emit('history-changed', projectId);
}

export function clearSessionHistoryImpl(ctx: StateContext, projectId: string): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project) return;
  project.sessionHistory = project.sessionHistory?.filter((a) => a.bookmarked) ?? [];
  ctx.persist();
  ctx.emit('history-changed', projectId);
}

/**
 * Patch worktree metadata onto an archived entry after the session's
 * worktree close has resolved. Archive writes happen synchronously during
 * session removal, but the branch tip SHA (and the final merged/preserved
 * verdict) only becomes available after the async close in the main process,
 * so this runs as a follow-up. Matched by `cliSessionId` because by the time
 * this fires the renderer has already generated a fresh archived entry id.
 *
 * Silent no-op when no matching entry exists (e.g. session history was
 * disabled at close time, or the entry has aged out of the 500-entry cap).
 */
export function updateHistoryWorktreeMetadataImpl(
  ctx: StateContext,
  projectId: string,
  cliSessionId: string,
  metadata: {
    worktreeBranch?: string;
    worktreeBaseBranch?: string;
    worktreeTipSha?: string;
    preservedSessionId?: string;
  },
): void {
  const project = ctx.state.projects.find((p) => p.id === projectId);
  if (!project?.sessionHistory) return;
  const entry = project.sessionHistory.find((a) => a.cliSessionId === cliSessionId);
  if (!entry) return;
  let dirty = false;
  if (metadata.worktreeBranch !== undefined && entry.worktreeBranch !== metadata.worktreeBranch) {
    entry.worktreeBranch = metadata.worktreeBranch;
    dirty = true;
  }
  if (metadata.worktreeBaseBranch !== undefined && entry.worktreeBaseBranch !== metadata.worktreeBaseBranch) {
    entry.worktreeBaseBranch = metadata.worktreeBaseBranch;
    dirty = true;
  }
  if (metadata.worktreeTipSha !== undefined && entry.worktreeTipSha !== metadata.worktreeTipSha) {
    entry.worktreeTipSha = metadata.worktreeTipSha;
    dirty = true;
  }
  if (metadata.preservedSessionId !== undefined && entry.preservedSessionId !== metadata.preservedSessionId) {
    entry.preservedSessionId = metadata.preservedSessionId;
    dirty = true;
  }
  if (!dirty) return;
  ctx.persist();
  ctx.emit('history-changed', projectId);
}
