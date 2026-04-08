import { appState, ProjectRecord } from '../state.js';
import { showModal, setModalError, closeModal } from './modal.js';
import { showPreferencesModal } from './preferences-modal.js';
import { onChange as onCostChange, getAggregateCost } from '../session-cost.js';
import { hasUnreadInProject, onChange as onUnreadChange } from '../session-unread.js';
import { getStatus, onChange as onStatusChange, type SessionStatus } from '../session-activity.js';
import {
  startPolling as startWindowPolling,
  stopPolling as stopWindowPolling,
  onChange as onWindowUsageChange,
  getSnapshot as getWindowSnapshot,
  computePercentage,
  formatTimeRemaining,
  renderProgressBar,
} from '../window-usage.js';
import type { SidebarFooterMode } from '../../shared/types.js';

const projectListEl = document.getElementById('project-list')!;
let activeProjectContextMenu: HTMLElement | null = null;
const btnAddProject = document.getElementById('btn-add-project')!;
const btnPreferences = document.getElementById('btn-preferences')!;
const sidebarEl = document.getElementById('sidebar')!;
const resizeHandle = document.getElementById('sidebar-resize-handle')!;

const sidebarFooterEl = document.getElementById('sidebar-footer')!;
const btnToggleSidebar = document.getElementById('btn-toggle-sidebar')!;

const SIDEBAR_MIN = 150;
const SIDEBAR_MAX = 500;

// Highest priority first. Determines which status dot to show when a
// project has multiple sessions in different states.
const STATUS_PRIORITY: SessionStatus[] = ['input', 'completed', 'waiting', 'working', 'idle'];

function projectStatus(project: ProjectRecord): SessionStatus | null {
  if (project.sessions.length === 0) return null;
  const present = new Set<SessionStatus>();
  for (const s of project.sessions) present.add(getStatus(s.id));
  for (const status of STATUS_PRIORITY) {
    if (present.has(status)) return status;
  }
  return 'idle';
}

export function toggleSidebar(): void {
  appState.toggleSidebar();
}

function applySidebarCollapsed(): void {
  const collapsed = appState.sidebarCollapsed;
  sidebarEl.classList.toggle('collapsed', collapsed);
  resizeHandle.style.display = collapsed ? 'none' : '';
}

export function initSidebar(): void {
  btnAddProject.addEventListener('click', promptNewProject);
  btnPreferences.addEventListener('click', showPreferencesModal);
  btnToggleSidebar.addEventListener('click', toggleSidebar);
  initResizeHandle();
  appState.on('state-loaded', () => {
    if (appState.sidebarWidth) {
      sidebarEl.style.width = appState.sidebarWidth + 'px';
    }
    applySidebarCollapsed();
    syncFooterPolling();
    renderFooter();
    render();
  });
  appState.on('sidebar-toggled', applySidebarCollapsed);
  appState.on('project-added', render);
  appState.on('project-removed', render);
  appState.on('project-changed', render);
  appState.on('session-added', render);
  appState.on('session-removed', render);


  onCostChange(() => {
    renderFooter();
  });

  onWindowUsageChange(() => {
    renderFooter();
  });

  sidebarFooterEl.addEventListener('click', cycleFooterMode);

  onUnreadChange(render);

  onStatusChange((sessionId) => {
    const project = appState.projects.find(p => p.sessions.some(s => s.id === sessionId));
    if (!project) return;
    const newStatus = projectStatus(project);
    const item = projectListEl.querySelector<HTMLElement>(`.project-item[data-project-id="${project.id}"]`);
    if (!item) return;
    const existingDot = item.querySelector<HTMLElement>('.project-status-dot');
    if (newStatus === null) {
      existingDot?.remove();
      return;
    }
    if (existingDot) {
      existingDot.className = `project-status-dot ${newStatus}`;
    } else {
      const dot = document.createElement('span');
      dot.className = `project-status-dot ${newStatus}`;
      item.prepend(dot);
    }
  });

  appState.on('preferences-changed', () => {
    syncFooterPolling();
    renderFooter();
  });

  // Kick off polling if we boot straight into window mode.
  syncFooterPolling();

  document.addEventListener('click', hideProjectContextMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideProjectContextMenu(); });

  render();
}

