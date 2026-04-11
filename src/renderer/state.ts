import type { VibeyardApi } from './types.js';
import type {
  SessionRecord,
  ProjectRecord,
  Preferences,
  PersistedState,
  ArchivedSession,
  ProviderId,
  CostInfo,
  ContextWindowInfo,
  InitialContextSnapshot,
  PreservedWorktreeRecord,
  ReadinessResult,
} from '../shared/types.js';
import {
  defaultPreferences,
  NAV_HISTORY_MAX,
  type EventType,
  type EventCallback,
} from './state/defaults.js';
import { migrateLoadedState, restoreSessionRuntime } from './state/migrations.js';
import {
  addSessionImpl,
  addPlanSessionImpl,
  addConflictFixSessionImpl,
  addAdoptedWorktreeSessionImpl,
  addDiffViewerSessionImpl,
  addRemoteSessionImpl,
  addBrowserTabSessionImpl,
  addFileReaderSessionImpl,
  addMcpInspectorSessionImpl,
  reopenClosedTabImpl,
  resumeFromHistoryImpl,
} from './state/sessions.js';
import type { AdoptedWorktreeInput } from './state/sessions.js';
import {
  removeSessionImpl,
  removeAllSessionsImpl,
  removeSessionsFromRightImpl,
  removeSessionsFromLeftImpl,
  removeOtherSessionsImpl,
  setActiveSessionImpl,
  updateSessionCliIdImpl,
  updateSessionWorktreeImpl,
  clearSessionWorktreeImpl,
  clearClosedTabWorktreeImpl,
  removeRecentlyClosedTabImpl,
  updateSessionCostImpl,
  updateSessionContextImpl,
  updateSessionBrowserTabUrlImpl,
  setDetectedDevServerUrlImpl,
  findSessionByIdImpl,
  renameSessionImpl,
  applyDerivedNameImpl,
} from './state/session-removal.js';
import {
  getSessionHistoryImpl,
  removeHistoryEntryImpl,
  toggleBookmarkImpl,
  clearSessionHistoryImpl,
  updateHistoryWorktreeMetadataImpl,
} from './state/session-history.js';
import {
  toggleSwarmImpl,
  cycleSessionImpl,
  gotoSessionImpl,
  reorderSessionImpl,
} from './state/layout.js';

export type { SessionRecord, ProjectRecord, Preferences, PersistedState, ArchivedSession } from '../shared/types.js';
export { MAX_SESSION_NAME_LENGTH } from './state/defaults.js';

declare global {
  interface Window {
    vibeyard: VibeyardApi;
  }
}

class AppState {
  /** @internal */
  state: PersistedState = { version: 1, projects: [], activeProjectId: null, preferences: { ...defaultPreferences } };
  private listeners = new Map<EventType, Set<EventCallback>>();
  private navHistory: string[] = [];
  private navIndex = -1;
  private navSuppressPush = false;

  /** @internal */
  pushNav(sessionId: string | null | undefined): void {
    if (!sessionId || this.navSuppressPush) return;
    if (this.navHistory[this.navIndex] === sessionId) return;
    this.navHistory.length = this.navIndex + 1;
    this.navHistory.push(sessionId);
    if (this.navHistory.length > NAV_HISTORY_MAX) {
      const drop = this.navHistory.length - NAV_HISTORY_MAX;
      this.navHistory.splice(0, drop);
    }
    this.navIndex = this.navHistory.length - 1;
  }

  /** @internal */
  pruneNav(sessionId: string): void {
    let i = 0;
    while (i < this.navHistory.length) {
      if (this.navHistory[i] === sessionId) {
        this.navHistory.splice(i, 1);
        if (i <= this.navIndex) this.navIndex--;
      } else {
        i++;
      }
    }
  }

  private findProjectBySession(sessionId: string): ProjectRecord | undefined {
    return this.state.projects.find((p) => p.sessions.some((s) => s.id === sessionId));
  }

  navigateBack(): void {
    this.stepNav(-1);
  }

  navigateForward(): void {
    this.stepNav(1);
  }

