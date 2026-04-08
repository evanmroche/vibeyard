/**
 * Renderer-side tracker for IN-FLIGHT worktree merges.
 *
 * Preserved (conflicted) merges live ONLY in `appState.preservedWorktrees`
 * — single source of truth, persisted across restarts. The topbar indicator
 * subscribes to both this tracker (for in-flight) and to appState's
 * 'preserved-worktrees-changed' event (for preserved).
 *
 * Modeled after session-activity.ts: a module-level Map plus a listener
 * array. Each mutation calls notify().
 */

export interface InFlightMerge {
  sessionName: string;
  targetBranch: string;
  startedAt: number;
}

const merges = new Map<string, InFlightMerge>();
const listeners: Array<() => void> = [];

function notify(): void {
  for (const cb of listeners) cb();
}

export function onChange(cb: () => void): () => void {
  listeners.push(cb);
  return () => {
    const idx = listeners.indexOf(cb);
    if (idx !== -1) listeners.splice(idx, 1);
  };
}

export function getInFlight(): Array<{ sessionId: string } & InFlightMerge> {
  const out: Array<{ sessionId: string } & InFlightMerge> = [];
  for (const [sessionId, m] of merges) {
    out.push({ sessionId, ...m });
  }
  return out;
}

export function hasInFlight(): boolean {
  return merges.size > 0;
}

export function startMerge(
  sessionId: string,
  sessionName: string,
  targetBranch: string,
): void {
  merges.set(sessionId, {
    sessionName,
    targetBranch,
    startedAt: Date.now(),
  });
  notify();
}

export function completeMerge(sessionId: string): void {
  if (!merges.delete(sessionId)) return;
  notify();
}

/** @internal Test-only: reset all module state */
export function _resetForTesting(): void {
  merges.clear();
  listeners.length = 0;
}
