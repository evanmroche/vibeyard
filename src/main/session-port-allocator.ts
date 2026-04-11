/**
 * Per-session dev-server port allocator.
 *
 * Each worktree session gets a unique PORT env var at PTY spawn time so
 * concurrent `npm run dev` invocations don't collide on 3000/5173/etc.
 * Ports are scanned from PORT_BASE upward via a short-lived `net.Server`
 * bind probe; allocations live only in an in-memory `Map` keyed by
 * sessionId, so nothing is persisted across app restarts.
 */

import * as net from 'net';

const PORT_BASE = 3100;
const PORT_MAX = 3999;

const assigned = new Map<string, number>();

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    try {
      server.listen({ host: '127.0.0.1', port, exclusive: true });
    } catch {
      resolve(false);
    }
  });
}

/**
 * Reserve a port for a session. Idempotent — returns the same port if the
 * session already has one. Scans PORT_BASE..PORT_MAX, skipping any port
 * already held by another session in this allocator or bound by any other
 * process on the machine. Returns null if the entire range is exhausted.
 */
export async function acquirePort(sessionId: string): Promise<number | null> {
  const existing = assigned.get(sessionId);
  if (existing !== undefined) return existing;

  const inUse = new Set(assigned.values());
  for (let port = PORT_BASE; port <= PORT_MAX; port++) {
    if (inUse.has(port)) continue;
    if (await isPortFree(port)) {
      assigned.set(sessionId, port);
      return port;
    }
  }
  return null;
}

export function releasePort(sessionId: string): void {
  assigned.delete(sessionId);
}

export function getAssignedPort(sessionId: string): number | undefined {
  return assigned.get(sessionId);
}

/** Test-only: wipe all allocations. */
export function _resetForTesting(): void {
  assigned.clear();
}
