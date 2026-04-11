# Merge-Conflict Log (per project)

## Problem

When Vibeyard's auto-merge fails and a worktree is preserved, the Fix-session agent has no memory of previous merge-conflict patterns in the same project. Every resolution starts cold. A short-term log of recent conflicts + how they were resolved would give the agent useful context before it touches a new conflict.

## Scope

**In scope:** conflicts produced by Vibeyard's worktree auto-merge flow (`closeSessionWorktree` in `src/main/worktree-manager.ts`) — i.e., the path that preserves a worktree with `status: 'preserved'` on merge failure, and the matching resolution path that runs when a Fix session closes successfully.

**Out of scope:** arbitrary `git merge` / `git rebase` invocations Claude Code runs manually inside a worktree. No detector for those.

## Architecture

Two files per project:

1. **Authoritative JSONL** — `<project>/.vibeyard/merge-log.jsonl`. Append-only on write, capped at the 10 newest entries via rewrite. One JSON object per line.
2. **Rendered Markdown** — `<project>/.vibeyard/merge-log.md`. Regenerated from the JSONL on every write. This is what the agent reads.

Each worktree gets an **absolute symlink** `<worktree>/.vibeyard-merge-log.md` → `<project>/.vibeyard/merge-log.md`, created alongside the existing `.env`-copy / `node_modules`-link step in `createSessionWorktree`. The agent naturally discovers the file because it sits at the worktree root.

Gitignore: `.vibeyard/` is added to the project's `.git/info/exclude` the first time the feature writes a file (no touching the user's `.gitignore`). The worktree symlink is added to the worktree's `.git/info/exclude` at creation time, same pattern used for `.claude/settings.local.json`.

## Data model

New pure module `src/shared/merge-conflict-log.ts`:

```ts
export interface MergeConflictLogEntry {
  id: string;              // sessionId that originated the conflict
  branch: string;          // vibeyard/<id>-<slug>
  base: string;            // baseBranch at time of conflict
  sessionName: string;     // display-name snapshot at time of conflict
  detectedAt: string;      // ISO
  files: string[];         // conflicted paths at detection time
  status: 'unresolved' | 'resolved' | 'abandoned';
  resolvedAt?: string;
  resolution?: string;     // AI summary, falls back to file-list sentence
  mergeCommit?: string;    // sha of successful merge commit
}

export const MAX_ENTRIES = 10;

export function appendEntry(log: MergeConflictLogEntry[], entry: MergeConflictLogEntry): MergeConflictLogEntry[];
export function markResolved(log: MergeConflictLogEntry[], id: string, patch: { resolvedAt: string; resolution: string; mergeCommit?: string }): MergeConflictLogEntry[];
export function markAbandoned(log: MergeConflictLogEntry[], id: string, at: string): MergeConflictLogEntry[];
export function trimToMax(log: MergeConflictLogEntry[], max?: number): MergeConflictLogEntry[];
export function renderMarkdown(log: MergeConflictLogEntry[]): string;
```

`appendEntry` prepends the newest entry and calls `trimToMax`. `markResolved` / `markAbandoned` update in place by `id` and return a new array (no mutation).

### Rendered Markdown

One `##` section per entry, newest first, target ≤150 lines total so agent context isn't flooded. Template:

```
# Vibeyard merge conflict log

_Last 10 merge conflicts in this project. Newest first._

## <sessionName> — <status> (<detectedAt>)
- **Branch:** <branch> → <base>
- **Files:** <files joined with `, `>
- **Resolution:** <resolution or "unresolved">
- **Merge commit:** <mergeCommit or "—">
```

When the log is empty the file contains a one-line header only, not a stub message — the agent can read an empty log and decide it has nothing to learn from.

## I/O layer

New module `src/main/merge-conflict-log-store.ts` wraps the pure module with filesystem I/O:

```ts
export function ensureLogDir(projectPath: string): void;
export function readLog(projectPath: string): MergeConflictLogEntry[];   // returns [] if missing
export function writeLog(projectPath: string, entries: MergeConflictLogEntry[]): void;
export function installWorktreeSymlink(projectPath: string, worktreePath: string): void;
```

