# Topbar Item Visibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users hide/show individual items in the Vibeyard topbar (`#tab-bar`) via Preferences, mirroring the existing `sidebarViews` pattern.

**Architecture:** Add a `topbarItems` object to `Preferences` with 7 boolean keys (one per hideable element). Extract a pure `computeTopbarVisibility()` helper and a DOM-side `applyTopbarVisibility()` that toggles `.hidden` on each element. Add a new "Topbar" section to the Preferences modal. Re-apply visibility on the existing `preferences-changed` event so toggling takes effect immediately.

**Tech Stack:** TypeScript, Electron renderer, vanilla DOM, Vitest (v8), existing `appState` event emitter pattern.

**Spec:** `docs/superpowers/specs/2026-04-08-topbar-item-visibility-design.md`

---

## File Structure

| File | Role | Action |
|------|------|--------|
| `src/shared/types.ts` | `Preferences` interface | Modify — add `topbarItems?` field |
| `src/renderer/state/defaults.ts` | `defaultPreferences` constant | Modify — add default `topbarItems` object |
| `src/renderer/components/tab-bar.ts` | Topbar rendering + visibility | Modify — add `computeTopbarVisibility()`, `applyTopbarVisibility()`, subscribe to `preferences-changed`, gate `renderGitStatus()` |
| `src/renderer/components/tab-bar.test.ts` | Tests for the pure helper | Create |
| `src/renderer/components/preferences-modal.ts` | Preferences UI | Modify — new `'topbar'` section with 7 checkboxes + save logic |
| `src/renderer/state.test.ts` | State default/load tests | Modify — add `topbarItems` default test |
| `CLAUDE.md` | Project doc | Modify — brief note under Key Components |

The `computeTopbarVisibility()` pure helper is exported from `tab-bar.ts` so the test file can import it without touching DOM. This keeps the testable logic isolated from the 800-line DOM-heavy module.

---

## Task 1: Add `topbarItems` to types and defaults

**Files:**
- Modify: `src/shared/types.ts` (near line 207, next to `sidebarViews`)
- Modify: `src/renderer/state/defaults.ts` (inside `defaultPreferences`, after `sidebarViews` at line 45)

- [ ] **Step 1: Add `topbarItems` to the `Preferences` interface**

Open `src/shared/types.ts`. Find the `sidebarViews` block inside `interface Preferences` (around line 207). Add the new field immediately after the closing `};` of `sidebarViews`:

```ts
  sidebarViews?: {
    /** @deprecated Migrated to mcpServers/agents/skills/commands. Read only for one-shot migration on load. */
    configSections?: boolean;
    mcpServers: boolean;
    agents: boolean;
    skills: boolean;
    commands: boolean;
    gitPanel: boolean;
    sessionHistory: boolean;
    readinessSection: boolean;
  };
  /** Controls which items are visible in the topbar (`#tab-bar`). Each key defaults to true. */
  topbarItems?: {
    gitStatus: boolean;
    help: boolean;
    usageStats: boolean;
    toggleTerminal: boolean;
    mcpInspector: boolean;
    toggleSwarm: boolean;
    newSession: boolean;
  };
}
```

- [ ] **Step 2: Add defaults to `defaultPreferences`**

Open `src/renderer/state/defaults.ts`. The `defaultPreferences` object ends at line 46. Add `topbarItems` after `sidebarViews`:

```ts
export const defaultPreferences: Preferences = {
  soundOnSessionWaiting: true,
  notificationsDesktop: true,
  debugMode: false,
  sessionHistoryEnabled: true,
  insightsEnabled: true,
  autoTitleEnabled: true,
  worktreePerSession: false,
  theme: 'midnight-red',
  readinessExcludedProviders: [],
  sidebarFooterMode: 'cost',
  sidebarViews: {
    mcpServers: true,
    agents: true,
    skills: true,
    commands: true,
    gitPanel: true,
    sessionHistory: true,
    readinessSection: true,
  },
  topbarItems: {
    gitStatus: true,
    help: true,
    usageStats: true,
    toggleTerminal: true,
    mcpInspector: true,
    toggleSwarm: true,
    newSession: true,
  },
};
```

- [ ] **Step 3: Build to verify types compile**

Run: `npm run build`
Expected: Build succeeds. Any type errors indicate a mistake in Step 1.

- [ ] **Step 4: Commit**

```bash
git add src/shared/types.ts src/renderer/state/defaults.ts
git commit -m "feat(prefs): add topbarItems field to Preferences