  private stepNav(direction: 1 | -1): void {
    let i = this.navIndex + direction;
    while (i >= 0 && i < this.navHistory.length) {
      const id = this.navHistory[i];
      const project = this.findProjectBySession(id);
      if (project) {
        this.navIndex = i;
        this.navSuppressPush = true;
        try {
          const projectChanged = this.state.activeProjectId !== project.id;
          this.state.activeProjectId = project.id;
          project.activeSessionId = id;
          this.persist();
          if (projectChanged) this.emit('project-changed');
          this.emit('session-changed');
        } finally {
          this.navSuppressPush = false;
        }
        return;
      }
      // Stale entry — drop and continue in same direction
      this.navHistory.splice(i, 1);
      if (direction === -1) i--;
      // If we removed an entry before navIndex, shift it
      if (i < this.navIndex) this.navIndex--;
    }
  }

  on(event: EventType, cb: EventCallback): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(cb);
    return () => this.listeners.get(event)?.delete(cb);
  }

  /** @internal */
  emit(event: EventType, data?: unknown): void {
    this.listeners.get(event)?.forEach((cb) => cb(data));
  }

  async load(): Promise<void> {
    const loaded = (await window.vibeyard.store.load()) as PersistedState | null;
    if (loaded && loaded.version === 1) {
      this.state = loaded;
      migrateLoadedState(this.state);
      restoreSessionRuntime(this.state);
    }
    if (!this.state.starPromptDismissed) {
      this.state.appLaunchCount = (this.state.appLaunchCount ?? 0) + 1;
      this.persist();
    }

    this.emit('state-loaded');
    // Notify preference-dependent components so they re-apply with the real
    // loaded values instead of the defaults they rendered during init.
    this.emit('preferences-changed');
  }

  /** @internal */
  persist(): void {
    window.vibeyard.store.save(this.state);
  }

  get projects(): ProjectRecord[] {
    return this.state.projects;
  }

  get activeProjectId(): string | null {
    return this.state.activeProjectId;
  }

  get activeProject(): ProjectRecord | undefined {
    return this.state.projects.find((p) => p.id === this.state.activeProjectId);
  }

  get activeSession(): SessionRecord | undefined {
    const project = this.activeProject;
    if (!project) return undefined;
    return project.sessions.find((s) => s.id === project.activeSessionId);
  }

  get sidebarWidth(): number | undefined {
    return this.state.sidebarWidth;
  }

  setSidebarWidth(width: number): void {
    this.state.sidebarWidth = width;
    this.persist();
  }

  get sidebarCollapsed(): boolean {
    return this.state.sidebarCollapsed ?? false;
  }

  toggleSidebar(): void {
    this.state.sidebarCollapsed = !this.sidebarCollapsed;
    this.persist();
    this.emit('sidebar-toggled');
  }

  setTerminalPanelOpen(open: boolean): void {
    const project = this.activeProject;
    if (!project) return;
    project.terminalPanelOpen = open;
    this.persist();
    this.emit('terminal-panel-changed');
  }

  setTerminalPanelHeight(height: number): void {
    const project = this.activeProject;
    if (!project) return;
    project.terminalPanelHeight = height;
    this.persist();
  }

  get lastSeenVersion(): string | undefined {
    return this.state.lastSeenVersion;
  }

  setLastSeenVersion(version: string): void {
    this.state.lastSeenVersion = version;
    this.persist();
  }

  getPreservedWorktrees(): PreservedWorktreeRecord[] {
    return this.state.preservedWorktrees ?? [];
  }

  addPreservedWorktree(record: PreservedWorktreeRecord): void {
    if (!this.state.preservedWorktrees) this.state.preservedWorktrees = [];
    // Replace any existing entry with the same sessionId so the latest reason wins.
    this.state.preservedWorktrees = [
      ...this.state.preservedWorktrees.filter(r => r.sessionId !== record.sessionId),
      record,
    ];
    this.persist();
    this.emit('preserved-worktrees-changed');
  }

  removePreservedWorktree(sessionId: string): void {
    if (!this.state.preservedWorktrees) return;
    const before = this.state.preservedWorktrees.length;
    this.state.preservedWorktrees = this.state.preservedWorktrees.filter(
      r => r.sessionId !== sessionId
    );
    if (this.state.preservedWorktrees.length !== before) {
      this.persist();
      this.emit('preserved-worktrees-changed');
    }
  }

  /**
   * Apply a partial patch to a preserved worktree record. Shallow-compares
   * each patch key against the current value and skips persist + emit when
   * nothing would actually change — guards idempotent writes from the
   * lazy conflict-files fetcher against triggering re-render storms.
   * To clear an optional field, pass `undefined` for it.
   */
  updatePreservedWorktree(
    sessionId: string,
    patch: Partial<PreservedWorktreeRecord>,
  ): void {
    if (!this.state.preservedWorktrees) return;
    const idx = this.state.preservedWorktrees.findIndex(r => r.sessionId === sessionId);
    if (idx === -1) return;
    const current = this.state.preservedWorktrees[idx];
    let diff = false;
    for (const key of Object.keys(patch) as (keyof PreservedWorktreeRecord)[]) {
      if (current[key] !== patch[key]) { diff = true; break; }
    }
    if (!diff) return;
    const next = [...this.state.preservedWorktrees];
    next[idx] = { ...current, ...patch };
    this.state.preservedWorktrees = next;
    this.persist();
    this.emit('preserved-worktrees-changed');
  }

  /**
   * Find the preserved worktree record (if any) whose `activeFixSessionId`
   * matches the given session id — i.e. the "parent" record a Fix session
   * is currently working on. Returns undefined if none.
   */
  findPreservedByFixSessionId(fixSessionId: string): PreservedWorktreeRecord | undefined {
    return this.state.preservedWorktrees?.find(
      r => r.activeFixSessionId === fixSessionId,
    );
  }

  get appLaunchCount(): number {
    return this.state.appLaunchCount ?? 0;
  }

  get starPromptDismissed(): boolean {
    return this.state.starPromptDismissed ?? false;
  }

  dismissStarPrompt(): void {
    this.state.starPromptDismissed = true;
    this.persist();
  }

  get preferences(): Preferences {
    return this.state.preferences;
  }

  setPreference<K extends keyof Preferences>(key: K, value: Preferences[K]): void {
    this.state.preferences[key] = value;
    this.persist();
    this.emit('preferences-changed');
  }

  setActiveProject(id: string | null): void {
    this.state.activeProjectId = id;
    const project = this.state.projects.find((p) => p.id === id);
    if (project?.activeSessionId) this.pushNav(project.activeSessionId);
    this.persist();
    this.emit('project-changed');
  }

  addProject(name: string, path: string): ProjectRecord {
    const project: ProjectRecord = {
      id: crypto.randomUUID(),
      name,
      path,
      sessions: [],
      activeSessionId: null,
      layout: { mode: 'swarm', splitPanes: [], splitDirection: 'horizontal' },
    };
    this.state.projects.push(project);
    this.state.activeProjectId = project.id;
    this.persist();
    this.emit('project-added', project);
    this.emit('project-changed');
    return project;
  }

  removeProject(id: string): void {
    const project = this.state.projects.find((p) => p.id === id);
    const sessions = project?.sessions ?? [];
    // Capture deferred worktrees before the project is removed from state
    const deferredWorktrees = (project?.recentlyClosedTabs ?? []).filter(
      (e) => e.session.worktreePath && e.session.worktreeBranch && e.session.worktreeBaseBranch,
    );

    this.state.projects = this.state.projects.filter((p) => p.id !== id);
    if (this.state.activeProjectId === id) {
      this.state.activeProjectId = this.state.projects[0]?.id ?? null;
    }
    this.persist();
    for (const session of sessions) {
      this.emit('session-removed', { projectId: id, sessionId: session.id });
    }
    // Trigger worktree cleanup for deferred closed-tab worktrees.
    // Include projectPath since the project is already removed from state.
    for (const entry of deferredWorktrees) {
      this.emit('session-removed', {
        projectId: id,
        projectPath: project!.path,
        sessionId: entry.session.id,
        worktreePath: entry.session.worktreePath,
        worktreeBranch: entry.session.worktreeBranch,
        worktreeBaseBranch: entry.session.worktreeBaseBranch,
        sessionName: entry.session.name,
        providerId: entry.session.providerId,
      });
    }
    this.emit('project-removed', id);
    this.emit('project-changed');
  }

  addSession(projectId: string, name: string, args?: string, providerId?: ProviderId): SessionRecord | undefined {
    return addSessionImpl(this, projectId, name, args, providerId);
  }

  addPlanSession(projectId: string, name: string): SessionRecord | undefined {
    return addPlanSessionImpl(this, projectId, name);
  }

  addConflictFixSession(record: PreservedWorktreeRecord): SessionRecord | undefined {
    return addConflictFixSessionImpl(this, record);
  }

  addAdoptedWorktreeSession(input: AdoptedWorktreeInput): SessionRecord | undefined {
    return addAdoptedWorktreeSessionImpl(this, input);
  }

  addDiffViewerSession(projectId: string, filePath: string, area: string, worktreePath?: string): SessionRecord | undefined {
    return addDiffViewerSessionImpl(this, projectId, filePath, area, worktreePath);
  }

  addRemoteSession(projectId: string, sessionId: string, hostSessionName: string, shareMode: 'readonly' | 'readwrite'): SessionRecord | undefined {
    return addRemoteSessionImpl(this, projectId, sessionId, hostSessionName, shareMode);
  }

  addBrowserTabSession(projectId: string, url?: string): SessionRecord | undefined {
    return addBrowserTabSessionImpl(this, projectId, url);
  }

  addFileReaderSession(projectId: string, filePath: string, lineNumber?: number): SessionRecord | undefined {
    return addFileReaderSessionImpl(this, projectId, filePath, lineNumber);
  }

  addMcpInspectorSession(projectId: string, name: string): SessionRecord | undefined {
    return addMcpInspectorSessionImpl(this, projectId, name);
  }

  removeSession(projectId: string, sessionId: string): void {
    removeSessionImpl(this, projectId, sessionId);
  }

  getSessionHistory(projectId: string): ArchivedSession[] {
    return getSessionHistoryImpl(this, projectId);
  }

  removeHistoryEntry(projectId: string, archivedSessionId: string): void {
    removeHistoryEntryImpl(this, projectId, archivedSessionId);
  }

  toggleBookmark(projectId: string, archivedSessionId: string): void {
    toggleBookmarkImpl(this, projectId, archivedSessionId);
  }

  clearSessionHistory(projectId: string): void {
    clearSessionHistoryImpl(this, projectId);
  }

  reopenClosedTab(projectId: string): SessionRecord | undefined {
    return reopenClosedTabImpl(this, projectId);
  }

  hasClosedTabs(projectId: string): boolean {
    const project = this.state.projects.find((p) => p.id === projectId);
    return (project?.recentlyClosedTabs?.length ?? 0) > 0;
  }

  resumeFromHistory(projectId: string, archivedSessionId: string): Promise<SessionRecord | undefined> {
    return resumeFromHistoryImpl(this, projectId, archivedSessionId);
  }

  updateHistoryWorktreeMetadata(
    projectId: string,
    cliSessionId: string,
    metadata: {
      worktreeBranch?: string;
      worktreeBaseBranch?: string;
      worktreeTipSha?: string;
      preservedSessionId?: string;
    },
  ): void {
    updateHistoryWorktreeMetadataImpl(this, projectId, cliSessionId, metadata);
  }

  setActiveSession(projectId: string, sessionId: string): void {
    setActiveSessionImpl(this, projectId, sessionId);
  }

  updateSessionCliId(projectId: string, sessionId: string, cliSessionId: string): void {
    updateSessionCliIdImpl(this, projectId, sessionId, cliSessionId);
  }

  /** @deprecated Use updateSessionCliId */
  updateSessionClaudeId(projectId: string, sessionId: string, claudeSessionId: string): void {
    this.updateSessionCliId(projectId, sessionId, claudeSessionId);
  }

  updateSessionWorktree(projectId: string, sessionId: string, worktreePath: string, branch: string, baseBranch: string): void {
    updateSessionWorktreeImpl(this, projectId, sessionId, worktreePath, branch, baseBranch);
  }

  clearSessionWorktree(projectId: string, sessionId: string): void {
    clearSessionWorktreeImpl(this, projectId, sessionId);
  }

  clearClosedTabWorktree(projectId: string, originalSessionId: string): void {
    clearClosedTabWorktreeImpl(this, projectId, originalSessionId);
  }

  removeRecentlyClosedTab(projectId: string, originalSessionId: string): void {
    removeRecentlyClosedTabImpl(this, projectId, originalSessionId);
  }

  hasSession(sessionId: string): boolean {
    return this.state.projects.some((p) => p.sessions.some((s) => s.id === sessionId));
  }

  updateSessionCost(sessionId: string, cost: CostInfo): void {
    updateSessionCostImpl(this, sessionId, cost);
  }

  updateSessionContext(sessionId: string, context: ContextWindowInfo): void {
    updateSessionContextImpl(this, sessionId, context);
  }

  updateSessionBrowserTabUrl(sessionId: string, url: string): void {
    updateSessionBrowserTabUrlImpl(this, sessionId, url);
  }

  setDetectedDevServerUrl(sessionId: string, url: string): void {
    setDetectedDevServerUrlImpl(this, sessionId, url);
  }

  setAssignedDevPort(sessionId: string, port: number): void {
    const session = findSessionByIdImpl(this, sessionId);
    if (!session || session.assignedDevPort === port) return;
    session.assignedDevPort = port;
    this.emit('session-changed');
  }

  renameSession(projectId: string, sessionId: string, name: string, userRenamed?: boolean): void {
    renameSessionImpl(this, projectId, sessionId, name, userRenamed);
  }

  applyDerivedName(sessionId: string, derivedName: string, updatedAt: string): void {
    applyDerivedNameImpl(this, sessionId, derivedName, updatedAt);
  }

  toggleSplit(): void {
    this.toggleSwarm();
  }

  toggleSwarm(): void {
    toggleSwarmImpl(this);
  }

  cycleSession(direction: 1 | -1): void {
    cycleSessionImpl(this, direction);
  }

  gotoSession(index: number): void {
    gotoSessionImpl(this, index);
  }

  removeAllSessions(projectId: string): void {
    removeAllSessionsImpl(this, projectId);
  }

  removeSessionsFromRight(projectId: string, sessionId: string): void {
    removeSessionsFromRightImpl(this, projectId, sessionId);
  }

  removeSessionsFromLeft(projectId: string, sessionId: string): void {
    removeSessionsFromLeftImpl(this, projectId, sessionId);
  }

  removeOtherSessions(projectId: string, sessionId: string): void {
    removeOtherSessionsImpl(this, projectId, sessionId);
  }

  addInsightSnapshot(projectId: string, snapshot: InitialContextSnapshot): void {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return;
    if (!project.insights) project.insights = { initialContextSnapshots: [], dismissed: [] };
    project.insights.initialContextSnapshots.push(snapshot);
    // Cap at 50 snapshots
    if (project.insights.initialContextSnapshots.length > 50) {
      project.insights.initialContextSnapshots = project.insights.initialContextSnapshots.slice(-50);
    }
    this.persist();
    this.emit('insights-changed', projectId);
  }

  dismissInsight(projectId: string, insightId: string): void {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return;
    if (!project.insights) project.insights = { initialContextSnapshots: [], dismissed: [] };
    if (!project.insights.dismissed.includes(insightId)) {
      project.insights.dismissed.push(insightId);
    }
    this.persist();
    this.emit('insights-changed', projectId);
  }

  isInsightDismissed(projectId: string, insightId: string): boolean {
    const project = this.state.projects.find((p) => p.id === projectId);
    return project?.insights?.dismissed.includes(insightId) ?? false;
  }

  setProjectReadiness(projectId: string, result: ReadinessResult): void {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return;
    project.readiness = result;
    this.persist();
    this.emit('readiness-changed', projectId);
  }

  reorderSession(projectId: string, sessionId: string, toIndex: number): void {
    reorderSessionImpl(this, projectId, sessionId, toIndex);
  }
}

/** @internal Test-only: reset all module state */
export function _resetForTesting(): void {
  (appState as any)['state'] = { version: 1, projects: [], activeProjectId: null, preferences: { ...defaultPreferences } };
  (appState as any)['listeners'] = new Map();
  (appState as any)['navHistory'] = [];
  (appState as any)['navIndex'] = -1;
  (appState as any)['navSuppressPush'] = false;
}

export const appState = new AppState();
