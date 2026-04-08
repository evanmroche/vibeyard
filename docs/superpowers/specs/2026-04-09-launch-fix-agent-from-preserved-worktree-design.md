# Launch fix agent from preserved worktree row

## Summary

When a worktree auto-merge fails on tab close, Vibeyard preserves the worktree and surfaces it in the topbar ⚠ dropdown (`worktree-merge-indicator.ts`). Today, clicking the preserved row reveals the worktree directory in Finder. This spec replaces that behavior: clicking the row now spawns a new CLI session rooted in the preserved worktree, pre-loaded with a prompt asking the agent to resolve the conflict. All the primitives for this already exist in the codebase — no IPC, shared-types, main-process, or preference changes are required.

## Motivation

Resolving a preserved merge conflict today means: open Finder, navigate to the worktree, open a terminal there, run `git status`, figure out what's conflicted, resolve, commit, and manually merge back. That's a lot of friction for something Vibeyard has all the context to bootstrap automatically. Since each preserved record already carries the worktree path, branch names, and the failure reason, we can spawn a fix-mode CLI session in one click and let the agent do the work.

## UX flow

1. A preserved worktree conflict appears in the topbar warning ⚠ dropdown.
2. User clicks the row.
3. Vibeyard:
   - Removes the preserved record (consume-first, so rage-clicks don't create duplicates).
   - Switches to the owning project if it's not already active.
   - Spawns a new CLI session whose cwd is the preserved worktree path, named `Fix: {originalSessionName}`, using the project's default provider. The session has `worktreePath` / `worktreeBranch` / `worktreeBaseBranch` pre-set so its lifecycle rejoins the normal worktree-on-close merge flow.
   - Sets a pending prompt describing the conflict so the agent starts working on first output.
   - Closes the dropdown.
4. When the user later closes the fix tab, the existing `onSessionRemoved` merge-on-close flow runs. If the conflict is resolved → clean merge. If not → a fresh preserved record is added.

The `×` dismiss button on each row stays untouched — it's still the escape hatch for "I don't care about this conflict anymore."

## Architecture

Three small, focused changes:

### 1. New state factory — `addConflictFixSessionImpl`

File: `src/renderer/state/sessions.ts`

A dedicated sibling to `addSessionImpl` that takes a `PreservedWorktreeRecord` and creates a session pre-wired with the worktree fields:

```ts
export function addConflictFixSessionImpl(
  ctx: StateContext,
  record: PreservedWorktreeRecord,
): SessionRecord | undefined {
  const project = ctx.state.projects.find((p) => p.id === record.projectId);
  if (!project) return undefined;

  const session: SessionRecord = {
    id: crypto.randomUUID(),
    name: `Fix: ${record.sessionName}`,
    providerId: ctx.state.preferences.defaultProvider ?? 'claude',
    cliSessionId: null,
    createdAt: new Date().toISOString(),
    worktreePath: record.worktreePath,
    worktreeBranch: record.branchName,
    worktreeBaseBranch: record.baseBranch,
  };
  commitNewSession(ctx, project, session, true);
  return session;
}
```

Why a dedicated helper rather than extending `addSessionImpl` with more optional params: the semantics are distinct. `addSessionImpl` means "start fresh, possibly creating a new worktree via `onSessionAdded`"; this means "adopt an existing worktree". Keeping them separate avoids parameter-bag overloading and keeps each factory focused.

The worktree fields **must** be set on the record before `commitNewSession` emits `session-added`, because `split-layout.onSessionAdded` reads `session.worktreePath` synchronously to decide whether to auto-create a new worktree (it only does so when `worktreePath` is unset). Pre-populating fields short-circuits that path correctly.

### 2. Expose through `AppState`

File: `src/renderer/state.ts`

Mirror the existing `addSession` / `addDiffViewerSession` wrappers:

```ts
addConflictFixSession(record: PreservedWorktreeRecord): SessionRecord | undefined {
  return addConflictFixSessionImpl(this, record);
}
```

Add the import of `addConflictFixSessionImpl` alongside the existing session-factory imports.

### 3. Rewire the preserved-row click handler

File: `src/renderer/components/worktree-merge-indicator.ts`

Replace the existing Finder-reveal click handler in `buildPreservedRow`:

```ts
row.addEventListener('click', () => {
  void launchConflictFix(entry);
});
```

Add `launchConflictFix` and `buildConflictFixPrompt` as module-local helpers in the same file:

```ts
function buildConflictFixPrompt(entry: PreservedWorktreeRecord): string {
  return `There's an unresolved merge conflict in this git worktree from a previous session (\`${entry.sessionName}\`). It was preserved because: ${entry.reason}. Please run \`git status\`, resolve the conflicts, and commit the resolution so this branch (\`${entry.branchName}\`) can be merged back into \`${entry.baseBranch}\`.`;
}

