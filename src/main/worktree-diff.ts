import { runGit } from './git-runner';
import type {
  WorktreeDiffFile,
  WorktreeDiffFileStatus,
  WorktreeDiffResult,
} from '../shared/types';

/**
 * Patch size cap (bytes). Large diffs are truncated so the renderer doesn't
 * try to render a 10MB blob and so downstream LLM calls stay within context.
 * The `truncated` flag lets the UI surface a "see full diff in Finder" hint.
 */
const MAX_PATCH_BYTES = 200 * 1024;

/** Generous git maxBuffer to accommodate the full pre-truncation patch. */
const DIFF_MAX_BUFFER = 8 * 1024 * 1024;

function mapStatusCode(code: string): WorktreeDiffFileStatus {
  // `git diff --name-status` uses single-letter codes. Renames/copies add a
  // similarity score (e.g. R100) which we strip with startsWith().
  if (code.startsWith('A')) return 'added';
  if (code.startsWith('M')) return 'modified';
  if (code.startsWith('D')) return 'deleted';
  if (code.startsWith('R')) return 'renamed';
  if (code.startsWith('C')) return 'copied';
  if (code.startsWith('T')) return 'typechange';
  return 'unknown';
}

/**
 * Parse `git diff --numstat <base>` output. Each line is
 *   "<additions>\t<deletions>\t<path>"
 * For binary files, additions and deletions are "-". For renames, the path
 * is "<old>\t<new>" or the "old => new" short form; we handle the former
 * since `-z` is not used (keeping the parser simple, ASCII paths).
 */
function parseNumstat(stdout: string): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const map = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  for (const line of stdout.split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [addStr, delStr, ...rest] = parts;
    const binary = addStr === '-' && delStr === '-';
    // Rename rows look like "3\t1\told\tnew"; we key on the new path.
    const path = rest[rest.length - 1];
    map.set(path, {
      additions: binary ? 0 : Number.parseInt(addStr, 10) || 0,
      deletions: binary ? 0 : Number.parseInt(delStr, 10) || 0,
      binary,
    });
  }
  return map;
}

/**
 * Parse `git diff --name-status <base>` output. Each line is
 *   "<code>\t<path>" or "<code>\t<old>\t<new>" for renames.
 */
function parseNameStatus(stdout: string): Array<{
  status: WorktreeDiffFileStatus;
  path: string;
  oldPath?: string;
}> {
  const out: Array<{ status: WorktreeDiffFileStatus; path: string; oldPath?: string }> = [];
  for (const line of stdout.split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const [code, ...paths] = parts;
    const status = mapStatusCode(code);
    if ((status === 'renamed' || status === 'copied') && paths.length >= 2) {
      out.push({ status, oldPath: paths[0], path: paths[1] });
    } else {
      out.push({ status, path: paths[paths.length - 1] });
    }
  }
  return out;
}

/**
 * Produce a full diff summary of a worktree against its base branch. Runs
 * three git commands in parallel inside the worktree:
 *   - `diff --numstat <base>` → per-file +/-
 *   - `diff --name-status <base>` → per-file status codes
 *   - `diff <base>` → full unified patch
 *
 * Using a two-dot range against `<base>` (rather than three-dot merge-base)
 * means the result captures committed + staged + unstaged changes in one
 * shot, which matches what the auto-merge will eventually merge.
 *
 * The patch is truncated at MAX_PATCH_BYTES to keep render and downstream
 * LLM costs bounded; callers can look at `truncated` to surface a hint.
 */
export async function getWorktreeDiff(
  worktreePath: string,
  baseBranch: string,
): Promise<WorktreeDiffResult> {
  const [numstatRun, nameStatusRun, patchRun] = await Promise.all([
    runGit(worktreePath, ['diff', '--numstat', baseBranch], 15000, DIFF_MAX_BUFFER),
    runGit(worktreePath, ['diff', '--name-status', baseBranch], 15000, DIFF_MAX_BUFFER),
    runGit(worktreePath, ['diff', baseBranch], 15000, DIFF_MAX_BUFFER),
  ]);

  const numstat = parseNumstat(numstatRun.stdout);
  const nameStatus = parseNameStatus(nameStatusRun.stdout);

  const files: WorktreeDiffFile[] = nameStatus.map(entry => {
    const stats = numstat.get(entry.path) ?? { additions: 0, deletions: 0, binary: false };
    return {
      path: entry.path,
      oldPath: entry.oldPath,
      additions: stats.additions,
      deletions: stats.deletions,
      status: entry.status,
      binary: stats.binary,
    };
  });

  let patch = patchRun.stdout;
  let truncated = false;
  if (Buffer.byteLength(patch, 'utf8') > MAX_PATCH_BYTES) {
    // Slice by bytes, not characters, so we never miscount against the cap
    // on UTF-8 paths. A tail note is appended so the user knows why.
    const buf = Buffer.from(patch, 'utf8').subarray(0, MAX_PATCH_BYTES);
    patch = buf.toString('utf8') + '\n\n[patch truncated — full diff omitted]';
    truncated = true;
  }

  const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
  const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);

  return {
    files,
    patch,
    truncated,
    totalFiles: files.length,
    totalAdditions,
    totalDeletions,
  };
}

/** @internal Test-only export of the patch cap. */
export const __TEST__ = { MAX_PATCH_BYTES };
