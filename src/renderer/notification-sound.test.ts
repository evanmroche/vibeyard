import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockAppState = vi.hoisted(() => {
  type RemoveHandler = (data: { sessionId: string }) => void;
  const removeHandlers: RemoveHandler[] = [];
  const state = {
    activeProjectId: 'proj-1',
    projects: [
      {
        id: 'proj-1',
        activeSessionId: 'active-session',
        sessions: [
          { id: 'active-session', name: 'Active Session' },
          { id: 'bg-session', name: 'Background Session' },
        ],
      },
    ],
    preferences: {
      soundOnSessionWaiting: true,
    },
    get activeProject() {
      return state.projects.find(p => p.id === state.activeProjectId);
    },
    on: vi.fn((event: string, handler: RemoveHandler) => {
      if (event === 'session-removed') removeHandlers.push(handler);
    }),
    _fireSessionRemoved(sessionId: string) {
      for (const h of removeHandlers) h({ sessionId });
    },
    _clearHandlers() {
      removeHandlers.length = 0;
    },
  };
  return state;
});

vi.mock('./state.js', () => ({
  appState: mockAppState,
}));

// Stub AudioContext so the module doesn't actually produce sound.
// Each chime creates 2 oscillators, so chimeCount === oscillatorCalls / 2.
let oscillatorCalls = 0;
const chimes = () => oscillatorCalls / 2;
class MockAudioContext {
  currentTime = 0;
  destination = {};
  createOscillator() {
    oscillatorCalls++;
    return {
      type: 'sine',
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
  }
  createGain() {
    return {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
  }
}
(globalThis as any).AudioContext = MockAudioContext;

let mockHasFocus = false;
if (typeof globalThis.document === 'undefined') {
  (globalThis as any).document = { hasFocus: () => mockHasFocus };
} else {
  vi.spyOn(document, 'hasFocus').mockImplementation(() => mockHasFocus);
}

import { _resetForTesting as resetActivity, setHookStatus, initSession } from './session-activity.js';
import { _resetForTesting as resetSoundNotif, initNotificationSound } from './notification-sound.js';

describe('notification-sound', () => {
  beforeEach(() => {
    resetActivity();
    resetSoundNotif();
    mockAppState._clearHandlers();
    mockAppState.preferences.soundOnSessionWaiting = true;
    mockAppState.activeProjectId = 'proj-1';
    mockAppState.projects[0].activeSessionId = 'active-session';
    mockHasFocus = false;
    oscillatorCalls = 0;
    initNotificationSound();
  });

  it('chimes on working → waiting for a background session', () => {
    initSession('bg-session');
    setHookStatus('bg-session', 'working');
    setHookStatus('bg-session', 'waiting');
    expect(chimes()).toBe(1);
  });

  it('chimes on working → completed for a background session', () => {
    initSession('bg-session');
    setHookStatus('bg-session', 'working');
    setHookStatus('bg-session', 'completed');
    expect(chimes()).toBe(1);
  });

  it('chimes on waiting → input (fresh-session permission prompt)', () => {
    initSession('bg-session');
    setHookStatus('bg-session', 'input');
    expect(chimes()).toBe(1);
  });

  it('does not chime twice on input → input', () => {
    initSession('bg-session');
    setHookStatus('bg-session', 'input');
    setHookStatus('bg-session', 'input');
    expect(chimes()).toBe(1);
  });

  it('does not chime when preference is disabled', () => {
    mockAppState.preferences.soundOnSessionWaiting = false;
    initSession('bg-session');
    setHookStatus('bg-session', 'working');
    setHookStatus('bg-session', 'waiting');
    expect(chimes()).toBe(0);
  });

  it('does not chime for the active session when app is focused', () => {
    mockHasFocus = true;
    initSession('active-session');
    setHookStatus('active-session', 'working');
    setHookStatus('active-session', 'waiting');
    expect(chimes()).toBe(0);
  });

  it('chimes for the active session when app is unfocused', () => {
    mockHasFocus = false;
    initSession('active-session');
    setHookStatus('active-session', 'working');
    setHookStatus('active-session', 'waiting');
    expect(chimes()).toBe(1);
  });

  it('chimes for background sessions even when app is focused', () => {
    mockHasFocus = true;
    initSession('bg-session');
    setHookStatus('bg-session', 'working');
    setHookStatus('bg-session', 'waiting');
    expect(chimes()).toBe(1);
  });

  it('registers a session-removed handler for cleanup', () => {
    // initNotificationSound runs in beforeEach; it must subscribe exactly
    // once to 'session-removed' to clean up its previousStatus map.
    expect(mockAppState.on).toHaveBeenCalledWith('session-removed', expect.any(Function));
  });

  it('handles session-removed without crashing', () => {
    initSession('bg-session');
    setHookStatus('bg-session', 'working');
    setHookStatus('bg-session', 'waiting');
    // Fire the removed event — should not throw, should not chime.
    expect(() => mockAppState._fireSessionRemoved('bg-session')).not.toThrow();
    expect(chimes()).toBe(1);
  });
});
