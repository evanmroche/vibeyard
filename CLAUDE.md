# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

A terminal-centric IDE desktop app built on Electron that wraps CLI tool sessions. Users manage projects and sessions, each backed by a PTY running a CLI tool (currently Claude Code, with an abstraction layer for future providers like Copilot CLI and Gemini CLI), rendered via xterm.js.

## Build & Run

```bash
npm run build    # Compile all three targets (main, preload, renderer) + copy assets
npm start        # Build then launch Electron app (alias: npm run dev)
```

No hot reload — changes require rebuild + app restart.

Requires Node v24 (see `.nvmrc`). No lint tooling is configured.

## Testing

```bash
npm test             # Run all tests once
npm run test:watch   # Watch mode (re-runs on file changes)
npm run test:coverage # Run with coverage report (terminal + HTML)
```

Uses **Vitest** with v8 coverage. Tests are co-located with source files as `*.test.ts`. Coverage HTML report outputs to `coverage/index.html`.

Test files are excluded from production builds via `exclude` in `tsconfig.main.json` and `tsconfig.renderer.json`.

Three renderer modules (`session-cost.ts`, `session-activity.ts`, `session-context.ts`) expose `_resetForTesting()` to clear module-level state between tests. Main process tests mock `fs`, `child_process`, `node-pty`, and `os` via `vi.mock()`.

## Architecture

Three-process Electron architecture with strict context isolation:

- **Main process** (`src/main/`) — Node.js side: window creation, PTY lifecycle via `node-pty`, filesystem access, persistent state (`~/.vibeyard/state.json`). IPC handlers in `ipc-handlers.ts` dispatch to `pty-manager.ts` and `store.ts`. CLI tool behavior is abstracted via the provider system (`src/main/providers/`).
- **Preload** (`src/preload/preload.ts`) — Secure bridge exposing `window.vibeyard` API via `contextBridge` with namespaces: `pty`, `session`, `store`, `fs`, `provider`, `menu`.
- **Renderer** (`src/renderer/`) — Vanilla TypeScript DOM UI (no framework). `AppState` singleton in `state.ts` uses an event emitter pattern; components in `components/` subscribe to state changes.

### Data Flow

Renderer → IPC invoke/send → Main process → PTY/filesystem → IPC send back → Renderer updates xterm terminal.

### Build Targets

Each process has its own `tsconfig.*.json`. Main and preload compile via `tsc` (CommonJS). Renderer bundles via esbuild (IIFE format, browser platform, with sourcemaps).

### CLI Provider System

CLI-specific behavior is encapsulated behind a `CliProvider` interface (`src/main/providers/provider.ts`). Each provider handles binary resolution, env vars, args, hooks, config reading, and cleanup. Providers are registered in a registry (`src/main/providers/registry.ts`) at app startup.

- **Provider per-session**: Each `SessionRecord` has a `providerId` (defaults to `'claude'`). A project can contain sessions from multiple providers.
- **Capabilities pattern**: Providers declare what they support via `CliProviderCapabilities`. UI can conditionally enable features per-session.
- **Current providers**: `ClaudeProvider` (`src/main/providers/claude-provider.ts`) — extracts all Claude-specific logic from `pty-manager.ts`, `prerequisites.ts`, `claude-cli.ts`, and `hook-status.ts`.

### Key Components

