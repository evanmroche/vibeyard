// Shared type definitions used across main, preload, and renderer processes.

// --- Provider ---

export type ProviderId = 'claude' | 'codex' | 'copilot' | 'gemini';
export type PendingPromptTrigger = 'session-start' | 'first-output' | 'startup-arg';
export type ThemeId =
  | 'midnight-red'
  | 'light'
  | 'solarized-dark'
  | 'dracula'
  | 'nord'
  | 'tokyo-night'
  | 'catppuccin-mocha'
  | 'gruvbox-dark'
  | 'one-dark'
  | 'monokai'
  | 'rose-pine';

export interface CliProviderCapabilities {
  sessionResume: boolean;
  costTracking: boolean;
  contextWindow: boolean;
  hookStatus: boolean;
  configReading: boolean;
  shiftEnterNewline: boolean;
  pendingPromptTrigger: PendingPromptTrigger;
  planModeArg?: string;
  /**
   * Keyboard key (KeyboardEvent.key value, e.g. 'Escape') the user presses
   * inside the terminal to interrupt the CLI tool's current operation.
   * When set, the renderer marks the session as interrupted on keydown so the
   * tab dot reflects the interrupt before any hook fires. Leave unset to
   * disable in-terminal interrupt detection for the provider.
   */
  interruptKey?: string;
}

export interface CliProviderMeta {
  id: ProviderId;
  displayName: string;
  binaryName: string;
  capabilities: CliProviderCapabilities;
  defaultContextWindowSize: number;
}

// --- Git ---

export interface GitWorktree {
  path: string;
  head: string;
  branch: string | null;
  isBare: boolean;
}

export interface WorktreeCreateResult {
  worktreePath: string;
  branchName: string;
  baseBranch: string;
}

export type WorktreeCloseStatus = 'merged' | 'skipped' | 'preserved';

export interface WorktreeCloseResult {
  status: WorktreeCloseStatus;
  reason: string;
  worktreePath?: string;
  /**
   * SHA of the session branch tip right before it was deleted. Present only
   * on `status: 'merged'` results. Used by the history-resume revive flow
   * to recreate the session's file state after the branch has been pruned.
   */
  tipSha?: string;
}

export type WorktreeRebaseStatus = 'rebased' | 'skipped' | 'failed';

export interface WorktreeRebaseResult {
  status: WorktreeRebaseStatus;
  reason: string;
}

export type WorktreeDiffFileStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typechange'
  | 'unknown';

export interface WorktreeDiffFile {
  path: string;
  /** Original path when `status === 'renamed'` or `'copied'`. */
  oldPath?: string;
  additions: number;
  deletions: number;
  status: WorktreeDiffFileStatus;
  /** true for binary files; additions/deletions will be 0. */
  binary: boolean;
}

export interface WorktreeDiffResult {
  files: WorktreeDiffFile[];
  /** Full unified patch (may be truncated — see `truncated`). */
  patch: string;
  /** true when the patch was truncated to fit the size cap. */
  truncated: boolean;
  /** Total files changed. Mirrors `files.length` but computed from git. */
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
}

export interface WorktreeGeneratedDescription {
  markdown: string;
}

/**
 * Persisted record of a worktree whose auto-merge couldn't be auto-resolved
 * after a tab close. Surfaced in the topbar merge indicator until the user
 * explicitly dismisses it (or the conflicts are resolved and auto-clear is
 * on). Survives app restarts.
 *
 * **Persistence contract:** a record is removed only when the user clicks ×
 * (explicit dismiss) or when a `closeSessionWorktree` call returns status
 * `'merged'` *and* `Preferences.autoClearResolvedConflicts !== false`.
 * Launching a Fix session does NOT remove the record — it only sets
 * `activeFixSessionId` so the dropdown can dedupe.
 */
