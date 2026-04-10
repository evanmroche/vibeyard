import { appState, ProjectRecord } from '../state.js';
import { decidePreservedCloseAction, type PreservedCloseAction } from '../../shared/worktree-preserved.js';
import {
  startMerge as startMergeTracker,
  completeMerge as completeMergeTracker,
} from '../worktree-merge-tracker.js';
import { isUnread, onChange as onUnreadChange } from '../session-unread.js';
import { getStatus as getSessionStatus } from '../session-activity.js';
import {
  createTerminalPane,
  attachToContainer,
  showPane,
  hideAllPanes,
  fitAllVisible,
  setFocused,
  spawnTerminal,
  destroyTerminal,
  getTerminalInstance,
  setAwaitingSetup,
  setTerminalProjectPath,
  updateSessionPaneLabel,
  updateSessionPaneStatus,
} from './terminal-pane.js';
import { getStatus, onChange as onStatusChange } from '../session-activity.js';
import {
  createInspectorPane,
  destroyInspectorPane,
  showInspectorPane,
  hideAllInspectorPanes,
  attachInspectorToContainer,
  getInspectorInstance,
  disconnectInspector,
} from './mcp-inspector.js';
import { isInspectorOpen } from './session-inspector.js';
import {
  createFileViewerPane,
  destroyFileViewerPane,
  showFileViewerPane,
  hideAllFileViewerPanes,
  attachFileViewerToContainer,
  getFileViewerInstance,
} from './file-viewer.js';
import {
  createFileReaderPane,
  destroyFileReaderPane,
  showFileReaderPane,
  hideAllFileReaderPanes,
  attachFileReaderToContainer,
  getFileReaderInstance,
  setFileReaderLine,
} from './file-reader.js';
import {
  getRemoteTerminalInstance,
  destroyRemoteTerminal,
  attachRemoteToContainer,
  showRemotePane,
  hideAllRemotePanes,
} from './remote-terminal-pane.js';
import {
  createBrowserTabPane,
  destroyBrowserTabPane,
  showBrowserTabPane,
  hideAllBrowserTabPanes,
  attachBrowserTabToContainer,
  getBrowserTabInstance,
} from './browser-tab-pane.js';
import { quickNewSession } from './tab-bar.js';

const container = document.getElementById('terminal-container')!;

/** Set the container's layout class while preserving the inspector-open class if active. */
function setContainerClass(cls: string): void {
  const hasInspector = isInspectorOpen();
  container.className = cls;
  if (hasInspector) container.classList.add('inspector-open');
}

export function initSplitLayout(): void {
  appState.on('state-loaded', renderLayout);
  appState.on('project-changed', renderLayout);
  appState.on('session-added', onSessionAdded);
  appState.on('session-removed', onSessionRemoved);
  appState.on('session-changed', renderLayout);
  appState.on('layout-changed', renderLayout);

  onUnreadChange(() => {
    const project = appState.activeProject;
    if (project?.layout.mode === 'swarm') updateSwarmPaneStyles(project);
  });

  // Live-update swarm pane header dots when an agent's activity status flips.
  // The renderSwarmMode loop only fires on layout/session change, so without
  // this subscription dots would freeze between layout re-renders.
  onStatusChange((sessionId, status) => {
    updateSessionPaneStatus(sessionId, status);
  });

  // Refit on window resize
  window.addEventListener('resize', () => {
    requestAnimationFrame(fitAllVisible);
  });

  // Click delegation for swarm mode: clicking a dimmed pane makes it active
  container.addEventListener('mousedown', (e) => {
    const project = appState.activeProject;
    if (!project || project.layout.mode !== 'swarm') return;

    const paneEl = (e.target as HTMLElement).closest('.terminal-pane') as HTMLElement | null;
    if (!paneEl) return;

    const sessionId = paneEl.dataset.sessionId;
    if (sessionId && sessionId !== project.activeSessionId) {
      appState.setActiveSession(project.id, sessionId);
    }
  });
}

