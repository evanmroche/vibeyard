# Remove Tab Groups

## Summary

Fully remove the tab groups ("workspaces") feature from Vibeyard. All code paths, types, state helpers, UI surfaces, keybindings, styles, tests, and documentation referencing tab groups are deleted. `ProjectRecord.sessions` becomes the canonical flat list of tabs in a project again — the way it was before groups were introduced.

## Motivation

The owner has decided the grouping feature is not worth the complexity it imposes on the state layer. Groups touched every session-management path (add, remove, setActive, reorder, close-right/left, drag-drop, layout toggle, cycle, goto) through a mirroring scheme where the active group's fields shadowed the project-level `layout` and `activeSessionId`. Removing the feature collapses all of that indirection and deletes two dedicated modules.

## Scope

In scope: complete removal of groups from the codebase.

Out of scope:
- Data migration that flattens multi-group projects. The owner is the only user and does not have multi-group state in the wild; existing `groups` / `activeGroupId` fields on loaded state are stripped as dead data on next load.
- Replacement feature. There is no replacement; tabs return to a single flat list per project.

## Files Deleted Outright

- `src/renderer/state/groups.ts`
- `src/renderer/components/group-bar.ts`

## Type Changes

`src/shared/types.ts`:
- Delete the `SessionGroup` interface.
- Remove `groups: SessionGroup[]` and `activeGroupId: string` from `ProjectRecord`.

## AppState Changes (`src/renderer/state.ts`)

Remove:
- `SessionGroup` import and re-export.
- All imports from `./state/groups.js`.
- The `getActiveGroup(projectId?)` method.
- The `// --- Tab groups (workspaces) ---` section in its entirety: `deriveGroupName`, `addGroup`, `setActiveGroup`, `removeGroup`, `renameGroup`, `moveSessionToGroup`, `moveSessionToNewGroup`, `cycleGroup`.
- The `groups: []` and `activeGroupId: ''` initializer lines inside `addProject`, plus the `createDefaultGroup(...)` call that followed.

## Event Type Changes (`src/renderer/state/defaults.ts`)

Drop from `EventType`:
- `'session-moved'`
- `'group-added'`
- `'group-removed'`
- `'group-renamed'`
- `'active-group-changed'`

These were only consumed by `group-bar.ts`, which is being deleted.

## State Helper Simplifications

### `src/renderer/state/sessions.ts`

- Remove imports from `./groups.js`.
- `commitNewSession`: remove the `addSessionToActiveGroup` call and the `activeGroup.activeSessionId` mirror. Leaves a clean: push to `project.sessions`, set `project.activeSessionId`, optionally append to `splitPanes`, persist, emit.
- `activateExisting`: remove the cross-group switch (the `findGroupBySession` / `applyActiveGroupChange` / `emit('active-group-changed')` / `emit('layout-changed')` block). Leaves: set `activeSessionId`, push nav, persist, emit `session-changed`.

### `src/renderer/state/session-removal.ts`

- Remove imports from `./groups.js`.
- `removeSessionImpl`: replace the group-based "next active session" picker. Compute the previous-sibling id **before** filtering `project.sessions`: find `idx` of the removed session, then `nextActive = project.sessions[idx - 1]?.id ?? project.sessions[idx + 1]?.id ?? null`. Only apply when `project.activeSessionId === sessionId` (same guard as before). This preserves the legacy "close a middle tab activates the one to its left, fall back to the right if closing the first tab" behavior that `removeSessionFromGroups` used to encode.
- `removeSessionsFromRightImpl` / `removeSessionsFromLeftImpl` / `removeOtherSessionsImpl`: operate on `project.sessions.map(s => s.id)` directly. Drop the `findGroupBySession` lookup.
- `setActiveSessionImpl`: drop the containing-group switch. Leaves: set `activeSessionId`, push nav, persist, emit.

### `src/renderer/state/layout.ts`

- Remove `getActiveGroup` and `rebuildActiveSplitPanes` imports.
- `toggleSwarmImpl`: drop the `group.layoutMode` mirror. When entering swarm mode, rebuild `splitPanes` inline from `project.sessions` (CLI sessions only — `!s.type || s.type === 'claude'`).
- `cycleSessionImpl` / `gotoSessionImpl`: iterate `project.sessions` directly for session navigation. Drop the group lookup and the `group.activeSessionId` mirror.
- `reorderSessionImpl`: reorder within `project.sessions` directly. When `splitPanes.length > 0`, rebuild `splitPanes` inline from the new order.

