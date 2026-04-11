import { appState, MAX_SESSION_NAME_LENGTH, type ProjectRecord, type SessionRecord } from '../state.js';
import type { ProviderId, GitWorktree } from '../../shared/types.js';
import { showModal, closeModal, setModalError, FieldDef } from './modal.js';
import { onChange as onStatusChange, getStatus, type SessionStatus } from '../session-activity.js';
import { onChange as onGitStatusChange, getGitStatus, getActiveGitPath, refreshGitStatus, type GitStatus } from '../git-status.js';

import { isUnread, onChange as onUnreadChange } from '../session-unread.js';
import { showHelpDialog } from './help-dialog.js';
import { showShareDialog } from './share-dialog.js';
import { showJoinDialog } from './join-dialog.js';
import { isSharing } from '../sharing/peer-host.js';
import { endShare, onShareChange } from '../sharing/share-manager.js';
import { openInspector, isInspectorOpen, getInspectedSessionId, closeInspector } from './session-inspector.js';
import { loadProviderAvailability, hasMultipleAvailableProviders, getProviderAvailabilitySnapshot, getProviderCapabilities } from '../provider-availability.js';
import { initWorktreeMergeIndicator } from './worktree-merge-indicator.js';
import { performManualMerge } from '../worktree-merge-actions.js';
import { getDisplayName } from '../../shared/session-display.js';
import { isBrowserViewActive, toggleBrowserView } from './embedded-browser-view.js';
import { formatSyncResult } from '../../shared/git-sync-result.js';

/**
 * Given a pointer event target inside the tab list, returns the session id
 * of the tab that should be activated, or null if the event should be
 * ignored (hit the close button, hit the dev-server badge, hit the rename
 * input, or missed all tabs).
 */
export function tabIdFromEventTarget(target: Element): string | null {
  if (target.closest('.tab-close')) return null;
  if (target.closest('.tab-dev-server-badge')) return null;
  if (target.closest('.tab-name input')) return null;
  const tab = target.closest<HTMLElement>('.tab-item');
  if (!tab) return null;
  return tab.dataset.sessionId ?? null;
}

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
    'btn-sync-repo': items?.syncRepo ?? true,
    'btn-help': items?.help ?? true,
    'btn-usage-stats': items?.usageStats ?? true,
    'btn-toggle-terminal': items?.toggleTerminal ?? true,
    'btn-add-mcp-inspector': items?.mcpInspector ?? true,
    'btn-toggle-swarm': items?.toggleSwarm ?? true,
    'btn-add-session': items?.newSession ?? true,
  };
}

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

const tabListEl = document.getElementById('tab-list')!;
const gitStatusEl = document.getElementById('git-status')!;
const btnAddSession = document.getElementById('btn-add-session')!;
const btnAddMcpInspector = document.getElementById('btn-add-mcp-inspector')!;
const btnToggleSwarm = document.getElementById('btn-toggle-swarm')!;
const btnHelp = document.getElementById('btn-help')!;
const btnSyncRepo = document.getElementById('btn-sync-repo') as HTMLButtonElement;

let activeContextMenu: HTMLElement | null = null;
const prevStatus = new Map<string, SessionStatus>();

function buildTooltip(status: SessionStatus, cliSessionId?: string): string {
  const statusLine = `Status: ${status}`;
  return cliSessionId ? `${statusLine}\nSession: ${cliSessionId}` : statusLine;
}

