import { describe, it, expect } from 'vitest';
import { formatSyncResult } from './git-sync-result';

describe('formatSyncResult', () => {
  it('reports push success with branch name', () => {
    expect(formatSyncResult({
      branch: 'main', fetched: true, pushed: true, output: '',
    })).toEqual({ level: 'success', message: 'Fetched & pushed main' });
  });

  it('reports fetch-only when there is nothing to push', () => {
    expect(formatSyncResult({
      branch: 'main', fetched: true, pushed: false, output: '',
    })).toEqual({ level: 'success', message: 'Fetched (nothing to push)' });
  });

  it('reports the error first line, truncated to 200 chars', () => {
    const long = 'x'.repeat(300);
    const r = formatSyncResult({
      branch: null, fetched: false, pushed: false,
      error: `${long}\nsecond line`, output: '',
    });
    expect(r.level).toBe('error');
    expect(r.message.startsWith('Sync failed: ')).toBe(true);
    expect(r.message.includes('second line')).toBe(false);
    expect(r.message.length).toBeLessThanOrEqual('Sync failed: '.length + 200);
  });

  it('handles each skip reason distinctly', () => {
    expect(formatSyncResult({
      branch: null, fetched: false, pushed: false, skipped: 'no-remote', output: '',
    }).message).toMatch(/remote/i);

    expect(formatSyncResult({
      branch: null, fetched: true, pushed: false, skipped: 'detached-head', output: '',
    }).message).toMatch(/detached/i);

    expect(formatSyncResult({
      branch: 'vibeyard/abc', fetched: true, pushed: false, skipped: 'live-session-branch', output: '',
    }).message).toMatch(/vibeyard\/abc/);
  });

  it('returns idle for a null-result edge case', () => {
    const r = formatSyncResult({
      branch: null, fetched: false, pushed: false, output: '',
    });
    expect(r.level).toBe('idle');
  });
});
