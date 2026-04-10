import { appState } from '../state.js';
import type { PreservedWorktreeRecord } from '../../shared/types.js';
import { escapeHtml } from './dom-search-backend.js';
import { launchConflictFix } from './worktree-fix-launcher.js';
import { dismissPreservedWorktree } from './worktree-dismiss.js';

/**
 * Read-only details viewer for a preserved worktree (merge conflict).
 * Self-contained modal with its own overlay — modeled on
 * statusline-conflict-modal.ts. Re-renders in place when the backing record
 * changes (file list lazy-load, resolving → resolved transition, etc.) so
 * the user can keep it open while they iterate.
 *
 * The modal never mutates the preserved record on its own. Every action is
 * explicit: "Launch Fix", "Open Worktree in Finder", "Dismiss", or Close.
 */

let cleanupFn: (() => void) | null = null;
let currentSessionId: string | null = null;
let lastRendered: PreservedWorktreeRecord | null = null;
let offPreservedChange: (() => void) | null = null;

/**
 * Keys we actually render. If none of these changed for the target record
 * we skip the innerHTML rebuild so text selection in the file list / the
 * `<code>` tags stays intact while the user is mid-copy.
 */
const RENDERED_KEYS: (keyof PreservedWorktreeRecord)[] = [
  'sessionName',
  'projectId',
  'branchName',
  'baseBranch',
  'reason',
  'preservedAt',
  'resolvedAt',
  'activeFixSessionId',
  'worktreePath',
  'conflictFiles',
];

