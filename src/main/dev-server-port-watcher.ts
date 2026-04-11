/**
 * Unix-only LISTEN-socket poller. For each active PTY session, periodically
 * scans `lsof` filtered to the PTY's descendant pid set and emits a
 * `http://localhost:<port>` URL when a new port appears. This is the
 * authoritative dev-server detector on Unix; the regex fallback in
 * `dev-server-detector.ts` is only used on Windows.
 */
import { execFile } from 'child_process';
import { collectDescendantPids } from './pty-manager';

export const INITIAL_TICK_MS = 500;
export const CADENCE_MS = 1500;
const EXEC_TIMEOUT_MS = 2000;

interface SessionState {
  ptyPid: number;
  timer: NodeJS.Timeout | null;
  baseline: Set<number> | null;
  lastEmittedPort: number | null;
  onDetected: (url: string) => void;
}

const state = new Map<string, SessionState>();

// lsof emits these literals in the name field of a LISTEN socket.
// URL-style regexes (dev-server-detector.ts) can't be reused here because
// lsof never writes subdomain hostnames for a bind — only the literal.
const LOCAL_HOST_LITERALS = new Set([
  '*',
  '127.0.0.1',
  '::1',
  '[::1]',
  '0.0.0.0',
  '[::]',
  'localhost',
]);

/**
 * Parse the output of `lsof -Fn -iTCP -sTCP:LISTEN -nP -p <csv>`.
 * Each LISTEN socket produces a line of the form `n<host>:<port>`.
 * Some lsof builds also emit header fields starting with `p` (pid);
 * we ignore anything that isn't a name field.
 */
export function parseLsofListenPorts(stdout: string): number[] {
  const ports = new Set<number>();
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('n')) continue;
    const nameField = line.slice(1);
    // `[::1]:5173` → split on last colon, not first.
    const lastColon = nameField.lastIndexOf(':');
    if (lastColon < 0) continue;
    const host = nameField.slice(0, lastColon);
    const port = parseInt(nameField.slice(lastColon + 1), 10);
    if (!Number.isFinite(port) || port < 1024 || port > 65535) continue;
    if (!LOCAL_HOST_LITERALS.has(host)) continue;
    ports.add(port);
  }
  return Array.from(ports).sort((a, b) => a - b);
}

async function scanListenPorts(ptyPid: number): Promise<number[]> {
  let pids: number[];
  try {
    pids = await collectDescendantPids(ptyPid);
  } catch {
    return [];
  }
  if (pids.length === 0) return [];

  return new Promise((resolve) => {
    execFile(
      'lsof',
      ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fn', '-p', pids.join(',')],
      { timeout: EXEC_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        // lsof exits 1 when no FDs match — a normal "nothing listening"
        // result, not a failure. Only bail on other non-zero codes.
        if (!stdout) { resolve([]); return; }
        if (err && err.code !== 1) { resolve([]); return; }
        resolve(parseLsofListenPorts(stdout));
      }
    );
  });
}

function scheduleTick(sessionId: string, delayMs: number): void {
  const s = state.get(sessionId);
  if (!s) return;
  s.timer = setTimeout(() => runTick(sessionId), delayMs);
  s.timer.unref();
}

async function runTick(sessionId: string): Promise<void> {
  if (!state.has(sessionId)) return;
  const ptyPid = state.get(sessionId)!.ptyPid;

  const ports = await scanListenPorts(ptyPid);

  // Session may have been stopped while the scan was in flight.
  const live = state.get(sessionId);
  if (!live) return;

  if (live.baseline === null) {
    live.baseline = new Set(ports);
    scheduleTick(sessionId, CADENCE_MS);
    return;
  }

  const newPorts = ports.filter((p) => !live.baseline!.has(p));
  if (newPorts.length > 0) {
    // Smallest new port = canonical user-facing port over HMR/worker ports.
    const bestPort = newPorts[0]!;
    if (bestPort !== live.lastEmittedPort) {
      live.lastEmittedPort = bestPort;
      try {
        live.onDetected(`http://localhost:${bestPort}`);
      } catch {
        // A throwing listener must not kill the poll loop.
      }
    }
  } else if (live.lastEmittedPort !== null && !ports.includes(live.lastEmittedPort)) {
    // Previously-detected server went away — reset so a relaunch on a
    // different port is treated as a fresh detection.
    live.lastEmittedPort = null;
  }

  scheduleTick(sessionId, CADENCE_MS);
}

/**
 * Begin watching a PTY's descendant process tree for LISTEN sockets.
 * No-op on Windows. Safe to call twice for the same sessionId — the
 * previous watcher is replaced.
 */
export function startWatching(
  sessionId: string,
  ptyPid: number,
  onDetected: (url: string) => void,
): void {
  if (process.platform === 'win32') return;
  if (!Number.isFinite(ptyPid) || ptyPid <= 0) return;

  stopWatching(sessionId);

  state.set(sessionId, {
    ptyPid,
    timer: null,
    baseline: null,
    lastEmittedPort: null,
    onDetected,
  });
  scheduleTick(sessionId, INITIAL_TICK_MS);
}

export function stopWatching(sessionId: string): void {
  const s = state.get(sessionId);
  if (!s) return;
  if (s.timer) clearTimeout(s.timer);
  state.delete(sessionId);
}

/** Test-only: wipe all watcher state. */
export function _resetForTesting(): void {
  for (const s of state.values()) {
    if (s.timer) clearTimeout(s.timer);
  }
  state.clear();
}
