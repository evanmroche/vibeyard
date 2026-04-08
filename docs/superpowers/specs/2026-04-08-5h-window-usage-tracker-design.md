# 5-Hour Window Usage Tracker — Design

**Status:** Approved
**Date:** 2026-04-08
**Owner:** Evan

## Goal

Let users swap the sidebar's "Total cost" footer for a compact 5-hour-window usage percentage tracker sourced from Claude Code's session logs.

Display format when active:
```
42% [████░░░░░░] 2h 13m
```

Cycle modes by clicking the footer: **Total Cost → 5h Window → Off → Total Cost**. Preferences hold the source of truth.

## Non-Goals

- Cross-provider rate-limit tracking (Claude-only; the 5h window is a Claude concept).
- A dedicated full-screen usage dashboard (separate scope — the existing Usage Stats modal already exists).
- Push/event-based updates from the main process (pull/poll is sufficient).
- Tracking usage outside of `~/.claude/projects/**/*.jsonl`.

## Architecture

Three-process split follows the existing Vibeyard pattern:

1. **Main — `src/main/claude-usage.ts` (new):** Owns JSONL parsing and 5-hour-block math. Maintains an in-memory cache keyed by file path, invalidated via `mtime` comparison. Exposes a single IPC call.
2. **IPC — `src/main/ipc-handlers.ts`:** New handler `usage:getSnapshot` returning `ClaudeUsageSnapshot`.
3. **Preload — `src/preload/preload.ts`:** New `usage` namespace on `window.vibeyard` with a single method.
4. **Renderer — `src/renderer/window-usage.ts` (new):** Module-level cache of the latest snapshot, polling timer (30s, only while footer mode is `'window'`), listener callbacks, and pure display helpers.
5. **Renderer — `src/renderer/components/sidebar.ts`:** Footer becomes mode-aware, cycles on click, subscribes to `window-usage` changes while active.
6. **Renderer — `src/renderer/components/preferences-modal.ts`:** `CustomSelect` for footer mode + optional token budget input.

### Data Flow

```
~/.claude/projects/**/*.jsonl
          │
          ▼
  claude-usage.ts (main)
   • enumerates files
   • mtime-checks cache
   • re-parses stale files
   • builds 5h blocks (ccusage algorithm)
   • dedupes on message.id
          │
          ▼ IPC: usage:getSnapshot
  window-usage.ts (renderer)
   • 30s poll while active
   • notifies subscribers
          │
          ▼
  sidebar.ts footer render
   "42% [████░░░░░░] 2h 13m"
```

## Data Model

Added to `src/shared/types.ts`:

```ts
export interface ClaudeUsageBlock {
  /** ISO timestamp of the first entry in this block, rounded down to the hour */
  startedAt: string;
  /** startedAt + 5 hours */
  endsAt: string;
  /** input + output + cache_creation + cache_read */
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  /** true iff endsAt > now */
  isActive: boolean;
  /** number of message entries counted in this block (debug/tooltip) */
  entryCount: number;
}

export interface ClaudeUsageSnapshot {
  currentBlock: ClaudeUsageBlock | null;
  /** max totalTokens across all historical blocks, EXCLUDING currentBlock */
  historicalMaxTokens: number;
  /** ISO timestamp when this snapshot was computed */
  computedAt: string;
}

export type SidebarFooterMode = 'cost' | 'window' | 'off';
```

Extended `Preferences`:

```ts
export interface Preferences {
  // ... existing fields ...

  /** default: 'cost' */
  sidebarFooterMode?: SidebarFooterMode;
  /** null/undefined = use historical max; otherwise pinned denominator */
  windowUsageTokenBudget?: number | null;

  sidebarViews?: {
    configSections: boolean;
    gitPanel: boolean;
    sessionHistory: boolean;
    readinessSection: boolean;
    // costFooter removed — migrated to sidebarFooterMode
  };
}
```

### JSONL Entry Shape

Only assistant entries with `message.usage` are counted:

```ts
interface JsonlEntry {
  type?: string;
  timestamp?: string; // ISO
  message?: {
    id?: string; // used for dedup
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };
}
```

## Main Process: `claude-usage.ts`

### Public API

```ts
export function getUsageSnapshot(): Promise<ClaudeUsageSnapshot>;
export function _resetForTesting(): void;
```

### Internal State

```ts
interface ParsedEntry {
  timestamp: number; // ms since epoch
  messageId?: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

interface FileCacheEntry {
  mtimeMs: number;
  entries: ParsedEntry[];
}

const fileCache = new Map<string, FileCacheEntry>(); // absolute path → cache
```

### Algorithm

