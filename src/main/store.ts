import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { PersistedState } from '../shared/types';

export type { SessionRecord, ProjectRecord, Preferences, PersistedState } from '../shared/types';

const STATE_DIR = path.join(os.homedir(), '.vibeyard');
const STATE_FILE = path.join(STATE_DIR, 'state.json');

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let cachedState: PersistedState | null = null;

function defaultState(): PersistedState {
  return {
    version: 1,
    projects: [],
    activeProjectId: null,
    preferences: { soundOnSessionWaiting: true, notificationsDesktop: true, debugMode: false, sessionHistoryEnabled: true, insightsEnabled: true, autoTitleEnabled: true, theme: 'midnight-red' },
  };
}

export function loadState(): PersistedState {
  if (cachedState) return cachedState;
  for (const file of [STATE_FILE, STATE_FILE + '.tmp']) {
    try {
      const raw = fs.readFileSync(file, 'utf-8');
      const parsed = JSON.parse(raw) as PersistedState;
      if (parsed.version !== 1) continue;
      migrateSessionIds(parsed);
      if (file !== STATE_FILE) {
        console.warn('Recovered state from temp file');
      }
      cachedState = parsed;
      return parsed;
    } catch {
      continue;
    }
  }
  console.warn('No valid state file found, using defaults');
  cachedState = defaultState();
  return cachedState;
}

/** Migrate legacy claudeSessionId fields to cliSessionId */
function migrateSessionIds(state: PersistedState): void {
  for (const project of state.projects) {
    for (const session of project.sessions) {
      const s = session as unknown as Record<string, unknown>;
      if (s.claudeSessionId !== undefined && s.cliSessionId === undefined) {
        s.cliSessionId = s.claudeSessionId;
      }
      if (!s.providerId) {
        s.providerId = 'claude';
      }
    }
  }
}

export function saveState(state: PersistedState): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
  }
  cachedState = state;
  saveTimer = setTimeout(() => {
    writeStateAtomically(state);
    saveTimer = null;
  }, 300);
}

export function flushState(): void {
  if (cachedState) {
    saveStateSync(cachedState);
  }
}

export function saveStateSync(state: PersistedState): void {
  cachedState = state;
  writeStateAtomically(state);
}

export function _resetForTesting(): void {
  cachedState = null;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
}

/**
 * Locate a session by id and return its Vibeyard worktree context if one is
 * attached. Returns null when the session isn't found or isn't backed by a
 * worktree. Shared by `ipc-handlers` (to install guardrails + thread env
 * vars) and `hook-status` (to gate Super YOLO auto-injection).
 */
export function findSessionWorktreeContext(
  state: PersistedState,
  sessionId: string,
): { worktreePath: string; worktreeBranch: string; baseBranch: string; projectPath: string } | null {
  for (const project of state.projects) {
    const session = project.sessions.find((s) => s.id === sessionId);
    if (!session) continue;
    if (!session.worktreePath || !session.worktreeBranch || !session.worktreeBaseBranch) {
      return null;
    }
    return {
      worktreePath: session.worktreePath,
      worktreeBranch: session.worktreeBranch,
      baseBranch: session.worktreeBaseBranch,
      projectPath: project.path,
    };
  }
  return null;
}

function writeStateAtomically(state: PersistedState): void {
  try {
    if (!fs.existsSync(STATE_DIR)) {
      fs.mkdirSync(STATE_DIR, { recursive: true });
    }
    const tmpFile = STATE_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpFile, STATE_FILE);
  } catch (err) {
    console.error('Failed to save state:', err);
  }
}