## Migration (`src/renderer/state/migrations.ts`)

- Remove `SessionGroup` import.
- Delete `ensureDefaultGroup` and `healGroupMembership` functions.
- Remove the tab-groups migration loop at the bottom of `migrateLoadedState`.
- Add one-shot field cleanup inside `migrateLoadedState` that runs once per project on every load (idempotent):
  ```ts
  for (const project of loaded.projects) {
    delete (project as unknown as Record<string, unknown>).groups;
    delete (project as unknown as Record<string, unknown>).activeGroupId;
  }
  ```
- Update the JSDoc migration list at the top of `migrateLoadedState` to replace item 6 with a note that legacy `groups` / `activeGroupId` fields are stripped on load.

The duplicate archived-session-id healing and other existing migrations are untouched.

## UI Changes

### `src/renderer/components/tab-bar.ts`

- Remove `import { initGroupBar } from './group-bar.js'` and the `initGroupBar()` call inside `initTabBar`.
- `render()`: replace the `activeGroup` lookup + `sessionIds.map(id => find)` block with direct iteration over `project.sessions`.
- `showTabContextMenu` context menu:
  - Remove the `containingGroup` / `groupSessionIds` derivation; compute `sessionIdx` and `totalSessions` directly from `project.sessions`.
  - Remove the "group moves" block: `groupSeparator`, `canCreateNewGroup`, `moveToNewGroupItem`, and the `otherGroups` loop.
- Drag-drop handler on tabs:
  - Remove the `draggedGroup` / `dropGroup` / `crossGroup` branch.
  - Compute reorder target index directly from `project.sessions`.

### `src/renderer/index.html`

Remove `<div id="group-bar" class="hidden"></div>` from `#tab-bar`.

### `src/renderer/styles/tabs.css`

Remove all rules in the "Tab groups" section:
- `#group-bar`, `#group-bar.hidden`
- `.group-pill`, `.group-pill:hover`, `.group-pill.active`, `.group-pill.active:hover`, `.group-pill.drag-over`
- `.group-pill-name`, `.group-pill-count`, `.group-pill.active .group-pill-count`
- `.group-pill-add`
- `.group-rename-input`

## Keybinding Changes

### `src/renderer/shortcuts.ts`

Remove the two entries:
```ts
{ id: 'next-group', label: 'Next Group', category: 'Sessions', defaultKeys: 'CmdOrCtrl+Alt+]' },
{ id: 'prev-group', label: 'Previous Group', category: 'Sessions', defaultKeys: 'CmdOrCtrl+Alt+[' },
```

### `src/renderer/keybindings.ts`

Remove the two registerHandler calls for `next-group` and `prev-group`.

The bindings `Cmd/Ctrl+Alt+[` and `Cmd/Ctrl+Alt+]` become unused (users lose them — acceptable since the feature they controlled no longer exists).

## Test Changes

### `src/renderer/state.test.ts`

Delete the entire top-level `describe('tab groups', () => { ... })` block (lines 964–1291).

No other tests reference tab groups (verified via repo grep).

## Documentation Changes

### `CLAUDE.md`

Remove the "Tab groups (workspaces)" bullet from the Key Components section. The remaining Key Components bullets stay as-is.

## Behavioral Notes

- **`reorderSession`** previously mutated the group's `sessionIds` and then re-sorted `project.sessions` to match the flattened group order. After removal, `project.sessions` itself is reordered directly — equivalent behavior for single-group users.
- **`removeSession` next-active-session choice**: previously picked the previous sibling within the containing group. After removal, picks the previous sibling within `project.sessions` — equivalent for single-group users.
- **`splitPanes` rebuild**: previously went through `rebuildActiveSplitPanes(project)` which filtered the active group's `sessionIds`. After removal, the same filter runs inline against `project.sessions`.

## Verification

- `npm run build` compiles cleanly with no references to `SessionGroup`, `activeGroupId`, or `groups.js`.
- `npm test` passes; removed group tests do not leave dangling references.
- Manual smoke test: open the app with existing state.json, confirm tabs render and switch correctly, confirm close/reorder/drag still work, confirm no `#group-bar` element in the DOM, confirm state.json after save no longer contains `groups` or `activeGroupId` fields on project objects.