- `terminal-pane.ts` — xterm.js wrapper per session, handles PTY data streaming and WebGL rendering with software fallback
- `state.ts` — Reactive AppState singleton; debounced persistence (300ms) to `~/.vibeyard/state.json`
- `split-layout.ts` — Manages tab mode (single terminal) vs split mode (side-by-side)
- `session-activity.ts` — Tracks working/waiting/idle status with debounced transitions
- `session-cost.ts` — Structured cost tracking via Claude CLI status line (`statusLine` setting), with regex fallback for older CLI versions. Provides per-session and aggregate cost data (USD, tokens, cache, duration)
- `claude-oauth-usage.ts` (main) — Fetches the authoritative 5h window utilization from Anthropic's `GET /api/oauth/usage` endpoint (the same method ccstatusline uses). Reads the Claude Code OAuth access token from the macOS Keychain (`security find-generic-password -s "Claude Code-credentials"`) with a fallback to `~/.claude/.credentials.json`. Headers: `Authorization: Bearer <token>` + `anthropic-beta: oauth-2025-04-20`. In-memory cache: 180s on success, 30s on error, honors `Retry-After` on 429. Returns `{ fiveHourUtilization, fiveHourResetsAt, error }`.
- `claude-usage.ts` (main) — Parses `~/.claude/projects/**/*.jsonl` to compute Claude's 5-hour rate-limit blocks (ccusage-style algorithm) as a **fallback** for when OAuth credentials aren't available. Uses an in-memory cache keyed by file path + mtime so repeated calls only re-read changed files. `getUsageSnapshot()` is async — it merges block data with the result of `getOauthUsage()` and is exposed via IPC `usage:getSnapshot` returning `{ currentBlock, historicalMaxTokens, computedAt, fiveHourUtilization, fiveHourResetsAt, apiError }`.
- `claude-cost.ts` (main) — Parses `~/.claude/projects/**/*.jsonl` and computes dollar costs (today/this-month/all-time, last-30-days daily series, per-model breakdown) by multiplying per-entry token counts against a bundled LiteLLM pricing snapshot at `assets/model-pricing.json` (copied to `dist/main/assets/` by `scripts/copy-assets.js`). Shares the `claudeProjectsDir` / `listJsonlFiles` helpers in `fs-utils.ts` with `claude-usage.ts` and keeps its own mtime-cached file map. Dedupes by `message.id`. Unknown models contribute $0 and are flagged `priced: false` so the UI renders them with `—`. Exposed via IPC `stats:getCostSnapshot`. Consumed by the Usage Stats modal alongside `stats:getCache` (both fetched in parallel).
- `window-usage.ts` (renderer) — Polls `usage:getSnapshot` every 30s while the sidebar footer is in `'window'` mode. `computePercentage(snap)` prefers the authoritative `fiveHourUtilization` from the Anthropic API when available; falls back to the historical-max ratio (with a 220k floor in `DEFAULT_TOKEN_BUDGET`) only when no OAuth token is present or the API call failed. Auto-scales API values returned in 0–1 range. Exposes `formatTimeRemaining` and `renderProgressBar` helpers for the footer.
- **Sidebar footer modes** — `Preferences.sidebarFooterMode` is `'cost' | 'window' | 'off'`. Click the footer to cycle; Preferences → Sidebar has a `CustomSelect` for the same setting. The 5h window denominator is automatic — the renderer uses Anthropic's server-side utilization directly, so there is no user-facing budget knob. The legacy `sidebarViews.costFooter` boolean is migrated on state load, as is the now-removed `windowUsageTokenBudget` preference.
- **Topbar item visibility** — `Preferences.topbarItems` is an object of booleans (`gitStatus`, `help`, `usageStats`, `toggleTerminal`, `mcpInspector`, `toggleSwarm`, `newSession`) controlling which elements in the topbar (`#tab-bar`) are visible. Toggled via Preferences → Topbar. Applied by `applyTopbarVisibility()` in `tab-bar.ts` on init and on the `preferences-changed` event. `renderGitStatus()` short-circuits when `topbarItems.gitStatus === false` to avoid repopulating the hidden indicator on git poll.
- `browser-tab/` — Browser tab pane split into focused modules: `types.ts`, `instance.ts` (registry + preload path), `navigation.ts`, `viewport.ts`, `selector-ui.ts`, `inspect-mode.ts`, `flow-recording.ts`, `flow-picker.ts`, `session-integration.ts`, and `pane.ts` (DOM build + event wiring). `browser-tab-pane.ts` is a re-export shim for backward compatibility.
- `worktree-manager.ts` (main) — optional per-session git worktrees. When `Preferences.worktreePerSession` is on, every new CLI tab gets its own worktree under `<project>/.vibeyard-worktrees/<sessionId>/` on a `vibeyard/<id>-<slug>` branch. On tab close, Vibeyard auto-commits WIP, merges the session branch back into the base (with `-X ours` fallback for conflicts), and prunes. On unresolvable conflict or a dirty project root, the worktree is preserved and a non-blocking toast is shown. The same cleanup also runs on app quit — `main.ts`'s `before-quit` handler iterates every session with worktree fields and invokes `closeSessionWorktree` sequentially, clearing the fields on success and leaving them intact for any preserved worktree so the user can resume next launch. After `git worktree add`, `createSessionWorktree` also (a) copies `.env*` files via `copyEnvFiles` and (b) creates an absolute symlink from `node_modules` → `<project>/node_modules` via `linkNodeModules` — gated on `Preferences.worktreeLinkNodeModules` (default on) and skipped unless the target is confirmed gitignored by `git check-ignore`, so sessions can run `npm test` / `npm run build` immediately without reinstalling deps. The symlink is unlinked (not followed) by `git worktree remove --force` during cleanup. IPC namespace: `worktree.create` / `worktree.close`.
- **Deferred-merge lifecycle** — when a user closes a CLI tab normally, `removeSessionImpl` (`state/session-removal.ts`) snapshots the session into `project.recentlyClosedTabs` so the tab can be reopened; the `session-removed` event payload therefore **omits** worktree fields for snapshotted sessions. This means the auto-merge is **deferred** until (a) the snapshot is evicted past `MAX_RECENTLY_CLOSED_TABS`, (b) the app quits, (c) a non-snapshotable session closes, or (d) the user manually triggers it (see below).
- `worktree-merge-actions.ts` (renderer) — shared `performManualMerge({ projectId, projectPath, sessionId, sessionName, providerId, worktreePath, worktreeBranch, worktreeBaseBranch, agentWasRunning, source })` helper. Single code path for every "close & merge this worktree" trigger: tab close (`source: 'session-removed'`), the "Merge worktree now" tab context-menu item (`source: 'context-menu'`), and the topbar indicator's Pending group (`source: 'indicator-snapshot'`). Runs the in-flight tracker, calls `window.vibeyard.worktree.close`, dispatches the preserved-record action via `decidePreservedCloseAction`/`applyPreservedCloseAction`, kicks off sibling rebases on success, and applies source-specific side effects: `context-menu` clears the session's worktree fields via `appState.clearSessionWorktree` and shows an in-pane `showAlertBanner` telling the user to restart the tab; `indicator-snapshot` drops the recently-closed entry via `appState.removeRecentlyClosedTab`.
- **Topbar merge indicator** — `worktree-merge-indicator.ts` dropdown surfaces three groups: **In progress** (ephemeral, from `worktree-merge-tracker`), **Conflicts** (persisted `preservedWorktrees`), and **Pending merge** (only `recentlyClosedTabs` entries with worktree fields, computed on the fly by `getPending()` — live open sessions are intentionally excluded, since a session only becomes "pending" once the user has actually closed its tab). Indicator glyph priority: `preserved > in-flight > pending > hidden`. Each Pending row has a `Merge now` button (calls `performManualMerge` with `source: 'indicator-snapshot'`) and a `Details` button (opens `openPendingDetailsModal`). To merge a still-open session, use the tab right-click "Merge worktree now" item. Subscribes to `session-added`/`session-removed`/`session-changed`/`recently-closed-changed` so the Pending group stays in sync as sessions move through the recently-closed stack.
- **Pending details modal** — `worktree-pending-details-modal.ts` opens from the Details button on a pending-merge row. Loads the diff via new IPC `worktree:getDiff` (served by `src/main/worktree-diff.ts`, which runs `git diff --numstat`, `--name-status`, and a full patch against `worktreeBaseBranch` in parallel, truncating the patch at 200KB). Renders stats + per-file list; a "Show patch" toggle assigns the raw patch via `textContent` so escaping a 200KB blob through innerHTML doesn't stall the renderer. When `Preferences.worktreeAiDescription !== false`, a Summary section exposes "Generate description" which shells out to the Claude CLI via `worktree:generateDescription` (`src/main/worktree-description.ts` spawns `claude -p <prompt> --output-format text` with the diff piped on stdin). The renderer passes its already-loaded `currentDiffText` so main doesn't re-run `git diff`. Generation is cancellable via `worktree:cancelGenerateDescription` (requestId-keyed), capped at 60s + 256KB of child output, and the child is killed on modal close. Markdown is rendered via the shared `sanitizeMarkdown` helper re-exported from `file-reader.ts` (marked + DOMPurify).
- **Shared git + path helpers** — `src/main/git-runner.ts` owns the lightweight `runGit(cwd, args, timeoutMs, maxBufferBytes)` + `resolveAllowedWorktreePath(projectPath, worktreePath)` helpers. Kept separate from `worktree-manager.ts` (which re-exports them) so `worktree-diff.ts` and other IPC-adjacent modules can import them without dragging in the provider/electron chain. The five `worktree:*` IPC handlers that need to refuse arbitrary filesystem paths all go through `resolveAllowedWorktreePath` — it's the single source of truth for the "must live under `<project>/.vibeyard-worktrees/`" check.
- `worktree-guardrail/` (main) — Claude Code PreToolUse hook that prevents sessions running inside a Vibeyard worktree from destroying their own workspace or modifying the base branch without approval. `rules.ts` is a pure classifier that tokenizes compound Bash commands and returns `allow` / `deny` / `ask` given a `GuardrailContext` ({ worktreePath, worktreeBranch, baseBranch, projectPath }). Self-destructive ops (`git worktree remove <self>`, `rm -rf <worktree>`, `git branch -D <own-branch>`) deny; ops touching the base branch (`git checkout main`, `git reset --hard main`, `git push origin main`, `git rebase main`, `git -C <project> <mutating-verb>`) ask. Unparseable shell constructs (`eval`, backticks, `$(...)`, heredocs) fail open. `hook.ts` is the stdin-reading shim Claude Code spawns; it emits `{ hookSpecificOutput: { permissionDecision, permissionDecisionReason } }` and exits 0 on every error path. `ClaudeProvider.installWorktreeGuardrails()` writes `.claude/settings.local.json` into each fresh worktree with an absolute `node <dist>/main/worktree-guardrail/hook.js` command, and adds the file to the worktree's `.git/info/exclude` so the auto-merge never lands it on base. In the packaged `.app`, `__dirname` resolves inside `app.asar`, which plain `node` (spawned by Claude Code outside Electron) can't read — so `package.json#build.asarUnpack` lists `dist/main/main/worktree-guardrail/**` and `resolveGuardrailHookPath()` (in `claude-provider.ts`) remaps the written path from `/app.asar/` → `/app.asar.unpacked/`. Dev/unpacked builds are unaffected. Context is threaded to the hook via `VIBEYARD_WORKTREE_PATH`/`VIBEYARD_WORKTREE_BRANCH`/`VIBEYARD_BASE_BRANCH`/`VIBEYARD_PROJECT_PATH` env vars that `spawnPty` injects when `ipc-handlers.ts` finds worktree metadata on the session record. Gated by `Preferences.worktreeGuardrail` (default on; cached in main process and refreshed on `store:save` like `autoDetectDevServer`).
- **Worktree session auto-naming** — For sessions backed by a Vibeyard git worktree, the main process synthesizes a short display name by asking the session's CLI provider (in headless mode) to summarize the commits on the branch. Flow: `CliProvider.runHeadlessQuery?(prompt, cwd, { timeoutMs })` (implemented on `ClaudeProvider` via `execFile('claude', ['-p', prompt])`) → `worktree-summary.ts` (main) builds the prompt from `git log <base>..<branch>` + `git diff --stat` (excluding `vibeyard: WIP` commits) → `worktree-summary-watcher.ts` (main) owns per-session lifecycle: watches `<worktreePath>/.git`'s resolved gitdir HEAD via `fs.watch`, debounces 2s on a commit burst, caps regenerations to once per 60s per session, emits `session:derivedNameChanged` on success. The renderer stores the result in `SessionRecord.derivedName`/`derivedNameUpdatedAt` (applied via `appState.applyDerivedName`). A manual rename (`renameSession` with `userRenamed=true`) clears both fields and sets `derivedNameLocked=true` so the auto-namer never overwrites the user's choice. Every surface that renders a session label routes through `shared/session-display.ts`'s `getDisplayName(session)` helper (prefers `derivedName` over `name`) — tab bar, swarm pane headers, debug panel, desktop notifications, pending-merge dropdown, session history archival. Watchers are started on `pty:create`, stopped on `pty:kill` / PTY exit, and gated by `Preferences.worktreeSummaries` (default on, cached in main like other hot-path prefs, refreshed on `store:save`). Sessions with `derivedNameLocked` never get a watcher. IPC surface: `worktree:summarize` (one-shot).
- `dev-server-detector.ts` (main) — scans each CLI session's PTY output for a localhost dev-server URL (`Local: http://localhost:<port>/` from Vite/Next/Nuxt/Astro/SvelteKit). Uses a per-session ring buffer (≤2KB, ANSI-stripped), ranks URLs on a "Local" line above others, and debounces by last-known URL. Called from `ipc-handlers.ts`'s `pty:create` `onData` wrapper, gated by `Preferences.autoDetectDevServer` (default on, cached in main process; refreshed on every `store:save`). When a new URL is detected, `session:devServerDetected` is sent to the renderer. Cleared on `pty:kill` and natural `onExit`.
- **Dev-server → browser link** — Browser-tab sessions can be *linked* to a CLI session via `SessionRecord.linkedCliSessionId` (persisted). When the detector reports a new URL, the CLI session's `detectedDevServerUrl` is updated (in-memory only — stripped on state load) and, if a linked browser tab exists, its `browserTabUrl` is updated and the live webview auto-navigates — but only if its current `src` is empty or still pointing at a localhost-family URL, so manual navigation to `github.com`/docs is always respected. A 🌐 badge appears on the CLI tab in the tab bar whenever `detectedDevServerUrl` is set; clicking it calls `appState.findOrCreateLinkedBrowserTab(projectId, cliSessionId)` to open or switch to the linked browser. **Auto-open**: when the detector first fires for a worktree session and no sibling linked browser already exists, `setDetectedDevServerUrlImpl` silently creates one via `createLinkedBrowserTabSilentImpl` — appended to `project.sessions` without changing `activeSessionId` or pushing nav, so the CLI session keeps focus. Gated by `Preferences.worktreeAutoOpenBrowser` (default on). Linked browser tabs render a "↔ <cli session name>" chip in their toolbar that jumps back to the CLI session. When a CLI session is removed, `removeSessionImpl` unlinks any sibling browser tabs (clears `linkedCliSessionId`) but keeps them around.
- `session-port-allocator.ts` (main) — Per-session dev-server port allocator. Scans 3100–3999 via a short `net.createServer().listen()` probe to find the first free slot, stores assignments in an in-memory `Map<sessionId, number>`, and is idempotent (`acquirePort(sessionId)` returns the same port if the session already holds one). Wired into `ipc-handlers.ts`'s `pty:create` handler: for any session with a `worktreeContext`, the handler awaits `acquirePort`, emits `session:portAssigned(sessionId, port)` to the renderer, and passes the port into `spawnPty` which sets it as `PORT` in the PTY env. Released on PTY exit, `pty:kill`, and silenced re-spawns. Nothing is persisted — on app restart, sessions get fresh ports the next time their PTY spawns. Gated by `Preferences.worktreePerSessionPort` (default on, cached in main like other hot-path prefs). The renderer stamps the port onto `SessionRecord.assignedDevPort` (runtime-only, stripped on state load + closed-tab snapshot) so the tab bar can display `PORT=<n>` in the tooltip before the dev server has actually bound.