export function initTabBar(): void {
  btnAddSession.addEventListener('click', () => quickNewSession());
  btnAddSession.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showAddSessionContextMenu(e.clientX, e.clientY);
  });
  btnAddMcpInspector.addEventListener('click', promptNewMcpInspector);
  btnToggleSwarm.addEventListener('click', () => appState.toggleSwarm());
  btnHelp.addEventListener('click', () => showHelpDialog());
  btnSyncRepo.addEventListener('click', () => syncActiveProjectRepo());
  gitStatusEl.addEventListener('click', (e) => showBranchContextMenu(e));

  // Delegated tab switching. Uses `pointerdown` on the persistent #tab-list
  // container instead of a per-tab `click` listener so that:
  //   (1) HTML5 drag-and-drop can't suppress the event — `draggable=true`
  //       tabs swallow `click` whenever the cursor moves a few pixels during
  //       press/release (common on trackpads), which was the main cause of
  //       "sometimes clicking a tab doesn't switch".
  //   (2) A background re-render that rebuilds the tab DOM between mousedown
  //       and mouseup can't orphan the handler — the listener lives on the
  //       parent, which is never destroyed.
  tabListEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const sessionId = tabIdFromEventTarget(e.target as Element);
    if (!sessionId) return;
    const project = appState.activeProject;
    if (!project || sessionId === project.activeSessionId) return;
    appState.setActiveSession(project.id, sessionId);
  });

  initWorktreeMergeIndicator();

  // Icons only distinguish providers when multiple are installed
  loadProviderAvailability().then(() => {
    if (hasMultipleAvailableProviders()) render();
  }).catch(() => {});

  appState.on('state-loaded', render);
  appState.on('project-changed', render);
  appState.on('session-added', render);
  appState.on('session-removed', (data?: unknown) => {
    const d = data as { sessionId?: string } | undefined;
    if (d?.sessionId) {
      prevStatus.delete(d.sessionId);
    }
    render();
  });
  appState.on('session-changed', () => {
    render();
    // Re-render the top-bar git indicator so the branch label reflects the
    // newly-active session's worktree immediately (a fresh poll follows
    // asynchronously and will update counts once it returns).
    renderGitStatus();
  });
  appState.on('layout-changed', render);
  onShareChange(render);

  onStatusChange((sessionId, status) => {
    const prev = prevStatus.get(sessionId);
    prevStatus.set(sessionId, status);

    const dot = tabListEl.querySelector(`.tab-item[data-session-id="${sessionId}"] .tab-status`) as HTMLElement | null;
    if (dot) {
      dot.className = `tab-status ${status}`;
    }
    const tab = tabListEl.querySelector(`.tab-item[data-session-id="${sessionId}"]`) as HTMLElement | null;
    if (tab) {
      const session = appState.activeProject?.sessions.find(s => s.id === sessionId);
      tab.title = buildTooltip(status, session?.cliSessionId);
    }

  });

  onUnreadChange(render);

  onGitStatusChange((projectId) => {
    if (projectId === appState.activeProjectId) renderGitStatus();
  });
  appState.on('project-changed', renderGitStatus);

  document.addEventListener('click', hideTabContextMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTabContextMenu(); });

  // Apply topbar visibility on init and whenever prefs change.
  applyTopbarVisibility();
  appState.on('preferences-changed', applyTopbarVisibility);
  // Re-render git status when prefs change so re-enabling Git Status repaints
  // the branch indicator immediately instead of waiting for the next git poll.
  appState.on('preferences-changed', renderGitStatus);

  render();
}

function startRename(tab: HTMLElement, project: ProjectRecord, session: SessionRecord): void {
  const nameSpan = tab.querySelector('.tab-name') as HTMLElement;
  if (nameSpan.querySelector('input')) return;

  const input = document.createElement('input');
  input.maxLength = MAX_SESSION_NAME_LENGTH;
  input.value = getDisplayName(session);
  nameSpan.textContent = '';
  nameSpan.appendChild(input);
  input.select();

  let committed = false;
  const commit = () => {
    if (committed) return;
    committed = true;
    const newName = input.value.trim();
    input.remove();
    if (newName && newName !== getDisplayName(session)) {
      appState.renameSession(project.id, session.id, newName, true);
    } else {
      render();
    }
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      committed = true;
      input.remove();
      render();
    }
  });

  input.addEventListener('blur', commit);
}