async function onSessionAdded(data: unknown): Promise<void> {
  const { projectId, session } = data as { projectId: string; session: { id: string; name: string; type?: string; cliSessionId: string | null; providerId?: string; args?: string; diffFilePath?: string; diffArea?: string; worktreePath?: string; fileReaderPath?: string; fileReaderLine?: number; browserTabUrl?: string } };
  const project = appState.activeProject;
  if (!project) return;

  if (session.type === 'file-reader') {
    createFileReaderPane(session.id, session.fileReaderPath || '', session.fileReaderLine);
    renderLayout();
  } else if (session.type === 'diff-viewer') {
    createFileViewerPane(session.id, session.diffFilePath || '', session.diffArea || '', session.worktreePath);
    renderLayout();
  } else if (session.type === 'mcp-inspector') {
    createInspectorPane(session.id);
    renderLayout();
  } else if (session.type === 'remote-terminal') {
    // Remote terminal pane is created by share-manager before session-added fires
    renderLayout();
  } else if (session.type === 'browser-tab') {
    createBrowserTabPane(session.id, session.browserTabUrl);
    renderLayout();
  } else {
    // CLI session. The terminal pane must be created SYNCHRONOUSLY before any
    // await — `addSession` emits `session-changed` immediately after
    // `session-added`, and the resulting `renderLayout()` call would otherwise
    // race ahead, create the instance itself with `project.path`, and queue a
    // RAF spawn that fires before we resume. Instead we create the instance
    // up front, gate it with `awaitingSetup`, then patch `projectPath` once
    // the worktree is ready.
    const shouldCreateWorktree =
      appState.preferences.worktreePerSession === true
      && !session.worktreePath
      && !session.cliSessionId;

    const initialCwd = session.worktreePath ?? project.path;
    createTerminalPane(
      session.id,
      initialCwd,
      session.cliSessionId,
      !!session.cliSessionId,
      session.args || '',
      (session.providerId as import('../../shared/types').ProviderId) || 'claude',
      project.id,
    );

    if (shouldCreateWorktree) {
      setAwaitingSetup(session.id, true);
      try {
        const result = await window.vibeyard.worktree.create(project.path, session.id, session.name);
        if (result) {
          setTerminalProjectPath(session.id, result.worktreePath);
          appState.updateSessionWorktree(projectId, session.id, result.worktreePath, result.branchName, result.baseBranch);
        }
      } catch (err) {
        console.warn('[worktree] create failed, falling back to project root:', err);
      } finally {
        setAwaitingSetup(session.id, false);
      }
    }

    renderLayout();

    // Spawn after layout is rendered so terminal has dimensions
    requestAnimationFrame(() => {
      spawnTerminal(session.id);
      fitAllVisible();
    });
  }
}

/** Dispatch a PreservedCloseAction to appState so events fire correctly. */
function applyPreservedAction(action: PreservedCloseAction): void {
  switch (action.kind) {
    case 'add':
      appState.addPreservedWorktree(action.record);
      break;
    case 'update':
      appState.updatePreservedWorktree(action.sessionId, action.patch);
      break;
    case 'remove':
      appState.removePreservedWorktree(action.sessionId);
      break;
  }
}