1. **Enumerate files.** `fs.readdirSync(~/.claude/projects, { recursive: true, withFileTypes: true })`. Filter to entries ending in `.jsonl`. Build a set of absolute paths. If the directory doesn't exist, return an empty snapshot.
2. **Prune stale cache.** Remove entries from `fileCache` for files no longer present.
3. **Refresh changed files.** For each path, `fs.statSync` for `mtimeMs`. If cached mtime matches, reuse. Otherwise read the file (`fs.readFileSync(path, 'utf-8')`), split on `\n`, `JSON.parse` each non-empty line inside a try/catch (skip malformed lines), extract entries with `message.usage`, store.
4. **Merge + sort + dedupe.** Flatten all cached entries, sort ascending by `timestamp`. Dedup: walk sorted list, skip any entry whose `messageId` has already been seen (only when `messageId` is present — untagged entries are always counted).
5. **Build blocks** (ccusage algorithm):
   - `blocks: ClaudeUsageBlock[] = []`
   - `current: MutableBlock | null = null`
   - For each entry:
     - Start a new block if: `current === null`, OR `entry.timestamp - current.startedAtMs >= 5h`, OR `entry.timestamp - current.lastEntryMs > 5h` (gap rule).
     - When starting a new block, push the previous one (if any) and set `startedAtMs` = `entry.timestamp` rounded down to the hour.
     - Accumulate tokens into `current`, bump `entryCount`, update `lastEntryMs`.
   - Push the final `current`.
6. **Compute snapshot:**
   - `currentBlock` = the last block whose `endsAt > now`, else `null`.
   - `historicalMaxTokens` = max `totalTokens` over all blocks **except** `currentBlock`.
   - `isActive` set on `currentBlock` accordingly.
7. Return `{ currentBlock, historicalMaxTokens, computedAt: new Date().toISOString() }`.

### Edge Cases

| Case | Behavior |
|---|---|
| `~/.claude/projects` missing | Return `{ currentBlock: null, historicalMaxTokens: 0, computedAt: now }` |
| Empty JSONL file | Skipped during parse |
| Malformed JSON line | `try/catch`, skip line, continue file |
| Entry missing `timestamp` or `message.usage` | Skip entry |
| Duplicate `message.id` across files | Deduped, counted once |
| First-time user, zero historical max | Renderer applies `220_000` floor (see below) |
| File renamed/deleted between calls | Pruned on next call |

### IPC Handler

```ts
// src/main/ipc-handlers.ts
ipcMain.handle('usage:getSnapshot', () => getUsageSnapshot());
```

## Preload

```ts
// src/preload/preload.ts
usage: {
  getSnapshot: (): Promise<ClaudeUsageSnapshot> =>
    ipcRenderer.invoke('usage:getSnapshot'),
},
```

And the corresponding type in `src/renderer/types.ts`:

```ts
usage: {
  getSnapshot(): Promise<ClaudeUsageSnapshot>;
};
```

## Renderer Module: `window-usage.ts`

Mirrors `session-cost.ts` structure.

### Public API

```ts
export function startPolling(intervalMs?: number): void;
export function stopPolling(): void;
export function getSnapshot(): ClaudeUsageSnapshot | null;
export function onChange(cb: (s: ClaudeUsageSnapshot | null) => void): () => void;
export function _resetForTesting(): void;

// Pure helpers (exported for test + reuse)
export function computePercentage(
  snapshot: ClaudeUsageSnapshot | null,
  budgetOverride: number | null | undefined,
): number;
export function formatTimeRemaining(endsAtISO: string, now?: Date): string;
export function renderProgressBar(pct: number, width?: number): string;
```

### Behavior

- `startPolling` kicks an immediate fetch then sets an interval (default 30s). Idempotent — if already polling, no-op.
- `stopPolling` clears the timer and leaves the last snapshot in place.
- Each successful fetch updates the cache and notifies listeners.
- Fetch errors are swallowed silently (logged once per session to avoid console spam); footer displays a dimmed `--%` fallback.

### Helpers

**`computePercentage`:**
```ts
function computePercentage(snapshot, budgetOverride) {
  if (!snapshot?.currentBlock) return 0;
  const denom = budgetOverride
    ?? (snapshot.historicalMaxTokens > 0 ? snapshot.historicalMaxTokens : 220_000);
  const raw = (snapshot.currentBlock.totalTokens / denom) * 100;
  return Math.max(0, Math.min(100, raw));
}
```

**`formatTimeRemaining`:**
- `>= 1h` → `"2h 13m"`
- `< 1h` → `"47m"`
- `<= 0` → `"expired"`

**`renderProgressBar(pct, width = 10)`:**
- Filled cells: `Math.round((pct / 100) * width)`
- `[` + `█` × filled + `░` × (width − filled) + `]`

## Sidebar Footer

### Rendering

```ts
function renderFooter(): void {
  const mode = appState.preferences.sidebarFooterMode ?? 'cost';
  switch (mode) {
    case 'off':    return renderOff();
    case 'cost':   return renderCostFooter();
    case 'window': return renderWindowFooter();
  }
}

function renderWindowFooter(): void {
  const snap = getWindowSnapshot();
  const budget = appState.preferences.windowUsageTokenBudget ?? null;
  const pct = computePercentage(snap, budget);
  const bar = renderProgressBar(pct);
  const remaining = snap?.currentBlock
    ? formatTimeRemaining(snap.currentBlock.endsAt)
    : '—';
  sidebarFooterEl.textContent = `${Math.round(pct)}% ${bar} ${remaining}`;
  sidebarFooterEl.classList.remove('hidden');
}
```

### Click-to-cycle