function showTabContextMenu(x: number, y: number, project: ProjectRecord, session: SessionRecord, tab: HTMLElement): void {
  hideTabContextMenu();

  const menu = document.createElement('div');
  menu.className = 'tab-context-menu';
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  const renameItem = document.createElement('div');
  renameItem.className = 'tab-context-menu-item';
  renameItem.textContent = 'Rename';
  renameItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideTabContextMenu();
    startRename(tab, project, session);
  });

  const closeItem = document.createElement('div');
  closeItem.className = 'tab-context-menu-item';
  closeItem.textContent = 'Close';
  closeItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideTabContextMenu();
    appState.removeSession(project.id, session.id);
  });

  const sessionIdx = project.sessions.findIndex((s) => s.id === session.id);
  const totalSessions = project.sessions.length;

  const separator = document.createElement('div');
  separator.className = 'tab-context-menu-separator';

  const closeAllItem = document.createElement('div');
  closeAllItem.className = 'tab-context-menu-item';
  closeAllItem.textContent = 'Close All';
  closeAllItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideTabContextMenu();
    appState.removeAllSessions(project.id);
  });

  const closeOthersItem = document.createElement('div');
  closeOthersItem.className = 'tab-context-menu-item' + (totalSessions <= 1 ? ' disabled' : '');
  closeOthersItem.textContent = 'Close Others';
  if (totalSessions > 1) {
    closeOthersItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTabContextMenu();
      appState.removeOtherSessions(project.id, session.id);
    });
  }

  const closeRightItem = document.createElement('div');
  closeRightItem.className = 'tab-context-menu-item' + (sessionIdx >= totalSessions - 1 ? ' disabled' : '');
  closeRightItem.textContent = 'Close to the Right';
  if (sessionIdx < totalSessions - 1) {
    closeRightItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTabContextMenu();
      appState.removeSessionsFromRight(project.id, session.id);
    });
  }

  const closeLeftItem = document.createElement('div');
  closeLeftItem.className = 'tab-context-menu-item' + (sessionIdx <= 0 ? ' disabled' : '');
  closeLeftItem.textContent = 'Close to the Left';
  if (sessionIdx > 0) {
    closeLeftItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTabContextMenu();
      appState.removeSessionsFromLeft(project.id, session.id);
    });
  }

  const moveLeftItem = document.createElement('div');
  moveLeftItem.className = 'tab-context-menu-item' + (sessionIdx <= 0 ? ' disabled' : '');
  moveLeftItem.textContent = 'Move Left';
  if (sessionIdx > 0) {
    moveLeftItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTabContextMenu();
      appState.reorderSession(project.id, session.id, sessionIdx - 1);
    });
  }

  const moveRightItem = document.createElement('div');
  moveRightItem.className = 'tab-context-menu-item' + (sessionIdx >= totalSessions - 1 ? ' disabled' : '');
  moveRightItem.textContent = 'Move Right';
  if (sessionIdx < totalSessions - 1) {
    moveRightItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTabContextMenu();
      appState.reorderSession(project.id, session.id, sessionIdx + 1);
    });
  }

  // Share menu items — only for CLI sessions (not special types)
  const isCliSession = !session.type || session.type === 'claude';
  const isRemote = session.type === 'remote-terminal';
  const providerCapabilities = getProviderCapabilities(session.providerId || 'claude');
  const canInspect = isCliSession && providerCapabilities?.hookStatus !== false;
  const currentlySharing = isSharing(session.id);

  const shareSeparator = document.createElement('div');
  shareSeparator.className = 'tab-context-menu-separator';

  const shareItem = document.createElement('div');
  shareItem.className = 'tab-context-menu-item' + (!isCliSession || currentlySharing ? ' disabled' : '');
  shareItem.textContent = 'Share Session\u2026';
  if (isCliSession && !currentlySharing) {
    shareItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTabContextMenu();
      showShareDialog(session.id);
    });
  }

  const stopShareItem = document.createElement('div');
  stopShareItem.className = 'tab-context-menu-item' + (!currentlySharing ? ' disabled' : '');
  stopShareItem.textContent = 'Stop Sharing';
  if (currentlySharing) {
    stopShareItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTabContextMenu();
      endShare(session.id);
    });
  }

  menu.appendChild(renameItem);
  menu.appendChild(moveLeftItem);
  menu.appendChild(moveRightItem);

  if (appState.preferences.debugMode) {
    const sessionSeparator = document.createElement('div');
    sessionSeparator.className = 'tab-context-menu-separator';

    const cliSessionId = session.cliSessionId;
    const hasCliSession = !!cliSessionId;

    const copySessionIdItem = document.createElement('div');
    copySessionIdItem.className = 'tab-context-menu-item' + (!hasCliSession ? ' disabled' : '');
    copySessionIdItem.textContent = 'Copy CLI Session ID';
    if (hasCliSession) {
      copySessionIdItem.addEventListener('click', (e) => {
        e.stopPropagation();
        hideTabContextMenu();
        navigator.clipboard.writeText(cliSessionId);
      });
    }

    const copyInternalIdItem = document.createElement('div');
    copyInternalIdItem.className = 'tab-context-menu-item';
    copyInternalIdItem.textContent = 'Copy Internal ID';
    copyInternalIdItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTabContextMenu();
      navigator.clipboard.writeText(session.id);
    });

    menu.appendChild(sessionSeparator);
    menu.appendChild(copyInternalIdItem);
    menu.appendChild(copySessionIdItem);
  }

  // Inspect item — only for CLI sessions
  const inspectItem = document.createElement('div');
  const isCurrentlyInspecting = isInspectorOpen() && getInspectedSessionId() === session.id;
  inspectItem.className = 'tab-context-menu-item' + (!canInspect ? ' disabled' : '');
  inspectItem.textContent = isCurrentlyInspecting ? 'Close Inspector' : 'Inspect';
  if (canInspect) {
    inspectItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTabContextMenu();
      if (isCurrentlyInspecting) {
        closeInspector();
      } else {
        openInspector(session.id);
      }
    });
  }

  // Merge worktree now — only shown when the session has an attached worktree.
  // Runs the same merge path the topbar indicator uses. On success, the tab
  // stays open but its terminal is still rooted at the now-pruned worktree
  // path — the user is asked to restart the tab via an in-pane banner.
  const hasWorktree = !!(session.worktreePath && session.worktreeBranch && session.worktreeBaseBranch);
  const mergeWorktreeItem = document.createElement('div');
  mergeWorktreeItem.className = 'tab-context-menu-item';
  mergeWorktreeItem.textContent = 'Merge worktree now';
  mergeWorktreeItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideTabContextMenu();
    if (!session.worktreePath || !session.worktreeBranch || !session.worktreeBaseBranch) return;
    const agentWasRunning = getStatus(session.id) === 'working';
    void performManualMerge({
      projectId: project.id,
      projectPath: project.path,
      sessionId: session.id,
      cliSessionId: session.cliSessionId ?? null,
      sessionName: getDisplayName(session),
      providerId: session.providerId ?? 'claude',
      worktreePath: session.worktreePath,
      worktreeBranch: session.worktreeBranch,
      worktreeBaseBranch: session.worktreeBaseBranch,
      agentWasRunning,
      source: 'context-menu',
    });
  });

  const moveSeparator = document.createElement('div');
  moveSeparator.className = 'tab-context-menu-separator';
  menu.appendChild(moveSeparator);
  if (isCliSession || isRemote) {
    menu.appendChild(shareSeparator);
    if (!currentlySharing) menu.appendChild(shareItem);
    if (currentlySharing) menu.appendChild(stopShareItem);
  }
  if (canInspect) {
    const inspectSeparator = document.createElement('div');
    inspectSeparator.className = 'tab-context-menu-separator';
    menu.appendChild(inspectSeparator);
    menu.appendChild(inspectItem);
  }
  if (hasWorktree) {
    const worktreeSeparator = document.createElement('div');
    worktreeSeparator.className = 'tab-context-menu-separator';
    menu.appendChild(worktreeSeparator);
    menu.appendChild(mergeWorktreeItem);
  }
  menu.appendChild(closeItem);
  menu.appendChild(separator);
  menu.appendChild(closeAllItem);
  menu.appendChild(closeOthersItem);
  menu.appendChild(closeRightItem);
  menu.appendChild(closeLeftItem);
  document.body.appendChild(menu);
  activeContextMenu = menu;

  // Adjust if menu goes off-screen
  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = `${window.innerWidth - rect.width - 4}px`;
  if (rect.bottom > window.innerHeight) menu.style.top = `${window.innerHeight - rect.height - 4}px`;
}