async function onSessionRemoved(data: unknown): Promise<void> {
  const payload = data as {
    projectId: string;
    projectPath?: string;
    sessionId: string;
    worktreePath?: string;
    worktreeBranch?: string;
    worktreeBaseBranch?: string;
    sessionName?: string;
    providerId?: import('../../shared/types').ProviderId;
    evictedClosedTabs?: import('../../shared/types').ClosedTabSnapshot[];
  };
  const { sessionId } = payload;

  // Capture activity status BEFORE destroyTerminal — destroyTerminal calls
  // session-activity.removeSession() which clears it. Used downstream to bail
  // out of the silent auto-commit when the agent was mid-turn.
  const agentWasRunning = getSessionStatus(sessionId) === 'working';

  if (getFileReaderInstance(sessionId)) {
    destroyFileReaderPane(sessionId);
  } else if (getFileViewerInstance(sessionId)) {
    destroyFileViewerPane(sessionId);
  } else if (getInspectorInstance(sessionId)) {
    disconnectInspector(sessionId);
    destroyInspectorPane(sessionId);
  } else if (getRemoteTerminalInstance(sessionId)) {
    destroyRemoteTerminal(sessionId);
  } else if (getBrowserTabInstance(sessionId)) {
    destroyBrowserTabPane(sessionId);
  } else {
    destroyTerminal(sessionId);
  }
  renderLayout();

  // Async worktree cleanup for CLI sessions that had a worktree attached.
  // Surfaced via the topbar merge indicator (worktree-merge-tracker).
  if (payload.worktreePath && payload.worktreeBranch && payload.worktreeBaseBranch) {
    const project = appState.projects.find(p => p.id === payload.projectId);
    const projectPath = project?.path ?? payload.projectPath;
    if (!projectPath) return;
    const sessionName = payload.sessionName ?? 'session';
    // If this closing session is a Fix session for an existing preserved
    // record, reuse the parent's identity across the close so the row
    // updates in place instead of accumulating duplicates.
    const parent = appState.findPreservedByFixSessionId(sessionId);
    startMergeTracker(sessionId, sessionName, payload.worktreeBaseBranch);
    try {
      const result = await window.vibeyard.worktree.close(
        projectPath,
        payload.worktreePath,
        payload.worktreeBranch,
        payload.worktreeBaseBranch,
        sessionName,
        payload.providerId ?? 'claude',
        agentWasRunning,
      );
      const action = decidePreservedCloseAction({
        parent,
        result,
        autoClearOnMerged: appState.preferences.autoClearResolvedConflicts !== false,
        closingSessionId: sessionId,
        closingSessionName: sessionName,
        closingProjectId: payload.projectId,
        worktreeBranch: payload.worktreeBranch,
        worktreeBaseBranch: payload.worktreeBaseBranch,
        worktreePath: payload.worktreePath,
      });
      // Apply BEFORE clearing the in-flight tracker: both fire
      // renderIndicator, this ordering means the first render goes
      // straight to 'preserved' and the second hits the mode-change
      // guard (one DOM rebuild instead of two).
      applyPreservedAction(action);
      completeMergeTracker(sessionId);
      if (result.status === 'merged' && result.reason !== 'no changes') {
        console.info(`[worktree] ${result.reason}`);
        rebaseSiblings(payload.projectId, sessionId, payload.worktreeBaseBranch);
      }
    } catch (err) {
      completeMergeTracker(sessionId);
      console.warn('[worktree] close failed:', err);
    }
  }

  // Clean up worktrees from evicted recently-closed tab snapshots.
  // These are background cleanup — no merge tracker UI. Also update any
  // preserved records tied to evicted Fix sessions so they don't linger.
  if (payload.evictedClosedTabs) {
    const evictProjectPath = appState.projects.find(p => p.id === payload.projectId)?.path ?? payload.projectPath;
    if (evictProjectPath) {
      for (const entry of payload.evictedClosedTabs) {
        const s = entry.session;
        if (s.worktreePath && s.worktreeBranch && s.worktreeBaseBranch) {
          try {
            const result = await window.vibeyard.worktree.close(
              evictProjectPath, s.worktreePath, s.worktreeBranch,
              s.worktreeBaseBranch, s.name, s.providerId ?? 'claude', false,
            );
            const evictParent = appState.findPreservedByFixSessionId(s.id);
            const action = decidePreservedCloseAction({
              parent: evictParent,
              result,
              autoClearOnMerged: appState.preferences.autoClearResolvedConflicts !== false,
              closingSessionId: s.id,
              closingSessionName: s.name,
              closingProjectId: payload.projectId,
              worktreeBranch: s.worktreeBranch,
              worktreeBaseBranch: s.worktreeBaseBranch,
              worktreePath: s.worktreePath,
            });
            applyPreservedAction(action);
          } catch (err) {
            console.warn('[worktree] evicted closed-tab cleanup failed:', err);
          }
        }
      }
    }
  }
}

/**
 * After a session merges into the base branch, rebase all sibling sessions
 * in the same project that share the same base branch. Fire-and-forget —
 * does not block tab close. Sequential to avoid concurrent git operations.
 */
async function rebaseSiblings(
  projectId: string,
  closedSessionId: string,
  baseBranch: string,
): Promise<void> {
  const project = appState.projects.find(p => p.id === projectId);
  if (!project) return;

  const siblings = project.sessions.filter(s =>
    s.id !== closedSessionId
    && s.worktreePath
    && s.worktreeBranch
    && s.worktreeBaseBranch === baseBranch
  );
  if (siblings.length === 0) return;

  for (const sibling of siblings) {
    const { worktreePath, worktreeBranch } = sibling;
    if (!worktreePath || !worktreeBranch) continue; // narrowing for TS
    // Skip sessions with running agents — rebasing under a working agent is unsafe
    if (getSessionStatus(sibling.id) === 'working') {
      console.info(`[worktree] skipping rebase for "${sibling.name}": agent is running`);
      continue;
    }
    try {
      const result = await window.vibeyard.worktree.rebaseSibling(
        worktreePath, worktreeBranch, baseBranch,
      );
      if (result.status === 'rebased') {
        console.info(`[worktree] rebased "${sibling.name}"`);
      } else if (result.status === 'failed') {
        console.warn(`[worktree] rebase failed for "${sibling.name}": ${result.reason}`);
      }
    } catch (err) {
      console.warn(`[worktree] rebase error for "${sibling.name}":`, err);
    }
  }
}