function render(): void {
  hideProjectContextMenu();
  projectListEl.innerHTML = '';

  for (const project of appState.projects) {
    const el = document.createElement('div');
    el.className = 'project-item' + (project.id === appState.activeProjectId ? ' active' : '');
    el.dataset.projectId = project.id;

    const status = projectStatus(project);
    const dotHtml = status ? `<span class="project-status-dot ${status}"></span>` : '';

    el.innerHTML = `
      ${dotHtml}
      <div style="flex:1;min-width:0">
        <div class="project-name${hasUnreadInProject(project.id) ? ' unread' : ''}">${esc(project.name)}${project.sessions.length ? ` <span class="project-session-count">(${project.sessions.length})</span>` : ''}</div>
        <div class="project-path">${esc(project.path)}</div>
      </div>
      <span class="project-delete" title="Remove project">&times;</span>
    `;

    el.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).classList.contains('project-delete')) return;
      if (project.id === appState.activeProjectId) {
        appState.toggleSidebar();
      } else {
        appState.setActiveProject(project.id);
      }
    });

    el.querySelector('.project-delete')!.addEventListener('click', () => {
      confirmRemoveProject(project);
    });

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showProjectContextMenu(e.clientX, e.clientY, project);
    });

    projectListEl.appendChild(el);
  }
}

export function promptNewProject(): void {
  showModal('New Project', [
    { label: 'Name', id: 'project-name', placeholder: 'My Project' },
    {
      label: 'Path', id: 'project-path', placeholder: '/path/to/project',
      buttonLabel: 'Browse',
      onButtonClick: async (input) => {
        const dir = await window.vibeyard.fs.browseDirectory();
        if (!dir) return;
        input.value = dir;
        autoFillName(dir);
      },
    },
  ], async (values) => {
    const name = values['project-name']?.trim();
    const rawPath = values['project-path']?.trim();
    if (!name || !rawPath) return;

    const projectPath = await window.vibeyard.fs.expandPath(rawPath);
    const isDir = await window.vibeyard.fs.isDirectory(projectPath);
    if (!isDir) {
      setModalError('project-path', 'Directory does not exist');
      return;
    }

    closeModal();
    appState.addProject(name, projectPath);
  });

  const nameInput = document.getElementById('modal-project-name') as HTMLInputElement | null;
  let nameManuallyEdited = false;
  nameInput?.addEventListener('input', () => { nameManuallyEdited = true; });

  const autoFillName = (path: string) => {
    if (nameInput && !nameManuallyEdited) {
      nameInput.value = path.split('/').pop() || '';
    }
  };

  // Attach path autocomplete to the rendered input
  const pathInput = document.getElementById('modal-project-path') as HTMLInputElement | null;
  if (pathInput) {
    const fieldRow = pathInput.parentElement!;
    fieldRow.style.position = 'relative';
    fieldRow.style.flexWrap = 'wrap';

    const dropdown = document.createElement('div');
    dropdown.className = 'path-autocomplete-dropdown';
    fieldRow.appendChild(dropdown);

    let activeIndex = -1;

    const hideDropdown = () => {
      dropdown.innerHTML = '';
      dropdown.classList.remove('visible');
      activeIndex = -1;
    };

    const showSuggestions = (dirs: string[], dirPart: string) => {
      dropdown.innerHTML = '';
      activeIndex = -1;
      if (dirs.length === 0) { hideDropdown(); return; }
      for (const dir of dirs) {
        const item = document.createElement('div');
        item.className = 'path-autocomplete-item';
        item.textContent = dirPart + (dir.split('/').pop() ?? '');
        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
          pathInput.value = item.textContent!;
          hideDropdown();
          autoFillName(pathInput.value);
        });
        dropdown.appendChild(item);
      }
      dropdown.classList.add('visible');
    };

    pathInput.addEventListener('input', async () => {
      const value = pathInput.value;
      autoFillName(value);
      const lastSlash = value.lastIndexOf('/');
      if (lastSlash === -1) { hideDropdown(); return; }

      const dirPart = value.substring(0, lastSlash + 1);
      const namePart = value.substring(lastSlash + 1).toLowerCase();

      const dirs = await window.vibeyard.fs.listDirs(dirPart, namePart || undefined);
      showSuggestions(dirs, dirPart);
    });

    pathInput.addEventListener('keydown', (e) => {
      const items = dropdown.querySelectorAll<HTMLElement>('.path-autocomplete-item');
      if (!items.length) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[activeIndex]?.classList.remove('active');
        activeIndex = Math.min(activeIndex + 1, items.length - 1);
        items[activeIndex].classList.add('active');
        items[activeIndex].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[activeIndex]?.classList.remove('active');
        activeIndex = Math.max(activeIndex - 1, 0);
        items[activeIndex].classList.add('active');
        items[activeIndex].scrollIntoView({ block: 'nearest' });
      } else if ((e.key === 'Enter' || e.key === 'Tab') && activeIndex >= 0) {
        e.preventDefault();
        e.stopPropagation();
        pathInput.value = items[activeIndex].textContent!;
        hideDropdown();
        autoFillName(pathInput.value);
      } else if (e.key === 'Escape') {
        hideDropdown();
      }
    });

    pathInput.addEventListener('blur', () => {
      setTimeout(hideDropdown, 100);
      autoFillName(pathInput.value);
    });
  }
}

