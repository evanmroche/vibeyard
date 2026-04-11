# Merge-Conflict Log Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-project log of recent merge conflicts and their resolutions, surfaced as a file the Fix-session Claude agent reads before touching a new conflict.

**Architecture:** Pure `MergeConflictLogEntry` module in `src/shared/`, a main-process I/O store in `src/main/` that reads/writes JSONL + rendered Markdown, and three hook points in `worktree-manager.ts` (conflict detected, conflict resolved, worktree created). Renderer surfaces abandoned conflicts via a new IPC.

**Tech Stack:** TypeScript, Node `fs`, existing Vitest test harness, existing `runGit` / `getConflictFiles` / `runHeadlessQuery` helpers.

---

## File Structure

**New files:**
- `src/shared/merge-conflict-log.ts` — pure append/trim/mark/render functions
- `src/shared/merge-conflict-log.test.ts` — unit tests
- `src/main/merge-conflict-log-store.ts` — fs I/O + AI summary wrapper
- `src/main/merge-conflict-log-store.test.ts` — fs-mocked round-trip tests

**Modified:**
- `src/main/worktree-manager.ts` — extended signature + three hook points
- `src/main/ipc-handlers.ts` — updated `worktree:close` handler + new `mergeLog:markAbandoned`
- `src/main/main.ts` — quit-time cleanup loops pass `sessionId`
- `src/preload/preload.ts` — updated `worktree.close` signature + new `mergeLog` namespace
- `src/renderer/types.ts` — type for new IPC
- `src/renderer/worktree-merge-actions.ts` — pass `sessionId` + `parent?.sessionId`
- `src/renderer/components/worktree-merge-indicator.ts` — call `mergeLog.markAbandoned` on dismiss
- `CLAUDE.md` — document the log file

---

### Task 1: Pure merge-conflict-log module — shape + appendEntry + trimToMax

**Files:**
- Create: `src/shared/merge-conflict-log.ts`
- Test: `src/shared/merge-conflict-log.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/shared/merge-conflict-log.test.ts
import { describe, it, expect } from 'vitest';
import {
  MergeConflictLogEntry,
  MAX_ENTRIES,
  appendEntry,
  trimToMax,
} from './merge-conflict-log';

function makeEntry(id: string, status: MergeConflictLogEntry['status'] = 'unresolved'): MergeConflictLogEntry {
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/shared/merge-conflict-log.test.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/shared/merge-conflict-log.ts
export interface MergeConflictLogEntry {
  id: string;
  branch: string;
  base: string;
  sessionName: string;
  detectedAt: string;
  files: string[];
  status: 'unresolved' | 'resolved' | 'abandoned';
  resolvedAt?: string;
  resolution?: string;
  mergeCommit?: string;
}

export const MAX_ENTRIES = 10;

export function trimToMax(log: MergeConflictLogEntry[], max: number = MAX_ENTRIES): MergeConflictLogEntry[] {
  if (log.length <= max) return log;
  return log.slice(0, max);
}

export function appendEntry(log: MergeConflictLogEntry[], entry: MergeConflictLogEntry): MergeConflictLogEntry[] {
  return trimToMax([entry, ...log.filter(e => e.id !== entry.id)]);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/shared/merge-conflict-log.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/shared/merge-conflict-log.ts src/shared/merge-conflict-log.test.ts
git commit -m "$(cat <<'EOF'
add merge-conflict log pure module with append + trim

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Pure module — markResolved + markAbandoned + renderMarkdown

**Files:**
- Modify: `src/shared/merge-conflict-log.ts`
- Test: `src/shared/merge-conflict-log.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `src/shared/merge-conflict-log.test.ts`:

```ts
import { markResolved, markAbandoned, renderMarkdown } from './merge-conflict-log';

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
      resolvedAt: 'x', resolution: 'y',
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
      { ...makeEntry('1', 'resolved'), resolvedAt: '2026-04-11T01:00:00Z', resolution: 'took ours', mergeCommit: 'abc123' },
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/shared/merge-conflict-log.test.ts`
Expected: FAIL — `markResolved`, `markAbandoned`, `renderMarkdown` not exported.

- [ ] **Step 3: Extend the module**

Append to `src/shared/merge-conflict-log.ts`:

