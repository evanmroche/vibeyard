import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  MergeConflictLogEntry,
  appendEntry,
  markResolved,
  renderMarkdown,
} from '../shared/merge-conflict-log';
import { runGit, ensureExcludeEntry } from './git-runner';
import type { CliProvider } from './providers/provider';

const LOG_DIR = '.vibeyard';
const JSONL_FILE = 'merge-log.jsonl';
const MD_FILE = 'merge-log.md';
const EXCLUDE_ENTRY = '.vibeyard/';
const WORKTREE_LINK_NAME = '.vibeyard-merge-log.md';

const MAX_SUMMARY_CHARS = 400;
const MAX_DIFF_BYTES = 32 * 1024;
const SUMMARY_TIMEOUT_MS = 30_000;

function logDir(projectPath: string): string {
  return path.join(projectPath, LOG_DIR);
}

function jsonlPath(projectPath: string): string {
  return path.join(logDir(projectPath), JSONL_FILE);
}

function mdPath(projectPath: string): string {
  return path.join(logDir(projectPath), MD_FILE);
}

export function ensureLogDir(projectPath: string): void {
  try {
    fs.mkdirSync(logDir(projectPath), { recursive: true });
    ensureExcludeEntry(projectPath, EXCLUDE_ENTRY);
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
        if (
          parsed &&
          typeof parsed.id === 'string' &&
          typeof parsed.status === 'string'
        ) {
          out.push(parsed);
        }
      } catch {
        /* skip */
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function writeLog(
  projectPath: string,
  entries: MergeConflictLogEntry[],
): void {
  try {
    ensureLogDir(projectPath);
    const jsonl =
      entries.map(e => JSON.stringify(e)).join('\n') +
      (entries.length > 0 ? '\n' : '');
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

export function recordConflict(
  projectPath: string,
  entry: MergeConflictLogEntry,
): void {
  writeLog(projectPath, appendEntry(readLog(projectPath), entry));
}

export function recordResolution(
  projectPath: string,
  id: string,
  patch: { resolvedAt: string; resolution: string; mergeCommit?: string },
): void {
  writeLog(projectPath, markResolved(readLog(projectPath), id, patch));
}

export function installWorktreeSymlink(
  projectPath: string,
  worktreePath: string,
): void {
  try {
    ensureLogDir(projectPath);
    const target = mdPath(projectPath);
    try {
      fs.writeFileSync(target, renderMarkdown([]), { flag: 'wx' });
    } catch {
      /* already exists */
    }
    const linkPath = path.join(worktreePath, WORKTREE_LINK_NAME);
    let existingLinkOk = false;
    try {
      const lstat = fs.lstatSync(linkPath);
      if (lstat.isSymbolicLink()) {
        existingLinkOk = fs.readlinkSync(linkPath) === target;
      }
    } catch {
      /* missing */
    }
    if (!existingLinkOk) {
      try {
        fs.rmSync(linkPath, { force: true });
      } catch {
        /* ignore */
      }
      fs.symlinkSync(target, linkPath);
    }
    ensureExcludeEntry(worktreePath, WORKTREE_LINK_NAME);
  } catch (err) {
    console.warn('[merge-log] installWorktreeSymlink failed:', err);
  }
}

export interface SummarizeResolutionOptions {
  provider: Pick<CliProvider, 'runHeadlessQuery'>;
  projectPath: string;
  mergeCommit: string;
  conflictFiles: string[];
  aiEnabled: boolean;
}

function fallback(files: string[]): string {
  if (files.length === 0) return 'Resolved merge conflict.';
  return `Resolved conflicts in ${files.join(', ')}.`;
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

export async function summarizeResolution(
  opts: SummarizeResolutionOptions,
): Promise<string> {
  const { provider, projectPath, mergeCommit, conflictFiles, aiEnabled } = opts;
  if (!aiEnabled) return fallback(conflictFiles);
  if (!provider.runHeadlessQuery) return fallback(conflictFiles);

  try {
    const statPromise = runGit(projectPath, [
      'show',
      '--stat',
      mergeCommit,
    ]).catch(() => ({ stdout: '', stderr: '' }));
    const diffPromise =
      conflictFiles.length > 0
        ? runGit(projectPath, [
            'diff',
            `${mergeCommit}^`,
            mergeCommit,
            '--',
            ...conflictFiles,
          ]).catch(() => ({ stdout: '', stderr: '' }))
        : Promise.resolve({ stdout: '', stderr: '' });

    const [statResult, diffResult] = await Promise.all([statPromise, diffPromise]);
    const stat = truncate(statResult.stdout, MAX_DIFF_BYTES / 2);
    const diff = truncate(diffResult.stdout, MAX_DIFF_BYTES / 2);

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

    const raw = await provider.runHeadlessQuery(prompt, projectPath, {
      timeoutMs: SUMMARY_TIMEOUT_MS,
    });
    if (!raw) return fallback(conflictFiles);
    return truncate(raw.trim(), MAX_SUMMARY_CHARS);
  } catch {
    return fallback(conflictFiles);
  }
}
