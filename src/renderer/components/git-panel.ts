import { appState } from '../state.js';
import { onChange as onGitStatusChange, getGitStatus, getActiveGitPath, getWorktrees, setActiveWorktree, onWorktreeChange } from '../git-status.js';
import { onChange as onStatusChange } from '../session-activity.js';
import { showFileViewer } from './file-viewer.js';
import { areaLabel } from '../dom-utils.js';
import type { GitFileEntry, GitWorktree } from '../types.js';

const MAX_FILES = 100;

let collapsed = false;
let lastCountKey = '';
let lastFilesKey = '';
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let activeContextMenu: HTMLElement | null = null;

interface CommitFooterState {
  message: string;
  committing: boolean;
  generating: boolean;
  generateRequestId: string | null;
  error: string | null;
  success: string | null;
}

const commitStateByPath = new Map<string, CommitFooterState>();

function getCommitState(gitPath: string): CommitFooterState {
  let state = commitStateByPath.get(gitPath);
  if (!state) {
    state = {
      message: '',
      committing: false,
      generating: false,
      generateRequestId: null,
      error: null,
      success: null,
    };
    commitStateByPath.set(gitPath, state);
  }
  return state;
}

/** Capture whatever the user has typed into the live textarea before rebuild. */
function syncDraftFromDOM(gitPath: string): void {
  const ta = document.querySelector<HTMLTextAreaElement>('.git-commit-message');
  if (ta) {
    const state = getCommitState(gitPath);
    state.message = ta.value;
  }
}

function hideGitContextMenu(): void {
  if (activeContextMenu) {
    activeContextMenu.remove();
    activeContextMenu = null;
  }
}

function createMenuItem(label: string, onClick: () => void, disabled = false): HTMLElement {
  const item = document.createElement('div');
  item.className = 'tab-context-menu-item' + (disabled ? ' disabled' : '');
  item.textContent = label;
  if (!disabled) {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      hideGitContextMenu();
      onClick();
    });
  }
  return item;
}

function createSeparator(): HTMLElement {
  const sep = document.createElement('div');
  sep.className = 'tab-context-menu-separator';
  return sep;
}

function afterAction(): void {
  lastFilesKey = '';
  scheduleRefresh();
}

function showGitFileContextMenu(x: number, y: number, entry: GitFileEntry, gitPath: string): void {
  hideGitContextMenu();

  const menu = document.createElement('div');
  menu.className = 'tab-context-menu';
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  if (entry.area === 'staged') {
    menu.appendChild(createMenuItem('Unstage', async () => {
      await window.vibeyard.git.unstageFile(gitPath, entry.path);
      afterAction();
    }));
  } else {
    menu.appendChild(createMenuItem('Stage', async () => {
      await window.vibeyard.git.stageFile(gitPath, entry.path);
      afterAction();
    }));
  }

  if (entry.area !== 'staged' && entry.area !== 'conflicted') {
    menu.appendChild(createMenuItem('Discard Changes', async () => {
      const msg = entry.area === 'untracked'
        ? `Delete untracked file "${entry.path}"?`
        : `Discard changes to "${entry.path}"? This cannot be undone.`;
      if (confirm(msg)) {
        await window.vibeyard.git.discardFile(gitPath, entry.path, entry.area);
        afterAction();
      }
    }));
  }

  menu.appendChild(createSeparator());

  menu.appendChild(createMenuItem('Open in Editor', async () => {
    await window.vibeyard.git.openInEditor(gitPath, entry.path);
  }));

  menu.appendChild(createMenuItem('Copy Path', () => {
    navigator.clipboard.writeText(entry.path);
  }));

  document.body.appendChild(menu);
  activeContextMenu = menu;

  // Adjust if menu goes off-screen
  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = `${window.innerWidth - rect.width - 4}px`;
  if (rect.bottom > window.innerHeight) menu.style.top = `${window.innerHeight - rect.height - 4}px`;
}


