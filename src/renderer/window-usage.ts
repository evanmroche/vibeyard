/**
 * Renderer-side cache + polling for the Claude 5-hour window usage snapshot.
 * Mirrors the pattern of session-cost.ts: module-level state, listener callbacks,
 * and a _resetForTesting() hook.
 *
 * The polling timer is only active while the sidebar footer is in "window" mode —
 * callers invoke startPolling() / stopPolling() as that mode toggles.
 */

import type { ClaudeUsageSnapshot } from '../shared/types.js';

/** Fallback denominator when the user has no historical blocks yet. ~200k is a rough Pro 5h ceiling. */
export const DEFAULT_TOKEN_BUDGET = 220_000;

const DEFAULT_POLL_INTERVAL_MS = 30_000;

type Listener = (snapshot: ClaudeUsageSnapshot | null) => void;

let snapshot: ClaudeUsageSnapshot | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let fetchInFlight = false;
let loggedFetchError = false;
const listeners: Listener[] = [];

async function fetchSnapshot(): Promise<void> {
  if (fetchInFlight) return;
  fetchInFlight = true;
  try {
    const next = await window.vibeyard.usage.getSnapshot();
    snapshot = next;
    for (const cb of listeners) cb(snapshot);
  } catch (err) {
    if (!loggedFetchError) {
      console.warn('window-usage: failed to fetch snapshot', err);
      loggedFetchError = true;
    }
  } finally {
    fetchInFlight = false;
  }
}

export function startPolling(intervalMs: number = DEFAULT_POLL_INTERVAL_MS): void {
  if (pollTimer !== null) return;
  void fetchSnapshot();
  pollTimer = setInterval(() => { void fetchSnapshot(); }, intervalMs);
}

export function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function getSnapshot(): ClaudeUsageSnapshot | null {
  return snapshot;
}

export function onChange(cb: Listener): () => void {
  listeners.push(cb);
  return () => {
    const i = listeners.indexOf(cb);
    if (i !== -1) listeners.splice(i, 1);
  };
}

/**
 * Compute the percentage (0-100) of the current 5h block's tokens against
 * either a user-configured budget or the historical max (with a floor).
 */
export function computePercentage(
  snap: ClaudeUsageSnapshot | null,
  budgetOverride: number | null | undefined,
): number {
  if (!snap?.currentBlock) return 0;
  const override = typeof budgetOverride === 'number' && budgetOverride > 0 ? budgetOverride : null;
  const denom =
    override
    ?? (snap.historicalMaxTokens > 0 ? snap.historicalMaxTokens : DEFAULT_TOKEN_BUDGET);
  const raw = (snap.currentBlock.totalTokens / denom) * 100;
  if (raw <= 0) return 0;
  if (raw >= 100) return 100;
  return raw;
}

/** "2h 13m" / "47m" / "expired" — compact time-until-reset for the 5h block. */
export function formatTimeRemaining(endsAtIso: string, now: Date = new Date()): string {
  const ends = Date.parse(endsAtIso);
  if (Number.isNaN(ends)) return '—';
  const diffMs = ends - now.getTime();
  if (diffMs <= 0) return 'expired';
  const totalMinutes = Math.floor(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/** Render a fixed-width ASCII progress bar, e.g. "[====------]". Matches the context tracker style. */
export function renderProgressBar(pct: number, width: number = 10): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * width);
  const empty = width - filled;
  return '[' + '='.repeat(filled) + '-'.repeat(empty) + ']';
}

/** @internal Test-only: reset all module state. */
export function _resetForTesting(): void {
  snapshot = null;
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  fetchInFlight = false;
  loggedFetchError = false;
  listeners.length = 0;
}
