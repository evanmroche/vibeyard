# Topbar Item Visibility — Design

Date: 2026-04-08
Status: Approved

## Goal

Let users hide/show individual items in the topbar (`#tab-bar`) via Preferences, mirroring the existing `sidebarViews` pattern used for the sidebar.

## Scope

### Hideable items

All seven are configurable, each defaults to visible:

| Pref key         | Element                  | Label in Preferences |
| ---------------- | ------------------------ | -------------------- |
| `gitStatus`      | `#git-status`            | Git Status           |
| `help`           | `#btn-help`              | Help                 |
| `usageStats`     | `#btn-usage-stats`       | Usage Stats          |
| `toggleTerminal` | `#btn-toggle-terminal`   | Toggle Terminal      |
| `mcpInspector`   | `#btn-add-mcp-inspector` | MCP Inspector        |
| `toggleSwarm`    | `#btn-toggle-swarm`      | Toggle Swarm         |
| `newSession`     | `#btn-add-session`       | New Session          |

### Not hideable

- **`#tab-list`** — core app function.
- **`#worktree-merge-indicator`** — self-hides when there's nothing to show. Exposing a toggle would let users dismiss merge-conflict warnings, which is a footgun.

## Data model

New field on `Preferences` in `src/shared/types.ts`:

```ts
topbarItems?: {
  gitStatus: boolean;
  help: boolean;
  usageStats: boolean;
  toggleTerminal: boolean;
  mcpInspector: boolean;
  toggleSwarm: boolean;
  newSession: boolean;
};
```

Populated with all-`true` defaults in `src/renderer/state/defaults.ts`. No migration needed — consumers read via `?? true` fallback, same pattern `sidebarViews` consumers use (e.g. `git-panel.ts:175`).

## Preferences UI

New section **"Topbar"** in `src/renderer/components/preferences-modal.ts`:

- Add `'topbar'` to the `Section` union and the `sections` array, placed between `'sidebar'` and `'shortcuts'` so it groups with other layout prefs.
- Render a flat list of 7 checkboxes using the same `modal-toggle-field` row pattern as the sidebar section (see `preferences-modal.ts:244-283`).
- Extend the `save()` function to persist via `appState.setPreference('topbarItems', …)`.

## Visibility application

In `src/renderer/components/tab-bar.ts`:

- Add `applyTopbarVisibility()` that toggles the `.hidden` class on each of the 7 topbar elements based on `appState.preferences.topbarItems?.[key] ?? true`. The `#git-status` element is handled alongside the buttons so the whole indicator goes away when the pref is off, not just its contents.
- Call it from `initTabBar()` after existing init.
- Subscribe via `appState.on('preferences-changed', applyTopbarVisibility)` so toggling in Preferences → Topbar applies immediately without an app restart. This is the same event `sidebar.ts:73` and `config-sections.ts:223` subscribe to.
- `renderGitStatus()` gets an early-return when `topbarItems.gitStatus === false`, so re-renders from git polling don't repopulate the hidden element.

## Testing

- Unit test in `src/renderer/components/tab-bar.test.ts` (create if it doesn't exist, or nearest existing tab-bar-adjacent test file) that:
  - Sets each `topbarItems` flag to `false` individually and asserts the corresponding element has the `.hidden` class.
  - Sets all to `true` and asserts no item has `.hidden`.
- Default-state test in `src/renderer/state.test.ts` (alongside the existing `sidebarViews` default tests) that asserts `topbarItems` defaults to all-`true` when missing from loaded state.

## CLAUDE.md update

Add a short note under the "Key Components" section describing `Preferences.topbarItems` next to `sidebarViews`, so future sessions pick up the pattern.

## Out of scope

- Reordering topbar items (drag-and-drop). Flat show/hide only.
- Per-project or per-session overrides.
- Adding new items to the topbar.
- Replacing the worktree merge indicator's visibility logic.