export interface PreservedWorktreeRecord {
  /**
   * Stable identity of the record. This is the id of the session that
   * *originally* produced the preserved state — it does NOT change when a
   * Fix session is launched, so the record survives iterative resolution
   * attempts without drift.
   */
  sessionId: string;
  projectId: string;
  sessionName: string;
  worktreePath: string;
  branchName: string;
  baseBranch: string;
  reason: string;
  /** ISO timestamp the merge was preserved. */
  preservedAt: string;
  /**
   * Session id of the currently-open "Fix: …" tab working on this record,
   * if any. Set by `launchConflictFix` when it creates (or adopts) a Fix
   * session, cleared when that session closes. Used for dedupe (a second
   * click on the dropdown row activates the existing tab instead of
   * creating a duplicate) and for rendering a "Resolving…" chip.
   */
  activeFixSessionId?: string;
  /**
   * Cached list of conflicted paths from `git status --porcelain` (only the
   * unmerged entries). Filled lazily by the dropdown the first time a row
   * is rendered, re-fetched whenever the record is re-preserved.
   */
  conflictFiles?: string[];
  /**
   * ISO timestamp when the underlying merge actually succeeded. Set only
   * when `Preferences.autoClearResolvedConflicts === false` — otherwise the
   * record is removed outright on merge success.
   */
  resolvedAt?: string;
}

export interface GitFileEntry {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';
  area: 'staged' | 'working' | 'untracked' | 'conflicted';
}

// --- Provider Config ---

export interface McpServer { name: string; url: string; status: string; scope: 'user' | 'project'; filePath: string }
export interface Agent { name: string; model: string; category: 'plugin' | 'built-in'; scope: 'user' | 'project'; filePath: string }
export interface Skill { name: string; description: string; scope: 'user' | 'project'; filePath: string }
export interface Command { name: string; description: string; scope: 'user' | 'project'; filePath: string }
export interface ProviderConfig { mcpServers: McpServer[]; agents: Agent[]; skills: Skill[]; commands: Command[] }
export type ClaudeConfig = ProviderConfig;

// --- Cost / Context (shared with renderer modules) ---

export interface CostInfo {
  totalCostUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalDurationMs: number;
  totalApiDurationMs: number;
  model?: string;
}

export interface ContextWindowInfo {
  totalTokens: number;
  contextWindowSize: number;
  usedPercentage: number;
}

// --- Session / State ---

export interface SessionRecord {
  id: string;
  name: string;
  type?: 'claude' | 'mcp-inspector' | 'diff-viewer' | 'file-reader' | 'remote-terminal' | 'browser-tab';
  providerId?: ProviderId;
  args?: string;
  cliSessionId: string | null;
  /** @deprecated Use cliSessionId instead. Kept for state migration compatibility. */
  claudeSessionId?: string | null;
  mcpServerUrl?: string;
  diffFilePath?: string;
  diffArea?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeBaseBranch?: string;
  fileReaderPath?: string;
  fileReaderLine?: number;
  createdAt: string;
  userRenamed?: boolean;
  cost?: CostInfo;
  contextWindow?: ContextWindowInfo;
  remoteHostName?: string;
  shareMode?: 'readonly' | 'readwrite';
  browserTabUrl?: string;
  /**
   * When `true`, this session is not rendered in the tab bar. Used for the
   * auto-created `browser-tab` session that silently follows a CLI session's
   * dev server — the user reveals it via the 🌐 toggle on the CLI tab.
   */
  hiddenFromTabBar?: boolean;
  /**
   * URL of a dev server detected in this CLI session's PTY output.
   * Stripped on state load (`migrations.ts`) because dev servers don't
   * survive app restarts.
   */
  detectedDevServerUrl?: string;
  /**
   * Port reserved for this session's dev server. Assigned by
   * `session-port-allocator` at PTY spawn time for worktree sessions when
   * `Preferences.worktreePerSessionPort !== false`, and set as the PTY's
   * `PORT` env var. Runtime-only — stripped on state load.
   */
  assignedDevPort?: number;
  /** On a browser-tab session, the CLI session whose dev server it follows. */
  linkedCliSessionId?: string;
  /**
   * Auto-generated display name synthesized from the session's worktree
   * commits by the session's CLI provider in headless mode. When set,
   * `getDisplayName(session)` prefers this over `name` everywhere in the
   * UI. Never overwrites `name` directly so a user-supplied rename
   * remains recoverable.
   */
  derivedName?: string;
  /** ISO timestamp when `derivedName` was last regenerated. */
  derivedNameUpdatedAt?: string;
  /**
   * Set to `true` when the user manually renames a session. Locks
   * `derivedName` regeneration off permanently for this session so the
   * user's intent always wins.
   */
  derivedNameLocked?: boolean;
}

