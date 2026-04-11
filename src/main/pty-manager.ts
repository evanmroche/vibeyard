import * as pty from 'node-pty';
import { execSync, execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import type { ProviderId } from '../shared/types';
import { getProvider } from './providers/registry';
import { registerSession } from './hook-status';
import { buildWorktreeEnv, type WorktreeContext } from './worktree-guardrail/env';
import { isSuperYoloEnabled } from './super-yolo-cache';

interface PtyInstance {
  process: pty.IPty;
  sessionId: string;
}

const ptys = new Map<string, PtyInstance>();
const silencedExits = new Set<string>();

/**
 * Get the full PATH by sourcing the user's login shell.
 * When Electron is launched from macOS Finder/Dock, process.env.PATH
 * is minimal (/usr/bin:/bin:/usr/sbin:/sbin) and misses nvm, homebrew, etc.
 * We resolve this once by running a login shell to get the real PATH.
 */
let cachedFullPath: string | null = null;

export function getFullPath(): string {
  if (cachedFullPath) return cachedFullPath;

  const isWin = process.platform === 'win32';
  const pathSep = isWin ? ';' : ':';
  const currentPath = process.env.PATH || '';

  if (isWin) {
    // On Windows, PATH is generally correct — just ensure npm/appdata dirs are present
    const home = os.homedir();
    const extraDirs = [
      path.join(home, 'AppData', 'Roaming', 'npm'),
      path.join(home, '.local', 'bin'),
    ];
    const pathSet = new Set(currentPath.split(pathSep));
    for (const dir of extraDirs) {
      pathSet.add(dir);
    }
    cachedFullPath = Array.from(pathSet).join(pathSep);
    return cachedFullPath;
  }

  const shell = process.env.SHELL || '/bin/zsh';

  // Try to get the real PATH from a login shell
  try {
    const shellPath = execSync(`${shell} -ilc 'echo __PATH__=$PATH'`, {
      encoding: 'utf-8',
      timeout: 5000,
      env: { ...process.env, HOME: os.homedir() },
    });
    const match = shellPath.match(/__PATH__=(.+)/);
    if (match && match[1]) {
      cachedFullPath = match[1].trim();
      return cachedFullPath;
    }
  } catch (err) { console.warn('Failed to resolve PATH from login shell:', err); }

  // Fallback: merge current PATH with common directories
  const home = os.homedir();
  const extraDirs = [
    '/usr/local/bin',
    '/opt/homebrew/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    '/usr/local/sbin',
    '/opt/homebrew/sbin',
  ];

  const pathSet = new Set(currentPath.split(pathSep));
  for (const dir of extraDirs) {
    pathSet.add(dir);
  }
  cachedFullPath = Array.from(pathSet).join(pathSep);
  return cachedFullPath;
}

export function spawnPty(
  sessionId: string,
  cwd: string,
  cliSessionId: string | null,
  isResume: boolean,
  extraArgs: string,
  providerId: ProviderId,
  initialPrompt: string | undefined,
  onData: (data: string) => void,
  onExit: (exitCode: number, signal?: number) => void,
  worktreeContext?: WorktreeContext,
  assignedPort?: number
): void {
  if (ptys.has(sessionId)) {
    // Silence the old PTY's exit event so it doesn't remove the new session
    silencedExits.add(sessionId);
    killPty(sessionId);
  }

  registerSession(sessionId);

  const provider = getProvider(providerId);
  const baseEnv: Record<string, string> = { ...process.env } as Record<string, string>;
  if (worktreeContext) {
    Object.assign(baseEnv, buildWorktreeEnv(worktreeContext));
  }
  if (assignedPort !== undefined) {
    baseEnv.PORT = String(assignedPort);
  }
  const env = provider.buildEnv(sessionId, baseEnv);
  const superYolo = worktreeContext ? isSuperYoloEnabled() : false;
  const args = provider.buildArgs({ cliSessionId, isResume, extraArgs, initialPrompt, cwd, superYolo });
  const shell = provider.resolveBinaryPath();

  const ptyProcess = pty.spawn(shell, args, {
    name: 'xterm-256color',
    cols: 120,
    rows: 30,
    cwd,
    env,
  });

  ptyProcess.onData((data) => onData(data));
  ptyProcess.onExit(({ exitCode, signal }) => {
    // Only remove from map if this PTY is still the active one for this session
    const current = ptys.get(sessionId);
    if (current?.process === ptyProcess) {
      ptys.delete(sessionId);
    }
    onExit(exitCode, signal);
  });

  ptys.set(sessionId, { process: ptyProcess, sessionId });
}

export function writePty(sessionId: string, data: string): void {
  const instance = ptys.get(sessionId);
  if (instance) {
    instance.process.write(data);
  }
}

export function resizePty(sessionId: string, cols: number, rows: number): void {
  const instance = ptys.get(sessionId);
  if (instance) {
    instance.process.resize(cols, rows);
  }
}

export function killPty(sessionId: string): void {
  const instance = ptys.get(sessionId);
  if (instance) {
    instance.process.kill();
    ptys.delete(sessionId);
  }
}

export function getPtyPid(sessionId: string): number | null {
  return ptys.get(sessionId)?.process.pid ?? null;
}

/**
 * BFS walk of a process's descendant tree. Returns the root pid plus every
 * descendant pid reachable through the parent→child chain, in BFS order so
 * `pids[pids.length - 1]` is the deepest-reached process. Unix-only; on
 * Windows resolves to `[rootPid]`.
 *
 * Uses a single `ps -axo pid=,ppid=` invocation — one fork per call instead
 * of the recursive `pgrep -P` fanout this used to do.
 */
export function collectDescendantPids(rootPid: number): Promise<number[]> {
  if (process.platform === 'win32') return Promise.resolve([rootPid]);

  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-axo', 'pid=,ppid='],
      { timeout: 2000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([rootPid]);
          return;
        }

        const childrenByParent = new Map<number, number[]>();
        for (const line of stdout.split('\n')) {
          const parts = line.trim().split(/\s+/);
          if (parts.length < 2) continue;
          const pid = parseInt(parts[0]!, 10);
          const ppid = parseInt(parts[1]!, 10);
          if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
          const bucket = childrenByParent.get(ppid);
          if (bucket) bucket.push(pid);
          else childrenByParent.set(ppid, [pid]);
        }

        const collected: number[] = [rootPid];
        const seen = new Set<number>([rootPid]);
        const queue: number[] = [rootPid];
        while (queue.length > 0) {
          const parent = queue.shift()!;
          const children = childrenByParent.get(parent);
          if (!children) continue;
          for (const child of children) {
            if (seen.has(child)) continue;
            seen.add(child);
            collected.push(child);
            queue.push(child);
          }
        }
        resolve(collected);
      }
    );
  });
}