function hideTabContextMenu(): void {
  if (activeContextMenu) {
    activeContextMenu.remove();
    activeContextMenu = null;
  }
}

function devServerBadgeHtml(url: string, active: boolean): string {
  const title = active ? 'Show terminal' : `Show embedded browser (${esc(url)})`;
  return `<button class="tab-dev-server-badge${active ? ' active' : ''}" type="button" title="${title}" aria-label="Toggle embedded browser view" aria-pressed="${active}">🌐</button>`;
}

function render(): void {
  if (tabListEl.querySelector('.tab-name input')) return;
  tabListEl.innerHTML = '';
  const project = appState.activeProject;
  if (!project) return;

  for (const session of project.sessions) {
    if (session.hiddenFromTabBar) continue;
    const tab = document.createElement('div');
    const isActive = session.id === project.activeSessionId;
    const unread = !isActive && isUnread(session.id);
    const isMcp = session.type === 'mcp-inspector';
    const isDiff = session.type === 'diff-viewer';
    const isFileReader = session.type === 'file-reader';
    const isRemoteTab = session.type === 'remote-terminal';
    const isBrowserTab = session.type === 'browser-tab';
    const isSpecial = isMcp || isDiff || isFileReader || isRemoteTab || isBrowserTab;
    const sharing = isSharing(session.id);
    tab.className = 'tab-item' + (isActive ? ' active' : '') + (unread ? ' unread' : '') + (sharing ? ' tab-sharing' : '') + (isRemoteTab ? ' tab-remote' : '');
    tab.dataset.sessionId = session.id;
    tab.draggable = true;
    const displayName = getDisplayName(session);
    const baseTitle = isDiff ? `Diff: ${session.diffFilePath || displayName}` : isMcp ? `MCP Inspector` : isFileReader ? `File: ${session.fileReaderPath || displayName}` : isRemoteTab ? `Remote: ${session.remoteHostName || displayName}` : isBrowserTab ? `Browser: ${session.browserTabUrl || 'New Tab'}` : buildTooltip(getStatus(session.id), session.cliSessionId);
    tab.title = !isSpecial && session.assignedDevPort && !session.detectedDevServerUrl
      ? `${baseTitle} · PORT=${session.assignedDevPort}`
      : baseTitle;
    const providerId = session.providerId || 'claude';
    const providerIcon = hasMultipleAvailableProviders() ? `<img class="tab-provider-icon" src="assets/providers/${providerId}.png" alt="${providerId}" onerror="this.style.display='none'"> ` : '';
    const namePrefix = isDiff ? '<span class="tab-diff-badge">DIFF</span> ' : isMcp ? '<span class="tab-mcp-badge">MCP</span> ' : isFileReader ? '<span class="tab-file-badge">FILE</span> ' : isRemoteTab ? '<span class="tab-remote-badge">P2P</span> ' : isBrowserTab ? '<span class="tab-browser-badge">WEB</span> ' : !isSpecial ? providerIcon : '';
    const shareIndicator = sharing ? '<span class="tab-share-indicator" title="Sharing"></span>' : '';
    const statusDot = isSpecial ? '' : `<span class="tab-status ${getStatus(session.id)}"></span>`;
    const showDevServerBadge = !isSpecial && !!session.detectedDevServerUrl;
    const devServerBadge = showDevServerBadge
      ? devServerBadgeHtml(session.detectedDevServerUrl!, isBrowserViewActive(session.id))
      : '';
    tab.innerHTML = `
      ${statusDot}
      <span class="tab-name">${namePrefix}${esc(displayName)}</span>
      ${shareIndicator}
      ${devServerBadge}
      <span class="tab-close" title="Close session">&times;</span>
    `;

    // Tab switching is handled by a delegated `pointerdown` listener on
    // #tab-list in initTabBar() — see the comment there for rationale.

    // Middle-click to close
    tab.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        appState.removeSession(project.id, session.id);
      }
    });

    // Double-click to rename
    tab.addEventListener('dblclick', () => startRename(tab, project, session));

    // Right-click context menu
    tab.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showTabContextMenu(e.clientX, e.clientY, project, session, tab);
    });

    // Close button
    tab.querySelector('.tab-close')!.addEventListener('click', () => {
      appState.removeSession(project.id, session.id);
    });

    // Dev-server badge: toggle the embedded browser view in-place. The
    // delegated tab-switch listener ignores this element via
    // tabIdFromEventTarget, so clicking here doesn't also activate the tab.
    tab.querySelector('.tab-dev-server-badge')?.addEventListener('click', () => {
      toggleBrowserView(project.id, session.id);
    });

    tab.addEventListener('dragstart', (e) => {
      e.dataTransfer!.effectAllowed = 'move';
      e.dataTransfer!.setData('text/plain', session.id);
      tab.classList.add('dragging');
    });

    tab.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'move';
      // Determine left/right half
      const rect = tab.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      tab.classList.remove('drag-over-left', 'drag-over-right');
      if (e.clientX < midX) {
        tab.classList.add('drag-over-left');
      } else {
        tab.classList.add('drag-over-right');
      }
    });

    tab.addEventListener('dragleave', () => {
      tab.classList.remove('drag-over-left', 'drag-over-right');
    });

    tab.addEventListener('drop', (e) => {
      e.preventDefault();
      tab.classList.remove('drag-over-left', 'drag-over-right');
      const draggedId = e.dataTransfer!.getData('text/plain');
      if (!draggedId || draggedId === session.id) return;

      const ids = project.sessions.map((s) => s.id);
      const rect = tab.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      let targetIndex = ids.indexOf(session.id);
      if (e.clientX >= midX) targetIndex++;
      // Removing the dragged item shifts later indices by 1.
      const fromIndex = ids.indexOf(draggedId);
      if (fromIndex < targetIndex) targetIndex--;

      appState.reorderSession(project.id, draggedId, targetIndex);
    });

    tab.addEventListener('dragend', () => {
      tab.classList.remove('dragging');
      // Clean up all drag indicators
      tabListEl.querySelectorAll('.drag-over-left, .drag-over-right').forEach(el => {
        el.classList.remove('drag-over-left', 'drag-over-right');
      });
    });

    tabListEl.appendChild(tab);
  }

  // Update swarm toggle button visual
  btnToggleSwarm.style.color = project.layout.mode === 'swarm' ? 'var(--accent)' : '';
}