export interface ClosedTabSnapshot {
  session: SessionRecord;
  closedAt: string;
}

export interface ArchivedSession {
  id: string;
  name: string;
  providerId: ProviderId;
  cliSessionId: string | null;
  createdAt: string;
  closedAt: string;
  bookmarked?: boolean;
  cost: {
    totalCostUsd: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalDurationMs: number;
  } | null;
  /**
   * Worktree metadata captured when the session closed, so the history
   * panel can revive the branch + worktree on resume. All four fields are
   * optional and only populated for sessions that ran inside a per-session
   * worktree. Entries predating this feature never have them.
   *
   * - `worktreeTipSha` is the session branch tip at merge time. After the
   *   merge, the commits are still reachable via the merge commit on the
   *   base branch, so `git branch <new> <sha>` can recreate them.
   * - `preservedSessionId` points at the original session id in
   *   `project.preservedWorktrees` when the session closed with a
   *   conflict. Revival adopts that worktree instead of recreating one.
   */
  worktreeBranch?: string;
  worktreeBaseBranch?: string;
  worktreeTipSha?: string;
  preservedSessionId?: string;
}

export interface InitialContextSnapshot {
  sessionId: string;
  timestamp: string;
  totalTokens: number;
  contextWindowSize: number;
  usedPercentage: number;
}

export interface ProjectInsightsData {
  initialContextSnapshots: InitialContextSnapshot[];
  dismissed: string[];
}

export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  sessions: SessionRecord[];
  activeSessionId: string | null;
  layout: {
    mode: 'tabs' | 'split' | 'swarm';
    splitPanes: string[];
    splitDirection: 'horizontal' | 'vertical';
  };
  sessionHistory?: ArchivedSession[];
  recentlyClosedTabs?: ClosedTabSnapshot[];
  insights?: ProjectInsightsData;
  defaultArgs?: string;
  terminalPanelOpen?: boolean;
  terminalPanelHeight?: number;
  readiness?: ReadinessResult;
}

export type SidebarFooterMode = 'cost' | 'window' | 'off';