function esc(s: string): string {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

function statusBadge(entry: GitFileEntry): string {
  const letterMap: Record<string, string> = {
    added: 'A', modified: 'M', deleted: 'D', renamed: 'R', untracked: '?', conflicted: 'U',
  };
  const letter = letterMap[entry.status] || '?';
  return `<span class="git-file-badge ${entry.status}">${letter}</span>`;
}

function createActionButton(title: string, icon: string, onClick: (e: Event) => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.className = 'git-action-btn';
  btn.title = title;
  btn.textContent = icon;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick(e);
  });
  return btn;
}


function shortPath(fullPath: string): string {
  const parts = fullPath.split('/');
  return parts.length > 2 ? '.../' + parts.slice(-2).join('/') : fullPath;
}

function renderWorktreeSelector(container: HTMLElement, project: { id: string; path: string }): void {
  const worktrees = getWorktrees(project.id);
  // Remove existing selector
  const existing = container.querySelector('.git-worktree-selector');
  if (existing) existing.remove();

  if (!worktrees || worktrees.length <= 1) return;

  const activeGitPath = getActiveGitPath(project.id);

  const wrapper = document.createElement('div');
  wrapper.className = 'git-worktree-selector';

  const select = document.createElement('select');
  select.className = 'git-worktree-select';

  for (const wt of worktrees) {
    if (wt.isBare) continue;
    const option = document.createElement('option');
    option.value = wt.path;
    const label = wt.branch || `detached (${wt.head.slice(0, 7)})`;
    const pathHint = wt.path === project.path ? '' : ` — ${shortPath(wt.path)}`;
    option.textContent = label + pathHint;
    option.selected = wt.path === activeGitPath;
    select.appendChild(option);
  }

  select.addEventListener('change', () => {
    setActiveWorktree(project.id, select.value);
  });

  wrapper.appendChild(select);

  // Insert after header
  const header = container.querySelector('.config-section-header');
  if (header && header.nextSibling) {
    container.querySelector('.config-section')!.insertBefore(wrapper, header.nextSibling);
  }
}

function applyGitPanelVisibility(): void {
  const container = document.getElementById('git-panel');
  if (!container) return;
  const visible = appState.preferences.sidebarViews?.gitPanel ?? true;
  container.classList.toggle('hidden', !visible);
}

/** Debounced refresh — coalesces rapid-fire events into a single render */
function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refresh();
  }, 100);
}

