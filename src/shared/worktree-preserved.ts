import type { PreservedWorktreeRecord, WorktreeCloseResult } from './types';

/**
 * An action the caller should apply to its `preservedWorktrees` store
 * after `closeSessionWorktree` returns. Both the renderer-side
 * `onSessionRemoved` path and the main-process quit handler consume the
 * same decision function so they can't drift apart — the shape-parity
 * guard in `state.worktrees.test.ts` depends on this invariant.
 */
export type PreservedCloseAction =
  | { kind: 'add'; record: PreservedWorktreeRecord }
  | { kind: 'update'; sessionId: string; patch: Partial<PreservedWorktreeRecord> }
  | { kind: 'remove'; sessionId: string }
  | { kind: 'noop' };

export interface DecidePreservedCloseInput {
  /** The preserved record this close is for, if the closing session is a Fix session. */
  parent: PreservedWorktreeRecord | undefined;
  result: WorktreeCloseResult;
  /** When true, a successful merge drops the parent record outright; false keeps it as resolved. */
  autoClearOnMerged: boolean;
  /** The session that was just closed (original or Fix — the caller knows which via `parent`). */
  closingSessionId: string;
  closingSessionName: string;
  closingProjectId: string;
  worktreeBranch: string;
  worktreeBaseBranch: string;
  worktreePath: string;
  /** Injectable for deterministic tests; defaults to `new Date().toISOString()`. */
  nowIso?: string;
}

export function decidePreservedCloseAction(
  input: DecidePreservedCloseInput,
): PreservedCloseAction {
  const nowIso = input.nowIso ?? new Date().toISOString();

  if (input.result.status === 'preserved') {
    if (input.parent) {
      return {
        kind: 'update',
        sessionId: input.parent.sessionId,
        patch: {
          reason: input.result.reason,
          preservedAt: nowIso,
          worktreePath: input.result.worktreePath ?? input.parent.worktreePath,
          activeFixSessionId: undefined,
          resolvedAt: undefined,
          conflictFiles: undefined,
        },
      };
    }
    return {
      kind: 'add',
      record: {
        sessionId: input.closingSessionId,
        projectId: input.closingProjectId,
        sessionName: input.closingSessionName,
        worktreePath: input.result.worktreePath ?? input.worktreePath,
        branchName: input.worktreeBranch,
        baseBranch: input.worktreeBaseBranch,
        reason: input.result.reason,
        preservedAt: nowIso,
      },
    };
  }

  // merged or skipped
  if (input.parent) {
    if (input.autoClearOnMerged) {
      return { kind: 'remove', sessionId: input.parent.sessionId };
    }
    return {
      kind: 'update',
      sessionId: input.parent.sessionId,
      patch: { resolvedAt: nowIso, activeFixSessionId: undefined },
    };
  }
  // No parent: defensively clear any stale preserved record keyed on this
  // session id — no-op in the happy path, cleanup after a prior failed
  // attempt that has since resolved.
  return { kind: 'remove', sessionId: input.closingSessionId };
}

/**
 * Apply an action to a plain `PreservedWorktreeRecord[]`. Used by the
 * main-process quit handler, which mutates the raw persisted state array
 * directly. The renderer dispatches to `appState` mutators instead so
 * events fire correctly.
 */
export function applyPreservedCloseAction(
  preserved: PreservedWorktreeRecord[],
  action: PreservedCloseAction,
): PreservedWorktreeRecord[] {
  switch (action.kind) {
    case 'noop':
      return preserved;
    case 'add':
      return [
        ...preserved.filter(r => r.sessionId !== action.record.sessionId),
        action.record,
      ];
    case 'update': {
      const idx = preserved.findIndex(r => r.sessionId === action.sessionId);
      if (idx === -1) return preserved;
      const next = [...preserved];
      next[idx] = { ...preserved[idx], ...action.patch };
      return next;
    }
    case 'remove':
      return preserved.filter(r => r.sessionId !== action.sessionId);
  }
}
