import * as fs from 'fs';
import * as path from 'path';
import type { BrowserWindow } from 'electron';
import type { ProviderId } from '../shared/types';
import { summarizeWorktree } from './worktree-summary';

/**
 * Watches a Vibeyard worktree's HEAD ref for new commits and asks the
 * session's CLI provider (in headless mode) to synthesize a display
 * name. Emits `session:derivedNameChanged` to the renderer on success.
 *
 * Wiring:
 *  - `startForSession` spins up one `fs.watch` per active session. Called
 *    from `pty:create` when the session has worktree metadata.
 *  - `stopForSession` tears down the watcher. Called from `pty:kill` and
 *    the PTY `onExit` callback.
 *  - The module honors the `worktreeSummaries` preference via
 *    `setEnabled`, called from `store:save`.
 *
 * Debounce + cooldown:
 *  - A burst of commits (e.g. rebase) debounces down to one call after
 *    2s of quiet.
 *  - Per session, we cap regenerations to once per 60s so a chatty agent
 *    doesn't spend the user's CLI credits in a tight loop.
 */

const DEBOUNCE_MS = 2_000;
const COOLDOWN_MS = 60_000;

interface SessionEntry {
  sessionId: string;
  worktreePath: string;
  worktreeBranch: string;
  baseBranch: string;
  providerId: ProviderId;
  headFile: string;
  watcher: fs.FSWatcher | null;
  debounceTimer: NodeJS.Timeout | null;
  lastRunAt: number;
  inFlight: boolean;
  pending: boolean;
}

const sessions = new Map<string, SessionEntry>();
let enabled = true;
let win: BrowserWindow | null = null;

/** Called from main.ts once the main BrowserWindow exists. */
export function setSummaryWatcherWindow(browserWin: BrowserWindow | null): void {
  win = browserWin;
}

/**
 * Toggle the whole subsystem on/off, mirroring
 * `Preferences.worktreeSummaries`. When flipped off, every active watcher
 * is stopped immediately so we stop burning credits. When flipped back
 * on, the next `pty:create` for each live session will re-register.
 */
export function setEnabled(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  if (!enabled) {
    for (const sessionId of [...sessions.keys()]) stopForSession(sessionId);
  }
}

export function isEnabled(): boolean {
  return enabled;
}

/**
 * Resolve the absolute path to the worktree's own HEAD file. A Vibeyard
 * worktree's `.git` is a pointer file containing `gitdir: <abspath>`,
 * and `<abspath>/HEAD` is the file that moves on every commit.
 */
function resolveHeadFile(worktreePath: string): string | null {
  const dotgit = path.join(worktreePath, '.git');
  try {
    const stat = fs.statSync(dotgit);
    if (stat.isDirectory()) {
      return path.join(dotgit, 'HEAD');
    }
    const contents = fs.readFileSync(dotgit, 'utf-8').trim();
    const match = contents.match(/^gitdir:\s*(.+)$/);
    if (!match) return null;
    let gitdir = match[1].trim();
    if (!path.isAbsolute(gitdir)) {
      gitdir = path.resolve(worktreePath, gitdir);
    }
    return path.join(gitdir, 'HEAD');
  } catch {
    return null;
  }
}

/**
 * Called by the debounce timer (or the cooldown-release path) when the
 * session is due for a new summary. Respects the cooldown — if the
 * previous run was <60s ago, it re-schedules itself to fire at the next
 * cooldown boundary instead of burning a call now.
 */
