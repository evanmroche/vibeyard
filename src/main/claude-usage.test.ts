import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as path from 'path';

vi.mock('fs', () => ({
  readdirSync: vi.fn(),
  readFileSync: vi.fn(),
  statSync: vi.fn(),
}));

vi.mock('os', () => ({
  homedir: () => '/home/test',
}));

// Keep tests focused on block-building — stub the OAuth API fetcher so we don't
// hit the network or touch platform credentials.
vi.mock('./claude-oauth-usage', () => ({
  getOauthUsage: vi.fn().mockResolvedValue({
    fiveHourUtilization: null,
    fiveHourResetsAt: null,
    error: 'no-credentials' as const,
  }),
  _resetForTesting: vi.fn(),
}));

import * as fs from 'fs';
import { getUsageSnapshot, _resetForTesting } from './claude-usage';
import { getOauthUsage } from './claude-oauth-usage';

const PROJECTS_ROOT = path.join('/home/test', '.claude', 'projects');

/**
 * Helper: stage an in-memory filesystem for fs mocks.
 * dirs: map of directory → list of dirent-like { name, isDirectory, isFile }
 * files: map of file path → { content, mtimeMs }
 */
interface MockFile {
  content: string;
  mtimeMs: number;
}

function stageFs(files: Record<string, MockFile>): void {
  // Build directory tree from file paths.
  const dirs = new Map<string, Array<{ name: string; kind: 'file' | 'dir' }>>();
  for (const filePath of Object.keys(files)) {
    const parts = filePath.split(path.sep);
    for (let i = 0; i < parts.length - 1; i++) {
      const dir = parts.slice(0, i + 1).join(path.sep) || path.sep;
      const childName = parts[i + 1];
      const isLast = i === parts.length - 2;
      const kind = isLast ? 'file' : 'dir';
      let entries = dirs.get(dir);
      if (!entries) {
        entries = [];
        dirs.set(dir, entries);
      }
      if (!entries.find((e) => e.name === childName)) {
        entries.push({ name: childName, kind });
      }
    }
  }

  vi.mocked(fs.readdirSync).mockImplementation(((
    dir: string,
    _opts?: any,
  ) => {
    const entries = dirs.get(dir) || [];
    return entries.map((e) => ({
      name: e.name,
      isDirectory: () => e.kind === 'dir',
      isFile: () => e.kind === 'file',
    })) as any;
  }) as any);

  vi.mocked(fs.readFileSync).mockImplementation(((filePath: any, _enc?: any) => {
    const f = files[filePath as string];
    if (!f) throw new Error('ENOENT: ' + filePath);
    return f.content;
  }) as any);

  vi.mocked(fs.statSync).mockImplementation(((filePath: any) => {
    const f = files[filePath as string];
    if (!f) throw new Error('ENOENT: ' + filePath);
    return { mtimeMs: f.mtimeMs } as any;
  }) as any);
}

/** Helper: build a JSONL line representing an assistant usage entry. */
function jsonlLine(args: {
  ts: string;
  messageId?: string;
  input?: number;
  output?: number;
  cacheCreation?: number;
  cacheRead?: number;
}): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: args.ts,
    message: {
      id: args.messageId,
      usage: {
        input_tokens: args.input ?? 0,
        output_tokens: args.output ?? 0,
        cache_creation_input_tokens: args.cacheCreation ?? 0,
        cache_read_input_tokens: args.cacheRead ?? 0,
      },
    },
  });
}