function renderedKeysEqual(a: PreservedWorktreeRecord, b: PreservedWorktreeRecord): boolean {
  for (const key of RENDERED_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function getOverlay(): HTMLElement {
  let overlay = document.getElementById('worktree-conflict-details-overlay');
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.id = 'worktree-conflict-details-overlay';
  overlay.className = 'modal-overlay';
  overlay.style.display = 'none';
  overlay.innerHTML = `
    <div class="modal-box worktree-conflict-details-box">
      <div class="modal-title">Merge Conflict Details</div>
      <div class="modal-body worktree-conflict-details-body"></div>
      <div class="modal-actions">
        <button id="wcd-dismiss" class="modal-btn">Dismiss</button>
        <button id="wcd-reveal" class="modal-btn">Open Worktree</button>
        <button id="wcd-close" class="modal-btn">Close</button>
        <button id="wcd-launch" class="modal-btn primary">Launch Fix</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  return overlay;
}

function formatDate(iso: string | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

function renderBody(entry: PreservedWorktreeRecord): void {
  const overlay = getOverlay();
  const body = overlay.querySelector('.worktree-conflict-details-body')!;
  const project = appState.projects.find(p => p.id === entry.projectId);
  const projectName = project?.name ?? '(unknown project)';
  const status = entry.resolvedAt
    ? 'Resolved'
    : entry.activeFixSessionId
      ? 'Resolving'
      : 'Preserved';

  const filesHtml = entry.conflictFiles
    ? entry.conflictFiles.length === 0
      ? '<div class="wcd-files-empty">No files currently in conflict.</div>'
      : `<ul class="wcd-files">${entry.conflictFiles
          .map(f => `<li><code>${escapeHtml(f)}</code></li>`)
          .join('')}</ul>`
    : '<div class="wcd-files-loading">Loading conflict files…</div>';

  body.innerHTML = `
    <dl class="wcd-grid">
      <dt>Session</dt>
      <dd>${escapeHtml(entry.sessionName)}</dd>

      <dt>Project</dt>
      <dd>${escapeHtml(projectName)}</dd>

      <dt>Branch</dt>
      <dd><code>${escapeHtml(entry.branchName)}</code> → <code>${escapeHtml(entry.baseBranch)}</code></dd>

      <dt>Status</dt>
      <dd><span class="wcd-status ${entry.resolvedAt ? 'resolved' : entry.activeFixSessionId ? 'resolving' : 'preserved'}">${status}</span></dd>

      <dt>Preserved at</dt>
      <dd>${escapeHtml(formatDate(entry.preservedAt))}</dd>

      ${entry.resolvedAt ? `<dt>Resolved at</dt><dd>${escapeHtml(formatDate(entry.resolvedAt))}</dd>` : ''}

      <dt>Worktree</dt>
      <dd><code class="wcd-path">${escapeHtml(entry.worktreePath)}</code></dd>

      <dt>Reason</dt>
      <dd>${escapeHtml(entry.reason)}</dd>
    </dl>

    <div class="wcd-section">
      <div class="wcd-section-title">Conflicted files</div>
      ${filesHtml}
    </div>
  `;

  // Re-label the launch button based on whether a Fix session is already active.
  const launchBtn = overlay.querySelector('#wcd-launch') as HTMLButtonElement | null;
  if (launchBtn) {
    launchBtn.textContent = entry.activeFixSessionId ? 'Open Fix Tab' : 'Launch Fix';
  }
}

export function openConflictDetailsModal(entry: PreservedWorktreeRecord): void {
  // Tear down any previous instance so the event bindings don't stack.
  closeConflictDetailsModal();

  currentSessionId = entry.sessionId;
  const overlay = getOverlay();
  renderBody(entry);
  lastRendered = entry;
  overlay.style.display = '';

  const launchBtn = overlay.querySelector('#wcd-launch') as HTMLButtonElement;
  const dismissBtn = overlay.querySelector('#wcd-dismiss') as HTMLButtonElement;
  const revealBtn = overlay.querySelector('#wcd-reveal') as HTMLButtonElement;
  const closeBtn = overlay.querySelector('#wcd-close') as HTMLButtonElement;

  const getCurrent = (): PreservedWorktreeRecord | undefined =>
    appState.getPreservedWorktrees().find(r => r.sessionId === currentSessionId);

  const handleLaunch = () => {
    const current = getCurrent();
    if (current) launchConflictFix(current);
    closeConflictDetailsModal();
  };

  const handleDismiss = () => {
    const current = getCurrent();
    if (current) dismissPreservedWorktree(current);
    closeConflictDetailsModal();
  };

  const handleReveal = () => {
    const current = getCurrent();
    if (!current) return;
    const project = appState.projects.find(p => p.id === current.projectId);
    if (!project) return;
    window.vibeyard.worktree.reveal(project.path, current.worktreePath);
  };

  const handleClose = () => closeConflictDetailsModal();

  const handleKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeConflictDetailsModal();
    }
  };

  launchBtn.addEventListener('click', handleLaunch);
  dismissBtn.addEventListener('click', handleDismiss);
  revealBtn.addEventListener('click', handleReveal);
  closeBtn.addEventListener('click', handleClose);
  document.addEventListener('keydown', handleKeydown);

  // Re-render body when the target record actually changes (file list
  // loaded, resolved/resolving transition). Skip re-renders triggered by
  // sibling records mutating so text selection in the file list stays
  // intact while the user is mid-copy. Auto-close if the target record
  // was removed out from under us (explicit dismiss from elsewhere).
  offPreservedChange = appState.on('preserved-worktrees-changed', () => {
    const current = getCurrent();
    if (!current) {
      closeConflictDetailsModal();
      return;
    }
    if (lastRendered && renderedKeysEqual(lastRendered, current)) return;
    renderBody(current);
    lastRendered = current;
  });

  cleanupFn = () => {
    launchBtn.removeEventListener('click', handleLaunch);
    dismissBtn.removeEventListener('click', handleDismiss);
    revealBtn.removeEventListener('click', handleReveal);
    closeBtn.removeEventListener('click', handleClose);
    document.removeEventListener('keydown', handleKeydown);
    offPreservedChange?.();
    offPreservedChange = null;
  };

  requestAnimationFrame(() => closeBtn.focus());
}

export function closeConflictDetailsModal(): void {
  const overlay = document.getElementById('worktree-conflict-details-overlay');
  if (overlay) overlay.style.display = 'none';
  cleanupFn?.();
  cleanupFn = null;
  currentSessionId = null;
  lastRendered = null;
}

/** @internal Test-only. */
export function _resetForTesting(): void {
  closeConflictDetailsModal();
  document.getElementById('worktree-conflict-details-overlay')?.remove();
}
