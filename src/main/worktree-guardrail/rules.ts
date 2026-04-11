/**
 * Pure classifier for Bash commands issued inside a Vibeyard per-session
 * worktree. Emits allow/deny/ask decisions that the Claude Code PreToolUse
 * hook translates into permission outcomes.
 *
 * Design principles:
 *   - Precision over recall. A false `allow` is fine (the guardrail is a
 *     safety net, not a gate). A false `deny` is a UX disaster.
 *   - No shell parsing. We tokenize on `&&`/`;`/`|` and whitespace, not
 *     full POSIX quoting — if a command is too weird to classify (eval,
 *     backticks, `$(...)`, heredocs), we fail open.
 *   - Context-aware. Every decision takes `WorktreeContext` so the same
 *     rules work across projects with different base branches / paths.
 */
import * as path from 'path';
import type { WorktreeContext } from './env';

export type { WorktreeContext } from './env';

export type Decision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; reason: string };

const ALLOW: Decision = { kind: 'allow' };

/**
 * Split a compound command on top-level separators (`&&`, `||`, `;`, `|`)
 * and return the trimmed sub-commands. Does NOT understand quoting — if a
 * separator appears inside a quoted string we'll over-split, but every
 * resulting sub-command still gets classified so a real match wins.
 */
function splitCompound(command: string): string[] {
  return command
    .split(/(?:&&|\|\||;|\|)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Tokenize a single sub-command on whitespace. Quoting is ignored. */
function tokenize(sub: string): string[] {
  return sub.split(/\s+/).filter(Boolean);
}

/**
 * True if the command contains shell constructs we can't reliably decode.
 * When this hits we fail open — never deny a command we don't understand.
 */
function hasUnparseableConstruct(command: string): boolean {
  return (
    /[`$]\(/.test(command) ||        // $( ... ) or `... `
    /`/.test(command) ||             // backtick command subst
    /\beval\b/.test(command) ||      // eval
    /<<-?\s*\w/.test(command)        // heredoc
  );
}

/** Strip matching surrounding `"..."` or `'...'` from a shell arg token. */
function unquote(tok: string): string {
  if (tok.length >= 2) {
    const first = tok[0];
    const last = tok[tok.length - 1];
    if ((first === '"' || first === "'") && first === last) {
      return tok.slice(1, -1);
    }
  }
  return tok;
}

/** Resolve `tok` relative to `cwd` and return an absolute path with trailing sep. */
function resolveAgainstCwd(tok: string, cwd: string): string {
  const raw = unquote(tok);
  if (!raw) return cwd;
  const abs = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
  return abs;
}

/**
 * True if the token contains shell expansion we can't safely expand without
 * executing the shell. `rm -rf $HOME` tokenizes to a literal `$HOME` string
 * that `path.resolve` treats as a directory name — at runtime the shell
 * expands it and deletes the user's home. Same for tilde, `${VAR}`, `${X:-y}`.
 *
 * We don't know the actual target, so we escalate to `ask` rather than
 * silently allowing. Fail-ask is safer than fail-open for `rm`.
 */
function hasShellExpansion(tok: string): boolean {
  const raw = unquote(tok);
  if (!raw) return false;
  if (raw.startsWith('~')) return true;
  // `$VAR`, `${VAR}`, `$1` — any `$` followed by an alpha/underscore/brace/digit
  if (/\$[A-Za-z_0-9{]/.test(raw)) return true;
  return false;
}

/**
 * True if `tok` would cause `rm` to follow a Vibeyard-managed symlink into
 * the base repo. Vibeyard creates `<worktree>/node_modules` as an absolute
 * symlink to `<project>/node_modules` so sessions can share the dep cache.
 * `rm -rf node_modules` unlinks the symlink (safe); `rm -rf node_modules/`
 * with a trailing slash follows the symlink and wipes the real directory —
 * taking down every sibling session's deps at once.
 */
function isNodeModulesSymlinkFollow(tok: string, cwd: string, ctx: NormalizedContext): boolean {
  const raw = unquote(tok);
  if (!raw) return false;
  if (!raw.endsWith('/')) return false;
  // `path.resolve` strips trailing separators during normalization.
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(cwd, raw);
  return abs === path.join(ctx.worktreePath, 'node_modules');
}

/** True if `target` is the same path as, or lies underneath, `root`. */
function isPathInsideOrEqual(target: string, root: string): boolean {
  if (!target || !root) return false;
  const t = path.resolve(target);
  const r = path.resolve(root);
  if (t === r) return true;
  const rel = path.relative(r, t);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** True if the token looks like `$BASE`, `origin/$BASE`, `refs/heads/$BASE`. */
function referencesBaseBranch(tok: string, baseBranch: string): boolean {
  if (!tok || !baseBranch) return false;
  if (tok === baseBranch) return true;
  if (tok === `origin/${baseBranch}`) return true;
  if (tok === `refs/heads/${baseBranch}`) return true;
  if (tok === `refs/remotes/origin/${baseBranch}`) return true;
  return false;
}

/**
 * Find the first occurrence of `verb` in `tokens`, skipping `git` itself and
 * any global options like `-C <path>`, `-c key=val`, `--git-dir=...`. Returns
 * the index of the verb or -1.
 */
function findGitVerbIndex(tokens: string[]): number {
  let i = 1;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === '-C' || t === '-c') {
      i += 2;
      continue;
    }
    if (t.startsWith('--git-dir') || t.startsWith('--work-tree') || t.startsWith('--namespace')) {
      i += 1;
      continue;
    }
    if (t.startsWith('-')) {
      i += 1;
      continue;
    }
    return i;
  }
  return -1;
}

/**
 * Extract the `-C <path>` value if present. Resolves against the caller's
 * cwd so we can tell whether the command is redirecting git at the parent
 * repo (outside the worktree).
 */
function extractDashC(tokens: string[], cwd: string): string | null {
  for (let i = 1; i < tokens.length - 1; i++) {
    if (tokens[i] === '-C') return resolveAgainstCwd(tokens[i + 1], cwd);
  }
  return null;
}

/** State-mutating git verbs we care about for the cross-repo case. */
const MUTATING_GIT_VERBS = new Set([
  'commit',
  'push',
  'reset',
  'checkout',
  'switch',
  'branch',
  'tag',
  'worktree',
  'rebase',
  'merge',
  'cherry-pick',
  'revert',
  'clean',
  'gc',
  'prune',
]);

/** `rm` with any force/recursive flag combo. */
function isDestructiveRm(tokens: string[]): boolean {
  if (tokens[0] !== 'rm') return false;
  return tokens.slice(1).some((t) => /^-[a-z]*[rRf]/.test(t));
}

interface NormalizedContext extends WorktreeContext {
  /** Precomputed `path.join(projectPath, '.vibeyard-worktrees')`. */
  worktreeContainer: string;
}

/**
 * Classify a single sub-command. `cwd` reflects any `cd` that preceded this
 * sub-command earlier in a compound expression.
 */
function classifySub(sub: string, cwd: string, ctx: NormalizedContext): Decision {
  const tokens = tokenize(sub);
  if (tokens.length === 0) return ALLOW;

  // Only deny when the `rm` target is *at or above* the worktree — deleting
  // subdirectories like `dist` or `node_modules` inside the worktree is
  // perfectly normal. Shell-expansion targets (`$HOME`, `~`) and
  // trailing-slash symlink follows (`node_modules/`) escalate to `ask`
  // because we can't statically resolve what the shell will do.
  if (isDestructiveRm(tokens)) {
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.startsWith('-')) continue;
      if (hasShellExpansion(t)) {
        return {
          kind: 'ask',
          reason: `\`rm\` target \`${t}\` contains shell expansion (\`$VAR\` / \`~\`) — we can't verify where it resolves until runtime. Allow?`,
        };
      }
      if (isNodeModulesSymlinkFollow(t, cwd, ctx)) {
        return {
          kind: 'ask',
          reason: `\`rm -rf node_modules/\` with a trailing slash follows Vibeyard's symlink into the project's real \`node_modules\` — this would wipe every sibling session's deps. Use \`rm -rf node_modules\` (no slash) to remove only the symlink. Allow anyway?`,
        };
      }
      const abs = resolveAgainstCwd(t, cwd);
      if (isPathInsideOrEqual(ctx.worktreePath, abs)) {
        return {
          kind: 'deny',
          reason: `Refusing destructive \`rm\` targeting this worktree (${ctx.worktreePath}). This would delete the running session's workspace.`,
        };
      }
      if (isPathInsideOrEqual(ctx.worktreeContainer, abs)) {
        return {
          kind: 'deny',
          reason: `Refusing destructive \`rm\` targeting the .vibeyard-worktrees container. That would wipe sibling session worktrees.`,
        };
      }
    }
  }

  if (tokens[0] !== 'git') return ALLOW;

  const verbIdx = findGitVerbIndex(tokens);
  if (verbIdx < 0) return ALLOW;
  const verb = tokens[verbIdx];
  const rest = tokens.slice(verbIdx + 1);

  // Only computed when we hit a branch that needs it (push fallback + the
  // final MUTATING_GIT_VERBS catch-all). `git status`/`log`/`diff` don't pay.
  let cachedEffectiveCwd: string | null = null;
  let cachedTargetingParent: boolean | null = null;
  const effectiveRepoCwd = (): string => {
    if (cachedEffectiveCwd === null) {
      cachedEffectiveCwd = extractDashC(tokens, cwd) ?? cwd;
    }
    return cachedEffectiveCwd;
  };
  const targetingParentRepo = (): boolean => {
    if (cachedTargetingParent === null) {
      const c = effectiveRepoCwd();
      cachedTargetingParent =
        isPathInsideOrEqual(c, ctx.projectPath) &&
        !isPathInsideOrEqual(c, ctx.worktreePath);
    }
    return cachedTargetingParent;
  };

  // ── git worktree <sub> ─────────────────────────────────────────────────
  if (verb === 'worktree') {
    const subverb = rest[0];
    if (subverb === 'remove') {
      // The target is the last non-flag arg, or `.` by default.
      const argTokens = rest.slice(1).filter((t) => !t.startsWith('-'));
      const target = argTokens.length > 0 ? argTokens[argTokens.length - 1] : '.';
      const abs = resolveAgainstCwd(target, cwd);
      if (isPathInsideOrEqual(ctx.worktreePath, abs) || isPathInsideOrEqual(abs, ctx.worktreePath)) {
        return {
          kind: 'deny',
          reason: `\`git worktree remove\` would delete this session's own worktree (${ctx.worktreePath}). Use the Vibeyard UI to close the session instead.`,
        };
      }
      // Removing a sibling worktree — suspicious but not self-destructive. Ask.
      return {
        kind: 'ask',
        reason: `\`git worktree remove\` targeting ${abs} — not this session's worktree, but another Vibeyard session may depend on it. Allow?`,
      };
    }
    if (subverb === 'prune') {
      return {
        kind: 'ask',
        reason: `\`git worktree prune\` can silently delete metadata for sibling sessions. Allow?`,
      };
    }
    return ALLOW;
  }

  // ── git branch -{d,D} / --delete <worktreeBranch> ─────────────────────
  if (verb === 'branch') {
    const hasDeleteFlag = rest.some(
      (t) => t === '-D' || t === '-d' || t === '--delete',
    );
    if (hasDeleteFlag && rest.includes(ctx.worktreeBranch)) {
      return {
        kind: 'deny',
        reason: `Refusing to delete this session's own branch \`${ctx.worktreeBranch}\`. Use the Vibeyard UI to close the session instead.`,
      };
    }
    return ALLOW;
  }

  // ── git checkout / switch <base> ───────────────────────────────────────
  if (verb === 'checkout' || verb === 'switch') {
    // Ignore file checkouts (`git checkout -- path`, `git checkout HEAD path`)
    // — we only care about branch-moving forms.
    const hasDoubleDash = rest.includes('--');
    if (!hasDoubleDash) {
      const args = rest.filter((t) => !t.startsWith('-'));
      for (const a of args) {
        if (referencesBaseBranch(a, ctx.baseBranch)) {
          return {
            kind: 'ask',
            reason: `\`${tokens.slice(0, verbIdx + 1).join(' ')} ${a}\` would move this worktree off its session branch onto \`${ctx.baseBranch}\`. That breaks the auto-merge lifecycle. Allow?`,
          };
        }
      }
    }
    return ALLOW;
  }

  // ── git reset --hard <base> ────────────────────────────────────────────
  if (verb === 'reset') {
    const hasHard = rest.includes('--hard');
    if (hasHard) {
      for (const t of rest) {
        if (referencesBaseBranch(t, ctx.baseBranch)) {
          return {
            kind: 'ask',
            reason: `\`git reset --hard ${t}\` will discard all session work and snap to \`${ctx.baseBranch}\`. Allow?`,
          };
        }
      }
    }
    return ALLOW;
  }

  // ── git rebase <base> ──────────────────────────────────────────────────
  if (verb === 'rebase') {
    for (const t of rest) {
      if (referencesBaseBranch(t, ctx.baseBranch)) {
        return {
          kind: 'ask',
          reason: `\`git rebase ${t}\` can rewrite this session's history. Vibeyard's auto-merge may conflict. Allow?`,
        };
      }
    }
    return ALLOW;
  }

  // ── git push {to base} ─────────────────────────────────────────────────
  if (verb === 'push') {
    // Look for `<remote> <base>` or `<remote> HEAD:<base>` or `<remote> :<base>`.
    const posArgs = rest.filter((t) => !t.startsWith('-'));
    // Heuristic: any positional arg that references the base branch or the
    // `HEAD:base` / `src:base` refspec form → ask.
    for (const a of posArgs) {
      if (referencesBaseBranch(a, ctx.baseBranch)) {
        return {
          kind: 'ask',
          reason: `\`git push\` is targeting \`${ctx.baseBranch}\` directly. Allow?`,
        };
      }
      if (a.includes(':')) {
        const [, dst] = a.split(':');
        if (dst && referencesBaseBranch(dst, ctx.baseBranch)) {
          return {
            kind: 'ask',
            reason: `\`git push ... ${a}\` pushes to \`${ctx.baseBranch}\`. Allow?`,
          };
        }
      }
    }
    // Bare `git push` with upstream set to base — we can't know the upstream
    // from static analysis. Ask when the operation is against the parent
    // repo (via -C), since that's the most common footgun.
    if (targetingParentRepo()) {
      return {
        kind: 'ask',
        reason: `\`git push\` is running against the parent repo at ${effectiveRepoCwd()}. Allow?`,
      };
    }
    return ALLOW;
  }

  // ── git -C <projectPath> <mutating verb> ──────────────────────────────
  if (MUTATING_GIT_VERBS.has(verb) && targetingParentRepo()) {
    return {
      kind: 'ask',
      reason: `\`git ${verb}\` is running against the parent repo (${effectiveRepoCwd()}), not this worktree. Allow?`,
    };
  }

  return ALLOW;
}

/**
 * Main entry point. Walks a compound command, tracking cwd shifts from
 * leading `cd` sub-commands, and returns the first non-allow decision found.
 *
 * Fail-open is *per sub-command*: if one segment of a compound command uses
 * `$(...)`/eval/backticks/heredocs we can't statically reason about it, so
 * we skip that sub — but still classify every other sub. The previous
 * whole-command short-circuit meant `git status && rm -rf / && echo $(pwd)`
 * slipped through because one sub was unparseable.
 */
export function classifyCommand(command: string, ctx: WorktreeContext): Decision {
  if (!command || !command.trim()) return ALLOW;
  if (!ctx.worktreePath) return ALLOW;

  const normalized: NormalizedContext = {
    worktreePath: path.resolve(ctx.worktreePath),
    worktreeBranch: ctx.worktreeBranch,
    baseBranch: ctx.baseBranch,
    projectPath: path.resolve(ctx.projectPath),
    worktreeContainer: path.join(path.resolve(ctx.projectPath), '.vibeyard-worktrees'),
  };

  const subs = splitCompound(command);
  let cwd = normalized.worktreePath;

  for (const sub of subs) {
    if (hasUnparseableConstruct(sub)) {
      // Fail-open this sub only — keep classifying the rest of the command.
      continue;
    }
    const tokens = tokenize(sub);
    if (tokens[0] === 'cd' && tokens[1]) {
      cwd = resolveAgainstCwd(tokens[1], cwd);
      continue;
    }
    const decision = classifySub(sub, cwd, normalized);
    if (decision.kind !== 'allow') return decision;
  }

  return ALLOW;
}

/**
 * Classify a Write / Edit / MultiEdit / NotebookEdit tool call by its target
 * file path. Denies when the target resolves outside the session's worktree,
 * so a Claude Code session running inside a Vibeyard worktree can't reach
 * out and edit the parent project (or anywhere else on the user's machine).
 *
 * Read/Glob/Grep are intentionally not classified here — they're bounded
 * reads and Claude Code's own sandboxing controls them. Write-family tools
 * are the ones that can actually damage state outside the worktree.
 */
export function classifyFileWrite(
  filePath: string,
  ctx: WorktreeContext,
): Decision {
  if (!filePath || !ctx.worktreePath) return ALLOW;
  const worktreeAbs = path.resolve(ctx.worktreePath);
  const target = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(worktreeAbs, filePath);
  if (isPathInsideOrEqual(target, worktreeAbs)) return ALLOW;
  return {
    kind: 'deny',
    reason: `Refusing to write \`${target}\` — outside this session's worktree (${worktreeAbs}). Worktree sessions must edit files inside their own workspace; use the base session to touch project files.`,
  };
}
