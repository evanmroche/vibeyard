/**
 * Renderer-side cache + polling for the Claude 5-hour window usage snapshot.
 * Mirrors the pattern of session-cost.ts: module-level state, listener callbacks,
 * and a _resetForTesting() hook.
 *
 * The polling timer is only active while the sidebar footer is in "window" mode —
 * callers invoke startPolling() / stopPolling() as that mode toggles.
 */

import type { ClaudeUsageSnapshot } from '../shared/types.js';

/**
 * Last-resort denominator when both the Anthropic OAuth usage API AND the
 * user's historical JSONL blocks are unavailable. ~200k is a rough Pro 5h
 * ceiling, used only as a floor so brand-new users still see a non-zero bar.
 */
export const DEFAULT_TOKEN_BUDGET = 220_000;

const DEFAULT_POLL_INTERVAL_MS = 30_000;

type Listener = (snapshot: ClaudeUsageSnapshot | null) => void;

let snapshot: ClaudeUsageSnapshot | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let fetchInFlight = false;
let loggedFetchError = false;
const listeners: Listener[] = [];

/**
 * Returns true when the fields the footer actually renders differ. The main
 * process caches the API result for 180s while the renderer polls every 30s,
 * so ~5 of every 6 polls return a byte-identical payload — skipping the
 * listener fan-out here avoids re-rendering the footer on every no-op tick.
 */
function snapshotsEqual(a: ClaudeUsageSnapshot | null, b: ClaudeUsageSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.fiveHourUtilization !== b.fiveHourUtilization) return false;
  if (a.fiveHourResetsAt !== b.fiveHourResetsAt) return false;
  if (a.apiError !== b.apiError) return false;
  if (a.historicalMaxTokens !== b.historicalMaxTokens) return false;
  const ab = a.currentBlock;
  const bb = b.currentBlock;
  if (ab === bb) return true;
  if (!ab || !bb) return false;
  return ab.totalTokens === bb.totalTokens && ab.endsAt === bb.endsAt;
}

async function fetchSnapshot(): Promise<void> {
  if (fetchInFlight) return;
  fetchInFlight = true;
  try {
    const next = await window.vibeyard.usage.getSnapshot();
    if (snapshotsEqual(snapshot, next)) return;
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
 * Compute the 5h window usage percentage (0–100).
 *
 * Prefers Anthropic's authoritative `/api/oauth/usage` value when available
 * (this accounts for the user's actual plan — Pro, Max, Team, etc.). Falls
 * back to a historical-max ratio derived from local JSONL blocks when the
 * OAuth credentials are unavailable or the API call failed.
 *
 * The API may return utilization as either 0–100 or 0–1 depending on
 * Anthropic's serialization; we auto-scale defensively.
 */
export function computePercentage(snap: ClaudeUsageSnapshot | null): number {
  if (!snap) return 0;

  if (typeof snap.fiveHourUtilization === 'number' && Number.isFinite(snap.fiveHourUtilization)) {
    // Anthropic's serialization hasn't locked a range — auto-scale 0–1 values.
    const raw = snap.fiveHourUtilization > 1
      ? snap.fiveHourUtilization
      : snap.fiveHourUtilization * 100;
    return Math.max(0, Math.min(100, raw));
  }

  if (!snap.currentBlock) return 0;
  const denom = snap.historicalMaxTokens > 0 ? snap.historicalMaxTokens : DEFAULT_TOKEN_BUDGET;
  const raw = (snap.currentBlock.totalTokens / denom) * 100;
  return Math.max(0, Math.min(100, raw));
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
