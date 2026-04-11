import { describe, it, expect } from 'vitest';
import {
  MergeConflictLogEntry,
  MAX_ENTRIES,
  appendEntry,
  trimToMax,
  markResolved,
  markAbandoned,
  renderMarkdown,
} from './merge-conflict-log';

function makeEntry(
  id: string,
  status: MergeConflictLogEntry['status'] = 'unresolved',
): MergeConflictLogEntry {
  return {
    id,
    branch: `vibeyard/${id}`,
    base: 'main',
    sessionName: `Session ${id}`,
    detectedAt: `2026-04-11T00:00:0${id}Z`,
    files: [`src/${id}.ts`],
    status,
  };
}

describe('merge-conflict-log: appendEntry + trimToMax', () => {
  it('prepends newest entry', () => {
    const a = makeEntry('1');
    const b = makeEntry('2');
    const log = appendEntry(appendEntry([], a), b);
    expect(log.map(e => e.id)).toEqual(['2', '1']);
  });

  it('replaces an existing entry with the same id rather than duplicating', () => {
    const a = makeEntry('1');
    const a2 = { ...makeEntry('1'), sessionName: 'renamed' };
    const log = appendEntry(appendEntry([], a), a2);
    expect(log.length).toBe(1);
    expect(log[0].sessionName).toBe('renamed');
  });

  it('trims to MAX_ENTRIES on append', () => {
    let log: MergeConflictLogEntry[] = [];
    for (let i = 0; i < MAX_ENTRIES + 5; i++) {
      log = appendEntry(log, makeEntry(String(i)));
    }
    expect(log.length).toBe(MAX_ENTRIES);
    expect(log[0].id).toBe(String(MAX_ENTRIES + 4));
  });

  it('trimToMax respects explicit max', () => {
    const log = [makeEntry('a'), makeEntry('b'), makeEntry('c')];
    expect(trimToMax(log, 2).map(e => e.id)).toEqual(['a', 'b']);
  });
});

describe('merge-conflict-log: mark + render', () => {
  it('markResolved patches matching id', () => {
    const log = [makeEntry('1'), makeEntry('2')];
    const next = markResolved(log, '1', {
      resolvedAt: '2026-04-11T01:00:00Z',
      resolution: 'took ours',
      mergeCommit: 'abc123',
    });
    expect(next[0].status).toBe('resolved');
    expect(next[0].resolvedAt).toBe('2026-04-11T01:00:00Z');
    expect(next[0].resolution).toBe('took ours');
    expect(next[0].mergeCommit).toBe('abc123');
    expect(next[1]).toEqual(log[1]);
  });

  it('markResolved no-ops when id missing', () => {
    const log = [makeEntry('1')];
    const next = markResolved(log, 'nope', {
      resolvedAt: 'x',
      resolution: 'y',
    });
    expect(next).toEqual(log);
  });

  it('markAbandoned sets status + resolvedAt', () => {
    const log = [makeEntry('1')];
    const next = markAbandoned(log, '1', '2026-04-11T02:00:00Z');
    expect(next[0].status).toBe('abandoned');
    expect(next[0].resolvedAt).toBe('2026-04-11T02:00:00Z');
  });

  it('renderMarkdown emits header + one section per entry', () => {
    const log = [
      {
        ...makeEntry('1', 'resolved'),
        resolvedAt: '2026-04-11T01:00:00Z',
        resolution: 'took ours',
        mergeCommit: 'abc123',
      },
      makeEntry('2'),
    ];
    const md = renderMarkdown(log);
    expect(md).toContain('# Vibeyard merge conflict log');
    expect(md).toContain('## Session 1');
    expect(md).toContain('## Session 2');
    expect(md).toContain('took ours');
    expect(md).toContain('unresolved');
    expect(md).toContain('vibeyard/1');
  });

  it('renderMarkdown on empty log emits only the header', () => {
    const md = renderMarkdown([]);
    expect(md).toContain('# Vibeyard merge conflict log');
    expect(md).not.toContain('##');
  });
});