- `ensureLogDir` creates `.vibeyard/` if missing and adds it to `.git/info/exclude` exactly once (checks for existing line first).
- `writeLog` writes the JSONL file atomically (temp + rename) and then rewrites the rendered Markdown file with `renderMarkdown`.
- `installWorktreeSymlink` is idempotent: if the target already exists as a symlink it's left alone; otherwise it's recreated. It also appends `.vibeyard-merge-log.md` to the worktree's `.git/info/exclude` exactly once.
- Failures (permission errors, EIO) are logged with `console.warn` and swallowed — the merge-log feature must never block a merge or a worktree-create.

## Hook points in `worktree-manager.ts`

### 1. Worktree creation (`createSessionWorktree`)

Right after `linkNodeModules` (line ~292), call:
```ts
ensureLogDir(projectPath);
installWorktreeSymlink(projectPath, worktreePath);
```
Both are best-effort; failures warn and continue.

### 2. Conflict detected (`closeSessionWorktree`, ~line 486)

**Signature change required.** `closeSessionWorktree` currently takes `(projectPath, worktreePath, branchName, baseBranch, sessionName, providerId, agentWasRunning)` — no session id, no parent linkage. Extend it:

```ts
closeSessionWorktree(
  projectPath, worktreePath, branchName, baseBranch, sessionName,
  providerId, agentWasRunning,
  sessionId: string,                    // NEW — the closing session's id
  parentPreservedSessionId?: string,    // NEW — set when closing a Fix session
)
```

Update the `worktree:close` IPC handler in `src/main/ipc-handlers.ts` and every caller in the renderer (`performManualMerge`, quit-time cleanup in `main.ts`) to pass both arguments. `performManualMerge` already knows the parent preserved record's `sessionId` — thread it through.

In the existing catch block that returns `{ status: 'preserved', reason: 'merge conflict — ...' }`, before the return:

```ts
const files = await getConflictFiles(worktreePath); // existing exported helper
const entry: MergeConflictLogEntry = {
  id: sessionId,
  branch: branchName,
  base: baseBranch,
  sessionName,
  detectedAt: new Date().toISOString(),
  files,
  status: 'unresolved',
};
const next = appendEntry(readLog(projectPath), entry);
writeLog(projectPath, next);
```

### 3. Conflict resolved — Fix session closes successfully