export function renderLayout(): void {
  const project = appState.activeProject;

  if (!project || project.sessions.length === 0) {
    hideAllPanes();
    hideAllInspectorPanes();
    hideAllFileViewerPanes();
    hideAllFileReaderPanes();
    hideAllRemotePanes();
    hideAllBrowserTabPanes();
    setContainerClass('');
    showEmptyState(project);
    return;
  }

  removeEmptyState();
  container.querySelectorAll('.swarm-grid-wrapper').forEach(el => el.remove());
  container.querySelectorAll('.swarm-empty-cell').forEach(el => el.remove());

  // Ensure all sessions have their respective instances
  for (const session of project.sessions) {
    if (session.type === 'file-reader') {
      if (!getFileReaderInstance(session.id)) {
        createFileReaderPane(session.id, session.fileReaderPath || '', session.fileReaderLine);
      }
    } else if (session.type === 'diff-viewer') {
      if (!getFileViewerInstance(session.id)) {
        createFileViewerPane(session.id, session.diffFilePath || '', session.diffArea || '', session.worktreePath);
      }
    } else if (session.type === 'mcp-inspector') {
      if (!getInspectorInstance(session.id)) {
        createInspectorPane(session.id);
      }
    } else if (session.type === 'remote-terminal') {
      // Remote terminal instances are created by share-manager, skip here
    } else if (session.type === 'browser-tab') {
      if (!getBrowserTabInstance(session.id)) {
        createBrowserTabPane(session.id, session.browserTabUrl);
      }
    } else {
      if (!getTerminalInstance(session.id)) {
        createTerminalPane(session.id, session.worktreePath ?? project.path, session.cliSessionId, !!session.cliSessionId, session.args || '', session.providerId || 'claude', project.id);
      }
    }
  }

  hideAllPanes();
  hideAllInspectorPanes();
  hideAllFileViewerPanes();
  hideAllFileReaderPanes();
  hideAllRemotePanes();
  hideAllBrowserTabPanes();

  if (project.layout.mode === 'swarm' && project.layout.splitPanes.length >= 1) {
    renderSwarmMode(project);
  } else if (project.layout.mode === 'split' && project.layout.splitPanes.length > 1) {
    renderSplitMode(project);
  } else {
    renderTabMode(project);
  }

  requestAnimationFrame(fitAllVisible);
}

/** Attach and show a non-CLI session pane. */
function attachNonCliPane(session: { id: string; type?: string; fileReaderLine?: number }, target: HTMLElement, inSplit: boolean): void {
  if (session.type === 'file-reader') {
    attachFileReaderToContainer(session.id, target);
    showFileReaderPane(session.id, inSplit);
    if (session.fileReaderLine) {
      setFileReaderLine(session.id, session.fileReaderLine);
    }
  } else if (session.type === 'diff-viewer') {
    attachFileViewerToContainer(session.id, target);
    showFileViewerPane(session.id, inSplit);
  } else if (session.type === 'mcp-inspector') {
    attachInspectorToContainer(session.id, target);
    showInspectorPane(session.id, inSplit);
  } else if (session.type === 'remote-terminal') {
    attachRemoteToContainer(session.id, target);
    showRemotePane(session.id, inSplit);
  } else if (session.type === 'browser-tab') {
    attachBrowserTabToContainer(session.id, target);
    showBrowserTabPane(session.id, inSplit);
  }
}

function renderTabMode(project: ProjectRecord): void {
  setContainerClass('');
  container.style.gridTemplateColumns = '';
  container.style.gridTemplateRows = '';

  const activeId = project.activeSessionId;
  if (!activeId) return;

  const activeSession = project.sessions.find(s => s.id === activeId);
  if (activeSession?.type && activeSession.type !== 'claude') {
    attachNonCliPane(activeSession, container, false);
    return;
  }

  attachToContainer(activeId, container);
  showPane(activeId, false);

  // Don't steal focus from an active tab rename input
  if (!document.querySelector('#tab-list .tab-name input')) {
    setFocused(activeId);
  }

  const instance = getTerminalInstance(activeId);
  if (instance && !instance.spawned && !instance.exited) {
    requestAnimationFrame(() => {
      spawnTerminal(activeId);
      fitAllVisible();
    });
  }
}