```ts
export function markResolved(
  log: MergeConflictLogEntry[],
  id: string,
  patch: { resolvedAt: string; resolution: string; mergeCommit?: string },
): MergeConflictLogEntry[] {
  return log.map(e =>
    e.id === id
      ? { ...e, status: 'resolved' as const, resolvedAt: patch.resolvedAt, resolution: patch.resolution, mergeCommit: patch.mergeCommit ?? e.mergeCommit }
      : e,
  );
}

export function markAbandoned(
  log: MergeConflictLogEntry[],
  id: string,
  at: string,
): MergeConflictLogEntry[] {
  return log.map(e =>
    e.id === id ? { ...e, status: 'abandoned' as const, resolvedAt: at } : e,
  );
}

export function renderMarkdown(log: MergeConflictLogEntry[]): string {
  const header = [
    '# Vibeyard merge conflict log',
    '',
    '_Last 10 merge conflicts in this project. Newest first._',
    '',
  ].join('\n');

  if (log.length === 0) return header + '\n';

  const sections = log.map(e => {
    const lines: string[] = [];
    lines.push(`## ${e.sessionName} — ${e.status} (${e.detectedAt})`);
    lines.push(`- **Branch:** ${e.branch} → ${e.base}`);
    lines.push(`- **Files:** ${e.files.length > 0 ? e.files.join(', ') : '—'}`);
    lines.push(`- **Resolution:** ${e.resolution ?? (e.status === 'unresolved' ? 'unresolved' : '—')}`);
    lines.push(`- **Merge commit:** ${e.mergeCommit ?? '—'}`);
    return lines.join('\n');
  });

  return header + '\n' + sections.join('\n\n') + '\n';
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/shared/merge-conflict-log.test.ts`
Expected: PASS (all tests).

- [ ] **Step 5: Commit**

```bash
git add src/shared/merge-conflict-log.ts src/shared/merge-conflict-log.test.ts
git commit -m "$(cat <<'EOF'
add merge-conflict log mark + render helpers

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: I/O store — readLog / writeLog / ensureLogDir

**Files:**
- Create: `src/main/merge-conflict-log-store.ts`
- Test: `src/main/merge-conflict-log-store.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/main/merge-conflict-log-store.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ensureLogDir,
  readLog,
  writeLog,
} from './merge-conflict-log-store';
import type { MergeConflictLogEntry } from '../shared/merge-conflict-log';

function makeEntry(id: string): MergeConflictLogEntry {
  return {
    id,
    branch: `vibeyard/${id}`,
    base: 'main',
    sessionName: `Session ${id}`,
    detectedAt: '2026-04-11T00:00:00Z',
    files: [`src/${id}.ts`],
    status: 'unresolved',
  };
}

describe('merge-conflict-log-store', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcl-test-'));
    // Make it a git repo so .git/info/exclude updates work
    fs.mkdirSync(path.join(tmpDir, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, '.git', 'info', 'exclude'), '');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('readLog returns [] when file missing', () => {
    expect(readLog(tmpDir)).toEqual([]);
  });

  it('writeLog creates JSONL + rendered MD files', () => {
    const log = [makeEntry('a'), makeEntry('b')];
    writeLog(tmpDir, log);
    const jsonl = fs.readFileSync(path.join(tmpDir, '.vibeyard', 'merge-log.jsonl'), 'utf8');
    expect(jsonl.trim().split('\n').length).toBe(2);
    const md = fs.readFileSync(path.join(tmpDir, '.vibeyard', 'merge-log.md'), 'utf8');
    expect(md).toContain('# Vibeyard merge conflict log');
    expect(md).toContain('Session a');
  });

  it('readLog round-trips what writeLog wrote', () => {
    const log = [makeEntry('x')];
    writeLog(tmpDir, log);
    expect(readLog(tmpDir)).toEqual(log);
  });

  it('ensureLogDir adds .vibeyard to .git/info/exclude exactly once', () => {
    ensureLogDir(tmpDir);
    ensureLogDir(tmpDir);
    const exclude = fs.readFileSync(path.join(tmpDir, '.git', 'info', 'exclude'), 'utf8');
    const matches = exclude.match(/^\.vibeyard\/$/gm) ?? [];
    expect(matches.length).toBe(1);
  });

  it('readLog skips unparseable JSONL lines', () => {
    fs.mkdirSync(path.join(tmpDir, '.vibeyard'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, '.vibeyard', 'merge-log.jsonl'),
      '{"id":"ok","branch":"b","base":"main","sessionName":"s","detectedAt":"t","files":[],"status":"unresolved"}\ngarbage\n',
    );
    const log = readLog(tmpDir);
    expect(log.length).toBe(1);
    expect(log[0].id).toBe('ok');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/main/merge-conflict-log-store.test.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 3: Implement the store**

```ts
// src/main/merge-conflict-log-store.ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  MergeConflictLogEntry,
  renderMarkdown,
} from '../shared/merge-conflict-log';

const LOG_DIR = '.vibeyard';
const JSONL_FILE = 'merge-log.jsonl';
const MD_FILE = 'merge-log.md';
const EXCLUDE_LINE = '.vibeyard/';