export function spawnShellPty(
  sessionId: string,
  cwd: string,
  onData: (data: string) => void,
  onExit: (exitCode: number, signal?: number) => void
): void {
  if (ptys.has(sessionId)) {
    killPty(sessionId);
  }

  const shell = process.platform === 'win32'
    ? (process.env.COMSPEC || 'cmd.exe')
    : (process.env.SHELL || '/bin/zsh');
  const shellEnv = { ...process.env, PATH: getFullPath() };
  const ptyProcess = pty.spawn(shell, [], {
    name: 'xterm-256color',
    cols: 120,
    rows: 15,
    cwd,
    env: shellEnv,
  });

  ptyProcess.onData((data) => onData(data));
  ptyProcess.onExit(({ exitCode, signal }) => {
    ptys.delete(sessionId);
    onExit(exitCode, signal);
  });

  ptys.set(sessionId, { process: ptyProcess, sessionId });
}

export function isSilencedExit(sessionId: string): boolean {
  return silencedExits.delete(sessionId);
}

export function killAllPtys(): void {
  for (const [id] of ptys) {
    killPty(id);
  }
}

/**
 * Get the current working directory of a PTY's deepest child process.
 * Unix-only (Windows returns null — no reliable API for child-process cwd).
 */
export async function getPtyCwd(sessionId: string): Promise<string | null> {
  const instance = ptys.get(sessionId);
  if (!instance) return null;
  if (process.platform === 'win32') return null;

  const pids = await collectDescendantPids(instance.process.pid);
  const deepestPid = pids[pids.length - 1]!;

  return new Promise((resolve) => {
    execFile(
      'lsof',
      ['-a', '-d', 'cwd', '-Fn', '-p', String(deepestPid)],
      { timeout: 3000 },
      (err, stdout) => {
        if (err) { resolve(null); return; }
        for (const line of stdout.split('\n')) {
          if (line.startsWith('n') && line.length > 1) {
            resolve(line.slice(1));
            return;
          }
        }
        resolve(null);
      }
    );
  });
}