/** Attach, show, and ensure-spawn for each pane in the list. */
function showPanes(project: ProjectRecord, target: HTMLElement = container): void {
  for (const paneId of project.layout.splitPanes) {
    const session = project.sessions.find(s => s.id === paneId);
    if (session?.type && session.type !== 'claude') {
      attachNonCliPane(session, target, true);
      continue;
    }

    attachToContainer(paneId, target);
    showPane(paneId, true);

    const instance = getTerminalInstance(paneId);
    if (instance && !instance.spawned && !instance.exited) {
      requestAnimationFrame(() => spawnTerminal(paneId));
    }
  }
}

function focusActivePane(project: ProjectRecord): void {
  // Don't steal focus from an active tab rename input
  if (document.querySelector('#tab-list .tab-name input')) return;

  if (project.activeSessionId && project.layout.splitPanes.includes(project.activeSessionId)) {
    setFocused(project.activeSessionId);
  } else if (project.layout.splitPanes.length > 0) {
    setFocused(project.layout.splitPanes[0]);
  }
}

function renderSplitMode(project: ProjectRecord): void {
  setContainerClass(`split-${project.layout.splitDirection}`);
  container.style.gridTemplateColumns = '';
  container.style.gridTemplateRows = '';
  showPanes(project);
  focusActivePane(project);
}

function renderSwarmMode(project: ProjectRecord): void {
  const count = project.layout.splitPanes.length;
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);

  const activeSession = project.sessions.find(s => s.id === project.activeSessionId);
  const nonCliSession = (activeSession?.type && activeSession.type !== 'claude')
    ? activeSession
    : [...project.sessions].reverse().find(s => s.type && s.type !== 'claude');

  const hasInspector = isInspectorOpen();

  setContainerClass('swarm-mode');

  const needsWrapper = nonCliSession || hasInspector;

  if (needsWrapper) {
    const colParts: string[] = ['1fr'];
    if (nonCliSession) colParts.push('1fr');
    if (hasInspector) colParts.push('var(--inspector-width, 350px)');

    container.style.gridTemplateColumns = colParts.join(' ');
    container.style.gridTemplateRows = '1fr';

    const gridWrapper = document.createElement('div');
    gridWrapper.className = 'swarm-grid-wrapper';
    gridWrapper.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    gridWrapper.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
    container.appendChild(gridWrapper);

    showPanes(project, gridWrapper);
    appendEmptyCells(cols * rows - count, gridWrapper);

    if (nonCliSession) {
      attachNonCliPane(nonCliSession, container, true);
    }

    if (hasInspector) {
      const inspectorEl = container.querySelector('#session-inspector');
      if (inspectorEl) {
        container.appendChild(inspectorEl);
      }
    }
  } else {
    container.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    container.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
    showPanes(project);
    appendEmptyCells(cols * rows - count, container);
  }

  // Populate swarm pane headers (dot + name) for every CLI session in the grid.
  // Header element exists on every terminal pane but is CSS-hidden outside swarm.
  for (const paneId of project.layout.splitPanes) {
    const session = project.sessions.find((s) => s.id === paneId);
    if (!session) continue;
    updateSessionPaneLabel(paneId, session.name);
    updateSessionPaneStatus(paneId, getStatus(paneId));
  }

  updateSwarmPaneStyles(project);
  focusActivePane(project);
}

function appendEmptyCells(count: number, target: HTMLElement): void {
  for (let i = 0; i < count; i++) {
    const cell = document.createElement('div');
    cell.className = 'swarm-empty-cell';

    const btn = document.createElement('button');
    btn.className = 'swarm-empty-add-btn';
    btn.textContent = '+';
    btn.title = 'New session';
    btn.addEventListener('click', () => quickNewSession());

    cell.appendChild(btn);
    target.appendChild(cell);
  }
}

function updateSwarmPaneStyles(project: ProjectRecord): void {
  for (const paneId of project.layout.splitPanes) {
    const instance = getTerminalInstance(paneId);
    if (instance) {
      const isActive = paneId === project.activeSessionId;
      instance.element.classList.toggle('swarm-dimmed', !isActive);
      instance.element.classList.toggle('swarm-unread', !isActive && isUnread(paneId));
    }
  }
}

function showEmptyState(project: ProjectRecord | undefined): void {
  removeEmptyState();
  const el = document.createElement('div');
  el.className = 'empty-state';
  if (!project) {
    el.innerHTML = `
      <div>No project selected</div>
      <div class="hint">Create a project with the + button in the sidebar</div>
    `;
  } else {
    el.innerHTML = `
      <div>No sessions in "${project.name}"</div>
      <div class="hint">Create a session with the + button in the tab bar</div>
    `;
  }
  container.appendChild(el);
}

function removeEmptyState(): void {
  container.querySelector('.empty-state')?.remove();
}
