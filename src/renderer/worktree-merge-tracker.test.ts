import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  startMerge,
  completeMerge,
  getInFlight,
  hasInFlight,
  onChange,
  _resetForTesting,
} from './worktree-merge-tracker';

beforeEach(() => {
  _resetForTesting();
});

describe('startMerge', () => {
  it('adds an in-flight entry', () => {
    startMerge('s1', 'feature', 'main');
    const inFlight = getInFlight();
    expect(inFlight).toHaveLength(1);
    expect(inFlight[0].sessionId).toBe('s1');
    expect(inFlight[0].sessionName).toBe('feature');
    expect(inFlight[0].targetBranch).toBe('main');
  });

  it('notifies listeners', () => {
    const cb = vi.fn();
    onChange(cb);
    startMerge('s1', 'feature', 'main');
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('replaces an existing entry for the same sessionId', () => {
    startMerge('s1', 'old', 'main');
    startMerge('s1', 'new', 'develop');
    const inFlight = getInFlight();
    expect(inFlight).toHaveLength(1);
    expect(inFlight[0].sessionName).toBe('new');
    expect(inFlight[0].targetBranch).toBe('develop');
  });
});

describe('completeMerge', () => {
  it('removes an in-flight entry and notifies', () => {
    startMerge('s1', 'feature', 'main');
    const cb = vi.fn();
    onChange(cb);
    completeMerge('s1');
    expect(getInFlight()).toHaveLength(0);
    expect(hasInFlight()).toBe(false);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('is a no-op (no notify) for unknown ids', () => {
    const cb = vi.fn();
    onChange(cb);
    completeMerge('does-not-exist');
    expect(cb).not.toHaveBeenCalled();
  });
});

describe('hasInFlight', () => {
  it('reflects current state', () => {
    expect(hasInFlight()).toBe(false);
    startMerge('s1', 'feature', 'main');
    expect(hasInFlight()).toBe(true);
    completeMerge('s1');
    expect(hasInFlight()).toBe(false);
  });
});

describe('onChange unsubscribe', () => {
  it('returns a function that removes the listener', () => {
    const cb = vi.fn();
    const off = onChange(cb);
    startMerge('s1', 'feature', 'main');
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    completeMerge('s1');
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