```ts
sidebarFooterEl.addEventListener('click', () => {
  const current = appState.preferences.sidebarFooterMode ?? 'cost';
  const next: SidebarFooterMode =
    current === 'cost' ? 'window' :
    current === 'window' ? 'off' : 'cost';
  appState.setPreference('sidebarFooterMode', next);
});
```

### Polling lifecycle

- On mode change to `'window'`: call `startWindowPolling()` and subscribe to `onWindowUsageChange`.
- On mode change away from `'window'`: call `stopWindowPolling()`.
- Initial render at app start uses the persisted mode.

### Styling

- Footer element needs `cursor: pointer` when mode is not `'off'`.
- Small hover highlight (via existing hover tokens — no hardcoded colors).
- Tooltip (`title` attr) on window mode shows: block start time, end time, token count, denominator source ("auto" vs "budget: X").

## Preferences Modal

Replace the `Cost Footer` checkbox in the `sidebarViews` section with:

- **`CustomSelect` — Sidebar footer**
  - Options: `Off`, `Total Cost`, `5h Window Usage`
  - Writes to `preferences.sidebarFooterMode`
- **Conditional number input — Token budget (optional)**
  - Only shown when `5h Window Usage` is selected
  - Placeholder: `"auto (from history)"`
  - Blank or 0 → save as `null`
  - Writes to `preferences.windowUsageTokenBudget`

Rule from `/ui-dev`: never use native `<select>` — use the existing `CustomSelect` component.

## State Migration

In `src/renderer/state.ts`, during state-load, before applying defaults:

```ts
// Migrate legacy sidebarViews.costFooter → sidebarFooterMode
const legacy = loaded.preferences?.sidebarViews as any;
if (legacy && 'costFooter' in legacy) {
  if (loaded.preferences.sidebarFooterMode === undefined) {
    loaded.preferences.sidebarFooterMode = legacy.costFooter ? 'cost' : 'off';
  }
  delete legacy.costFooter;
}
```

Default `sidebarFooterMode = 'cost'` if unset after migration (matches current behavior).

## Error Handling

| Failure | Behavior |
|---|---|
| `~/.claude/projects` missing | Snapshot returns nulls; footer shows `--% [░░░░░░░░░░] —` |
| IPC call rejects | Renderer logs once, keeps stale snapshot if any, otherwise shows `--%` |
| JSONL parse error on a line | Skipped silently |
| Stat error on a file | File dropped from cache that call, retried next poll |
| Pref missing | Falls back to defaults (`'cost'`, no budget override) |

No toasts, no alerts. A broken usage tracker should degrade quietly — the rest of Vibeyard still works.

## Testing

### `src/main/claude-usage.test.ts`

Mock `fs` and `os` via `vi.mock()` (existing pattern).

- Empty/missing `~/.claude/projects` → empty snapshot
- Single assistant entry → single active block, historicalMax = 0
- Two entries 2h apart → single block, tokens summed
- Two entries 6h apart → two blocks, newer is current
- Entries crossing the 5h-from-start boundary → block split
- Duplicate `message.id` across two files → counted once
- Malformed JSONL line in a file → other lines still parsed
- mtime unchanged between calls → file not re-read (assert read count)
- File deleted between calls → pruned from cache

### `src/renderer/window-usage.test.ts`

- `computePercentage` — budget override applied
- `computePercentage` — no override, historical max used
- `computePercentage` — zero historical max falls back to 220_000
- `computePercentage` — clamps above 100
- `computePercentage` — null snapshot → 0
- `formatTimeRemaining` — `2h 13m`, `47m`, `expired`
- `renderProgressBar` — 0%, 50%, 100%, various widths

### Manual smoke test

1. Build + run Vibeyard.
2. Cycle footer through all three modes by clicking.
3. With `5h Window Usage` active, confirm percentage roughly matches `npx ccusage blocks --active --json`.
4. Confirm tooltip shows block timing.
5. Set a token budget in prefs, confirm percentage changes.
6. Toggle back to `Total Cost`, confirm existing behavior unchanged.

## Out of Scope / Follow-ups

- Polling interval configurability.
- Showing multiple concurrent-block state (doesn't happen — Claude has one active block at a time).
- Historical block browser UI.
- Alerts when approaching 100%.
- Exposing the 5h window in the Usage Stats modal (separate feature).

## Files Touched

**New:**
- `src/main/claude-usage.ts`
- `src/main/claude-usage.test.ts`
- `src/renderer/window-usage.ts`
- `src/renderer/window-usage.test.ts`

**Modified:**
- `src/shared/types.ts` — types + preferences
- `src/main/ipc-handlers.ts` — new handler
- `src/preload/preload.ts` — `usage` namespace
- `src/renderer/types.ts` — `window.vibeyard.usage` shape
- `src/renderer/state.ts` — migration + default
- `src/renderer/components/sidebar.ts` — mode-aware footer, click-cycle, polling
- `src/renderer/components/preferences-modal.ts` — CustomSelect + budget input
- `src/renderer/styles/sidebar.css` — `cursor: pointer` + hover on footer
- `CLAUDE.md` — document the new module + pref if applicable