const DEFAULT_SYNC_TITLE = 'Sync repo (fetch + push current branch)';
const SYNC_FEEDBACK_RESET_MS = 5000;

type SyncFeedbackClass = 'syncing' | 'success' | 'error';

const syncButtonState: {
  inFlight: boolean;
  resetTimer: number | null;
} = { inFlight: false, resetTimer: null };

function setSyncFeedback(cls: SyncFeedbackClass | null, title: string): void {
  btnSyncRepo.classList.remove('syncing', 'success', 'error');
  if (cls) btnSyncRepo.classList.add(cls);
  btnSyncRepo.title = title;
  btnSyncRepo.disabled = cls === 'syncing';
}

function scheduleSyncReset(): void {
  if (syncButtonState.resetTimer !== null) window.clearTimeout(syncButtonState.resetTimer);
  syncButtonState.resetTimer = window.setTimeout(() => {
    setSyncFeedback(null, DEFAULT_SYNC_TITLE);
    syncButtonState.resetTimer = null;
  }, SYNC_FEEDBACK_RESET_MS);
}

async function syncActiveProjectRepo(): Promise<void> {
  if (syncButtonState.inFlight) return;
  const project = appState.activeProject;
  if (!project) return;

  const liveBranches = project.sessions
    .map(s => s.worktreeBranch)
    .filter((b): b is string => typeof b === 'string' && b.length > 0);

  syncButtonState.inFlight = true;
  setSyncFeedback('syncing', 'Syncing repo\u2026');

  try {
    const result = await window.vibeyard.git.syncRepo(project.path, liveBranches);
    const formatted = formatSyncResult(result);
    if (formatted.level === 'idle') {
      setSyncFeedback(null, DEFAULT_SYNC_TITLE);
    } else {
      setSyncFeedback(formatted.level, formatted.message);
    }
    refreshGitStatus();
  } catch (err) {
    setSyncFeedback('error', `Sync failed: ${(err as Error).message}`);
  } finally {
    syncButtonState.inFlight = false;
    scheduleSyncReset();
  }
}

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

  const status = getGitStatus(project.id);
  if (!status || !status.isGitRepo) {
    gitStatusEl.innerHTML = '';
    return;
  }

  const parts: string[] = [];

  if (status.branch) {
    parts.push(`<span class="git-branch">\u2387 ${esc(status.branch)}</span>`);
  }

  const ab: string[] = [];
  if (status.ahead > 0) ab.push(`\u2191${status.ahead}`);
  if (status.behind > 0) ab.push(`\u2193${status.behind}`);
  if (ab.length) {
    parts.push(`<span class="git-ahead-behind">${ab.join(' ')}</span>`);
  }

  if (status.staged > 0) parts.push(`<span class="git-staged">+${status.staged}</span>`);
  if (status.modified > 0) parts.push(`<span class="git-modified">~${status.modified}</span>`);
  if (status.untracked > 0) parts.push(`<span class="git-untracked">?${status.untracked}</span>`);
  if (status.conflicted > 0) parts.push(`<span class="git-conflicted">!${status.conflicted}</span>`);

  gitStatusEl.innerHTML = parts.join(' ');
}