const RESIZE_HOVER_DELAY = 350;

function initResizeHandle(): void {
  let dragging = false;
  let hovering = false;
  let hoverTimer: number | null = null;

  const clearHoverTimer = () => {
    if (hoverTimer !== null) {
      window.clearTimeout(hoverTimer);
      hoverTimer = null;
    }
  };

  resizeHandle.addEventListener('mouseenter', () => {
    hovering = true;
    if (dragging) return;
    clearHoverTimer();
    hoverTimer = window.setTimeout(() => {
      hoverTimer = null;
      if (hovering) resizeHandle.classList.add('hovering');
    }, RESIZE_HOVER_DELAY);
  });

  resizeHandle.addEventListener('mouseleave', () => {
    hovering = false;
    clearHoverTimer();
    if (!dragging) resizeHandle.classList.remove('hovering');
  });

  resizeHandle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    clearHoverTimer();
    resizeHandle.classList.add('active');
    document.body.classList.add('sidebar-resizing');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const width = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, e.clientX));
    sidebarEl.style.width = width + 'px';
  });

  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    resizeHandle.classList.remove('active');
    document.body.classList.remove('sidebar-resizing');
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    appState.setSidebarWidth(parseInt(sidebarEl.style.width, 10));
    // Only keep the hover indicator if the cursor is still over the handle.
    if (!hovering) resizeHandle.classList.remove('hovering');
  });
}

const FOOTER_CYCLE: Record<SidebarFooterMode, SidebarFooterMode> = {
  cost: 'window',
  window: 'off',
  off: 'cost',
};

function getFooterMode(): SidebarFooterMode {
  return appState.preferences.sidebarFooterMode ?? 'cost';
}

function syncFooterPolling(): void {
  if (getFooterMode() === 'window') {
    startWindowPolling();
  } else {
    stopWindowPolling();
  }
}

function cycleFooterMode(): void {
  appState.setPreference('sidebarFooterMode', FOOTER_CYCLE[getFooterMode()]);
}

function renderFooter(): void {
  const mode = getFooterMode();
  switch (mode) {
    case 'off':
      sidebarFooterEl.classList.add('hidden');
      sidebarFooterEl.removeAttribute('title');
      return;
    case 'cost':
      renderCostFooter();
      return;
    case 'window':
      renderWindowFooter();
      return;
  }
}

function renderCostFooter(): void {
  // Always visible — the click-cycle needs a click target even at $0.
  sidebarFooterEl.textContent = `Total: $${getAggregateCost().totalCostUsd.toFixed(4)}`;
  sidebarFooterEl.title = 'Click to switch to 5h window usage';
  sidebarFooterEl.classList.remove('hidden');
}

