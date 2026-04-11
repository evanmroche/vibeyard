import { appState } from '../state.js';
import { getStatus as getSessionStatus } from '../session-activity.js';
import { performManualMerge } from '../worktree-merge-actions.js';
import { escapeHtml } from './dom-search-backend.js';
import { sanitizeMarkdown } from './file-reader.js';
import type { PendingMergeEntry } from './worktree-merge-indicator.js';
import type { WorktreeDiffFile, WorktreeDiffResult } from '../../shared/types.js';

/**
 * Read-only details viewer for a pending-merge worktree (live session or
 * recently-closed tab snapshot). Shows diff stats, file list, an optional
 * "Show patch" expansion, and — when `worktreeAiDescription` is on — a
 * button that shells out to `claude -p` for a PR-style summary.
 */

let cleanupFn: (() => void) | null = null;
let currentEntry: PendingMergeEntry | null = null;
let currentRequestId: string | null = null;
// Cached from the initial getDiff call so the Generate button can hand the
// patch back to main without triggering a second `git diff` run.
let currentDiffText: string | null = null;

function getOverlay(): HTMLElement {
  let overlay = document.getElementById('worktree-pending-details-overlay');
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.id = 'worktree-pending-details-overlay';
  overlay.className = 'modal-overlay';
  overlay.style.display = 'none';
  overlay.innerHTML = `
    <div class="modal-box worktree-pending-details-box">
      <div class="modal-title">Worktree Details</div>
      <div class="modal-body worktree-pending-details-body"></div>
      <div class="modal-actions">
        <button id="wpd-reveal" class="modal-btn">Reveal in Finder</button>
        <button id="wpd-close" class="modal-btn">Close</button>
        <button id="wpd-merge" class="modal-btn primary">Merge now</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  return overlay;
}

function statusGlyph(status: WorktreeDiffFile['status']): string {
  switch (status) {
    case 'added': return 'A';
    case 'modified': return 'M';
    case 'deleted': return 'D';
    case 'renamed': return 'R';
    case 'copied': return 'C';
    case 'typechange': return 'T';
    default: return '?';
  }
}

function formatFileRow(file: WorktreeDiffFile): string {
  const glyph = statusGlyph(file.status);
  const pathLabel = file.oldPath
    ? `${escapeHtml(file.oldPath)} → ${escapeHtml(file.path)}`
    : escapeHtml(file.path);
  const stats = file.binary
    ? '<span class="wpd-file-binary">binary</span>'
    : `<span class="wpd-file-adds">+${file.additions}</span><span class="wpd-file-dels">−${file.deletions}</span>`;
  return `
    <li class="wpd-file-row wpd-file-${file.status}">
      <span class="wpd-file-status">${glyph}</span>
      <code class="wpd-file-path">${pathLabel}</code>
      <span class="wpd-file-stats">${stats}</span>
    </li>
  `;
}

function renderLoadingDiff(): string {
  return '<div class="wpd-loading">Loading diff…</div>';
}

function renderDiffError(message: string): string {
  return `
    <div class="wpd-error">
      <div>Couldn't read the diff.</div>
      <div class="wpd-error-detail">${escapeHtml(message)}</div>
      <button class="wpd-retry-diff modal-btn">Retry</button>
    </div>
  `;
}

function renderDiffSection(diff: WorktreeDiffResult): string {
  if (diff.files.length === 0) {
    return `
      <div class="wpd-stats">No changes vs base branch.</div>
    `;
  }
  const fileCount = diff.totalFiles;
  const fileNoun = fileCount === 1 ? 'file' : 'files';
  const filesHtml = diff.files.map(formatFileRow).join('');
  const truncatedNote = diff.truncated
    ? '<div class="wpd-patch-truncated">Patch truncated — open the worktree in Finder to inspect the full diff.</div>'
    : '';
  // Patch body is left empty and populated via `textContent` in
  // `wireDiffControls` — escaping a 200KB patch through innerHTML would
  // force the renderer to parse a giant HTML string.
  const patchHtml = diff.patch
    ? `
      <button class="wpd-toggle-patch modal-btn" aria-expanded="false">Show patch</button>
      <pre class="wpd-patch" hidden></pre>
      ${truncatedNote}
    `
    : '';
  return `
    <div class="wpd-stats">
      ${fileCount} ${fileNoun} · <span class="wpd-file-adds">+${diff.totalAdditions}</span><span class="wpd-file-dels">−${diff.totalDeletions}</span>
    </div>
    <ul class="wpd-file-list">${filesHtml}</ul>
    ${patchHtml}
  `;
}

function renderSummarySectionShell(): string {
  // Only the shell — button state and output are updated imperatively so
  // we don't have to re-parse user-visible markdown on every state flip.
  return `
    <div class="wpd-section wpd-summary">
      <div class="wpd-section-title">Summary</div>
      <div class="wpd-summary-actions">
        <button class="wpd-generate-desc modal-btn">Generate description</button>
      </div>
      <div class="wpd-summary-output" hidden></div>
    </div>
  `;
}

function renderBody(entry: PendingMergeEntry): void {
  const overlay = getOverlay();
  const body = overlay.querySelector('.worktree-pending-details-body')!;
  const project = appState.projects.find(p => p.id === entry.projectId);
  const projectName = project?.name ?? '(unknown project)';
  const originLabel = entry.origin === 'active' ? 'Open tab' : 'Closed tab';
  const showSummary = appState.preferences.worktreeAiDescription !== false;

  body.innerHTML = `
    <dl class="wcd-grid">
      <dt>Session</dt>
      <dd>${escapeHtml(entry.sessionName)} <span class="wcd-status resolving">${originLabel}</span></dd>

      <dt>Project</dt>
      <dd>${escapeHtml(projectName)}</dd>

      <dt>Branch</dt>
      <dd><code>${escapeHtml(entry.worktreeBranch)}</code> → <code>${escapeHtml(entry.worktreeBaseBranch)}</code></dd>

      <dt>Worktree</dt>
      <dd><code class="wcd-path">${escapeHtml(entry.worktreePath)}</code></dd>
    </dl>

    <div class="wpd-section">
      <div class="wpd-section-title">Changes</div>
      <div class="wpd-diff-container">${renderLoadingDiff()}</div>
    </div>

    ${showSummary ? renderSummarySectionShell() : ''}
  `;
}

async function loadDiff(entry: PendingMergeEntry): Promise<void> {
  const overlay = getOverlay();
  const container = overlay.querySelector('.wpd-diff-container') as HTMLElement | null;
  if (!container) return;
  container.innerHTML = renderLoadingDiff();
  try {
    const diff = await window.vibeyard.worktree.getDiff(
      entry.projectPath,
      entry.worktreePath,
      entry.worktreeBaseBranch,
    );
    // Entry may have changed while we were awaiting — bail if so.
    if (currentEntry?.sessionId !== entry.sessionId) return;
    currentDiffText = diff.patch;
    container.innerHTML = renderDiffSection(diff);
    wireDiffControls(entry, diff);
  } catch (err) {
    if (currentEntry?.sessionId !== entry.sessionId) return;
    currentDiffText = null;
    const msg = err instanceof Error ? err.message : String(err);
    container.innerHTML = renderDiffError(msg);
    const retry = container.querySelector('.wpd-retry-diff');
    retry?.addEventListener('click', () => void loadDiff(entry));
  }
}

function wireDiffControls(entry: PendingMergeEntry, diff: WorktreeDiffResult): void {
  const overlay = getOverlay();
  const toggle = overlay.querySelector('.wpd-toggle-patch') as HTMLButtonElement | null;
  const patch = overlay.querySelector('.wpd-patch') as HTMLElement | null;
  if (toggle && patch) {
    // Assign the raw patch via textContent so the browser doesn't have to
    // parse a 200KB escaped HTML string. No sanitization needed — textContent
    // is safe by construction.
    patch.textContent = diff.patch;
    toggle.addEventListener('click', () => {
      const hidden = patch.hasAttribute('hidden');
      if (hidden) {
        patch.removeAttribute('hidden');
        toggle.textContent = 'Hide patch';
        toggle.setAttribute('aria-expanded', 'true');
      } else {
        patch.setAttribute('hidden', '');
        toggle.textContent = 'Show patch';
        toggle.setAttribute('aria-expanded', 'false');
      }
    });
  }

  const generateBtn = overlay.querySelector('.wpd-generate-desc') as HTMLButtonElement | null;
  if (generateBtn) {
    generateBtn.addEventListener('click', () => void runGenerate(entry));
  }
}

async function runGenerate(entry: PendingMergeEntry): Promise<void> {
  const overlay = getOverlay();
  const output = overlay.querySelector('.wpd-summary-output') as HTMLElement | null;
  const actions = overlay.querySelector('.wpd-summary-actions') as HTMLElement | null;
  if (!output || !actions) return;

  const requestId = `wpd-${entry.sessionId}-${Date.now()}`;
  currentRequestId = requestId;

  actions.innerHTML = `
    <span class="wpd-generating">Generating description…</span>
    <button class="wpd-cancel-desc modal-btn">Cancel</button>
  `;
  output.hidden = true;
  output.innerHTML = '';

  const cancelBtn = actions.querySelector('.wpd-cancel-desc') as HTMLButtonElement | null;
  cancelBtn?.addEventListener('click', () => {
    window.vibeyard.worktree.cancelGenerateDescription(requestId);
    currentRequestId = null;
    resetSummaryActions();
  });

  try {
    const result = await window.vibeyard.worktree.generateDescription(
      entry.projectPath,
      entry.worktreePath,
      entry.worktreeBaseBranch,
      entry.worktreeBranch,
      requestId,
      currentDiffText ?? undefined,
    );
    // Guard against late resolve after cancel or modal close.
    if (currentRequestId !== requestId || currentEntry?.sessionId !== entry.sessionId) return;
    output.innerHTML = sanitizeMarkdown(result.markdown);
    output.hidden = false;
    resetSummaryActions({ regenerateLabel: 'Regenerate' });
  } catch (err) {
    if (currentRequestId !== requestId || currentEntry?.sessionId !== entry.sessionId) return;
    const msg = err instanceof Error ? err.message : String(err);
    output.innerHTML = `<div class="wpd-error-detail">${escapeHtml(msg)}</div>`;
    output.hidden = false;
    resetSummaryActions();
  }
}

function resetSummaryActions(opts: { regenerateLabel?: string } = {}): void {
  const overlay = getOverlay();
  const actions = overlay.querySelector('.wpd-summary-actions') as HTMLElement | null;
  if (!actions) return;
  const label = opts.regenerateLabel ?? 'Generate description';
  actions.innerHTML = `<button class="wpd-generate-desc modal-btn">${label}</button>`;
  const btn = actions.querySelector('.wpd-generate-desc') as HTMLButtonElement | null;
  btn?.addEventListener('click', () => {
    if (currentEntry) void runGenerate(currentEntry);
  });
}

export function openPendingDetailsModal(entry: PendingMergeEntry): void {
  closePendingDetailsModal();
  currentEntry = entry;
  currentDiffText = null;
  const overlay = getOverlay();
  renderBody(entry);
  overlay.style.display = '';
  void loadDiff(entry);

  const revealBtn = overlay.querySelector('#wpd-reveal') as HTMLButtonElement;
  const closeBtn = overlay.querySelector('#wpd-close') as HTMLButtonElement;
  const mergeBtn = overlay.querySelector('#wpd-merge') as HTMLButtonElement;

  const handleReveal = () => {
    window.vibeyard.worktree
      .reveal(entry.projectPath, entry.worktreePath)
      .catch(err => console.warn('[worktree] reveal failed:', err));
  };

  const handleClose = () => closePendingDetailsModal();

  const handleMerge = () => {
    if (!currentEntry) return;
    const agentWasRunning = entry.origin === 'active'
      && getSessionStatus(entry.sessionId) === 'working';
    mergeBtn.disabled = true;
    mergeBtn.textContent = 'Merging…';
    void performManualMerge({
      projectId: entry.projectId,
      projectPath: entry.projectPath,
      sessionId: entry.sessionId,
      sessionName: entry.sessionName,
      providerId: entry.providerId,
      worktreePath: entry.worktreePath,
      worktreeBranch: entry.worktreeBranch,
      worktreeBaseBranch: entry.worktreeBaseBranch,
      agentWasRunning,
      source: entry.origin === 'active' ? 'indicator-active' : 'indicator-snapshot',
    });
    closePendingDetailsModal();
  };

  const handleKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closePendingDetailsModal();
    }
  };

  revealBtn.addEventListener('click', handleReveal);
  closeBtn.addEventListener('click', handleClose);
  mergeBtn.addEventListener('click', handleMerge);
  document.addEventListener('keydown', handleKeydown);

  cleanupFn = () => {
    revealBtn.removeEventListener('click', handleReveal);
    closeBtn.removeEventListener('click', handleClose);
    mergeBtn.removeEventListener('click', handleMerge);
    document.removeEventListener('keydown', handleKeydown);
  };

  requestAnimationFrame(() => closeBtn.focus());
}

export function closePendingDetailsModal(): void {
  const overlay = document.getElementById('worktree-pending-details-overlay');
  if (overlay) overlay.style.display = 'none';
  // If generation was in flight, tell main to kill the child.
  if (currentRequestId) {
    window.vibeyard.worktree.cancelGenerateDescription(currentRequestId);
    currentRequestId = null;
  }
  cleanupFn?.();
  cleanupFn = null;
  currentEntry = null;
  currentDiffText = null;
}

/** @internal Test-only. */
export function _resetForTesting(): void {
  closePendingDetailsModal();
  document.getElementById('worktree-pending-details-overlay')?.remove();
}