async function showBranchContextMenu(e: MouseEvent): Promise<void> {
  e.stopPropagation();
  hideTabContextMenu();

  const project = appState.activeProject;
  if (!project) return;

  const status = getGitStatus(project.id);
  if (!status || !status.isGitRepo) return;

  const gitPath = getActiveGitPath(project.id);

  const menu = document.createElement('div');
  menu.className = 'tab-context-menu';

  // Position below the git status element
  const elRect = gitStatusEl.getBoundingClientRect();
  menu.style.left = `${elRect.left}px`;
  menu.style.top = `${elRect.bottom + 4}px`;

  // Show loading
  const loadingItem = document.createElement('div');
  loadingItem.className = 'tab-context-menu-item disabled';
  loadingItem.textContent = 'Loading branches\u2026';
  menu.appendChild(loadingItem);

  document.body.appendChild(menu);
  activeContextMenu = menu;

  try {
    // Fetch branches + worktrees in parallel. Worktrees are queried against
    // the project root so the map includes sibling worktrees regardless of
    // which one is currently active.
    const [branches, worktrees] = await Promise.all([
      window.vibeyard.git.listBranches(gitPath),
      window.vibeyard.git.getWorktrees(project.path),
    ]);

    // branch-name → worktree for non-bare worktrees with a branch ref.
    const worktreeByBranch = new Map<string, GitWorktree>();
    for (const wt of worktrees) {
      if (wt.branch && !wt.isBare) worktreeByBranch.set(wt.branch, wt);
    }

    // The main worktree (project root) tells us which branch to use as the
    // base when adopting a sibling worktree into a new session. Falls back to
    // the cached git status (may be a worktree's branch) or 'main'.
    const baseBranchHint =
      worktrees.find(w => w.path === project.path)?.branch
      ?? getGitStatus(project.id)?.branch
      ?? 'main';

    // Menu was dismissed during loading
    if (activeContextMenu !== menu) return;

    menu.innerHTML = '';
    menu.addEventListener('click', (ev) => ev.stopPropagation());

    const searchInput = document.createElement('input');
    searchInput.className = 'branch-search-input';
    searchInput.type = 'text';
    searchInput.placeholder = 'Filter branches\u2026';
    menu.appendChild(searchInput);

    const container = document.createElement('div');
    container.className = 'branch-list-container';
    menu.appendChild(container);

    let filteredBranches = branches;
    let activeIndex = 0;
    let itemElements: HTMLElement[] = [];

    function renderBranchItems(query: string): void {
      const lowerQuery = query.toLowerCase();
      filteredBranches = lowerQuery
        ? branches.filter(b => b.name.toLowerCase().includes(lowerQuery))
        : branches;
      activeIndex = 0;
      itemElements = [];
      container.innerHTML = '';

      if (filteredBranches.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'tab-context-menu-item disabled';
        empty.textContent = 'No matching branches';
        container.appendChild(empty);
        return;
      }

      for (let i = 0; i < filteredBranches.length; i++) {
        const branch = filteredBranches[i];
        const item = document.createElement('div');
        item.className = 'tab-context-menu-item'
          + (branch.current ? ' active' : '')
          + (i === activeIndex ? ' keyboard-active' : '');
        const prefix = branch.current ? '\u2713 ' : '  ';
        const suffix = worktreeByBranch.has(branch.name) ? ' \u2387' : '';
        item.textContent = prefix + branch.name + suffix;

        item.addEventListener('mouseenter', () => {
          activeIndex = i;
          setActiveHighlight();
        });

        if (!branch.current) {
          item.addEventListener('click', () => {
            hideTabContextMenu();
            switchBranch(project, branch.name, worktreeByBranch, baseBranchHint);
          });
        }
        itemElements.push(item);
        container.appendChild(item);
      }
    }

    function setActiveHighlight(): void {
      itemElements.forEach((el, i) => {
        el.classList.toggle('keyboard-active', i === activeIndex);
      });
    }

    function setActiveAndScroll(): void {
      setActiveHighlight();
      itemElements[activeIndex]?.scrollIntoView({ block: 'nearest' });
    }

    searchInput.addEventListener('input', () => renderBranchItems(searchInput.value));

    searchInput.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      switch (ev.key) {
        case 'ArrowDown':
          ev.preventDefault();
          if (filteredBranches.length > 0) {
            activeIndex = (activeIndex + 1) % filteredBranches.length;
            setActiveAndScroll();
          }
          break;
        case 'ArrowUp':
          ev.preventDefault();
          if (filteredBranches.length > 0) {
            activeIndex = (activeIndex - 1 + filteredBranches.length) % filteredBranches.length;
            setActiveAndScroll();
          }
          break;
        case 'Enter':
          ev.preventDefault();
          if (activeIndex < filteredBranches.length) {
            const selected = filteredBranches[activeIndex];
            if (!selected.current) {
              hideTabContextMenu();
              switchBranch(project, selected.name, worktreeByBranch, baseBranchHint);
            }
          }
          break;
        case 'Escape':
          ev.preventDefault();
          hideTabContextMenu();
          break;
      }
    });

    renderBranchItems('');

    // Separator + Create New Branch
    const separator = document.createElement('div');
    separator.className = 'tab-context-menu-separator';
    menu.appendChild(separator);

    const createItem = document.createElement('div');
    createItem.className = 'tab-context-menu-item';
    createItem.textContent = 'Create New Branch\u2026';
    createItem.addEventListener('click', () => {
      hideTabContextMenu();
      promptCreateBranch(gitPath);
    });
    menu.appendChild(createItem);

    // Adjust if off-screen
    const rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth) menu.style.left = `${window.innerWidth - rect.width - 4}px`;
    if (rect.bottom > window.innerHeight) menu.style.top = `${window.innerHeight - rect.height - 4}px`;

    searchInput.focus();
  } catch {
    if (activeContextMenu !== menu) return;
    menu.innerHTML = '';
    const errItem = document.createElement('div');
    errItem.className = 'tab-context-menu-item disabled';
    errItem.textContent = 'Failed to load branches';
    menu.appendChild(errItem);
  }
}