async function refresh(): Promise<void> {
  const container = document.getElementById('git-panel');
  if (!container) return;

  applyGitPanelVisibility();

  const project = appState.activeProject;
  if (!project) {
    container.innerHTML = '';
    return;
  }

  const status = getGitStatus(project.id);
  if (!status || !status.isGitRepo) {
    container.innerHTML = '';
    return;
  }

  const total = status.staged + status.modified + status.untracked + status.conflicted;
  if (total === 0) {
    container.innerHTML = '';
    return;
  }

  const activeGitPath = getActiveGitPath(project.id);
  const worktrees = getWorktrees(project.id);
  const hasMultipleWorktrees = worktrees && worktrees.length > 1;

  // Find active worktree branch for header
  let headerSuffix = '';
  if (hasMultipleWorktrees) {
    const activeWt = worktrees!.find(w => w.path === activeGitPath);
    if (activeWt?.branch) {
      headerSuffix = ` · ${esc(activeWt.branch)}`;
    }
  }

  const headerHTML = `<span class="config-section-toggle ${collapsed ? 'collapsed' : ''}">&#x25BC;</span>Git Changes${headerSuffix}<span class="config-section-count">${total}</span>`;

  // Try to update existing section in-place instead of rebuilding
  const existingSection = container.querySelector('.config-section');
  if (existingSection) {
    // Update header in-place
    const existingHeader = existingSection.querySelector('.config-section-header');
    if (existingHeader) {
      existingHeader.innerHTML = headerHTML;
    }

    // Update worktree selector
    if (hasMultipleWorktrees) {
      renderWorktreeSelector(container, project);
    } else {
      const selector = container.querySelector('.git-worktree-selector');
      if (selector) selector.remove();
    }

    // Reload files if expanded
    if (!collapsed) {
      const body = existingSection.querySelector('.config-section-body') as HTMLElement | null;
      if (body) loadFiles(body, activeGitPath);
    }
    return;
  }

  // First render — build from scratch
  const section = document.createElement('div');
  section.className = 'config-section';

  const header = document.createElement('div');
  header.className = 'config-section-header';
  header.innerHTML = headerHTML;

  const body = document.createElement('div');
  body.className = `config-section-body${collapsed ? ' hidden' : ''}`;

  header.addEventListener('click', () => {
    collapsed = !collapsed;
    const toggle = header.querySelector('.config-section-toggle')!;
    toggle.classList.toggle('collapsed');
    body.classList.toggle('hidden');
    // Fetch files on expand
    if (!collapsed) loadFiles(body, activeGitPath);
  });

  section.appendChild(header);
  section.appendChild(body);

  container.innerHTML = '';
  container.appendChild(section);

  // Add worktree selector if multiple worktrees
  if (hasMultipleWorktrees) {
    renderWorktreeSelector(container, project);
  }

  if (!collapsed) {
    loadFiles(body, activeGitPath);
  }
}

async function loadFiles(body: HTMLElement, gitPath: string): Promise<void> {
  // Show loading only on first load (when body is empty)
  if (!body.hasChildNodes()) {
    body.innerHTML = '<div class="config-loading">Loading...</div>';
  }

  let files: GitFileEntry[];
  try {
    files = await window.vibeyard.git.getFiles(gitPath) as GitFileEntry[];
  } catch {
    body.innerHTML = '';
    lastFilesKey = '';
    return;
  }

  // Preserve any in-progress commit-message draft before the DOM rebuild.
  syncDraftFromDOM(gitPath);

  // Skip DOM rebuild if file list hasn't changed
  const filesKey = JSON.stringify(files);
  if (filesKey === lastFilesKey) {
    // Still refresh the commit footer's enabled state — the staged count
    // might be the same but the footer's disabled-ness can change after a
    // commit completes and drops it back to zero staged files.
    const existingFooter = body.querySelector<HTMLElement>('.git-commit-footer');
    if (existingFooter) updateCommitFooterChrome(existingFooter, gitPath, files);
    return;
  }
  lastFilesKey = filesKey;

  const fragment = document.createDocumentFragment();

  // Group by area in display order
  const order: string[] = ['conflicted', 'staged', 'working', 'untracked'];
  const groups = new Map<string, GitFileEntry[]>();
  for (const f of files) {
    const list = groups.get(f.area) || [];
    list.push(f);
    groups.set(f.area, list);
  }

  let rendered = 0;
  for (const area of order) {
    const group = groups.get(area);
    if (!group || group.length === 0) continue;

    const groupHeader = document.createElement('div');
    groupHeader.className = 'git-group-header';
    groupHeader.textContent = `${areaLabel(area)} (${group.length})`;
    fragment.appendChild(groupHeader);

    for (const entry of group) {
      if (rendered >= MAX_FILES) break;
      const item = document.createElement('div');
      item.className = 'config-item config-item-clickable';
      item.innerHTML = `${statusBadge(entry)}<span class="config-item-detail" title="${esc(entry.path)}">${esc(entry.path)}</span>`;

      // Hover action buttons
      const actions = document.createElement('span');
      actions.className = 'git-item-actions';

      if (entry.area === 'staged') {
        actions.appendChild(createActionButton('Unstage', '−', async () => {
          await window.vibeyard.git.unstageFile(gitPath, entry.path);
          afterAction();
        }));
      } else {
        if (entry.area !== 'conflicted') {
          actions.appendChild(createActionButton('Discard Changes', '↩', async () => {
            const msg = entry.area === 'untracked'
              ? `Delete untracked file "${entry.path}"?`
              : `Discard changes to "${entry.path}"? This cannot be undone.`;
            if (confirm(msg)) {
              await window.vibeyard.git.discardFile(gitPath, entry.path, entry.area);
              afterAction();
            }
          }));
        }
        actions.appendChild(createActionButton('Stage', '+', async () => {
          await window.vibeyard.git.stageFile(gitPath, entry.path);
          afterAction();
        }));
      }

      item.appendChild(actions);

      item.addEventListener('click', () => showFileViewer(entry.path, entry.area, gitPath));
      item.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showGitFileContextMenu(e.clientX, e.clientY, entry, gitPath);
      });
      fragment.appendChild(item);
      rendered++;
    }
    if (rendered >= MAX_FILES) break;
  }

  const remaining = files.length - rendered;
  if (remaining > 0) {
    const overflow = document.createElement('div');
    overflow.className = 'config-empty';
    overflow.textContent = `and ${remaining} more...`;
    fragment.appendChild(overflow);
  }

  body.innerHTML = '';
  body.appendChild(fragment);

  // Commit footer renders at the bottom of the body whenever there's at
  // least one staged file — that's the only state where the Commit button
  // has anything to do.
  const stagedCount = files.filter(f => f.area === 'staged').length;
  if (stagedCount > 0) {
    const footer = buildCommitFooter(gitPath, stagedCount);
    body.appendChild(footer);
  } else {
    // No staged files → clear transient footer state so the next staged
    // commit starts fresh.
    const state = commitStateByPath.get(gitPath);
    if (state) {
      state.error = null;
      state.success = null;
    }
  }
}

