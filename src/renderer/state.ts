import type { VibeyardApi } from './types.js';
import type {
  SessionRecord,
  ProjectRecord,
  SessionGroup,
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
  MAX_SESSION_NAME_LENGTH,
  type EventType,
  type EventCallback,
} from './state/defaults.js';
import { migrateLoadedState, restoreSessionRuntime } from './state/migrations.js';
import {
  addSessionImpl,
  addPlanSessionImpl,
  addConflictFixSessionImpl,
  addDiffViewerSessionImpl,
  addRemoteSessionImpl,
  addBrowserTabSessionImpl,
  addFileReaderSessionImpl,
  addMcpInspectorSessionImpl,
  resumeFromHistoryImpl,
} from './state/sessions.js';
import {
  removeSessionImpl,
  removeAllSessionsImpl,
  removeSessionsFromRightImpl,
  removeSessionsFromLeftImpl,
  removeOtherSessionsImpl,
  setActiveSessionImpl,
  updateSessionCliIdImpl,
  updateSessionWorktreeImpl,
  updateSessionCostImpl,
  updateSessionContextImpl,
  updateSessionBrowserTabUrlImpl,
  renameSessionImpl,
} from './state/session-removal.js';
import {
  getSessionHistoryImpl,
  removeHistoryEntryImpl,
  toggleBookmarkImpl,
  clearSessionHistoryImpl,
} from './state/session-history.js';
import {
  toggleSwarmImpl,
  cycleSessionImpl,
  gotoSessionImpl,
  reorderSessionImpl,
} from './state/layout.js';
import {
  createDefaultGroup,
  getActiveGroup,
  findGroupBySession,
  applyActiveGroupChange,
  rebuildActiveSplitPanes,
  deriveGroupName,
} from './state/groups.js';