Inside `closeSessionWorktree`, after the successful base-branch advance and before returning `{ status: 'merged' }`, run the resolution update only when `parentPreservedSessionId` is set (i.e., this close is the Fix session's close, not a normal session close):

```ts
if (parentPreservedSessionId) {
  const existing = readLog(projectPath);
  const entry = existing.find(e => e.id === parentPreservedSessionId);
  const conflictFiles = entry?.files ?? [];
  const mergeCommit = await headSha(projectPath, baseBranch);
  const resolution = await summarizeResolution({
    provider,                 // already in scope
    projectPath,
    mergeCommit,
    conflictFiles,
  });
  const next = markResolved(existing, parentPreservedSessionId, {
    resolvedAt: new Date().toISOString(),
    resolution,
    mergeCommit,
  });
  writeLog(projectPath, next);
}
```

The resolved entry is keyed on the *original* (parent) session id, not the Fix session's id — that's how the log maintains a single row per conflict across the preserve → fix → resolve lifecycle.

### 4. Conflict abandoned

When the user dismisses a preserved record from the merge indicator without resolving it, mark the matching log entry `abandoned`. Hook point: the renderer-side dismiss action in `worktree-merge-indicator.ts` (and any other caller that removes a preserved record without a merged result) invokes a new main-process IPC `mergeLog:markAbandoned(projectPath, sessionId)` which forwards to `markAbandoned` + `writeLog`.

## AI resolution summary

New helper `summarizeResolution(opts)` in `src/main/merge-conflict-log-store.ts`:

1. If `Preferences.worktreeAiDescription === false` → return a short fallback: `"Resolved conflicts in <files joined with commas>."`.
2. Otherwise collect `git show --stat <mergeCommit>` + `git diff <mergeCommit>^ <mergeCommit> -- <conflictFiles>`, truncate to 32 KB.
3. Call `provider.runHeadlessQuery(prompt, projectPath, { timeoutMs: 30_000 })` with a prompt template (see below). Trim the result to 400 characters.
4. On failure / null / timeout → fallback string.

Prompt template (inline constant):
```
You are summarizing how a git merge conflict was resolved. In 2 sentences max, explain the strategy used (which side won, what was combined, any non-obvious decisions). Do not quote code.

Conflicted files: <files>

Merge stat:
<git show --stat output>

Diff:
<git diff output>
```

Reuses the same `runHeadlessQuery` path as `worktree-summary.ts` so there's no new provider surface.

## Lifecycle & edge cases

- **Project removed from Vibeyard:** `.vibeyard/` lives inside the project root so removing the project from Vibeyard's list doesn't delete anything. The files remain on disk; the next time the user re-adds the project they see their old log. Acceptable — better than surprise deletion.
- **Project root is not a git repo (rare but possible):** `ensureLogDir` skips the `.git/info/exclude` step gracefully.
- **Worktree stub symlink when log file doesn't yet exist:** `installWorktreeSymlink` writes an empty `merge-log.md` stub first so the symlink always resolves.
- **Multiple concurrent closes:** `writeLog` reads, mutates, writes non-atomically across two files. A lost-update is acceptable for a 10-entry ring buffer (the worst case is one conflict entry missing from the log). No locking.
- **Symlink targets broken after project move:** `installWorktreeSymlink` is called on every worktree create, so new worktrees are always fresh. Existing worktrees will have broken symlinks after a project move; acceptable — the feature silently no-ops when the agent reads a dangling file.

## Integration points & files touched

**New files:**
- `src/shared/merge-conflict-log.ts` — pure functions
- `src/shared/merge-conflict-log.test.ts` — unit tests for append/trim/mark/render
- `src/main/merge-conflict-log-store.ts` — I/O + AI summary wrapper
- `src/main/merge-conflict-log-store.test.ts` — fs-mocked round-trip tests

**Modified:**
- `src/main/worktree-manager.ts` — three hook points above; extended `closeSessionWorktree` signature (`sessionId`, `parentPreservedSessionId`); reuse the existing exported `getConflictFiles` helper; add small `headSha(projectPath, ref)` wrapper around `runGit`
- `src/main/ipc-handlers.ts` — update the `worktree:close` handler to forward the two new arguments; new `mergeLog:markAbandoned` channel forwarding to `markAbandoned` + `writeLog`
- `src/main/main.ts` — update the `before-quit` cleanup loop to pass `sessionId` (and `undefined` for `parentPreservedSessionId`) to `closeSessionWorktree`
- `src/preload/preload.ts` — expose the new IPC + the new `worktree:close` argument shape
- `src/renderer/types.ts` — type for the new IPC
- `src/renderer/worktree-merge-actions.ts` — pass `sessionId` + `parent.sessionId` (when set) into `worktree.close`
- `src/renderer/components/worktree-merge-indicator.ts` — call `mergeLog:markAbandoned` when the user dismisses a preserved record

**CLAUDE.md:** add a short bullet under the worktree section describing the log file and where it lives.

## Testing

- **Pure module** (`merge-conflict-log.test.ts`): append-then-trim, mark-resolved by id, mark-abandoned by id, render-markdown snapshot with empty / mixed-status entries.
- **Store module** (`merge-conflict-log-store.test.ts`): mock `fs`, verify JSONL + MD are written together, `.git/info/exclude` appended once only, `installWorktreeSymlink` idempotent, failures swallowed.
- **Integration smoke (worktree-manager.test.ts, existing file):** stub the store module and verify the three hook points call it with the right arguments in the preserve / resolve / abandon paths.

## Non-goals

- No UI surface. The log is read by the agent, not by humans in Vibeyard's UI. A future "Show merge log" button in the indicator dropdown is a reasonable follow-up but explicitly out of scope here.
- No preference gate for the feature itself — it's always on. The AI-summary step reuses the existing `Preferences.worktreeAiDescription` toggle.
- No cross-project log aggregation. Per project only.
