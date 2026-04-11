import type { Preferences, PersistedState } from '../../shared/types.js';

export const MAX_SESSION_NAME_LENGTH = 60;

export const NAV_HISTORY_MAX = 50;

export const MAX_RECENTLY_CLOSED_TABS = 10;

export type EventType =
  | 'project-added'
  | 'project-removed'
  | 'project-changed'
  | 'session-added'
  | 'session-removed'
  | 'session-changed'
  | 'layout-changed'
  | 'preferences-changed'
  | 'terminal-panel-changed'
  | 'history-changed'
  | 'insights-changed'
  | 'readiness-changed'
  | 'sidebar-toggled'
  | 'cli-session-cleared'
  | 'linked-browser-url-changed'
  | 'recently-closed-changed'
  | 'state-loaded';

export type EventCallback = (data?: unknown) => void;

export const defaultPreferences: Preferences = {
  soundOnSessionWaiting: true,
  notificationsDesktop: true,
  debugMode: false,
  sessionHistoryEnabled: true,
  insightsEnabled: true,
  autoTitleEnabled: true,
  worktreePerSession: false,
  worktreeGuardrail: true,
  superYoloMode: false,
  worktreeLinkNodeModules: true,
  worktreeReviveOnHistoryResume: true,
  autoClearResolvedConflicts: true,
  autoDetectDevServer: true,
  worktreeSummaries: true,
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
    syncRepo: true,
    help: true,
    usageStats: true,
    toggleTerminal: true,
    mcpInspector: true,
    toggleSwarm: true,
    newSession: true,
  },
};

/**
 * Minimal surface that helper modules in `src/renderer/state/` need from
 * the `AppState` instance. The class implements this implicitly because
 * its `state`, `persist`, `emit`, `pushNav`, and `pruneNav` members are
 * publicly accessible (marked `@internal`).
 */
export interface StateContext {
  state: PersistedState;
  persist(): void;
  emit(event: EventType, data?: unknown): void;
  pushNav(sessionId: string | null | undefined): void;
  pruneNav(sessionId: string): void;
}