function countStaged(files: GitFileEntry[]): number {
  return files.filter(f => f.area === 'staged').length;
}

function buildCommitFooter(gitPath: string, stagedCount: number): HTMLElement {
  const state = getCommitState(gitPath);

  const footer = document.createElement('div');
  footer.className = 'git-commit-footer';

  const textarea = document.createElement('textarea');
  textarea.className = 'git-commit-message';
  textarea.rows = 2;
  textarea.placeholder = 'Commit message\u2026';
  textarea.value = state.message;
  textarea.addEventListener('input', () => {
    state.message = textarea.value;
    commitBtn.disabled = !canCommit();
    // Any edit clears the inline success/error so they don't stick around.
    if (state.success || state.error) {
      state.success = null;
      state.error = null;
      renderStatus();
    }
  });
  textarea.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      if (canCommit()) commitBtn.click();
    }
  });

  const actions = document.createElement('div');
  actions.className = 'git-commit-actions';

  const generateBtn = document.createElement('button');
  generateBtn.className = 'git-commit-generate';
  generateBtn.type = 'button';

  const commitBtn = document.createElement('button');
  commitBtn.className = 'modal-btn primary git-commit-btn';
  commitBtn.type = 'button';

  const status = document.createElement('div');
  status.className = 'git-commit-status';

  actions.appendChild(generateBtn);
  actions.appendChild(commitBtn);

  footer.appendChild(textarea);
  footer.appendChild(actions);
  footer.appendChild(status);

  const canCommit = (): boolean => {
    const liveTa = document.querySelector<HTMLTextAreaElement>('.git-commit-message') ?? textarea;
    return !state.committing && !state.generating && liveTa.value.trim().length > 0;
  };

  const applyStatus = (el: HTMLElement): void => {
    el.className = 'git-commit-status';
    el.textContent = '';
    if (state.error) {
      el.classList.add('error');
      el.textContent = state.error;
    } else if (state.success) {
      el.classList.add('success');
      el.textContent = state.success;
    }
  };

  const renderStatus = (): void => applyStatus(status);

  /** Query the currently-attached status element (may differ from the one
   *  captured in the closure if a refresh rebuilt the footer mid-async). */
  const renderLiveStatus = (): void => {
    const live = document.querySelector<HTMLElement>('.git-commit-status') ?? status;
    applyStatus(live);
  };

  const applyButtons = (commitEl: HTMLButtonElement, generateEl: HTMLButtonElement): void => {
    commitEl.disabled = !canCommit();
    commitEl.textContent = state.committing
      ? 'Committing\u2026'
      : `Commit (${stagedCount})`;

    generateEl.disabled = state.committing;
    generateEl.textContent = state.generating ? 'Cancel' : 'Generate';
    generateEl.classList.toggle('generating', state.generating);
  };

  const updateButtons = (): void => applyButtons(commitBtn, generateBtn);

  const updateLiveButtons = (): void => {
    const liveCommit = document.querySelector<HTMLButtonElement>('.git-commit-btn') ?? commitBtn;
    const liveGenerate = document.querySelector<HTMLButtonElement>('.git-commit-generate') ?? generateBtn;
    applyButtons(liveCommit, liveGenerate);
  };

  generateBtn.addEventListener('click', async () => {
    if (state.committing) return;

    if (state.generating) {
      // Second click → cancel the in-flight generation.
      const rid = state.generateRequestId;
      state.generating = false;
      state.generateRequestId = null;
      updateButtons();
      if (rid) {
        try { await window.vibeyard.git.cancelGenerateCommitMessage(rid); } catch { /* best-effort */ }
      }
      return;
    }

    const requestId = (crypto as Crypto).randomUUID();
    state.generating = true;
    state.generateRequestId = requestId;
    state.error = null;
    state.success = null;
    renderStatus();
    updateButtons();

    try {
      const result = await window.vibeyard.git.generateCommitMessage(gitPath, requestId);
      // Caller may have cancelled / moved on — check we're still the active request.
      if (state.generateRequestId !== requestId) return;
      state.message = result.message;
      // Update whichever textarea is currently in the DOM (the footer may
      // have been rebuilt by a concurrent refresh).
      const liveTa = document.querySelector<HTMLTextAreaElement>('.git-commit-message');
      if (liveTa) liveTa.value = result.message;
    } catch (err) {
      if (state.generateRequestId !== requestId) return;
      const msg = err instanceof Error ? err.message : String(err);
      // Don't show "cancelled" as an error — the user asked for it.
      if (!/cancelled/i.test(msg)) {
        state.error = msg;
        renderLiveStatus();
      }
    } finally {
      if (state.generateRequestId === requestId) {
        state.generating = false;
        state.generateRequestId = null;
        updateLiveButtons();
      }
    }
  });

  commitBtn.addEventListener('click', async () => {
    if (!canCommit()) return;
    const msg = textarea.value.trim();
    state.committing = true;
    state.error = null;
    state.success = null;
    renderLiveStatus();
    updateLiveButtons();
    try {
      const result = await window.vibeyard.git.commit(gitPath, msg);
      state.message = '';
      state.success = `\u2713 Committed ${result.hash.slice(0, 7)}`;
      const liveTa = document.querySelector<HTMLTextAreaElement>('.git-commit-message');
      if (liveTa) liveTa.value = '';
      renderLiveStatus();
      // Give the toast a few seconds before clearing it from state so it
      // doesn't linger after later refreshes.
      const hashShort = result.hash.slice(0, 7);
      setTimeout(() => {
        if (state.success && state.success.includes(hashShort)) {
          state.success = null;
          renderLiveStatus();
        }
      }, 4000);
      // Force a rebuild on next refresh + kick one now.
      lastFilesKey = '';
      scheduleRefresh();
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err);
      renderLiveStatus();
    } finally {
      state.committing = false;
      updateLiveButtons();
    }
  });

  updateButtons();
  renderStatus();

  return footer;
}

