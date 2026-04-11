import { execFile } from 'child_process';
import type { ProviderId } from '../shared/types';
import { getProvider } from './providers/registry';

/**
 * Ceiling on the raw git metadata we feed the headless provider call — a
 * runaway diff shouldn't balloon the prompt. `git log` is truncated to
 * this many commits; `git diff --stat` is truncated to this many bytes.
 */
const MAX_COMMITS = 50;
const MAX_DIFFSTAT_BYTES = 4000;
const MAX_DISPLAY_NAME_LENGTH = 60;

/**
 * Commits that match this are treated as Vibeyard's own WIP checkpoints
 * and excluded from the summary material. Keeps the summary focused on
 * work the agent actually authored.
 */
const WIP_COMMIT_PREFIX = /^vibeyard:/i;

export interface SummaryContext {
  worktreePath: string;
  worktreeBranch: string;
  baseBranch: string;
  providerId: ProviderId;
}

interface GitRun { stdout: string; stderr: string }

function runGit(cwd: string, args: string[], timeoutMs = 10000): Promise<GitRun> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/**
 * Strip wrapping quotes, trailing punctuation, and shorten to a human-
 * readable length. The headless provider may return something like
 * `"Fix header overflow on mobile."` — we want just
 * `Fix header overflow on mobile`.
 */
export function normalizeSummary(raw: string): string {
  let out = raw.trim();
  // Some CLIs emit multiple lines for the same response (e.g. "Here's the
  // title:\n\nFoo bar"). Prefer the last non-empty line — that's almost
  // always the actual answer.
  const lines = out.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length > 1) {
    out = lines[lines.length - 1];
  }
  // Strip surrounding quotes (single, double, back, smart).
  out = out.replace(/^["'`\u201C\u2018]+|["'`\u201D\u2019]+$/g, '');
  // Strip trailing punctuation (.,;:).
  out = out.replace(/[.,;:]+$/g, '');
  out = out.trim();
  if (out.length > MAX_DISPLAY_NAME_LENGTH) {
    out = out.slice(0, MAX_DISPLAY_NAME_LENGTH - 1).trimEnd() + '\u2026';
  }
  return out;
}

/**
 * Fetch the commits-on-the-branch + diffstat material from git.
 * Returns `null` when there's nothing to summarize yet — no real
 * commits on the branch — so the caller can keep the original name.
 *
 * Exposed for tests.
 */
export async function collectGitMaterial(ctx: SummaryContext): Promise<{ commits: string[]; diffstat: string } | null> {
  const range = `${ctx.baseBranch}..${ctx.worktreeBranch}`;
  let logOut: string;
  try {
    const res = await runGit(ctx.worktreePath, [
      'log',
      range,
      `--max-count=${MAX_COMMITS}`,
      '--pretty=format:%s',
    ]);
    logOut = res.stdout;
  } catch {
    return null;
  }
  const commits = logOut
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .filter(l => !WIP_COMMIT_PREFIX.test(l));
  if (commits.length === 0) return null;

  let diffstat = '';
  try {
    const res = await runGit(ctx.worktreePath, ['diff', '--stat', range]);
    diffstat = res.stdout;
  } catch {
    diffstat = '';
  }
  if (diffstat.length > MAX_DIFFSTAT_BYTES) {
    diffstat = diffstat.slice(0, MAX_DIFFSTAT_BYTES) + '\n\u2026truncated\u2026';
  }
  return { commits, diffstat };
}

/**
 * Assemble the one-shot prompt we hand to the provider. Exposed for
 * tests.
 */
export function buildSummaryPrompt(material: { commits: string[]; diffstat: string }): string {
  const commitList = material.commits.map(c => `- ${c}`).join('\n');
  return [
    'Summarize the following git work as a concise 3 to 6 word title.',
    'Rules: no quotes, no trailing punctuation, Title Case is fine, plain text only, no markdown, single line.',
    '',
    'Commits:',
    commitList,
    '',
    'Files changed:',
    material.diffstat.trim() || '(none)',
  ].join('\n');
}

/**
 * Call the session's CLI provider in headless mode with the git material
 * and return the normalized summary, or `null` if the provider doesn't
 * support headless queries, has no material to work with, or the call
 * failed for any reason.
 */
export async function summarizeWorktree(ctx: SummaryContext): Promise<string | null> {
  const provider = getProvider(ctx.providerId);
  if (!provider.runHeadlessQuery) return null;

  const material = await collectGitMaterial(ctx);
  if (!material) return null;

  const prompt = buildSummaryPrompt(material);
  let raw: string | null;
  try {
    raw = await provider.runHeadlessQuery(prompt, ctx.worktreePath);
  } catch {
    return null;
  }
  if (!raw) return null;

  const normalized = normalizeSummary(raw);
  return normalized.length > 0 ? normalized : null;
}
