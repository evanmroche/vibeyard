import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ensureLogDir,
  readLog,
  writeLog,
  installWorktreeSymlink,
  summarizeResolution,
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

describe('merge-conflict-log-store: read/write/ensureLogDir', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcl-test-'));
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
    const jsonl = fs.readFileSync(
      path.join(tmpDir, '.vibeyard', 'merge-log.jsonl'),
      'utf8',
    );
    expect(jsonl.trim().split('\n').length).toBe(2);
    const md = fs.readFileSync(
      path.join(tmpDir, '.vibeyard', 'merge-log.md'),
      'utf8',
    );
    expect(md).toContain('# Vibeyard merge conflict log');
    expect(md).toContain('Session a');
  });

  it('readLog round-trips what writeLog wrote', () => {
    const log = [makeEntry('x')];
    writeLog(tmpDir, log);
    expect(readLog(tmpDir)).toEqual(log);
  });

  it('ensureLogDir adds .vibeyard/ to .git/info/exclude exactly once', () => {
    ensureLogDir(tmpDir);
    ensureLogDir(tmpDir);
    const exclude = fs.readFileSync(
      path.join(tmpDir, '.git', 'info', 'exclude'),
      'utf8',
    );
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

  it('creates a symlink at worktree/.vibeyard-merge-log.md pointing at project merge-log.md', () => {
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

  it('is idempotent on repeated calls', () => {
    installWorktreeSymlink(projectDir, worktreeDir);
    installWorktreeSymlink(projectDir, worktreeDir);
    const linkPath = path.join(worktreeDir, '.vibeyard-merge-log.md');
    expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
  });

  it('adds the symlink name to worktree .git/info/exclude exactly once', () => {
    installWorktreeSymlink(projectDir, worktreeDir);
    installWorktreeSymlink(projectDir, worktreeDir);
    const exclude = fs.readFileSync(
      path.join(worktreeDir, '.git', 'info', 'exclude'),
      'utf8',
    );
    const matches = exclude.match(/^\.vibeyard-merge-log\.md$/gm) ?? [];
    expect(matches.length).toBe(1);
  });
});

describe('summarizeResolution', () => {
  it('returns fallback when aiEnabled=false', async () => {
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

  it('returns fallback when runHeadlessQuery rejects', async () => {
    const provider = {
      runHeadlessQuery: vi.fn().mockRejectedValue(new Error('boom')),
    };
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
      runHeadlessQuery: vi
        .fn()
        .mockResolvedValue(
          '  Took "ours" for auth.ts; merged both sides in router.ts.  ',
        ),
    };
    const result = await summarizeResolution({
      provider: provider as any,
      projectPath: '/nope',
      mergeCommit: 'abc',
      conflictFiles: ['src/auth.ts', 'src/router.ts'],
      aiEnabled: true,
      runGit: async () => ({ stdout: 'stat output', stderr: '' }),
    });
    expect(result).toBe(
      'Took "ours" for auth.ts; merged both sides in router.ts.',
    );
    expect(provider.runHeadlessQuery).toHaveBeenCalledTimes(1);
  });

  it('returns fallback when runHeadlessQuery returns null', async () => {
    const provider = { runHeadlessQuery: vi.fn().mockResolvedValue(null) };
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
});
