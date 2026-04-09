import { describe, it, expect } from 'vitest';
import {
  decidePreservedCloseAction,
  applyPreservedCloseAction,
} from './worktree-preserved.js';
import type { PreservedWorktreeRecord, WorktreeCloseResult } from './types.js';

const NOW = '2026-04-09T20:00:00.000Z';

function record(overrides: Partial<PreservedWorktreeRecord> = {}): PreservedWorktreeRecord {
  return {
    sessionId: 'orig-1',
    projectId: 'p1',
    sessionName: 'feature',
    worktreePath: '/proj/.vibeyard-worktrees/orig-1',
    branchName: 'vibeyard/orig-1-feature',
    baseBranch: 'main',
    reason: 'unresolvable merge conflict',
    preservedAt: '2026-04-08T10:00:00.000Z',
    ...overrides,
  };
}

function closeInput(overrides: Partial<Parameters<typeof decidePreservedCloseAction>[0]> = {}) {
  return {
    parent: undefined,
    autoClearOnMerged: true,
    closingSessionId: 'sess-1',
    closingSessionName: 'feature',
    closingProjectId: 'p1',
    worktreeBranch: 'vibeyard/sess-1-feature',
    worktreeBaseBranch: 'main',
    worktreePath: '/proj/.vibeyard-worktrees/sess-1',
    nowIso: NOW,
    result: { status: 'preserved', reason: 'x' } as WorktreeCloseResult,
    ...overrides,
  };
}

describe('decidePreservedCloseAction', () => {
  describe('status: preserved, no parent', () => {
    it('returns add with a fresh record', () => {
      const action = decidePreservedCloseAction(closeInput({
        result: { status: 'preserved', reason: 'conflict' },
      }));
      expect(action.kind).toBe('add');
      if (action.kind !== 'add') throw new Error();
      expect(action.record.sessionId).toBe('sess-1');
      expect(action.record.reason).toBe('conflict');
      expect(action.record.preservedAt).toBe(NOW);
    });

    it('prefers result.worktreePath over the input worktreePath', () => {
      const action = decidePreservedCloseAction(closeInput({
        worktreePath: '/original/path',
        result: { status: 'preserved', reason: 'x', worktreePath: '/resolved/path' },
      }));
      if (action.kind !== 'add') throw new Error();
      expect(action.record.worktreePath).toBe('/resolved/path');
    });
  });

  describe('status: preserved, with parent', () => {
    it('updates the parent in place, clearing fix link and resolved marker', () => {
      const parent = record({ sessionId: 'parent-1', activeFixSessionId: 'sess-1', resolvedAt: 'old' });
      const action = decidePreservedCloseAction(closeInput({
        parent,
        result: { status: 'preserved', reason: 'still conflicted' },
      }));
      expect(action.kind).toBe('update');
      if (action.kind !== 'update') throw new Error();
      expect(action.sessionId).toBe('parent-1');
      expect(action.patch.reason).toBe('still conflicted');
      expect(action.patch.activeFixSessionId).toBeUndefined();
      expect(action.patch.resolvedAt).toBeUndefined();
      expect(action.patch.conflictFiles).toBeUndefined();
      expect(action.patch.preservedAt).toBe(NOW);
    });
  });

  describe('status: merged/skipped, no parent', () => {
    it('returns remove for defensive stale cleanup', () => {
      const action = decidePreservedCloseAction(closeInput({
        result: { status: 'merged', reason: 'ok' },
      }));
      expect(action).toEqual({ kind: 'remove', sessionId: 'sess-1' });
    });

    it('treats skipped the same as merged', () => {
      const action = decidePreservedCloseAction(closeInput({
        result: { status: 'skipped', reason: 'ok' },
      }));
      expect(action.kind).toBe('remove');
    });
  });

  describe('status: merged, with parent', () => {
    it('removes parent when autoClearOnMerged = true', () => {
      const parent = record({ sessionId: 'parent-1', activeFixSessionId: 'sess-1' });
      const action = decidePreservedCloseAction(closeInput({
        parent,
        autoClearOnMerged: true,
        result: { status: 'merged', reason: 'ok' },
      }));
      expect(action).toEqual({ kind: 'remove', sessionId: 'parent-1' });
    });

    it('marks parent resolved when autoClearOnMerged = false', () => {
      const parent = record({ sessionId: 'parent-1', activeFixSessionId: 'sess-1' });
      const action = decidePreservedCloseAction(closeInput({
        parent,
        autoClearOnMerged: false,
        result: { status: 'merged', reason: 'ok' },
      }));
      expect(action.kind).toBe('update');
      if (action.kind !== 'update') throw new Error();
      expect(action.sessionId).toBe('parent-1');
      expect(action.patch.resolvedAt).toBe(NOW);
      expect(action.patch.activeFixSessionId).toBeUndefined();
    });
  });
});

describe('applyPreservedCloseAction', () => {
  it('add appends the record, replacing any existing entry with the same sessionId', () => {
    const start = [record({ sessionId: 'a', reason: 'old' }), record({ sessionId: 'b' })];
    const next = applyPreservedCloseAction(start, {
      kind: 'add',
      record: record({ sessionId: 'a', reason: 'new' }),
    });
    expect(next).toHaveLength(2);
    const a = next.find(r => r.sessionId === 'a')!;
    expect(a.reason).toBe('new');
  });

  it('update patches a matching record; no-op when id is missing', () => {
    const start = [record({ sessionId: 'a', reason: 'old' })];
    const next = applyPreservedCloseAction(start, {
      kind: 'update',
      sessionId: 'a',
      patch: { reason: 'new' },
    });
    expect(next[0].reason).toBe('new');

    const unchanged = applyPreservedCloseAction(start, {
      kind: 'update',
      sessionId: 'nope',
      patch: { reason: 'x' },
    });
    expect(unchanged).toBe(start);
  });

  it('remove filters by sessionId', () => {
    const start = [record({ sessionId: 'a' }), record({ sessionId: 'b' })];
    const next = applyPreservedCloseAction(start, { kind: 'remove', sessionId: 'a' });
    expect(next).toHaveLength(1);
    expect(next[0].sessionId).toBe('b');
  });

  it('noop returns the same reference', () => {
    const start = [record()];
    const next = applyPreservedCloseAction(start, { kind: 'noop' });
    expect(next).toBe(start);
  });
});