/** In-place refresh of the commit footer when the file list hasn't changed
 * but we still want button labels / staged counts to stay accurate. */
function updateCommitFooterChrome(footer: HTMLElement, gitPath: string, files: GitFileEntry[]): void {
  const state = getCommitState(gitPath);
  const stagedCount = countStaged(files);
  const commitBtn = footer.querySelector<HTMLButtonElement>('.git-commit-btn');
  if (commitBtn && !state.committing) {
    commitBtn.textContent = `Commit (${stagedCount})`;
  }
}

/** Scroll-to + expand + focus the commit textarea. Used by the merge
 *  indicator's "Fix root changes" shortcut. No-op if the git panel has no
 *  active section yet. */
export function focusCommitMessage(): void {
  const container = document.getElementById('git-panel');
  if (!container || !container.firstElementChild) return;

  // Expand if collapsed.
  if (collapsed) {
    collapsed = false;
    const toggle = container.querySelector('.config-section-toggle');
    const body = container.querySelector('.config-section-body');
    toggle?.classList.remove('collapsed');
    body?.classList.remove('hidden');
    const project = appState.activeProject;
    if (project && body) loadFiles(body as HTMLElement, getActiveGitPath(project.id));
  }

  container.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // Focus after the next frame so loadFiles has had a chance to render.
  requestAnimationFrame(() => {
    const ta = container.querySelector<HTMLTextAreaElement>('.git-commit-message');
    if (ta) {
      ta.focus();
      ta.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });
}

export function scrollToGitPanel(): void {
  const container = document.getElementById('git-panel');
  if (!container || !container.firstElementChild) return;
  container.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // Expand if collapsed
  if (collapsed) {
    collapsed = false;
    const toggle = container.querySelector('.config-section-toggle');
    const body = container.querySelector('.config-section-body');
    if (toggle) toggle.classList.remove('collapsed');
    if (body) {
      body.classList.remove('hidden');
      const project = appState.activeProject;
      if (project) loadFiles(body as HTMLElement, getActiveGitPath(project.id));
    }
  }
}

export function toggleGitPanel(): void {
  const container = document.getElementById('git-panel');
  if (!container || !container.firstElementChild) return;

  container.scrollIntoView({ behavior: 'smooth', block: 'start' });
  collapsed = !collapsed;
  const toggle = container.querySelector('.config-section-toggle');
  const body = container.querySelector('.config-section-body');
  if (toggle) toggle.classList.toggle('collapsed');
  if (body) {
    body.classList.toggle('hidden');
    if (!collapsed) {
      const project = appState.activeProject;
      if (project) loadFiles(body as HTMLElement, getActiveGitPath(project.id));
    }
  }
}

export function initGitPanel(): void {
  document.addEventListener('click', hideGitContextMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideGitContextMenu(); });

  appState.on('project-changed', () => { lastFilesKey = ''; scheduleRefresh(); });
  appState.on('state-loaded', () => { lastFilesKey = ''; scheduleRefresh(); });

  // Refresh when git status counts change
  onGitStatusChange((projectId, status) => {
    if (projectId !== appState.activeProjectId) return;
    const key = `${status.staged}:${status.modified}:${status.untracked}:${status.conflicted}`;
    if (key !== lastCountKey) {
      lastCountKey = key;
      lastFilesKey = '';
      refresh();
    }
  });

  // Refresh on session working → waiting transition (don't clear lastFilesKey —
  // poll() in git-status.ts handles that when status actually changes)
  onStatusChange((_sessionId, status) => {
    if (status === 'waiting' || status === 'completed') {
      scheduleRefresh();
    }
  });

  // Refresh when worktree list or active worktree changes
  onWorktreeChange(() => { lastFilesKey = ''; scheduleRefresh(); });

  appState.on('session-changed', () => { scheduleRefresh(); });
  appState.on('preferences-changed', () => applyGitPanelVisibility());
}