/**
 * Humanize a vibeyard auto-generated branch name like `vibeyard/a1b2c3d4-my-slug`
 * into `my-slug` for display. Non-vibeyard branches pass through unchanged.
 */
export function displayNameForBranch(branchName: string): string {
  const stripped = branchName.replace(/^vibeyard\/[0-9a-f]+-?/i, '');
  return stripped || branchName;
}

export type BranchSwitchAction =
  | { kind: 'focus-session'; sessionId: string }
  | { kind: 'adopt-worktree'; worktreePath: string; branchName: string }
  | { kind: 'checkout'; branchName: string };

/**
 * Pure decision tree for the topbar branch picker. Returns what should
 * happen when the user selects `branchName` given the current project and
 * the worktree map built from `git worktree list`. Exported for unit tests.
 *
 * Cases:
 *   focus-session  — worktree exists AND a live session owns it
 *   adopt-worktree — worktree exists on disk but no live session claims it
 *   checkout       — no worktree owns the branch; plain `git checkout` path
 */
export function decideBranchSwitchAction(
  project: Pick<ProjectRecord, 'sessions'>,
  branchName: string,
  worktreeByBranch: Map<string, GitWorktree>,
): BranchSwitchAction {
  const wt = worktreeByBranch.get(branchName);
  if (wt) {
    const existing = project.sessions.find(
      s => s.worktreePath === wt.path || s.worktreeBranch === branchName,
    );
    if (existing) return { kind: 'focus-session', sessionId: existing.id };
    return { kind: 'adopt-worktree', worktreePath: wt.path, branchName };
  }
  return { kind: 'checkout', branchName };
}

async function switchBranch(
  project: ProjectRecord,
  branchName: string,
  worktreeByBranch: Map<string, GitWorktree>,
  baseBranchHint: string,
): Promise<void> {
  const action = decideBranchSwitchAction(project, branchName, worktreeByBranch);

  if (action.kind === 'focus-session') {
    appState.setActiveSession(project.id, action.sessionId);
    return;
  }

  if (action.kind === 'adopt-worktree') {
    appState.addAdoptedWorktreeSession({
      projectId: project.id,
      worktreePath: action.worktreePath,
      branchName: action.branchName,
      baseBranch: baseBranchHint,
      displayName: displayNameForBranch(action.branchName),
    });
    return;
  }

  // Plain checkout runs at the project root, NOT the active worktree — which
  // may itself be a sibling vibeyard worktree that would refuse the checkout.
  try {
    const rootStatus = (await window.vibeyard.git.getStatus(project.path)) as GitStatus | null;
    const dirty = rootStatus
      ? rootStatus.staged + rootStatus.modified + rootStatus.conflicted
      : 0;
    if (dirty > 0) {
      const confirmed = confirm(`You have uncommitted changes in the project root. Switch to "${branchName}" anyway?`);
      if (!confirmed) return;
    }
    await window.vibeyard.git.checkoutBranch(project.path, branchName);
    refreshGitStatus();
  } catch (err) {
    alert(`Failed to switch branch: ${err instanceof Error ? err.message : err}`);
  }
}

function promptCreateBranch(gitPath: string): void {
  showModal('Create New Branch', [
    { label: 'Branch name', id: 'branch-name', placeholder: 'feature/my-branch' },
  ], async (values) => {
    const name = values['branch-name']?.trim();
    if (!name) {
      setModalError('branch-name', 'Branch name is required');
      return;
    }
    if (/\s/.test(name)) {
      setModalError('branch-name', 'Branch name cannot contain spaces');
      return;
    }
    try {
      await window.vibeyard.git.createBranch(gitPath, name);
      closeModal();
      refreshGitStatus();
    } catch (err) {
      setModalError('branch-name', err instanceof Error ? err.message : 'Failed to create branch');
    }
  });
}