export type { SessionRecord, ProjectRecord, SessionGroup, Preferences, PersistedState, ArchivedSession } from '../shared/types.js';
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

  /**
   * Return the currently active group for the given project (or active project
   * if omitted). Falls back to the first group if `activeGroupId` is stale.
   */
  getActiveGroup(projectId?: string): SessionGroup | undefined {
    const project = projectId
      ? this.state.projects.find((p) => p.id === projectId)
      : this.activeProject;
    if (!project || !project.groups || project.groups.length === 0) return undefined;
    return getActiveGroup(project);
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
    // Create the project first so it consumes the first UUID from the
    // crypto sequence (important for deterministic test ordering).
    const project: ProjectRecord = {
      id: crypto.randomUUID(),
      name,
      path,
      sessions: [],
      activeSessionId: null,
      layout: { mode: 'swarm', splitPanes: [], splitDirection: 'horizontal' },
      groups: [],
      activeGroupId: '',
    };
    const defaultGroup = createDefaultGroup('swarm');
    project.groups.push(defaultGroup);
    project.activeGroupId = defaultGroup.id;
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

    this.state.projects = this.state.projects.filter((p) => p.id !== id);
    if (this.state.activeProjectId === id) {
      this.state.activeProjectId = this.state.projects[0]?.id ?? null;
    }
    this.persist();
    for (const session of sessions) {
      this.emit('session-removed', { projectId: id, sessionId: session.id });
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

  resumeFromHistory(projectId: string, archivedSessionId: string): SessionRecord | undefined {
    return resumeFromHistoryImpl(this, projectId, archivedSessionId);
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

  renameSession(projectId: string, sessionId: string, name: string, userRenamed?: boolean): void {
    renameSessionImpl(this, projectId, sessionId, name, userRenamed);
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

  // --- Tab groups (workspaces) ---

  /** Derive the display name for a group (user override wins, else derived from contents). */
  deriveGroupName(projectId: string, groupId: string): string {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return '';
    const group = project.groups.find((g) => g.id === groupId);
    if (!group) return '';
    return deriveGroupName(group, project.sessions);
  }

  /** Create a new empty group in the project and switch to it. */
  addGroup(projectId: string): SessionGroup | undefined {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return undefined;
    const group = createDefaultGroup();
    project.groups.push(group);
    // Switch into the new (empty) group
    applyActiveGroupChange(project, group.id);
    this.persist();
    this.emit('group-added', { projectId, groupId: group.id });
    this.emit('active-group-changed', { projectId, groupId: group.id });
    this.emit('layout-changed');
    this.emit('session-changed');
    return group;
  }

  /** Switch the active group for a project. */
  setActiveGroup(projectId: string, groupId: string): void {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return;
    if (project.activeGroupId === groupId) return;
    if (!project.groups.some((g) => g.id === groupId)) return;
    applyActiveGroupChange(project, groupId);
    if (project.activeSessionId) this.pushNav(project.activeSessionId);
    this.persist();
    this.emit('active-group-changed', { projectId, groupId });
    this.emit('layout-changed');
    this.emit('session-changed');
  }

  /**
   * Remove a group. Refuses if it's the only group. Closes every session
   * contained in the group via `removeSession`. Callers should confirm with
   * the user before invoking on a non-empty group.
   */
  removeGroup(projectId: string, groupId: string): void {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return;
    if (project.groups.length <= 1) return;
    const group = project.groups.find((g) => g.id === groupId);
    if (!group) return;

    // Switch off the target group BEFORE closing sessions so removeSession
    // doesn't mutate the being-deleted group's activeSessionId mirror.
    const wasActive = project.activeGroupId === groupId;
    if (wasActive) {
      const nextGroup = project.groups.find((g) => g.id !== groupId)!;
      applyActiveGroupChange(project, nextGroup.id);
    }

    for (const sid of [...group.sessionIds]) {
      this.removeSession(projectId, sid);
    }

    project.groups = project.groups.filter((g) => g.id !== groupId);
    this.persist();
    this.emit('group-removed', { projectId, groupId });
    if (wasActive) {
      this.emit('active-group-changed', { projectId, groupId: project.activeGroupId });
      this.emit('layout-changed');
      this.emit('session-changed');
    }
  }

  /** Set the user-override name on a group (empty string clears it). */
  renameGroup(projectId: string, groupId: string, name: string): void {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return;
    const group = project.groups.find((g) => g.id === groupId);
    if (!group) return;
    const trimmed = name.trim();
    if (trimmed) {
      group.name = trimmed.slice(0, MAX_SESSION_NAME_LENGTH);
    } else {
      delete group.name;
    }
    this.persist();
    this.emit('group-renamed', { projectId, groupId });
  }

  /** Move a session from its current group into a different group. */
  moveSessionToGroup(projectId: string, sessionId: string, targetGroupId: string): void {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return;
    const sourceGroup = findGroupBySession(project, sessionId);
    const targetGroup = project.groups.find((g) => g.id === targetGroupId);
    if (!sourceGroup || !targetGroup || sourceGroup.id === targetGroup.id) return;

    sourceGroup.sessionIds = sourceGroup.sessionIds.filter((id) => id !== sessionId);
    if (sourceGroup.activeSessionId === sessionId) {
      sourceGroup.activeSessionId = sourceGroup.sessionIds[sourceGroup.sessionIds.length - 1] ?? null;
    }
    if (!targetGroup.sessionIds.includes(sessionId)) {
      targetGroup.sessionIds.push(sessionId);
    }
    targetGroup.activeSessionId = sessionId;

    // Keep project-level fields in sync with whichever group is currently active.
    if (project.activeGroupId === sourceGroup.id) {
      project.activeSessionId = sourceGroup.activeSessionId;
      rebuildActiveSplitPanes(project);
    } else if (project.activeGroupId === targetGroup.id) {
      project.activeSessionId = sessionId;
      rebuildActiveSplitPanes(project);
    }

    this.persist();
    this.emit('session-moved', { projectId, sessionId, sourceGroupId: sourceGroup.id, targetGroupId });
    this.emit('layout-changed');
    this.emit('session-changed');
  }

  /** Move a session into a newly-created group and activate the new group. */
  moveSessionToNewGroup(projectId: string, sessionId: string): void {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) return;
    const sourceGroup = findGroupBySession(project, sessionId);
    if (!sourceGroup) return;
    // Refuse if moving would leave the only group empty.
    if (project.groups.length === 1 && sourceGroup.sessionIds.length <= 1) return;

    const newGroup = createDefaultGroup();
    project.groups.push(newGroup);
    this.emit('group-added', { projectId, groupId: newGroup.id });

    this.moveSessionToGroup(projectId, sessionId, newGroup.id);
    this.setActiveGroup(projectId, newGroup.id);
  }

  /** Cycle the active group by direction (+1 or -1). Wraps around. */
  cycleGroup(direction: 1 | -1): void {
    const project = this.activeProject;
    if (!project || project.groups.length < 2) return;
    const idx = project.groups.findIndex((g) => g.id === project.activeGroupId);
    const next = (idx + direction + project.groups.length) % project.groups.length;
    this.setActiveGroup(project.id, project.groups[next].id);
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