export interface Preferences {
  soundOnSessionWaiting: boolean;
  notificationsDesktop: boolean;
  debugMode: boolean;
  sessionHistoryEnabled: boolean;
  insightsEnabled: boolean;
  autoTitleEnabled: boolean;
  worktreePerSession?: boolean;
  /**
   * When true (default), a Claude Code session running inside a Vibeyard
   * worktree gets a PreToolUse hook installed that blocks self-destructive
   * git operations and asks before any change to the base branch. Only
   * meaningful when `worktreePerSession` is also on.
   */
  worktreeGuardrail?: boolean;
  /**
   * When true, Vibeyard launches Claude Code with `--dangerously-skip-permissions`
   * and auto-injects `/decide\r` into the PTY whenever the session enters
   * the `input` hook state. Hard-gated on `worktreePerSession` so every YOLO
   * session is contained inside an isolated worktree. Default off.
   */
  superYoloMode?: boolean;
  /**
   * When true (default), new session worktrees get an absolute symlink from
   * `node_modules` → `<project>/node_modules` so the session can run
   * commands immediately without reinstalling deps. Gated on the target
   * being gitignored in the worktree. Only meaningful when
   * `worktreePerSession` is also on.
   */
  worktreeLinkNodeModules?: boolean;
  /**
   * When true (default), each worktree session is assigned a unique PORT env
   * var (scanned from 3100 upward) at PTY spawn time, so concurrent dev
   * servers don't collide on 3000/5173/etc. Only meaningful when
   * `worktreePerSession` is also on.
   */
  worktreePerSessionPort?: boolean;
  /**
   * When true (default), the first time a dev-server URL is detected in a
   * worktree session Vibeyard silently creates a linked browser-tab session
   * pointed at it (without stealing focus). The 🌐 badge on the CLI tab
   * still jumps to it when clicked. Only meaningful when `worktreePerSession`
   * is also on.
   */
  worktreeAutoOpenBrowser?: boolean;
  /**
   * When true (default), a preserved worktree is auto-removed from the
   * topbar the moment its underlying merge actually succeeds. Turn off to
   * keep an audit trail: resolved records stay in a muted "Resolved ✓"
   * state until the user dismisses them explicitly.
   */
  autoClearResolvedConflicts?: boolean;
  /**
   * When true (default), the main process scans each CLI session's PTY output
   * for localhost dev-server URLs (Vite, Next, Nuxt, etc.) and surfaces them
   * as a clickable badge on the session tab. Toggle off to disable detection.
   */
  autoDetectDevServer?: boolean;
  /**
   * When true (default), Vibeyard asks each session's CLI provider (in
   * headless mode) to synthesize a short display name from the worktree's
   * commits. Names regenerate on each new commit, with a 2s debounce and
   * a 60s cooldown per session. Disable to stop using the user's CLI
   * credits for auto-naming.
   */
  worktreeSummaries?: boolean;
  /**
   * When true (default), the worktree-pending-details modal + merge-conflict
   * log use the session's CLI provider (in headless mode) to synthesize a
   * short summary of a worktree diff or a merge resolution. Disable to stop
   * using the user's CLI credits for these summaries.
   */
  worktreeAiDescription?: boolean;
  /**
   * When true (default), resuming a session from the Session History panel
   * recreates the original per-session worktree — adopting it from the
   * preserved-worktrees list if still on disk, or resurrecting it at the
   * captured branch tip SHA via `git branch <new> <sha>` + `git worktree add`.
   * Only meaningful when `worktreePerSession` is also on.
   */
  worktreeReviveOnHistoryResume?: boolean;
  defaultProvider?: ProviderId;
  theme?: ThemeId;
  statusLineConsent?: 'granted' | 'declined' | null;
  keybindings?: Record<string, string>;
  readinessExcludedProviders?: ProviderId[];
  /** Controls the sidebar footer display. Default: 'cost'. */
  sidebarFooterMode?: SidebarFooterMode;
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
    syncRepo: boolean;
    help: boolean;
    usageStats: boolean;
    toggleTerminal: boolean;
    mcpInspector: boolean;
    toggleSwarm: boolean;
    newSession: boolean;
  };
}

// --- Webview Shortcut Forwarding ---

/**
 * A keydown forwarded from a `<webview>` guest's main-process before-input-event
 * listener back to the host renderer, where it's replayed through the shortcut
 * manager. Mirrors the relevant fields of Electron's `Input` object.
 */
export interface ForwardedInput {
  key: string;
  code: string;
  shift: boolean;
  control: boolean;
  alt: boolean;
  meta: boolean;
}

// --- Claude 5-Hour Usage Window ---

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
  /** Number of message entries counted in this block */
  entryCount: number;
}

/** Reasons the Anthropic OAuth usage API may fail or be unavailable. */
export type ClaudeOauthUsageError =
  | 'no-credentials'
  | 'api-error'
  | 'rate-limited'
  | 'parse-error'
  | 'timeout';

export interface ClaudeUsageSnapshot {
  currentBlock: ClaudeUsageBlock | null;
  /** Max totalTokens across all historical blocks, EXCLUDING currentBlock */
  historicalMaxTokens: number;
  /** ISO timestamp when this snapshot was computed */
  computedAt: string;
  /**
   * 5h window utilization percentage from Anthropic's /api/oauth/usage endpoint.
   * When non-null, this is the authoritative source (accounts for the user's plan).
   * Null when no OAuth token, API unreachable, or response parse failed.
   */
  fiveHourUtilization: number | null;
  /** ISO timestamp the 5h window resets — preferred over currentBlock.endsAt when present. */
  fiveHourResetsAt: string | null;
  /** Error from the OAuth usage API call, if any. Null on success. */
  apiError: ClaudeOauthUsageError | null;
}

// --- Settings Validation ---

export interface SettingsValidationResult {
  statusLine: 'missing' | 'vibeyard' | 'foreign';
  hooks: 'missing' | 'complete' | 'partial';
  foreignStatusLineCommand?: string;
  hookDetails: Record<string, boolean>;
}

export interface SettingsWarningData {
  sessionId: string;
  statusLine: SettingsValidationResult['statusLine'];
  hooks: SettingsValidationResult['hooks'];
}