export function quickNewSession(): void {
  const project = appState.activeProject;
  if (!project) return;
  (document.activeElement as HTMLElement)?.blur?.();
  const sessionNum = project.sessions.length + 1;
  appState.addSession(project.id, `Session ${sessionNum}`);
}

function showAddSessionContextMenu(x: number, y: number): void {
  hideTabContextMenu();

  const menu = document.createElement('div');
  menu.className = 'tab-context-menu';
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  const quickItem = document.createElement('div');
  quickItem.className = 'tab-context-menu-item';
  quickItem.textContent = 'New Session';
  quickItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideTabContextMenu();
    quickNewSession();
  });

  const customItem = document.createElement('div');
  customItem.className = 'tab-context-menu-item';
  customItem.textContent = 'New Custom Session\u2026';
  customItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideTabContextMenu();
    promptNewSession();
  });

  const joinSeparator = document.createElement('div');
  joinSeparator.className = 'tab-context-menu-separator';

  const joinItem = document.createElement('div');
  joinItem.className = 'tab-context-menu-item';
  joinItem.textContent = 'Join Remote Session\u2026';
  joinItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideTabContextMenu();
    showJoinDialog();
  });

  const browserItem = document.createElement('div');
  browserItem.className = 'tab-context-menu-item';
  browserItem.textContent = 'New Browser Tab';
  browserItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideTabContextMenu();
    const project = appState.activeProject;
    if (project) appState.addBrowserTabSession(project.id);
  });

  menu.appendChild(quickItem);
  menu.appendChild(customItem);
  menu.appendChild(browserItem);
  menu.appendChild(joinSeparator);
  menu.appendChild(joinItem);
  document.body.appendChild(menu);
  activeContextMenu = menu;

  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = `${window.innerWidth - rect.width - 4}px`;
  if (rect.bottom > window.innerHeight) menu.style.top = `${window.innerHeight - rect.height - 4}px`;
}

export async function promptNewSession(onCreated?: (session: SessionRecord) => void): Promise<void> {
  const project = appState.activeProject;
  if (!project) return;

  const sessionNum = project.sessions.length + 1;

  let providerSnapshot = getProviderAvailabilitySnapshot();
  if (!providerSnapshot) {
    await loadProviderAvailability();
    providerSnapshot = getProviderAvailabilitySnapshot();
  }
  const providers = providerSnapshot?.providers ?? [];
  const availabilityMap = providerSnapshot?.availability ?? new Map();

  const fields: FieldDef[] = [
    { label: 'Name', id: 'session-name', placeholder: `Session ${sessionNum}`, defaultValue: `Session ${sessionNum}` },
    { label: 'Arguments', id: 'session-args', placeholder: 'e.g. --model sonnet', defaultValue: project.defaultArgs ?? '' },
    {
      label: 'Keep args for future sessions',
      id: 'keep-args',
      type: 'checkbox',
      defaultValue: project.defaultArgs ? 'true' : undefined,
    },
  ];

  if (providers.length > 1) {
    const preferred = appState.preferences.defaultProvider ?? 'claude';
    const firstAvailable = (availabilityMap.get(preferred) ? preferred : providers.find(p => availabilityMap.get(p.id))?.id) ?? 'claude';
    fields.unshift({
      label: 'Provider',
      id: 'provider',
      type: 'select',
      defaultValue: firstAvailable,
      options: providers.map(p => {
        const available = availabilityMap.get(p.id);
        return { value: p.id, label: available ? p.displayName : `${p.displayName} (not installed)`, disabled: !available };
      }),
    });
  }

  showModal('New Session', fields, (values) => {
    const name = values['session-name']?.trim();
    if (name) {
      closeModal();
      const args = values['session-args']?.trim() || undefined;
      const keepArgs = values['keep-args'] === 'true';
      project.defaultArgs = keepArgs ? (args || undefined) : undefined;
      const providerId = (values['provider'] || 'claude') as ProviderId;
      const session = appState.addSession(project.id, name, args, providerId);
      if (session && onCreated) onCreated(session);
    }
  });
}

function promptNewMcpInspector(): void {
  const project = appState.activeProject;
  if (!project) return;

  const inspectorNum = project.sessions.filter(s => s.type === 'mcp-inspector').length + 1;
  showModal('New MCP Inspector', [
    { label: 'Name', id: 'inspector-name', placeholder: `Inspector ${inspectorNum}`, defaultValue: `Inspector ${inspectorNum}` },
  ], (values) => {
    const name = values['inspector-name']?.trim();
    if (name) {
      closeModal();
      appState.addMcpInspectorSession(project.id, name);
    }
  });
}

function esc(s: string): string {
  const el = document.createElement('span');
  el.textContent = s;
  return el.innerHTML;
}