beforeEach(() => {
  _resetForTesting();
  vi.restoreAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getUsageSnapshot', () => {
  it('returns empty snapshot when projects dir is missing', async () => {
    vi.mocked(fs.readdirSync).mockImplementation(() => {
      throw new Error('ENOENT');
    });
    const snap = await getUsageSnapshot();
    expect(snap.currentBlock).toBeNull();
    expect(snap.historicalMaxTokens).toBe(0);
  });

  it('returns a single active block for a single recent entry', async () => {
    const now = new Date('2026-04-08T12:30:00Z').getTime();
    vi.setSystemTime(now);

    stageFs({
      [path.join(PROJECTS_ROOT, 'proj1', 's1.jsonl')]: {
        mtimeMs: 1000,
        content:
          jsonlLine({
            ts: '2026-04-08T12:00:00Z',
            messageId: 'a',
            input: 100,
            output: 200,
          }) + '\n',
      },
    });

    const snap = await getUsageSnapshot();
    expect(snap.currentBlock).not.toBeNull();
    expect(snap.currentBlock!.totalTokens).toBe(300);
    expect(snap.currentBlock!.entryCount).toBe(1);
    expect(snap.currentBlock!.isActive).toBe(true);
    expect(snap.historicalMaxTokens).toBe(0);
  });

  it('sums tokens across entries within the same 5h block', async () => {
    const now = new Date('2026-04-08T14:00:00Z').getTime();
    vi.setSystemTime(now);

    stageFs({
      [path.join(PROJECTS_ROOT, 'proj', 's.jsonl')]: {
        mtimeMs: 1000,
        content:
          jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 100, output: 100 }) +
          '\n' +
          jsonlLine({ ts: '2026-04-08T13:30:00Z', messageId: 'b', input: 50, cacheRead: 50 }) +
          '\n',
      },
    });

    const snap = await getUsageSnapshot();
    expect(snap.currentBlock!.totalTokens).toBe(300);
    expect(snap.currentBlock!.entryCount).toBe(2);
  });

  it('splits entries separated by a >5h gap into two blocks', async () => {
    const now = new Date('2026-04-08T18:00:00Z').getTime();
    vi.setSystemTime(now);

    stageFs({
      [path.join(PROJECTS_ROOT, 'proj', 's.jsonl')]: {
        mtimeMs: 1000,
        content:
          jsonlLine({ ts: '2026-04-08T01:00:00Z', messageId: 'a', input: 500 }) +
          '\n' +
          jsonlLine({ ts: '2026-04-08T17:00:00Z', messageId: 'b', input: 200 }) +
          '\n',
      },
    });

    const snap = await getUsageSnapshot();
    // Only the second block is active; the first contributes to historicalMax.
    expect(snap.currentBlock!.totalTokens).toBe(200);
    expect(snap.historicalMaxTokens).toBe(500);
  });

  it('starts a new block when block start age exceeds 5h', async () => {
    const now = new Date('2026-04-08T20:00:00Z').getTime();
    vi.setSystemTime(now);

    // Entries at 10:00, 12:00, 16:30 — the 16:30 one is >= 5h from block start (10:00).
    stageFs({
      [path.join(PROJECTS_ROOT, 'p', 's.jsonl')]: {
        mtimeMs: 1000,
        content:
          jsonlLine({ ts: '2026-04-08T10:05:00Z', messageId: 'a', input: 100 }) +
          '\n' +
          jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'b', input: 100 }) +
          '\n' +
          jsonlLine({ ts: '2026-04-08T16:30:00Z', messageId: 'c', input: 50 }) +
          '\n',
      },
    });

    const snap = await getUsageSnapshot();
    // Active block should be just the 16:30 entry.
    expect(snap.currentBlock!.totalTokens).toBe(50);
    // Historical max = 200 (first block: 100+100)
    expect(snap.historicalMaxTokens).toBe(200);
  });

  it('dedupes entries sharing a messageId across files', async () => {
    const now = new Date('2026-04-08T12:30:00Z').getTime();
    vi.setSystemTime(now);

    stageFs({
      [path.join(PROJECTS_ROOT, 'p1', 's.jsonl')]: {
        mtimeMs: 1,
        content: jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'dup', input: 100 }) + '\n',
      },
      [path.join(PROJECTS_ROOT, 'p2', 's.jsonl')]: {
        mtimeMs: 1,
        content: jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'dup', input: 100 }) + '\n',
      },
    });

    const snap = await getUsageSnapshot();
    expect(snap.currentBlock!.totalTokens).toBe(100); // counted once
    expect(snap.currentBlock!.entryCount).toBe(1);
  });

  it('skips malformed JSONL lines but parses the rest', async () => {
    const now = new Date('2026-04-08T12:30:00Z').getTime();
    vi.setSystemTime(now);

    stageFs({
      [path.join(PROJECTS_ROOT, 'p', 's.jsonl')]: {
        mtimeMs: 1,
        content:
          '{not json\n' +
          jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 77 }) +
          '\n' +
          '\n' + // empty line
          '{"type":"user","timestamp":"2026-04-08T12:01:00Z"}\n', // no usage → skip
      },
    });

    const snap = await getUsageSnapshot();
    expect(snap.currentBlock!.totalTokens).toBe(77);
    expect(snap.currentBlock!.entryCount).toBe(1);
  });

  it('reuses cache when mtime is unchanged (no re-read)', async () => {
    const now = new Date('2026-04-08T12:30:00Z').getTime();
    vi.setSystemTime(now);

    const filePath = path.join(PROJECTS_ROOT, 'p', 's.jsonl');
    stageFs({
      [filePath]: {
        mtimeMs: 42,
        content: jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 10 }) + '\n',
      },
    });

    await getUsageSnapshot();
    const readCountAfterFirst = vi.mocked(fs.readFileSync).mock.calls.length;
    await getUsageSnapshot();
    const readCountAfterSecond = vi.mocked(fs.readFileSync).mock.calls.length;

    // Second call should NOT re-read the file (mtime unchanged).
    expect(readCountAfterSecond).toBe(readCountAfterFirst);
  });

  it('re-reads a file when its mtime changes', async () => {
    const now = new Date('2026-04-08T12:30:00Z').getTime();
    vi.setSystemTime(now);

    const filePath = path.join(PROJECTS_ROOT, 'p', 's.jsonl');
    const files: Record<string, MockFile> = {
      [filePath]: {
        mtimeMs: 1,
        content: jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 10 }) + '\n',
      },
    };
    stageFs(files);
    await getUsageSnapshot();

    // Simulate append: bump mtime + add an entry.
    files[filePath] = {
      mtimeMs: 2,
      content:
        jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 10 }) +
        '\n' +
        jsonlLine({ ts: '2026-04-08T12:15:00Z', messageId: 'b', input: 25 }) +
        '\n',
    };
    stageFs(files);

    const snap = await getUsageSnapshot();
    expect(snap.currentBlock!.totalTokens).toBe(35);
  });

  it('drops deleted files from the cache', async () => {
    const now = new Date('2026-04-08T12:30:00Z').getTime();
    vi.setSystemTime(now);

    const filePath = path.join(PROJECTS_ROOT, 'p', 's.jsonl');
    stageFs({
      [filePath]: {
        mtimeMs: 1,
        content: jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 10 }) + '\n',
      },
    });
    await getUsageSnapshot();

    // Remove file from mock.
    stageFs({});
    const snap = await getUsageSnapshot();
    expect(snap.currentBlock).toBeNull();
  });

  it('refreshes block isActive on cache hit as `now` advances past endsAt', async () => {
    const baseNow = new Date('2026-04-08T12:30:00Z').getTime();
    vi.setSystemTime(baseNow);

    stageFs({
      [path.join(PROJECTS_ROOT, 'p', 's.jsonl')]: {
        mtimeMs: 1,
        content: jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 500 }) + '\n',
      },
    });

    const first = await getUsageSnapshot();
    expect(first.currentBlock).not.toBeNull();
    expect(first.currentBlock!.isActive).toBe(true);
    expect(first.historicalMaxTokens).toBe(0);

    // Advance clock past endsAt (block started at 12:00, ends at 17:00).
    vi.setSystemTime(new Date('2026-04-10T00:00:00Z').getTime());

    const second = await getUsageSnapshot();
    expect(second.currentBlock).toBeNull();
    // The (now-stale) block should contribute to historical max.
    expect(second.historicalMaxTokens).toBe(500);
  });

  it('marks a past-only block as inactive with historicalMax set', async () => {
    const now = new Date('2026-04-10T00:00:00Z').getTime();
    vi.setSystemTime(now);

    stageFs({
      [path.join(PROJECTS_ROOT, 'p', 's.jsonl')]: {
        mtimeMs: 1,
        content:
          jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 999 }) + '\n',
      },
    });

    const snap = await getUsageSnapshot();
    expect(snap.currentBlock).toBeNull();
    expect(snap.historicalMaxTokens).toBe(999);
  });

  it('plumbs through OAuth API utilization fields from getOauthUsage', async () => {
    const now = new Date('2026-04-08T12:30:00Z').getTime();
    vi.setSystemTime(now);

    vi.mocked(getOauthUsage).mockResolvedValueOnce({
      fiveHourUtilization: 42.5,
      fiveHourResetsAt: '2026-04-08T17:00:00Z',
      error: null,
    });

    stageFs({
      [path.join(PROJECTS_ROOT, 'p', 's.jsonl')]: {
        mtimeMs: 1,
        content: jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 100 }) + '\n',
      },
    });

    const snap = await getUsageSnapshot();
    expect(snap.fiveHourUtilization).toBe(42.5);
    expect(snap.fiveHourResetsAt).toBe('2026-04-08T17:00:00Z');
    expect(snap.apiError).toBeNull();
  });

  it('falls back silently when the OAuth API reports no credentials', async () => {
    const now = new Date('2026-04-08T12:30:00Z').getTime();
    vi.setSystemTime(now);

    // Default mock returns 'no-credentials' — assert the fields pass through.
    stageFs({
      [path.join(PROJECTS_ROOT, 'p', 's.jsonl')]: {
        mtimeMs: 1,
        content: jsonlLine({ ts: '2026-04-08T12:00:00Z', messageId: 'a', input: 100 }) + '\n',
      },
    });

    const snap = await getUsageSnapshot();
    expect(snap.fiveHourUtilization).toBeNull();
    expect(snap.fiveHourResetsAt).toBeNull();
    expect(snap.apiError).toBe('no-credentials');
    // Local block-building still works as a fallback source.
    expect(snap.currentBlock!.totalTokens).toBe(100);
  });
});