function logDir(projectPath: string): string {
  return path.join(projectPath, LOG_DIR);
}

function jsonlPath(projectPath: string): string {
  return path.join(logDir(projectPath), JSONL_FILE);
}

function mdPath(projectPath: string): string {
  return path.join(logDir(projectPath), MD_FILE);
}

function addToGitExcludeOnce(projectPath: string, line: string): void {
  const excludePath = path.join(projectPath, '.git', 'info', 'exclude');
  try {
    if (!fs.existsSync(excludePath)) return;
    const current = fs.readFileSync(excludePath, 'utf8');
    const lines = current.split('\n');
    if (lines.includes(line)) return;
    const next = current.endsWith('\n') || current.length === 0
      ? current + line + '\n'
      : current + '\n' + line + '\n';
    fs.writeFileSync(excludePath, next);
  } catch (err) {
    console.warn('[merge-log] failed to update .git/info/exclude:', err);
  }
}

export function ensureLogDir(projectPath: string): void {
  try {
    fs.mkdirSync(logDir(projectPath), { recursive: true });
    addToGitExcludeOnce(projectPath, EXCLUDE_LINE);
  } catch (err) {
    console.warn('[merge-log] ensureLogDir failed:', err);
  }
}

export function readLog(projectPath: string): MergeConflictLogEntry[] {
  try {
    const raw = fs.readFileSync(jsonlPath(projectPath), 'utf8');
    const out: MergeConflictLogEntry[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as MergeConflictLogEntry;
        if (parsed && typeof parsed.id === 'string' && typeof parsed.status === 'string') {
          out.push(parsed);
        }
      } catch {
        // skip malformed line
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function writeLog(projectPath: string, entries: MergeConflictLogEntry[]): void {
  try {
    ensureLogDir(projectPath);
    const jsonl = entries.map(e => JSON.stringify(e)).join('\n') + (entries.length > 0 ? '\n' : '');
    const jsonlTmp = jsonlPath(projectPath) + '.tmp';
    fs.writeFileSync(jsonlTmp, jsonl);
    fs.renameSync(jsonlTmp, jsonlPath(projectPath));

    const md = renderMarkdown(entries);
    const mdTmp = mdPath(projectPath) + '.tmp';
    fs.writeFileSync(mdTmp, md);
    fs.renameSync(mdTmp, mdPath(projectPath));
  } catch (err) {
    console.warn('[merge-log] writeLog failed:', err);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/main/merge-conflict-log-store.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/main/merge-conflict-log-store.ts src/main/merge-conflict-log-store.test.ts
git commit -m "$(cat <<'EOF'
add merge-conflict log store module with JSONL + markdown persistence

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: installWorktreeSymlink

**Files:**
- Modify: `src/main/merge-conflict-log-store.ts`
- Modify: `src/main/merge-conflict-log-store.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `src/main/merge-conflict-log-store.test.ts`:

```ts
import { installWorktreeSymlink } from './merge-conflict-log-store';

describe('installWorktreeSymlink', () => {
  let projectDir: string;
  let worktreeDir: string;

  beforeEach(() => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcl-proj-'));
    fs.mkdirSync(path.join(projectDir, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, '.git', 'info', 'exclude'), '');
    worktreeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcl-wt-'));
    fs.mkdirSync(path.join(worktreeDir, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(worktreeDir, '.git', 'info', 'exclude'), '');
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(worktreeDir, { recursive: true, force: true });
  });

  it('creates a symlink at worktree/.vibeyard-merge-log.md', () => {
    installWorktreeSymlink(projectDir, worktreeDir);
    const linkPath = path.join(worktreeDir, '.vibeyard-merge-log.md');
    const lstat = fs.lstatSync(linkPath);
    expect(lstat.isSymbolicLink()).toBe(true);
    const target = fs.readlinkSync(linkPath);
    expect(target).toBe(path.join(projectDir, '.vibeyard', 'merge-log.md'));
  });

  it('writes an empty stub so the symlink resolves', () => {
    installWorktreeSymlink(projectDir, worktreeDir);
    const linkPath = path.join(worktreeDir, '.vibeyard-merge-log.md');
    const content = fs.readFileSync(linkPath, 'utf8');
    expect(content).toContain('# Vibeyard merge conflict log');
  });

  it('is idempotent', () => {
    installWorktreeSymlink(projectDir, worktreeDir);
    installWorktreeSymlink(projectDir, worktreeDir);
    const linkPath = path.join(worktreeDir, '.vibeyard-merge-log.md');
    expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
  });

  it('adds the symlink name to worktree .git/info/exclude exactly once', () => {
    installWorktreeSymlink(projectDir, worktreeDir);
    installWorktreeSymlink(projectDir, worktreeDir);
    const exclude = fs.readFileSync(path.join(worktreeDir, '.git', 'info', 'exclude'), 'utf8');
    const matches = exclude.match(/^\.vibeyard-merge-log\.md$/gm) ?? [];
    expect(matches.length).toBe(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/main/merge-conflict-log-store.test.ts`
Expected: FAIL — `installWorktreeSymlink` not exported.

- [ ] **Step 3: Implement**

Append to `src/main/merge-conflict-log-store.ts`:

```ts
const WORKTREE_LINK_NAME = '.vibeyard-merge-log.md';

export function installWorktreeSymlink(projectPath: string, worktreePath: string): void {
  try {
    ensureLogDir(projectPath);
    const target = mdPath(projectPath);
    if (!fs.existsSync(target)) {
      // stub so the symlink always resolves
      writeLog(projectPath, readLog(projectPath));
    }
    const linkPath = path.join(worktreePath, WORKTREE_LINK_NAME);
    let existingLinkOk = false;
    try {
      const lstat = fs.lstatSync(linkPath);
      if (lstat.isSymbolicLink()) {
        existingLinkOk = fs.readlinkSync(linkPath) === target;
      }
    } catch {
      // missing — fine
    }
    if (!existingLinkOk) {
      try { fs.rmSync(linkPath, { force: true }); } catch { /* ignore */ }
      fs.symlinkSync(target, linkPath);
    }
    addLineToWorktreeExcludeOnce(worktreePath, WORKTREE_LINK_NAME);
  } catch (err) {
    console.warn('[merge-log] installWorktreeSymlink failed:', err);
  }
}

function addLineToWorktreeExcludeOnce(worktreePath: string, line: string): void {
  const excludePath = path.join(worktreePath, '.git', 'info', 'exclude');
  try {
    if (!fs.existsSync(excludePath)) return;
    const current = fs.readFileSync(excludePath, 'utf8');
    const lines = current.split('\n');
    if (lines.includes(line)) return;
    const next = current.endsWith('\n') || current.length === 0
      ? current + line + '\n'
      : current + '\n' + line + '\n';
    fs.writeFileSync(excludePath, next);
  } catch (err) {
    console.warn('[merge-log] worktree exclude update failed:', err);
  }
}
```

Note: `writeLog` already calls `ensureLogDir`, and calling `writeLog(projectPath, readLog(projectPath))` when the file is missing produces an empty stub. If the file already exists this path is skipped.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/main/merge-conflict-log-store.test.ts`
Expected: PASS (all 9 tests).

- [ ] **Step 5: Commit**

```bash
git add src/main/merge-conflict-log-store.ts src/main/merge-conflict-log-store.test.ts
git commit -m "$(cat <<'EOF'
add installWorktreeSymlink helper for merge-conflict log

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: AI summary helper

**Files:**
- Modify: `src/main/merge-conflict-log-store.ts`
- Modify: `src/main/merge-conflict-log-store.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `src/main/merge-conflict-log-store.test.ts`:

```ts
import { summarizeResolution } from './merge-conflict-log-store';
import { vi } from 'vitest';

describe('summarizeResolution', () => {
  it('returns fallback when worktreeAiDescription=false', async () => {
    const provider = { runHeadlessQuery: vi.fn() };
    const result = await summarizeResolution({
      provider: provider as any,
      projectPath: '/nope',
      mergeCommit: 'abc',
      conflictFiles: ['src/a.ts', 'src/b.ts'],
      aiEnabled: false,
    });
    expect(result).toBe('Resolved conflicts in src/a.ts, src/b.ts.');
    expect(provider.runHeadlessQuery).not.toHaveBeenCalled();
  });

  it('returns fallback when provider lacks runHeadlessQuery', async () => {
    const result = await summarizeResolution({
      provider: {} as any,
      projectPath: '/nope',
      mergeCommit: 'abc',
      conflictFiles: ['src/a.ts'],
      aiEnabled: true,
    });
    expect(result).toBe('Resolved conflicts in src/a.ts.');
  });

  it('returns fallback when runHeadlessQuery throws', async () => {
    const provider = { runHeadlessQuery: vi.fn().mockRejectedValue(new Error('boom')) };
    const result = await summarizeResolution({
      provider: provider as any,
      projectPath: '/nope',
      mergeCommit: 'abc',
      conflictFiles: ['src/a.ts'],
      aiEnabled: true,
      runGit: async () => ({ stdout: '', stderr: '' }),
    });
    expect(result).toBe('Resolved conflicts in src/a.ts.');
  });

  it('returns trimmed AI output when query succeeds', async () => {
    const provider = {
      runHeadlessQuery: vi.fn().mockResolvedValue('  Took "ours" for auth.ts; merged both sides in router.ts.  '),
    };
    const result = await summarizeResolution({
      provider: provider as any,
      projectPath: '/nope',
      mergeCommit: 'abc',
      conflictFiles: ['src/auth.ts', 'src/router.ts'],
      aiEnabled: true,
      runGit: async () => ({ stdout: 'stat output', stderr: '' }),
    });
    expect(result).toBe('Took "ours" for auth.ts; merged both sides in router.ts.');
    expect(provider.runHeadlessQuery).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/main/merge-conflict-log-store.test.ts`
Expected: FAIL — `summarizeResolution` not exported.

- [ ] **Step 3: Implement**

Append to `src/main/merge-conflict-log-store.ts`:

```ts
import type { CliProvider } from './providers/provider';

const MAX_SUMMARY_CHARS = 400;
const MAX_DIFF_BYTES = 32 * 1024;
const SUMMARY_TIMEOUT_MS = 30_000;

export interface SummarizeResolutionOptions {
  provider: Pick<CliProvider, 'runHeadlessQuery'>;
  projectPath: string;
  mergeCommit: string;
  conflictFiles: string[];
  aiEnabled: boolean;
  /** Injectable for tests; defaults to `runGit` from worktree-manager. */
  runGit?: (cwd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
}

function fallback(files: string[]): string {
  if (files.length === 0) return 'Resolved merge conflict.';
  return `Resolved conflicts in ${files.join(', ')}.`;
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

export async function summarizeResolution(opts: SummarizeResolutionOptions): Promise<string> {
  const { provider, projectPath, mergeCommit, conflictFiles, aiEnabled } = opts;
  if (!aiEnabled) return fallback(conflictFiles);
  if (!provider.runHeadlessQuery) return fallback(conflictFiles);

  try {
    const runGit = opts.runGit ?? (await import('./worktree-manager')).runGit;
    let stat = '';
    let diff = '';
    try {
      const r = await runGit(projectPath, ['show', '--stat', mergeCommit]);
      stat = truncate(r.stdout, MAX_DIFF_BYTES / 2);
    } catch { /* ignore */ }
    if (conflictFiles.length > 0) {
      try {
        const r = await runGit(projectPath, ['diff', `${mergeCommit}^`, mergeCommit, '--', ...conflictFiles]);
        diff = truncate(r.stdout, MAX_DIFF_BYTES / 2);
      } catch { /* ignore */ }
    }
    const prompt = [
      'You are summarizing how a git merge conflict was resolved. In 2 sentences max, explain the strategy used (which side won, what was combined, any non-obvious decisions). Do not quote code.',
      '',
      `Conflicted files: ${conflictFiles.join(', ') || '(unknown)'}`,
      '',
      'Merge stat:',
      stat || '(unavailable)',
      '',
      'Diff:',
      diff || '(unavailable)',
    ].join('\n');

    const raw = await provider.runHeadlessQuery(prompt, projectPath, { timeoutMs: SUMMARY_TIMEOUT_MS });
    if (!raw) return fallback(conflictFiles);
    return truncate(raw.trim(), MAX_SUMMARY_CHARS);
  } catch {
    return fallback(conflictFiles);
  }
}
```

Note: `runGit` must be exported from `worktree-manager.ts`. It is — it's already imported by several other modules.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/main/merge-conflict-log-store.test.ts`
Expected: PASS (all tests).

- [ ] **Step 5: Commit**

```bash
git add src/main/merge-conflict-log-store.ts src/main/merge-conflict-log-store.test.ts
git commit -m "$(cat <<'EOF'
add summarizeResolution AI helper for merge-conflict log

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Extend closeSessionWorktree signature + thread args through callers

**Files:**
- Modify: `src/main/worktree-manager.ts:339`
- Modify: `src/main/ipc-handlers.ts:417`
- Modify: `src/preload/preload.ts`
- Modify: `src/renderer/types.ts`
- Modify: `src/renderer/worktree-merge-actions.ts:64`
- Modify: `src/main/main.ts:194,240`

- [ ] **Step 1: Extend `closeSessionWorktree` signature**

In `src/main/worktree-manager.ts`, update the signature around line 339:

```ts
export async function closeSessionWorktree(
  projectPath: string,
  worktreePath: string,
  branchName: string,
  baseBranch: string,
  sessionName: string,
  providerId: ProviderId = 'claude',
  agentWasRunning = false,
  sessionId: string = '',
  parentPreservedSessionId?: string,
): Promise<WorktreeCloseResult> {
```

The `sessionId` default `''` keeps existing call sites that pass nothing compilable during the transition; callers will be updated in later steps of this task and a guard will skip the log write when `sessionId === ''`.

- [ ] **Step 2: Update the `worktree:close` IPC handler**

In `src/main/ipc-handlers.ts` around line 417:

```ts
ipcMain.handle('worktree:close', (_event, projectPath: string, worktreePath: string, branchName: string, baseBranch: string, sessionName: string, providerId: ProviderId = 'claude', agentWasRunning = false, sessionId = '', parentPreservedSessionId?: string) =>
  closeSessionWorktree(projectPath, worktreePath, branchName, baseBranch, sessionName, providerId, agentWasRunning, sessionId, parentPreservedSessionId),
);
```

- [ ] **Step 3: Update preload `worktree.close` bridge**

In `src/preload/preload.ts`, locate the `worktree.close` entry and add the two new params to both its type signature and its forwarded `ipcRenderer.invoke` call.

```ts
close: (
  projectPath: string,
  worktreePath: string,
  branchName: string,
  baseBranch: string,
  sessionName: string,
  providerId?: string,
  agentWasRunning?: boolean,
  sessionId?: string,
  parentPreservedSessionId?: string,
) =>
  ipcRenderer.invoke('worktree:close', projectPath, worktreePath, branchName, baseBranch, sessionName, providerId, agentWasRunning, sessionId, parentPreservedSessionId),
```

- [ ] **Step 4: Update renderer types**

In `src/renderer/types.ts`, update the `worktree.close` function signature to match the preload change (append `sessionId?`, `parentPreservedSessionId?`).

- [ ] **Step 5: Thread args through `performManualMerge`**

In `src/renderer/worktree-merge-actions.ts` around line 64, pass `input.sessionId` + `parent?.sessionId`:

```ts
result = await window.vibeyard.worktree.close(
  input.projectPath,
  input.worktreePath,
  input.worktreeBranch,
  input.worktreeBaseBranch,
  input.sessionName,
  input.providerId,
  input.agentWasRunning,
  input.sessionId,
  parent?.sessionId,
);
```

- [ ] **Step 6: Update `main.ts` quit-time cleanup**

In `src/main/main.ts` update both call sites (~line 194 and ~line 240) to pass `session.id` (and `parent?.sessionId` when available in the first loop, `undefined` in the deferred-close loop):

First loop (~line 194):
```ts
const result = await closeSessionWorktree(
  project.path,
  worktreePath,
  branchName,
  baseBranch,
  session.name,
  session.providerId ?? 'claude',
  false,
  session.id,
  parent?.sessionId,
);
```

Second loop (~line 240):
```ts
const result = await closeSessionWorktree(
  project.path, s.worktreePath, s.worktreeBranch,
  s.worktreeBaseBranch, s.name, s.providerId ?? 'claude',
  false,
  entry.session.id,
  undefined,
);
```

- [ ] **Step 7: Typecheck + tests**

Run: `npm test`
Expected: all tests still pass. No new logic yet — this task is wiring only.

- [ ] **Step 8: Commit**

```bash
git add src/main/worktree-manager.ts src/main/ipc-handlers.ts src/preload/preload.ts src/renderer/types.ts src/renderer/worktree-merge-actions.ts src/main/main.ts
git commit -m "$(cat <<'EOF'
thread sessionId + parentPreservedSessionId through closeSessionWorktree

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Hook 1 — log entry on merge conflict detection

**Files:**
- Modify: `src/main/worktree-manager.ts` (catch block at ~line 486)

- [ ] **Step 1: Add the hook**

In `closeSessionWorktree`, replace the existing merge catch block:

```ts
try {
  await runGit(worktreePath, ['merge', '--no-edit', baseBranch]);
} catch {
  if (sessionId) {
    try {
      const files = await getConflictFiles(worktreePath);
      const { readLog, writeLog } = await import('./merge-conflict-log-store');
      const { appendEntry } = await import('../shared/merge-conflict-log');
      const entry = {
        id: sessionId,
        branch: branchName,
        base: baseBranch,
        sessionName,
        detectedAt: new Date().toISOString(),
        files,
        status: 'unresolved' as const,
      };
      writeLog(projectPath, appendEntry(readLog(projectPath), entry));
    } catch (err) {
      console.warn('[merge-log] failed to record conflict:', err);
    }
  }
  return {
    status: 'preserved',
    reason: 'merge conflict — resolve via Fix session before merging',
    worktreePath,
  };
}
```

Dynamic `import()` avoids circular imports (`merge-conflict-log-store.ts` imports `runGit` from this file).

- [ ] **Step 2: Run the full test suite**

Run: `npm test`
Expected: all tests pass. (No new tests here — this is integration into an existing flow; the unit-tested log functions carry the correctness.)

- [ ] **Step 3: Commit**

```bash
git add src/main/worktree-manager.ts
git commit -m "$(cat <<'EOF'
record merge-log entry when worktree close hits conflict

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: Hook 2 — mark resolved when Fix session closes successfully

**Files:**
- Modify: `src/main/worktree-manager.ts`

- [ ] **Step 1: Identify the insertion point**

Inside `closeSessionWorktree`, find the path where a successful merge ends (the `return { status: 'merged', ... }` that follows the successful base-branch advance). The function has multiple return sites; pick the final one that runs after the full merge sequence completed. If there are multiple `merged` returns, wrap the resolution update in a helper and call it immediately before each one. (Inspect `worktree-manager.ts` around line 600 to confirm exact locations.)

- [ ] **Step 2: Add the helper and call it**

At the top of `worktree-manager.ts` (near other internal helpers), add:

```ts
async function maybeRecordResolution(params: {
  projectPath: string;
  parentPreservedSessionId: string | undefined;
  conflictFilesHint: string[];
  baseBranch: string;
  provider: CliProvider;
  aiEnabled: boolean;
}): Promise<void> {
  const { parentPreservedSessionId, projectPath, baseBranch, provider, aiEnabled } = params;
  if (!parentPreservedSessionId) return;
  try {
    const { readLog, writeLog, summarizeResolution } = await import('./merge-conflict-log-store');
    const { markResolved } = await import('../shared/merge-conflict-log');
    const existing = readLog(projectPath);
    const entry = existing.find(e => e.id === parentPreservedSessionId);
    if (!entry) return;
    let mergeCommit = '';
    try {
      const { stdout } = await runGit(projectPath, ['rev-parse', baseBranch]);
      mergeCommit = stdout.trim();
    } catch { /* ignore */ }
    const resolution = await summarizeResolution({
      provider,
      projectPath,
      mergeCommit,
      conflictFiles: entry.files,
      aiEnabled,
    });
    writeLog(
      projectPath,
      markResolved(existing, parentPreservedSessionId, {
        resolvedAt: new Date().toISOString(),
        resolution,
        mergeCommit: mergeCommit || undefined,
      }),
    );
  } catch (err) {
    console.warn('[merge-log] failed to record resolution:', err);
  }
}
```

Before every `return { status: 'merged', ... }` inside `closeSessionWorktree` that follows the successful base-branch advance, add:

```ts
await maybeRecordResolution({
  projectPath,
  parentPreservedSessionId,
  conflictFilesHint: [],
  baseBranch,
  provider: resolveProvider(providerId), // see step 3
  aiEnabled: readAiEnabled(),            // see step 3
});
```

- [ ] **Step 3: Resolve provider + pref at call time**

`resolveProvider(providerId)` should call the existing registry (already used elsewhere in `worktree-manager.ts` — look for `getProvider` / `providerRegistry.get` / similar; mirror that pattern). `readAiEnabled()` should read `store.getState().preferences.worktreeAiDescription !== false` — if `store` isn't already imported into `worktree-manager.ts`, import it.

If `worktree-manager.ts` does not already import the store or provider registry, add:

```ts
import { getState } from './store';
import { getProvider } from './providers/registry';
```

And use:
```ts
const provider = getProvider(providerId);
const aiEnabled = getState().preferences?.worktreeAiDescription !== false;
```

(Adjust to whatever the actual store accessor is — grep for `preferences?.worktreeAiDescription` in existing main-process code to match the pattern already used for `autoDetectDevServer`.)

- [ ] **Step 4: Run the full test suite**

Run: `npm test`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/main/worktree-manager.ts
git commit -m "$(cat <<'EOF'
mark merge-log entry resolved when Fix session completes successfully

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: Hook 3 — install symlink + ensure log dir on worktree creation

**Files:**
- Modify: `src/main/worktree-manager.ts` (`createSessionWorktree`, ~line 287–292)

- [ ] **Step 1: Add the call**

Right after the `linkNodeModules` invocation in `createSessionWorktree`:

```ts
try {
  const { installWorktreeSymlink } = await import('./merge-conflict-log-store');
  installWorktreeSymlink(projectPath, worktreePath);
} catch (err) {
  console.warn('[merge-log] symlink install failed:', err);
}
```

- [ ] **Step 2: Run the full test suite**

Run: `npm test`
Expected: all tests pass.

- [ ] **Step 3: Commit**

```bash
git add src/main/worktree-manager.ts
git commit -m "$(cat <<'EOF'
install merge-log symlink on worktree creation

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 10: New IPC `mergeLog:markAbandoned` + preload + renderer types

**Files:**
- Modify: `src/main/ipc-handlers.ts`
- Modify: `src/preload/preload.ts`
- Modify: `src/renderer/types.ts`

- [ ] **Step 1: Add the main-process handler**

In `src/main/ipc-handlers.ts`, near the other `worktree:*` handlers:

```ts
ipcMain.handle('mergeLog:markAbandoned', async (_event, projectPath: string, sessionId: string) => {
  try {
    const { readLog, writeLog } = await import('./merge-conflict-log-store');
    const { markAbandoned } = await import('../shared/merge-conflict-log');
    writeLog(projectPath, markAbandoned(readLog(projectPath), sessionId, new Date().toISOString()));
    return { ok: true };
  } catch (err) {
    console.warn('[merge-log] markAbandoned IPC failed:', err);
    return { ok: false };
  }
});
```

- [ ] **Step 2: Expose via preload**

In `src/preload/preload.ts`, add a `mergeLog` namespace:

```ts
mergeLog: {
  markAbandoned: (projectPath: string, sessionId: string) =>
    ipcRenderer.invoke('mergeLog:markAbandoned', projectPath, sessionId),
},
```

- [ ] **Step 3: Add renderer type**

In `src/renderer/types.ts`, add to the `VibeyardAPI` / `window.vibeyard` interface:

```ts
mergeLog: {
  markAbandoned: (projectPath: string, sessionId: string) => Promise<{ ok: boolean }>;
};
```

- [ ] **Step 4: Run tests + typecheck**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/ipc-handlers.ts src/preload/preload.ts src/renderer/types.ts
git commit -m "$(cat <<'EOF'
add mergeLog:markAbandoned IPC surface

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 11: Wire indicator dismiss to markAbandoned

**Files:**
- Modify: `src/renderer/components/worktree-merge-indicator.ts`

- [ ] **Step 1: Locate the dismiss handler**

Grep for the action that removes a preserved record from state without a successful merge (look for `appState.removePreservedWorktree` or similar, and the dismiss button click handler inside `worktree-merge-indicator.ts`).

- [ ] **Step 2: Call the new IPC immediately before removing state**

Wherever the user dismisses a preserved record (not when a Fix session resolves it — that's already handled by Hook 2 in Task 8):

```ts
try {
  await window.vibeyard.mergeLog.markAbandoned(record.projectPath /* or project path lookup */, record.sessionId);
} catch (err) {
  console.warn('[merge-log] markAbandoned failed:', err);
}
```

Note: `PreservedWorktreeRecord` carries `projectId`, not `projectPath`. Look up the project path via `appState.findProject(record.projectId)?.path` and pass that.

- [ ] **Step 3: Run tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/components/worktree-merge-indicator.ts
git commit -m "$(cat <<'EOF'
mark merge-log entry abandoned when user dismisses preserved worktree

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 12: Document the feature in CLAUDE.md

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: Add a bullet under the worktree section**

Locate the existing `worktree-manager.ts` bullet in CLAUDE.md's Key Components list. Add a new bullet immediately after it:

```markdown
- **Merge-conflict log** — Per-project short-term history of worktree auto-merge conflicts and their resolutions. Authoritative JSONL at `<project>/.vibeyard/merge-log.jsonl` (capped at 10 newest entries, ring buffer via `src/shared/merge-conflict-log.ts`); rendered Markdown at `<project>/.vibeyard/merge-log.md`. Each worktree gets a symlink `.vibeyard-merge-log.md` at its root (installed by `src/main/merge-conflict-log-store.ts` alongside the `.env` copy + node_modules link step) so Fix-session agents read the history naturally. Three write hooks in `worktree-manager.ts`: catch block records `unresolved` on merge conflict, successful Fix-session close path records `resolved` with an AI-generated strategy summary (reuses `Preferences.worktreeAiDescription`, falls back to a file-list sentence), and the renderer-side indicator dismiss fires IPC `mergeLog:markAbandoned` when the user gives up on a preserved record. Log files live under `.vibeyard/`, excluded from git via the project's `.git/info/exclude` (set once on first write).
```

- [ ] **Step 2: Run tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add CLAUDE.md
git commit -m "$(cat <<'EOF'
document merge-conflict log feature in CLAUDE.md

Co-Authored-By: Claude Opus 4.6 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Final Verification

- [ ] Run `npm test` — all tests pass
- [ ] Run `npm run build` — main, preload, renderer all compile
- [ ] Smoke test: create a worktree session, confirm `.vibeyard-merge-log.md` appears as a symlink in the worktree root