export interface StatusLineConflictData {
  foreignCommand: string;
}

export interface PersistedState {
  version: 1;
  projects: ProjectRecord[];
  activeProjectId: string | null;
  preferences: Preferences;
  sidebarWidth?: number;
  sidebarCollapsed?: boolean;
  lastSeenVersion?: string;
  appLaunchCount?: number;
  starPromptDismissed?: boolean;
  /** Worktrees whose auto-merge was preserved and need user attention. */
  preservedWorktrees?: PreservedWorktreeRecord[];
}

// --- AI Readiness ---

export type ReadinessCheckStatus = 'pass' | 'fail' | 'warning';

export interface ReadinessCheck {
  id: string;
  name: string;
  status: ReadinessCheckStatus;
  description: string;
  score: number;
  maxScore: number;
  fixPrompt?: string;
  providerIds?: ProviderId[];
}

export interface ReadinessCategory {
  id: string;
  name: string;
  weight: number;
  score: number;
  checks: ReadinessCheck[];
}

export interface ReadinessResult {
  overallScore: number;
  categories: ReadinessCategory[];
  scannedAt: string;
}

// --- Cost / Context ---

export interface CostData {
  cost: { total_cost_usd: number; total_duration_ms: number; total_api_duration_ms: number };
  model?: string;
  context_window: {
    total_input_tokens: number;
    total_output_tokens: number;
    context_window_tokens?: number;
    context_window_size?: number;
    used_percentage?: number;
    current_usage: {
      input_tokens: number;
      output_tokens: number;
      cache_creation_input_tokens: number;
      cache_read_input_tokens: number;
    };
  };
}

// --- Tool Failure ---

export interface ToolFailureData {
  tool_name: string;
  tool_input: Record<string, unknown>;
  error: string;
}

// --- Session Inspector ---

export type InspectorEventType =
  // Core 7 (status + inspector)
  | 'session_start' | 'user_prompt' | 'tool_use' | 'tool_failure'
  | 'stop' | 'stop_failure' | 'permission_request'
  // Inspector-only events
  | 'permission_denied'
  | 'pre_tool_use'
  | 'subagent_start' | 'subagent_stop'
  | 'notification'
  | 'pre_compact' | 'post_compact'
  | 'session_end'
  | 'task_created' | 'task_completed'
  | 'worktree_create' | 'worktree_remove'
  | 'cwd_changed' | 'file_changed' | 'config_change'
  | 'elicitation' | 'elicitation_result'
  | 'instructions_loaded'
  | 'teammate_idle'
  | 'status_update';

export interface InspectorEvent {
  type: InspectorEventType;
  timestamp: number;
  hookEvent: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  error?: string;
  cost_snapshot?: { total_cost_usd: number; total_duration_ms: number };
  context_snapshot?: { total_tokens: number; context_window_size: number; used_percentage: number };
  agent_id?: string;
  agent_type?: string;
  last_assistant_message?: string;
  agent_transcript_path?: string;
  message?: string;
  task_id?: string;
  worktree_path?: string;
  cwd?: string;
  file_path?: string;
  config_key?: string;
  question?: string;
  answer?: string;
}

export interface ToolUsageStats {
  tool_name: string;
  calls: number;
  failures: number;
  totalCost: number;
}

export interface ContextDataPoint {
  timestamp: number;
  usedPercentage: number;
  totalTokens: number;
}

// --- MCP ---

export interface McpResult {
  success: boolean;
  data?: unknown;
  error?: string;
}

// --- Usage Stats ---

export interface StatsDailyActivity {
  date: string;
  messageCount: number;
  sessionCount: number;
  toolCallCount: number;
}

export interface StatsModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  webSearchRequests: number;
}

export interface StatsCache {
  version: number;
  lastComputedDate: string;
  dailyActivity: StatsDailyActivity[];
  dailyModelTokens: { date: string; tokensByModel: Record<string, number> }[];
  modelUsage: Record<string, StatsModelUsage>;
  totalSessions: number;
  totalMessages: number;
  longestSession: { sessionId: string; duration: number; messageCount: number; timestamp: string };
  firstSessionDate: string;
  hourCounts: Record<string, number>;
}