### State Persistence

App state (projects, sessions, layout) persists to `~/.vibeyard/state.json` via the main process store. Saves are debounced and flushed on quit. Sessions track `cliSessionId` for CLI session resume capability. Legacy `claudeSessionId` fields are auto-migrated on load.

## UI Development

When working on renderer/UI code, the `/ui-dev` skill is automatically invoked. It documents all custom components (dropdowns, modals, alerts, badges), CSS theming variables, styling conventions, and component architecture patterns. Always follow it — never use native `<select>`, never hardcode colors, always reuse existing components.

## Planning

When entering plan mode for a new feature, consider whether the feature (or aspects of it) should be exposed as a user-configurable option in Preferences. If it's relevant, ask the user whether they'd like it added as a config in the prefs before finalizing the plan.

## Post-Implementation

After completing an implementation task, always:

1. Run `/simplify` to review changed code for reuse, quality, and efficiency.
2. Add or update tests as needed to cover the changes.

## Git Workflow

Always use the `/commit` command when committing changes to this project. Do not create commits manually.

## Maintaining This File

When your changes affect the architecture, build process, key components, data flow, or any other information documented above, update this CLAUDE.md to reflect the new state. This includes adding/removing/renaming files, changing IPC namespaces, modifying the build pipeline, or introducing new patterns. Keep this file accurate so future sessions start with correct context.
