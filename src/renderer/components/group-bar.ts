import { appState, MAX_SESSION_NAME_LENGTH } from '../state.js';
import { esc } from '../dom-utils.js';
import type { SessionGroup } from '../../shared/types.js';

/**
 * Group bar — a thin strip inside #tab-bar that renders the project's tab
 * groups as clickable pills. Hidden entirely when the project has only one
 * group (zero chrome for users who don't use grouping).
 *
 * Each pill is:
 *   - click          → switch active group
 *   - right-click    → context menu (rename, close)
 *   - drop target    → move dragged tab into this group
 * The trailing "+" adds a new empty group.
 */

const groupBarEl = document.getElementById('group-bar')!;
let activeContextMenu: HTMLElement | null = null;
let renamingGroupId: string | null = null;
let initialized = false;
let lastRenderSignature: string | null = null;

export function initGroupBar(): void {
  if (initialized) return;
  initialized = true;

  appState.on('state-loaded', render);
  appState.on('project-changed', render);
  appState.on('group-added', render);
  appState.on('group-removed', render);
  appState.on('group-renamed', render);
  appState.on('active-group-changed', render);
  appState.on('session-added', render);
  appState.on('session-removed', render);
  appState.on('session-moved', render);
  // `session-changed` fires for every status/nav event — subscribe so the pill
  // name refreshes after a rename, but the signature guard below makes the
  // common case a cheap early-return.
  appState.on('session-changed', render);

  document.addEventListener('click', hideGroupContextMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideGroupContextMenu(); });

  render();
}

/**
 * Cheap fingerprint of everything the group bar cares about. Lets render()
 * early-return when nothing visible has changed — especially important for
 * `session-changed`, which fires during normal PTY activity.
 */
function computeSignature(): string {
  const project = appState.activeProject;
  if (!project) return '∅';
  if (project.groups.length < 2) return `1:${project.id}`;
  return (
    project.id +
    '|' +
    project.activeGroupId +
    '|' +
    project.groups
      .map((g) => `${g.id}:${appState.deriveGroupName(project.id, g.id)}:${g.sessionIds.length}`)
      .join(',')
  );
}

function render(): void {
  if (groupBarEl.querySelector('input.group-rename-input')) return; // rename in flight

  const signature = computeSignature();
  if (signature === lastRenderSignature) return;
  lastRenderSignature = signature;

  const project = appState.activeProject;
  if (!project || project.groups.length < 2) {
    groupBarEl.classList.add('hidden');
    groupBarEl.innerHTML = '';
    return;
  }

  groupBarEl.classList.remove('hidden');
  groupBarEl.innerHTML = '';

  for (const group of project.groups) {
    const pill = document.createElement('div');
    const isActive = group.id === project.activeGroupId;
    pill.className = 'group-pill' + (isActive ? ' active' : '');
    pill.dataset.groupId = group.id;

    const name = appState.deriveGroupName(project.id, group.id);
    const count = group.sessionIds.length;
    pill.title = `${name} — ${count} ${count === 1 ? 'tab' : 'tabs'}`;
    pill.innerHTML = `<span class="group-pill-name">${esc(name)}</span><span class="group-pill-count">${count}</span>`;

    pill.addEventListener('click', (e) => {
      if (renamingGroupId === group.id) return;
      e.stopPropagation();
      if (!isActive) appState.setActiveGroup(project.id, group.id);
    });

    pill.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      startGroupRename(pill, group);
    });

    pill.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showGroupContextMenu(e.clientX, e.clientY, project.id, group, pill);
    });

    // Drop target: a tab dragged onto a pill moves to that group.
    pill.addEventListener('dragover', (e) => {
      if (!e.dataTransfer) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      pill.classList.add('drag-over');
    });
    pill.addEventListener('dragleave', () => pill.classList.remove('drag-over'));
    pill.addEventListener('drop', (e) => {
      e.preventDefault();
      pill.classList.remove('drag-over');
      const draggedId = e.dataTransfer?.getData('text/plain');
      if (!draggedId) return;
      appState.moveSessionToGroup(project.id, draggedId, group.id);
    });

    groupBarEl.appendChild(pill);
  }

  // Trailing "+" new-group button
  const addBtn = document.createElement('div');
  addBtn.className = 'group-pill group-pill-add';
  addBtn.title = 'New group (drag a tab here to create one with that tab)';
  addBtn.textContent = '+';
  addBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    appState.addGroup(appState.activeProjectId!);
  });
  addBtn.addEventListener('dragover', (e) => {
    if (!e.dataTransfer) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    addBtn.classList.add('drag-over');
  });
  addBtn.addEventListener('dragleave', () => addBtn.classList.remove('drag-over'));
  addBtn.addEventListener('drop', (e) => {
    e.preventDefault();
    addBtn.classList.remove('drag-over');
    const draggedId = e.dataTransfer?.getData('text/plain');
    if (!draggedId) return;
    appState.moveSessionToNewGroup(appState.activeProjectId!, draggedId);
  });
  groupBarEl.appendChild(addBtn);
}