function renderWindowFooter(): void {
  const snap = getWindowSnapshot();
  const pct = computePercentage(snap);
  const bar = renderProgressBar(pct);

  const resetIso = snap?.fiveHourResetsAt ?? snap?.currentBlock?.endsAt ?? null;
  const remaining = resetIso ? formatTimeRemaining(resetIso) : '—';
  const resetLabel = resetIso ? new Date(resetIso).toLocaleTimeString() : '—';
  sidebarFooterEl.textContent = `${Math.round(pct)}% ${bar} ${remaining}`;

  const usingApi = typeof snap?.fiveHourUtilization === 'number'
    && Number.isFinite(snap.fiveHourUtilization);

  if (usingApi) {
    sidebarFooterEl.title =
      `5h window · ${Math.round(pct)}% used (Anthropic API)\n` +
      `Resets ${resetLabel}\n` +
      `Click to switch to Off`;
  } else if (snap?.currentBlock) {
    const denomSource = snap.historicalMaxTokens > 0
      ? `historical max: ${snap.historicalMaxTokens.toLocaleString()}`
      : 'default 220,000';
    const started = new Date(snap.currentBlock.startedAt).toLocaleTimeString();
    // Only nudge the user to sign in if the API *failed* — a successful 200
    // with a missing `utilization` field shouldn't advertise a credential issue.
    const signInHint = snap.apiError === 'no-credentials'
      ? '\nSign in to Claude for exact usage'
      : '';
    sidebarFooterEl.title =
      `5h window · ${snap.currentBlock.totalTokens.toLocaleString()} tokens\n` +
      `Started ${started} · resets ${resetLabel}\n` +
      `Fallback (${denomSource})${signInHint}\n` +
      `Click to switch to Off`;
  } else if (snap?.apiError === 'no-credentials') {
    sidebarFooterEl.title =
      'No 5h window data · sign in to Claude Code to enable\nClick to switch to Off';
  } else {
    sidebarFooterEl.title = 'No active 5h window · Click to switch to Off';
  }
  sidebarFooterEl.classList.remove('hidden');
}

function confirmRemoveProject(project: ProjectRecord): void {
  const historyCount = project.sessionHistory?.length ?? 0;
  const message = historyCount > 0
    ? `Remove project "${project.name}"? This will delete all sessions and history (${historyCount} entries) from Vibeyard. No files on disk will be affected.`
    : `Remove project "${project.name}"? No files on disk will be affected.`;
  if (!confirm(message)) return;
  appState.removeProject(project.id);
}

function showProjectContextMenu(x: number, y: number, project: ProjectRecord): void {
  hideProjectContextMenu();

  const menu = document.createElement('div');
  menu.className = 'tab-context-menu';
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  const hasSessions = project.sessions.length > 0;

  const closeAllItem = document.createElement('div');
  closeAllItem.className = 'tab-context-menu-item' + (!hasSessions ? ' disabled' : '');
  closeAllItem.textContent = 'Close All Sessions';
  if (hasSessions) {
    closeAllItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideProjectContextMenu();
      appState.removeAllSessions(project.id);
    });
  }

  const separator = document.createElement('div');
  separator.className = 'tab-context-menu-separator';

  const removeItem = document.createElement('div');
  removeItem.className = 'tab-context-menu-item';
  removeItem.textContent = 'Remove Project';
  removeItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideProjectContextMenu();
    confirmRemoveProject(project);
  });

  menu.appendChild(closeAllItem);
  menu.appendChild(separator);
  menu.appendChild(removeItem);
  document.body.appendChild(menu);
  activeProjectContextMenu = menu;

  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = `${window.innerWidth - rect.width - 4}px`;
  if (rect.bottom > window.innerHeight) menu.style.top = `${window.innerHeight - rect.height - 4}px`;
}

function hideProjectContextMenu(): void {
  if (activeProjectContextMenu) {
    activeProjectContextMenu.remove();
    activeProjectContextMenu = null;
  }
}

function esc(s: string): string {
  const el = document.createElement('span');
  el.textContent = s;
  return el.innerHTML;
}
