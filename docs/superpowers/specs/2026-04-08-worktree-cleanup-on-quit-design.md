# Worktree cleanup on app quit

## Goal

When the user quits Vibeyard, any per-session git worktrees that were created while `worktreePerSession` was enabled should be auto-merged into their base branch and pruned — matching the behavior that already runs when a single session tab is closed.

## Background

Vibeyard optionally gives every CLI session its own git worktree under `<projectPath>/.vibeyard-worktrees/<sessionId>` on a `vibeyard/<id>-<slug>` branch (`src/main/worktree-manager.ts`). When a session tab is closed, the renderer calls `window.vibeyard.worktree.close(...)` which invokes `closeSessionWorktree()` in the main process. That function auto-commits any WIP, merges the session branch into the base branch (falling back to `-X ours` on conflict), advances the base ref, and prunes both the worktree and the session branch. If the merge can't be auto-resolved (unresolvable conflict, dirty project root), the worktree is preserved on disk and `{ status: 'preserved', reason, worktreePath }` is returned — no work is lost.

Today, quitting the app does **not** run this cleanup. Worktrees persist across launches until their individual tabs are closed. The user wants quit to behave the same as closing every tab: merge what can be merged, preserve what can't, and save the resulting state so next launch is clean.

## Design

### Extend `before-quit` in `src/main/main.ts`

Convert the current synchronous handler into an async handler using Electron's standard preventDefault + re-enter pattern.

```ts
let quitInProgress = false;

app.on('before-quit', async (event) => {
  if (quitInProgress) return; // second entry — let Electron actually exit
  event.preventDefault();
  quitInProgress = true;

  const win = BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed()) {
    win.webContents.send('app:quitting');
  }

  killAllPtys();              // stop writes to worktree files before touching git
  flushState();
  stopGitWatcher();

  await closeAllSessionWorktreesOnQuit();  // new helper, see below

  for (const provider of getAllProviders()) {
    provider.cleanup();
  }

  app.quit();  // re-enter before-quit, which returns early
});
```

### New orchestrator `closeAllSessionWorktreesOnQuit()`

Lives in `src/main/main.ts` (it bridges `store` + `worktree-manager` and mutates state — it's not a primitive so it doesn't belong in `worktree-manager.ts`).

Responsibilities:

1. Load persisted state via `loadState()`.
2. For each project, for each session with all three worktree fields set (`worktreePath`, `worktreeBranch`, `worktreeBaseBranch`), call `closeSessionWorktree(project.path, session.worktreePath, session.worktreeBranch, session.worktreeBaseBranch, session.name)`.
3. **Strictly sequential — one session at a time, across all projects.** Git commands on the same repo can race on index/ref locks, and Vibeyard users typically have a handful of sessions total — concurrency buys nothing and risks failure. A simple `for await` loop over the flattened `(project, session)` list.
4. On `status: 'merged'`: clear `worktreePath`, `worktreeBranch`, `worktreeBaseBranch` from the session record in the loaded state object. Next launch, the session falls back to `project.path` as its cwd.
5. On `status: 'preserved'` or `status: 'skipped'`: leave the fields intact so next launch still points the session at its preserved worktree, letting the user continue or resolve manually.
6. Log each result to console (`console.info` for merged/skipped, `console.warn` for preserved). No UI — the window is already being torn down.
7. After the loop, call `saveStateSync(state)` so the cleared fields persist before process exit.

### Safety considerations

- **PTYs die first.** Order in the handler is preserved so no CLI can keep writing into the worktree while we auto-commit.
- **Per-git-call timeout.** Each `runGit` in `worktree-manager.ts` already has a 15s timeout, so a hung git process can't stall quit forever.
- **Re-entry guard.** `quitInProgress` flag prevents the cleanup running twice when we call `app.quit()` from inside the handler.
- **State save is sync.** We use `saveStateSync` (not the debounced `saveState`) so the cleared fields hit disk before the process exits.
- **No data loss on failure.** Any session whose worktree can't cleanly auto-merge is left on disk with its fields intact — identical to the per-tab-close behavior today.

### What does not change

- `closeSessionWorktree()` itself — untouched.
- Per-tab-close flow in `src/renderer/components/split-layout.ts` — untouched.
- The `worktreePerSession` preference — no new toggle. If the user has worktrees on, they get the full lifecycle (create on tab open, merge+prune on tab close **or** app quit).
- The `app:quitting` IPC message — still sent, renderer still uses it for share cleanup.

## Files touched

- `src/main/main.ts` — new async `before-quit` handler + `closeAllSessionWorktreesOnQuit()` helper.
- `CLAUDE.md` — one-line update to the `worktree-manager.ts` bullet noting on-quit cleanup.

## Out of scope

- Unit tests for the new orchestrator. `main.ts` is Electron lifecycle glue and is not unit-tested in this codebase today; the underlying primitive (`closeSessionWorktree`) already has test coverage in `src/main/worktree-manager.test.ts`. Manual verification is sufficient.
- A new Preferences toggle. The existing `worktreePerSession` preference is the single on/off switch for the entire worktree feature.
- Any change to behavior when `worktreePerSession` is off — without the preference, sessions never have worktree fields set, so the cleanup loop is a no-op.