function launchConflictFix(entry: PreservedWorktreeRecord): void {
  // Consume the preserved record first. This dedupes rage-clicks:
  // a second click finds nothing to do.
  appState.removePreservedWorktree(entry.sessionId);

  // Switch projects if this conflict is from a non-active project.
  if (appState.activeProjectId !== entry.projectId) {
    appState.setActiveProject(entry.projectId);
  }

  // Create the fix session (worktree fields pre-set by the factory).
  const session = appState.addConflictFixSession(entry);
  if (!session) {
    // Project may have been deleted between preservation and click.
    // The record is already gone; nothing else to do.
    return;
  }

  // Queue the prompt so it runs on session first output.
  setPendingPrompt(session.id, buildConflictFixPrompt(entry));

  // Close the dropdown. renderIndicator reacts to the preserved-worktrees-changed
  // event and will re-render automatically, but we close explicitly so the
  // menu dismisses even when other preserved entries still exist.
  closeDropdown();
}
```

Add the `setPendingPrompt` import from `./terminal-pane.js` (alongside existing imports).

## Data flow

```
User click on preserved row
  → launchConflictFix(entry)
      → appState.removePreservedWorktree(entry.sessionId)   [fires preserved-worktrees-changed → renderIndicator]
      → appState.setActiveProject(entry.projectId)          [if not already active]
      → appState.addConflictFixSession(entry)
          → addConflictFixSessionImpl
              → commitNewSession
                  → session-added event
                      → split-layout.onSessionAdded
                          → createTerminalPane(cwd = worktreePath)
                          → spawnTerminal → pty.create(initialPrompt = pendingPrompt)
      → setPendingPrompt(session.id, prompt)
      → closeDropdown()
```

Note the order: `setPendingPrompt` is called **after** `addConflictFixSession` returns. That's safe because `spawnTerminal` runs inside a `requestAnimationFrame` callback (see `onSessionAdded` in `split-layout.ts`), so the pending prompt is set before the PTY is actually created.

## Edge cases

- **Project deleted from state.** `addConflictFixSessionImpl` returns `undefined`. `launchConflictFix` has already removed the preserved record, so nothing else fires. The user sees the row disappear but no new session. Acceptable for an edge case that shouldn't happen in practice.
- **Worktree directory missing on disk.** State creation still succeeds; `pty.create` fails when the cwd doesn't exist. `pty-manager` already surfaces this as PTY error output, which is informative enough. No extra handling.
- **`worktreePerSession` preference OFF.** Doesn't matter. The check in `onSessionAdded` for auto-creating a worktree is gated on `!session.worktreePath` — our session has it set, so that clause short-circuits regardless of the preference. Terminal boots in the worktree cwd.
- **Tab close re-triggers merge.** The fix session has all three worktree fields set, so the existing `onSessionRemoved` merge-on-close flow runs naturally. Resolved → clean merge. Unresolved → re-preserve with a fresh record. This is the "round-trip" property that makes consuming the preserved record on click safe.
- **Rage-clicks.** `removePreservedWorktree` is called **first** inside `launchConflictFix`, so a second click finds no matching record (the click handler is still attached to the DOM row until `renderIndicator` re-renders, which is a tick later). Even if it does fire, `entry.sessionId` is no longer in preserved state — the remove is idempotent and no session is created.
- **Dropdown auto-close.** `renderIndicator` already reacts to `preserved-worktrees-changed` and closes the dropdown when the mode goes to `hidden`. The explicit `closeDropdown()` in `launchConflictFix` covers the case where other preserved entries still exist.

## Testing

New unit tests:

- **`src/renderer/state.test.ts`** (where existing `addSession()` tests live, e.g. around the `describe('addSession()')` block): add an `addConflictFixSession()` describe block covering: (a) creates a session with `worktreePath`, `worktreeBranch`, `worktreeBaseBranch` set from the record, (b) name = `Fix: ${record.sessionName}`, (c) `providerId` falls back to default, (d) commits to the target project and emits `session-added`, (e) returns `undefined` when the record's `projectId` doesn't exist in state.
- **`src/renderer/components/worktree-merge-indicator.test.ts`** (new file — no existing indicator test file): clicking a preserved row (a) removes the record, (b) creates a new session with `Fix: ...` name and worktree fields set, (c) sets the pending prompt on the new session, (d) switches projects when the record is for a non-active project. Mock `setPendingPrompt` from `./terminal-pane.js` and verify it's called with the expected prompt substring. Verify rage-click idempotency by simulating two rapid clicks on the same row and asserting only one session is created.
- Pure-function test for `buildConflictFixPrompt` inside the indicator test file: given a fixture `PreservedWorktreeRecord`, returns a string containing each of `sessionName`, `reason`, `branchName`, and `baseBranch`.

Existing `worktree-manager.test.ts` and other state tests do not need updates.

## Non-goals

- **No Preferences entry.** Per design Q4: ship with default behavior; no toggle, no customizable prompt template. If users ask later, the prompt is a single pure function that would be trivial to parameterize.
- **No preserving the original provider.** `PreservedWorktreeRecord` doesn't store `providerId` (and this spec doesn't extend it). The fix session uses the project's default provider. Adding provider-aware preservation is a follow-up if it turns out to matter.
- **No UI affordance on the row to show "fix session is open".** Per design Q2 option A, we consume the preserved record on click. If the user wants to re-open the fix session, they use the normal session tab — no need to re-surface state in the dropdown.
- **No change to the `×` dismiss button.** Still the explicit "I don't care" escape hatch.
- **No Finder-reveal fallback.** Per design Q1 option A, the primary and only click action is launching the fix agent. Finder access is one `cd` away once the terminal is open.