Mirrors the existing sidebarViews pattern. All seven topbar items default
to visible. No migration needed — consumers use ?? true fallbacks and the
default-preferences spread in migrations.ts fills in the full object for
any pre-existing persisted state."
```

(If the project requires `/commit`, use that instead — consult with the user before skipping it.)

---

## Task 2: Add `computeTopbarVisibility()` pure helper and test it

**Files:**
- Modify: `src/renderer/components/tab-bar.ts` — add exported pure helper near the top of the file (below existing imports, above `let activeContextMenu`)
- Create: `src/renderer/components/tab-bar.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/renderer/components/tab-bar.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';

// tab-bar.ts reads DOM at module load via document.getElementById() — stub
// the elements so the import doesn't crash under jsdom-free test runs.
vi.stubGlobal('document', {
  getElementById: () => ({
    addEventListener: () => {},
    classList: { toggle: () => {}, add: () => {}, remove: () => {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: () => {},
    innerHTML: '',
    style: {},
  }),
  addEventListener: () => {},
  createElement: () => ({
    className: '',
    style: {},
    classList: { add: () => {}, remove: () => {}, toggle: () => {} },
    addEventListener: () => {},
    appendChild: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  }),
});

vi.mock('../state.js', () => ({
  appState: { on: vi.fn(), preferences: {}, activeProject: null },
  MAX_SESSION_NAME_LENGTH: 60,
}));
vi.mock('./modal.js', () => ({ showModal: vi.fn(), closeModal: vi.fn(), setModalError: vi.fn() }));
vi.mock('../session-activity.js', () => ({ onChange: vi.fn(), getStatus: vi.fn(() => 'idle') }));
vi.mock('../git-status.js', () => ({
  onChange: vi.fn(), getGitStatus: vi.fn(), getActiveGitPath: vi.fn(), refreshGitStatus: vi.fn(),
}));
vi.mock('../session-unread.js', () => ({ isUnread: vi.fn(() => false), onChange: vi.fn() }));
vi.mock('./help-dialog.js', () => ({ showHelpDialog: vi.fn() }));
vi.mock('./share-dialog.js', () => ({ showShareDialog: vi.fn() }));
vi.mock('./join-dialog.js', () => ({ showJoinDialog: vi.fn() }));
vi.mock('../sharing/peer-host.js', () => ({ isSharing: vi.fn(() => false) }));
vi.mock('../sharing/share-manager.js', () => ({ endShare: vi.fn(), onShareChange: vi.fn() }));
vi.mock('./session-inspector.js', () => ({
  openInspector: vi.fn(), isInspectorOpen: vi.fn(() => false),
  getInspectedSessionId: vi.fn(), closeInspector: vi.fn(),
}));
vi.mock('../provider-availability.js', () => ({
  loadProviderAvailability: vi.fn(() => Promise.resolve()),
  hasMultipleAvailableProviders: vi.fn(() => false),
  getProviderAvailabilitySnapshot: vi.fn(() => null),
  getProviderCapabilities: vi.fn(() => ({})),
}));
vi.mock('./worktree-merge-indicator.js', () => ({ initWorktreeMergeIndicator: vi.fn() }));

import { computeTopbarVisibility } from './tab-bar';

describe('computeTopbarVisibility', () => {
  it('returns all-visible when items is undefined', () => {
    const vis = computeTopbarVisibility(undefined);
    expect(vis).toEqual({
      'git-status': true,
      'btn-help': true,
      'btn-usage-stats': true,
      'btn-toggle-terminal': true,
      'btn-add-mcp-inspector': true,
      'btn-toggle-swarm': true,
      'btn-add-session': true,
    });
  });

  it('maps each pref key to the correct element id', () => {
    const vis = computeTopbarVisibility({
      gitStatus: false,
      help: true,
      usageStats: false,
      toggleTerminal: true,
      mcpInspector: false,
      toggleSwarm: true,
      newSession: false,
    });
    expect(vis['git-status']).toBe(false);
    expect(vis['btn-help']).toBe(true);
    expect(vis['btn-usage-stats']).toBe(false);
    expect(vis['btn-toggle-terminal']).toBe(true);
    expect(vis['btn-add-mcp-inspector']).toBe(false);
    expect(vis['btn-toggle-swarm']).toBe(true);
    expect(vis['btn-add-session']).toBe(false);
  });

  it('falls back to true for missing individual keys', () => {
    // Partial object — simulates forward-compat with an older persisted state.
    const vis = computeTopbarVisibility({ gitStatus: false } as never);
    expect(vis['git-status']).toBe(false);
    expect(vis['btn-help']).toBe(true);
    expect(vis['btn-add-session']).toBe(true);
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `npm test -- tab-bar.test.ts`
Expected: FAIL with `computeTopbarVisibility is not a function` (or an import error).

- [ ] **Step 3: Add the helper to `tab-bar.ts`**

Open `src/renderer/components/tab-bar.ts`. After the imports block (after line 16) and before `const tabListEl = ...` (line 17), add:

```ts
/**
 * Pure helper: maps `Preferences.topbarItems` into a
 * `{ elementId -> shouldShow }` record. Missing keys default to visible.
 * Exported for unit testing; see tab-bar.test.ts.
 */
export function computeTopbarVisibility(
  items: import('../../shared/types.js').Preferences['topbarItems'] | undefined,
): Record<string, boolean> {
  return {
    'git-status': items?.gitStatus ?? true,
    'btn-help': items?.help ?? true,
    'btn-usage-stats': items?.usageStats ?? true,
    'btn-toggle-terminal': items?.toggleTerminal ?? true,
    'btn-add-mcp-inspector': items?.mcpInspector ?? true,
    'btn-toggle-swarm': items?.toggleSwarm ?? true,
    'btn-add-session': items?.newSession ?? true,
  };
}
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `npm test -- tab-bar.test.ts`
Expected: PASS, all three cases green.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/components/tab-bar.ts src/renderer/components/tab-bar.test.ts
git commit -m "feat(topbar): add computeTopbarVisibility pure helper

Maps Preferences.topbarItems to a {elementId -> shouldShow} record.
Extracted as a pure function so it can be unit-tested without a DOM;
tab-bar.ts module-level element lookups make the rest of the file
inherently difficult to test under vitest."
```

---

## Task 3: Wire `applyTopbarVisibility()` into `tab-bar.ts`

**Files:**
- Modify: `src/renderer/components/tab-bar.ts`
  - Add `applyTopbarVisibility()` function
  - Call it from `initTabBar()`
  - Subscribe to `'preferences-changed'` event
  - Gate `renderGitStatus()` on `topbarItems.gitStatus`

- [ ] **Step 1: Add `applyTopbarVisibility()`**

In `src/renderer/components/tab-bar.ts`, add this function immediately after `computeTopbarVisibility()` (the helper you added in Task 2):

```ts
/**
 * Apply current `Preferences.topbarItems` visibility to the live topbar DOM.
 * Toggles the `.hidden` class on each of the 7 hideable elements.
 */
function applyTopbarVisibility(): void {
  const visibility = computeTopbarVisibility(appState.preferences.topbarItems);
  for (const [elId, shouldShow] of Object.entries(visibility)) {
    const el = document.getElementById(elId);
    if (el) {
      el.classList.toggle('hidden', !shouldShow);
    }
  }
}
```

- [ ] **Step 2: Call `applyTopbarVisibility()` from `initTabBar()` and subscribe to preference changes**

In `initTabBar()` (starts at line 32), add two calls. Find the `render();` call at the end of the function (line 96) and add both lines immediately before it:

```ts
  initWorktreeMergeIndicator();

  // Icons only distinguish providers when multiple are installed
  loadProviderAvailability().then(() => {
    if (hasMultipleAvailableProviders()) render();
  }).catch(() => {});

  appState.on('state-loaded', render);
  appState.on('project-changed', render);
  // ... existing subscriptions ...

  document.addEventListener('click', hideTabContextMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTabContextMenu(); });

  // NEW: apply topbar visibility on init and whenever prefs change
  applyTopbarVisibility();
  appState.on('preferences-changed', applyTopbarVisibility);

  render();
}
```

(Place these two lines right before the final `render();` — keep the existing lines exactly as they are.)

- [ ] **Step 3: Gate `renderGitStatus()` on the pref**

Find `renderGitStatus()` at line 476. Replace the first few lines:

```ts
function renderGitStatus(): void {
  const project = appState.activeProject;
  if (!project) {
    gitStatusEl.innerHTML = '';
    return;
  }
```

...with:

```ts
function renderGitStatus(): void {
  // Respect the Preferences → Topbar toggle. When the user has hidden
  // git status, skip any DOM work so git-poll re-renders don't repopulate it.
  if (appState.preferences.topbarItems?.gitStatus === false) {
    gitStatusEl.innerHTML = '';
    return;
  }
  const project = appState.activeProject;
  if (!project) {
    gitStatusEl.innerHTML = '';
    return;
  }
```

- [ ] **Step 4: Build**

Run: `npm run build`
Expected: Build succeeds.

- [ ] **Step 5: Run all tests**

Run: `npm test`
Expected: All existing tests still pass; the three `computeTopbarVisibility` cases pass.

- [ ] **Step 6: Commit**

```bash
git add src/renderer/components/tab-bar.ts
git commit -m "feat(topbar): apply topbarItems visibility on init and pref change

applyTopbarVisibility() toggles .hidden on each of the 7 topbar elements
based on computeTopbarVisibility(). Called from initTabBar() and on the
existing preferences-changed event so Preferences → Topbar toggles take
effect immediately. renderGitStatus() short-circuits when the user has
hidden the git indicator so git-poll re-renders don't repopulate it."
```

---

## Task 4: Add "Topbar" section to the Preferences modal

**Files:**
- Modify: `src/renderer/components/preferences-modal.ts`

- [ ] **Step 1: Add `'topbar'` to the `Section` union**

Find line 17:

```ts
type Section = 'general' | 'appearance' | 'sidebar' | 'shortcuts' | 'setup' | 'about';
```

Change to:

```ts
type Section = 'general' | 'appearance' | 'sidebar' | 'topbar' | 'shortcuts' | 'setup' | 'about';
```

- [ ] **Step 2: Add `'topbar'` to the `sections` array**

Find the `sections` array starting at line 32:

```ts
  const sections: { id: Section; label: string }[] = [
    { id: 'general', label: 'General' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'sidebar', label: 'Sidebar' },
    { id: 'shortcuts', label: 'Shortcuts' },
    { id: 'setup', label: 'Setup' },
    { id: 'about', label: 'About' },
  ];
```

Change to:

```ts
  const sections: { id: Section; label: string }[] = [
    { id: 'general', label: 'General' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'sidebar', label: 'Sidebar' },
    { id: 'topbar', label: 'Topbar' },
    { id: 'shortcuts', label: 'Shortcuts' },
    { id: 'setup', label: 'Setup' },
    { id: 'about', label: 'About' },
  ];
```

- [ ] **Step 3: Declare the `topbarCheckboxes` state variable**

Find the sidebar checkboxes declaration (line 70-78):

```ts
  let sidebarCheckboxes: {
    mcpServers: HTMLInputElement;
    agents: HTMLInputElement;
    skills: HTMLInputElement;
    commands: HTMLInputElement;
    gitPanel: HTMLInputElement;
    sessionHistory: HTMLInputElement;
    readinessSection: HTMLInputElement;
  } | null = null;
```

Add immediately after it:

```ts
  let topbarCheckboxes: {
    gitStatus: HTMLInputElement;
    help: HTMLInputElement;
    usageStats: HTMLInputElement;
    toggleTerminal: HTMLInputElement;
    mcpInspector: HTMLInputElement;
    toggleSwarm: HTMLInputElement;
    newSession: HTMLInputElement;
  } | null = null;
```

- [ ] **Step 4: Add the render branch for the `'topbar'` section**

Find the closing `}` of the `'sidebar'` render branch (the one that ends right before `} else if (section === 'shortcuts')` at line 304). Add a new `else if` branch immediately before it:

```ts
    } else if (section === 'topbar') {
      const items = appState.preferences.topbarItems ?? {
        gitStatus: true,
        help: true,
        usageStats: true,
        toggleTerminal: true,
        mcpInspector: true,
        toggleSwarm: true,
        newSession: true,
      };
      const toggles: { key: keyof typeof items; label: string }[] = [
        { key: 'gitStatus', label: 'Git Status' },
        { key: 'help', label: 'Help' },
        { key: 'usageStats', label: 'Usage Stats' },
        { key: 'toggleTerminal', label: 'Toggle Terminal' },
        { key: 'mcpInspector', label: 'MCP Inspector' },
        { key: 'toggleSwarm', label: 'Toggle Swarm' },
        { key: 'newSession', label: 'New Session' },
      ];

      const checkboxes: Record<string, HTMLInputElement> = {};
      for (const toggle of toggles) {
        const row = document.createElement('div');
        row.className = 'modal-toggle-field';

        const label = document.createElement('label');
        label.htmlFor = `pref-topbar-${toggle.key}`;
        label.textContent = toggle.label;

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.id = `pref-topbar-${toggle.key}`;
        cb.checked = items[toggle.key] ?? true;

        row.appendChild(label);
        row.appendChild(cb);
        content.appendChild(row);
        checkboxes[toggle.key] = cb;
      }
      topbarCheckboxes = checkboxes as typeof topbarCheckboxes;

    } else if (section === 'shortcuts') {
```

(Keep the existing `} else if (section === 'shortcuts')` line exactly as it is — the new branch sits directly above it.)

- [ ] **Step 5: Add save logic**

Find the `save()` function starting at line 742. Find the `sidebarCheckboxes` save block (line 771-781):

```ts
    if (sidebarCheckboxes) {
      appState.setPreference('sidebarViews', {
        mcpServers: sidebarCheckboxes.mcpServers.checked,
        agents: sidebarCheckboxes.agents.checked,
        skills: sidebarCheckboxes.skills.checked,
        commands: sidebarCheckboxes.commands.checked,
        gitPanel: sidebarCheckboxes.gitPanel.checked,
        sessionHistory: sidebarCheckboxes.sessionHistory.checked,
        readinessSection: sidebarCheckboxes.readinessSection.checked,
      });
    }
```

Add immediately after its closing `}`:

```ts
    if (topbarCheckboxes) {
      appState.setPreference('topbarItems', {
        gitStatus: topbarCheckboxes.gitStatus.checked,
        help: topbarCheckboxes.help.checked,
        usageStats: topbarCheckboxes.usageStats.checked,
        toggleTerminal: topbarCheckboxes.toggleTerminal.checked,
        mcpInspector: topbarCheckboxes.mcpInspector.checked,
        toggleSwarm: topbarCheckboxes.toggleSwarm.checked,
        newSession: topbarCheckboxes.newSession.checked,
      });
    }
```

- [ ] **Step 6: Build**

Run: `npm run build`
Expected: Build succeeds.

- [ ] **Step 7: Commit**

```bash
git add src/renderer/components/preferences-modal.ts
git commit -m "feat(prefs): add Topbar section with 7 item visibility toggles

New section between Sidebar and Shortcuts. Flat list of checkboxes for
Git Status, Help, Usage Stats, Toggle Terminal, MCP Inspector, Toggle
Swarm, and New Session. Saves via setPreference('topbarItems', ...)
which fires the existing preferences-changed event, causing tab-bar.ts
to re-apply visibility instantly."
```

---

## Task 5: Add state-default test and update CLAUDE.md

**Files:**
- Modify: `src/renderer/state.test.ts` — add `topbarItems` default test next to existing sidebarViews default test
- Modify: `CLAUDE.md` — brief note under Key Components / State Persistence

- [ ] **Step 1: Add default test**

Open `src/renderer/state.test.ts`. Find the `fills in per-feature defaults when sidebarViews is missing entirely` test (starts at line 166). Add a new `it` block immediately after it closes (before the `restores persisted cost data into session-cost module` test at line 188):

```ts
  it('fills in topbarItems defaults when missing entirely', async () => {
    const persisted = {
      version: 1,
      projects: [],
      activeProjectId: null,
      preferences: { soundOnSessionWaiting: true },
    };
    mockLoad.mockResolvedValue(persisted);
    await appState.load();
    const items = appState.preferences.topbarItems!;
    // All 7 keys must default to true so Preferences → Topbar save path
    // can read each checkbox without a TypeError.
    expect(items.gitStatus).toBe(true);
    expect(items.help).toBe(true);
    expect(items.usageStats).toBe(true);
    expect(items.toggleTerminal).toBe(true);
    expect(items.mcpInspector).toBe(true);
    expect(items.toggleSwarm).toBe(true);
    expect(items.newSession).toBe(true);
  });
```

- [ ] **Step 2: Run the new test**

Run: `npm test -- state.test.ts`
Expected: PASS. All 7 keys filled in from `defaultPreferences.topbarItems` via the existing `{ ...defaultPreferences, ...loaded.preferences }` spread in `migrations.ts:36`.

If the test fails, it means `defaultPreferences.topbarItems` wasn't merged properly. Debug by inspecting `appState.preferences` in the test.

- [ ] **Step 3: Update CLAUDE.md**

Open `CLAUDE.md`. Find the bullet for `sidebar-footer modes` (starts with `**Sidebar footer modes**`). Add a new bullet immediately after it:

```markdown
- **Topbar item visibility** — `Preferences.topbarItems` is an object of booleans (`gitStatus`, `help`, `usageStats`, `toggleTerminal`, `mcpInspector`, `toggleSwarm`, `newSession`) controlling which elements in the topbar (`#tab-bar`) are visible. Toggled via Preferences → Topbar. Applied by `applyTopbarVisibility()` in `tab-bar.ts` on init and on the `preferences-changed` event. `renderGitStatus()` short-circuits when `topbarItems.gitStatus === false` to avoid repopulating the hidden indicator on git poll.
```

- [ ] **Step 4: Run full test suite**

Run: `npm test`
Expected: All tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/state.test.ts CLAUDE.md
git commit -m "test(prefs): cover topbarItems defaults + document in CLAUDE.md"
```

---

## Task 6: Manual verification

**Files:** none (runtime check)

- [ ] **Step 1: Launch the app**

Run: `npm start`

- [ ] **Step 2: Open Preferences → Topbar**

- Click the gear icon in the sidebar header → Preferences.
- Click the "Topbar" menu item.
- Verify all 7 checkboxes are present, all checked by default: Git Status, Help, Usage Stats, Toggle Terminal, MCP Inspector, Toggle Swarm, New Session.

- [ ] **Step 3: Toggle each item one at a time and confirm visibility in the topbar**

For each of the 7 items:
- Uncheck the checkbox.
- Click "Done".
- Visually confirm the corresponding element disappears from the topbar.
- Re-open Preferences → Topbar, check it, click "Done", confirm it reappears.

Expected mapping:
- Git Status → the `⌾ branch` cluster in the center of the topbar (only visible in a git repo).
- Help → `?` icon on the right.
- Usage Stats → `≡` icon.
- Toggle Terminal → `█` icon.
- MCP Inspector → `MCP` button.
- Toggle Swarm → `⊞` icon.
- New Session → `+` icon.

- [ ] **Step 4: Verify immediate application**

- Open Preferences → Topbar.
- Uncheck Help.
- Click "Done".
- The `?` button should vanish *immediately*, no restart needed.
- Re-open Preferences → Topbar. Check Help again. Click "Done".
- The `?` button should reappear immediately.

- [ ] **Step 5: Verify persistence across restart**

- Hide a couple of items (e.g. Toggle Swarm and MCP Inspector).
- Close the app completely.
- Relaunch with `npm start`.
- Confirm both items remain hidden.
- Re-enable them via Preferences for cleanup (optional).

- [ ] **Step 6: Run `/simplify`**

Per `CLAUDE.md` post-implementation rules, run the `/simplify` skill to review the changed code for reuse, quality, and efficiency. Address any findings before final hand-off.

---

## Self-Review

**Spec coverage:**
- Data model (`topbarItems` on `Preferences`) — Task 1 ✓
- Defaults populated in `defaultPreferences` — Task 1 ✓
- No migration needed (relies on `{ ...defaultPreferences, ...loaded.preferences }` spread) — Task 1 + verified by Task 5 state test ✓
- Preferences UI — new "Topbar" section between Sidebar and Shortcuts — Task 4 ✓
- Seven checkboxes with correct labels — Task 4 Step 4 ✓
- Save via `setPreference('topbarItems', ...)` — Task 4 Step 5 ✓
- `applyTopbarVisibility()` in `tab-bar.ts` toggling `.hidden` class — Task 3 Step 1 ✓
- Called from `initTabBar()` — Task 3 Step 2 ✓
- Subscribed to `preferences-changed` for instant apply — Task 3 Step 2 ✓
- `renderGitStatus()` early-return when `topbarItems.gitStatus === false` — Task 3 Step 3 ✓
- `#tab-list` and `#worktree-merge-indicator` explicitly NOT in the visibility map — Task 2 Step 3 (only 7 IDs enumerated) ✓
- Unit test for the pure helper — Task 2 ✓
- Default-state test — Task 5 Step 1 ✓
- CLAUDE.md update — Task 5 Step 3 ✓

**Placeholder scan:** No TBDs, TODOs, "add appropriate X", or "similar to Task N" references. Every step contains the full code snippet or the exact file edit.

**Type/name consistency:**
- Pref keys in `Preferences.topbarItems` (Task 1), `defaultPreferences` (Task 1), `computeTopbarVisibility()` (Task 2), `applyTopbarVisibility()` (Task 3), preferences-modal section (Task 4), save block (Task 4), and state test (Task 5) all use the same 7 names: `gitStatus`, `help`, `usageStats`, `toggleTerminal`, `mcpInspector`, `toggleSwarm`, `newSession`. ✓
- Element IDs in `computeTopbarVisibility()` (`git-status`, `btn-help`, `btn-usage-stats`, `btn-toggle-terminal`, `btn-add-mcp-inspector`, `btn-toggle-swarm`, `btn-add-session`) match `src/renderer/index.html:36-43` exactly. ✓
- `computeTopbarVisibility()` signature matches what `tab-bar.test.ts` imports. ✓