async function runSummary(sessionId: string): Promise<void> {
  const entry = sessions.get(sessionId);
  if (!entry) return;
  if (!enabled) return;

  const now = Date.now();
  const sinceLast = now - entry.lastRunAt;
  if (sinceLast < COOLDOWN_MS) {
    // Too soon — fold into the cooldown boundary. We schedule a single
    // pending run that fires exactly when cooldown expires; additional
    // commits during cooldown just keep `pending` true.
    entry.pending = true;
    const wait = COOLDOWN_MS - sinceLast;
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      void runSummary(sessionId);
    }, wait);
    return;
  }

  if (entry.inFlight) {
    // Another call is already running — mark pending so we run once
    // more after it resolves (captures the latest commit).
    entry.pending = true;
    return;
  }

  entry.inFlight = true;
  entry.pending = false;
  entry.lastRunAt = now;

  try {
    const name = await summarizeWorktree({
      worktreePath: entry.worktreePath,
      worktreeBranch: entry.worktreeBranch,
      baseBranch: entry.baseBranch,
      providerId: entry.providerId,
    });
    if (name && win && !win.isDestroyed()) {
      win.webContents.send('session:derivedNameChanged', sessionId, name, new Date().toISOString());
    }
  } catch (err) {
    console.warn('[worktree-summary-watcher] runSummary failed:', err);
  } finally {
    entry.inFlight = false;
    // If commits landed while the call was running, schedule the next
    // run at the cooldown boundary.
    if (entry.pending && enabled && sessions.has(sessionId)) {
      const wait = COOLDOWN_MS;
      if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
      entry.debounceTimer = setTimeout(() => {
        entry.debounceTimer = null;
        void runSummary(sessionId);
      }, wait);
    }
  }
}

function scheduleDebounced(sessionId: string): void {
  const entry = sessions.get(sessionId);
  if (!entry) return;
  if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
  entry.debounceTimer = setTimeout(() => {
    entry.debounceTimer = null;
    void runSummary(sessionId);
  }, DEBOUNCE_MS);
}

export interface StartOpts {
  sessionId: string;
  worktreePath: string;
  worktreeBranch: string;
  baseBranch: string;
  providerId: ProviderId;
  /**
   * If the session already has a derivedName from persisted state,
   * pass its ISO `derivedNameUpdatedAt` so we seed the cooldown clock
   * — otherwise a restart would trigger an immediate fresh call.
   */
  lastRunAt?: string;
}

/**
 * Register a watcher + run the initial summary (after debounce). No-ops
 * if the feature is disabled or the session is already registered.
 */
export function startForSession(opts: StartOpts): void {
  if (!enabled) return;
  if (sessions.has(opts.sessionId)) return;

  const headFile = resolveHeadFile(opts.worktreePath);
  if (!headFile) return;

  let lastRunAt = 0;
  if (opts.lastRunAt) {
    const parsed = Date.parse(opts.lastRunAt);
    if (Number.isFinite(parsed)) lastRunAt = parsed;
  }

  const entry: SessionEntry = {
    sessionId: opts.sessionId,
    worktreePath: opts.worktreePath,
    worktreeBranch: opts.worktreeBranch,
    baseBranch: opts.baseBranch,
    providerId: opts.providerId,
    headFile,
    watcher: null,
    debounceTimer: null,
    lastRunAt,
    inFlight: false,
    pending: false,
  };

  try {
    // Watching HEAD directly catches both commits (HEAD contents rewritten
    // to the new sha when detached, or the branch file gets rewritten
    // when attached). In the attached case we still pick up because
    // rename-in-place on most filesystems triggers a `change` event on
    // HEAD itself when git rewrites the file alongside.
    entry.watcher = fs.watch(headFile, { persistent: false }, () => {
      scheduleDebounced(opts.sessionId);
    });
  } catch {
    return;
  }

  sessions.set(opts.sessionId, entry);
  // Fire an initial summary so existing worktrees (app-restart case) get
  // a name without waiting for the next commit.
  scheduleDebounced(opts.sessionId);
}

/**
 * Tear down the watcher + any pending timer for a session.
 */
export function stopForSession(sessionId: string): void {
  const entry = sessions.get(sessionId);
  if (!entry) return;
  if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
  try { entry.watcher?.close(); } catch { /* non-fatal */ }
  sessions.delete(sessionId);
}

/** @internal Test-only */
export function _resetForTesting(): void {
  for (const sessionId of [...sessions.keys()]) stopForSession(sessionId);
  enabled = true;
  win = null;
}

/** @internal Test-only */
export function _getSessionCount(): number {
  return sessions.size;
}
