export type SessionStatus = 'working' | 'waiting' | 'idle' | 'completed' | 'input';

type StatusChangeCallback = (sessionId: string, status: SessionStatus) => void;

interface SessionState {
  status: SessionStatus;
  interrupted: boolean;
  pendingTimer: ReturnType<typeof setTimeout> | null;
}

// Debounce window for Stop/StopFailure hooks. Claude Code auto-retries on
// transient API errors, firing StopFailure between retries. Delay applying
// the transition so the next resume signal (PostToolUse/UserPromptSubmit)
// can cancel it before the UI flickers and the chime plays.
const STOP_DEBOUNCE_MS = 1500;

const sessions = new Map<string, SessionState>();
const listeners: StatusChangeCallback[] = [];

function setStatus(sessionId: string, status: SessionStatus): void {
  const state = sessions.get(sessionId);
  if (!state || state.status === status) return;
  state.status = status;
  for (const cb of listeners) cb(sessionId, status);
}

function clearPendingTimer(state: SessionState): void {
  if (state.pendingTimer) {
    clearTimeout(state.pendingTimer);
    state.pendingTimer = null;
  }
}

/**
 * Apply a hook-based status transition, running all guards. Called both
 * immediately from setHookStatus and deferred from the debounce timer, so
 * guards are re-evaluated at fire time rather than schedule time.
 */
function applyHookStatus(
  sessionId: string,
  status: 'working' | 'waiting' | 'completed' | 'input',
  hookName?: string,
): void {
  const state = sessions.get(sessionId);
  if (!state) return;

  // Don't let Stop/StopFailure ('waiting') overwrite a just-set 'completed' status.
  // Completed is sticky until a new prompt ('working') or PTY exit ('idle').
  if (status === 'waiting' && state.status === 'completed') return;

  // UserPromptSubmit is a deliberate new user action — always clears the interrupt flag.
  if (hookName === 'UserPromptSubmit') state.interrupted = false;

  // Ignore stale 'working' hooks that arrive after an interrupt (e.g. PostToolUse
  // firing after the user pressed Escape and we already transitioned to 'waiting').
  if (status === 'working' && state.interrupted) return;

  // Any non-working hook clears the interrupt flag (CLI reached a definitive state).
  if (status !== 'working') state.interrupted = false;

  setStatus(sessionId, status);
}

/**
 * Called when a hook-based status event is received from the main process.
 */
export function setHookStatus(sessionId: string, status: 'working' | 'waiting' | 'completed' | 'input', hookName?: string): void {
  const state = sessions.get(sessionId);
  if (!state) return;  // Ignore events for sessions not managed by Vibeyard

  // Any new signal supersedes a pending debounced transition — the incoming
  // hook takes precedence over the one we were waiting to apply.
  clearPendingTimer(state);

  // Debounce Stop/StopFailure transitions from 'working': these can fire
  // transiently during Claude Code's auto-retry on API errors. Wait a short
  // window to see if the session resumes (PostToolUse/UserPromptSubmit) before
  // committing to the terminal state. Guards are re-evaluated at fire time.
  const isStopHook = hookName === 'Stop' || hookName === 'StopFailure';
  const isTerminalStatus = status === 'waiting' || status === 'completed';
  if (state.status === 'working' && isStopHook && isTerminalStatus) {
    // state is captured in closure — safe because every code path that
    // removes or idles the session first calls clearPendingTimer, so this
    // callback cannot fire against a stale session.
    state.pendingTimer = setTimeout(() => {
      state.pendingTimer = null;
      applyHookStatus(sessionId, status, hookName);
    }, STOP_DEBOUNCE_MS);
    return;
  }

  applyHookStatus(sessionId, status, hookName);
}

export function initSession(sessionId: string): void {
  sessions.set(sessionId, { status: 'waiting', interrupted: false, pendingTimer: null });
  for (const cb of listeners) cb(sessionId, 'waiting');
}

export function notifyInterrupt(sessionId: string): void {
  const state = sessions.get(sessionId);
  if (!state || state.status !== 'working') return;
  clearPendingTimer(state);
  state.interrupted = true;
  setStatus(sessionId, 'waiting');
}

export function setIdle(sessionId: string): void {
  const state = sessions.get(sessionId);
  if (!state) return;
  clearPendingTimer(state);
  setStatus(sessionId, 'idle');
}

export function removeSession(sessionId: string): void {
  const state = sessions.get(sessionId);
  if (state) clearPendingTimer(state);
  sessions.delete(sessionId);
}

export function getStatus(sessionId: string): SessionStatus {
  return sessions.get(sessionId)?.status ?? 'idle';
}

/**
 * Gate predicate shared by notification-desktop and notification-sound.
 * Fires on any transition *into* 'input' (permission prompts / idle-prompts
 * are time-critical and must notify regardless of prior state), plus the
 * standard working → terminal transitions.
 */
export function shouldNotifyForStatus(prev: SessionStatus | undefined, status: SessionStatus): boolean {
  if (status === 'input' && prev !== 'input') return true;
  if (prev === 'working' && (status === 'waiting' || status === 'completed')) return true;
  return false;
}

export function onChange(callback: StatusChangeCallback): () => void {
  listeners.push(callback);
  return () => {
    const idx = listeners.indexOf(callback);
    if (idx !== -1) listeners.splice(idx, 1);
  };
}

/** @internal Test-only: reset all module state */
export function _resetForTesting(): void {
  for (const state of sessions.values()) clearPendingTimer(state);
  sessions.clear();
  listeners.length = 0;
}