function startGroupRename(pill: HTMLElement, group: SessionGroup): void {
  const nameSpan = pill.querySelector('.group-pill-name') as HTMLElement;
  if (!nameSpan || pill.querySelector('input')) return;
  renamingGroupId = group.id;

  const input = document.createElement('input');
  input.className = 'group-rename-input';
  input.maxLength = MAX_SESSION_NAME_LENGTH;
  input.value = appState.deriveGroupName(appState.activeProjectId!, group.id);
  const prevText = nameSpan.textContent;
  nameSpan.textContent = '';
  nameSpan.appendChild(input);
  input.select();

  let committed = false;
  const commit = (cancel = false) => {
    if (committed) return;
    committed = true;
    renamingGroupId = null;
    if (!cancel) {
      const newName = input.value.trim();
      appState.renameGroup(appState.activeProjectId!, group.id, newName);
    } else if (nameSpan) {
      nameSpan.textContent = prevText;
    }
    render();
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(false); }
    else if (e.key === 'Escape') { e.preventDefault(); commit(true); }
    e.stopPropagation();
  });
  input.addEventListener('blur', () => commit(false));
  input.addEventListener('click', (e) => e.stopPropagation());
}

function showGroupContextMenu(x: number, y: number, projectId: string, group: SessionGroup, pill: HTMLElement): void {
  hideGroupContextMenu();

  const project = appState.activeProject;
  if (!project) return;

  const menu = document.createElement('div');
  menu.className = 'tab-context-menu';
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  const renameItem = document.createElement('div');
  renameItem.className = 'tab-context-menu-item';
  renameItem.textContent = 'Rename';
  renameItem.addEventListener('click', (e) => {
    e.stopPropagation();
    hideGroupContextMenu();
    startGroupRename(pill, group);
  });
  menu.appendChild(renameItem);

  const canClose = project.groups.length > 1;
  const closeItem = document.createElement('div');
  closeItem.className = 'tab-context-menu-item' + (canClose ? '' : ' disabled');
  closeItem.textContent = 'Close group';
  if (canClose) {
    closeItem.addEventListener('click', (e) => {
      e.stopPropagation();
      hideGroupContextMenu();
      if (group.sessionIds.length === 0) {
        appState.removeGroup(projectId, group.id);
      } else {
        const name = appState.deriveGroupName(projectId, group.id);
        const plural = group.sessionIds.length === 1 ? '' : 's';
        const ok = confirm(`Close "${name}"? This will close ${group.sessionIds.length} tab${plural}.`);
        if (ok) appState.removeGroup(projectId, group.id);
      }
    });
  }
  menu.appendChild(closeItem);

  document.body.appendChild(menu);
  activeContextMenu = menu;

  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = `${window.innerWidth - rect.width - 4}px`;
  if (rect.bottom > window.innerHeight) menu.style.top = `${window.innerHeight - rect.height - 4}px`;
}

function hideGroupContextMenu(): void {
  if (activeContextMenu) {
    activeContextMenu.remove();
    activeContextMenu = null;
  }
}
