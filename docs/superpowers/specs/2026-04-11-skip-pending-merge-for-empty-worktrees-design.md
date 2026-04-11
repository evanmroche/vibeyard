# Skip pending-merge entry for empty worktrees

**Date:** 2026-04-11

## Problem

When a CLI tab backed by a Vibeyard worktree closes, the session is
snapshotted into `project.recentlyClosedTabs` and its worktree merge is
deferred. The topbar merge indicator's "Pending merge" group surfaces every
such snapshot that still has worktree fields — **including worktrees with no
changes at all**.

This clutters the dropdown with entries that have nothing to merge, and
leaves empty `.vibeyard-worktrees/<id>/` directories lingering on disk until
the snapshot is eventually evicted or the app quits.

`closeSessionWorktree` in `src/main/worktree-manager.ts` already has a "no
changes" fast path (line 451) that prunes the worktree and branch. It just
never runs for snapshotted sessions, because `removeSessionImpl`
deliberately strips worktree fields from the `session-removed` event to
defer the merge.

## Goal

On tab close, if the worktree has **no uncommitted changes and no commits
ahead of its base branch**, prune it immediately and drop the worktree
fields from the snapshot so it never appears in "Pending merge."

Not in scope:
- Live open sessions (these are already excluded from Pending by design).
- Worktrees with commits ahead or uncommitted WIP — current deferred-merge
  behavior is unchanged.
- Any UI change to the indicator itself.

## Design

### Main process

New helper in `src/main/worktree-manager.ts`:

```ts
export async function isWorktreeEmpty(
  worktreePath: string,
  baseBranch: string,
): Promise<boolean>
```

Returns `true` only if both of the following hold:
- `git status --porcelain` produces no output (no uncommitted changes).
- `git rev-list --count <baseBranch>..HEAD` returns `0` (no commits ahead).

Any git error → return `false` (fail safe — treat as "has changes" so we
defer rather than risk pruning something we couldn't measure).

### IPC

New handler `worktree:isEmpty` in `src/main/ipc-handlers.ts`:

```ts
ipcMain.handle('worktree:isEmpty', async (_, projectPath, worktreePath, baseBranch) => {
  const allowed = resolveAllowedWorktreePath(projectPath, worktreePath);
  if (!allowed) return false;
  return isWorktreeEmpty(allowed, baseBranch);
});
```

Path-guarded by `resolveAllowedWorktreePath` — same safety contract as
every other `worktree:*` IPC.

### Preload + types

Add to `window.vibeyard.worktree`:

```ts
isEmpty(projectPath: string, worktreePath: string, baseBranch: string): Promise<boolean>;
```

### Renderer state

New impl in `src/renderer/state/session-removal.ts`:

```ts
export function clearClosedTabWorktreeImpl(
  ctx: StateContext,
  projectId: string,
  originalSessionId: string,
): void
```

Finds the matching `recentlyClosedTabs` entry by original session id. If
the snapshot has `worktreePath`/`worktreeBranch`/`worktreeBaseBranch`,
deletes them, persists, and emits `recently-closed-changed`. No-op if the
snapshot isn't found or already has no worktree fields.

Wired through the public `appState.clearClosedTabWorktree(...)` API.

### Split-layout event handler

In `src/renderer/components/split-layout.ts`'s `onSessionRemoved`, after
the existing `payload.worktreePath && ...` merge branch (which already
skips snapshotted sessions), add:

```ts
// If the session was snapshotted (worktree fields deliberately omitted
// from the payload) but the snapshot carries a worktree, prune it now
// if there's nothing to merge. Empty worktrees shouldn't clutter the
// "Pending merge" group or leave stale dirs on disk.
if (!payload.worktreePath) {
  const project = appState.projects.find(p => p.id === payload.projectId);
  const snapshot = project?.recentlyClosedTabs?.find(e => e.session.id === sessionId);
  const s = snapshot?.session;
  if (project && s?.worktreePath && s.worktreeBranch && s.worktreeBaseBranch) {
    try {
      const empty = await window.vibeyard.worktree.isEmpty(
        project.path, s.worktreePath, s.worktreeBaseBranch,
      );
      if (empty) {
        await window.vibeyard.worktree.close(
          project.path,
          s.worktreePath,
          s.worktreeBranch,
          s.worktreeBaseBranch,
          s.name,
          s.providerId ?? 'claude',
          false,
        );
        appState.clearClosedTabWorktree(payload.projectId, sessionId);
      }
    } catch (err) {
      console.warn('[worktree] empty-worktree cleanup failed:', err);
    }
  }
}
```

On any error the snapshot keeps its worktree fields and falls through to
the existing deferred-merge path — no user-visible regression.

Note: this branch runs *after* the existing merge branch, so the two are
mutually exclusive (one checks `payload.worktreePath`, the other
`!payload.worktreePath`). Non-snapshotable sessions still go through the
immediate merge branch as before.

## Consequences

- "Pending merge" dropdown: empty-worktree sessions disappear from it
  entirely.
- Disk: `.vibeyard-worktrees/<id>/` is pruned on close for empty worktrees,
  not just on eviction/quit.
- Reopen closed tab: the snapshot still exists, just without worktree
  fields. Reopening lands back in the project root, not a worktree. This is
  acceptable because the worktree had nothing in it — reopening it would
  have been equivalent to a fresh tab anyway.
- Existing deferred-merge flow for worktrees with uncommitted changes or
  commits ahead is unchanged.

## Testing

New unit tests:
- `isWorktreeEmpty`: clean worktree with no commits → `true`; clean
  worktree with commits ahead → `false`; dirty worktree → `false`; git
  error → `false`.
- `clearClosedTabWorktreeImpl`: strips worktree fields from matching
  snapshot, emits `recently-closed-changed`, no-op when snapshot missing.

Updated integration test:
- `split-layout` `onSessionRemoved`: with `isEmpty` mocked to `true`,
  assert `worktree.close` is called and the snapshot's worktree fields get
  cleared. With `isEmpty` mocked to `false`, assert neither runs.
