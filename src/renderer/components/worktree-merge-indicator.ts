import { appState } from '../state.js';
import type { PreservedWorktreeRecord } from '../../shared/types.js';
import {
  onChange as onMergeChange,
  getInFlight,
  hasInFlight,
  type InFlightMerge,
} from '../worktree-merge-tracker.js';
import { launchConflictFix } from './worktree-fix-launcher.js';
import { openConflictDetailsModal } from './worktree-conflict-details-modal.js';
import { dismissPreservedWorktree } from './worktree-dismiss.js';

/**
 * Topbar indicator that surfaces in-flight worktree merges and preserved
 * conflicts. Inserts itself immediately before #git-status in #tab-bar.
 *
 * Reads two sources:
 *   - In-flight merges: worktree-merge-tracker (ephemeral, per-session)
 *   - Preserved conflicts: appState.preservedWorktrees (persisted)
 *
 * - Hidden when there's nothing to report.
 * - Spinning glyph when one or more merges are in flight (no conflicts).
 * - Red warning glyph if any preserved conflict exists.
 * - Click → dropdown grouped by "In progress" / "Conflicts". Conflict rows
 *   expose three actions: [Fix] launches (or re-activates) a Fix session,
 *   [Details] opens a full details modal, [×] dismisses the record. The
 *   row itself is no longer a single click target — it's purely
 *   informational until the user picks an action. This mirrors the
 *   persistence contract on `PreservedWorktreeRecord`: launching Fix does
 *   NOT delete the record, only explicit dismiss (or an eventual
 *   successful merge) removes it.
 */

const SPINNER_GLYPH = '\u25D0'; // ◐
const WARNING_GLYPH = '\u26A0'; // ⚠

type IndicatorMode = 'hidden' | 'in-flight' | 'preserved';

let indicatorEl: HTMLElement | null = null;
let dropdownEl: HTMLElement | null = null;
let documentClickHandler: ((e: MouseEvent) => void) | null = null;
let currentMode: IndicatorMode = 'hidden';
let currentTitle = '';
let offMergeChange: (() => void) | null = null;
let offPreservedChange: (() => void) | null = null;
let offStateLoaded: (() => void) | null = null;

function makeGlyph(glyph: string, extraClass?: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = extraClass ? `glyph ${extraClass}` : 'glyph';
  span.textContent = glyph;
  return span;
}

function getPreserved(): PreservedWorktreeRecord[] {
  return appState.getPreservedWorktrees();
}

function formatRelativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const deltaMs = Date.now() - then;
  if (deltaMs < 0) return 'just now';
  const s = Math.floor(deltaMs / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

function summarizeFiles(files: string[] | undefined): string {
  if (!files || files.length === 0) return '';
  const max = 3;
  const head = files.slice(0, max).map(f => f.split('/').pop() || f).join(', ');
  if (files.length <= max) {
    return `${files.length} file${files.length === 1 ? '' : 's'}: ${head}`;
  }
  return `${files.length} files: ${head}…`;
}

function requestConflictFiles(entry: PreservedWorktreeRecord): void {
  if (entry.conflictFiles !== undefined) return;

  const project = appState.projects.find(p => p.id === entry.projectId);
  if (!project) return;

  // Fire-and-forget: on success OR failure, cache the result on the record
  // (`[]` on failure). That single source of truth also blocks retries via
  // the guard above — no separate "requested" set needed.
  window.vibeyard.worktree
    .getConflictFiles(project.path, entry.worktreePath)
    .then(files => {
      appState.updatePreservedWorktree(entry.sessionId, { conflictFiles: files });
    })
    .catch(err => {
      console.warn('[worktree] getConflictFiles failed:', err);
      appState.updatePreservedWorktree(entry.sessionId, { conflictFiles: [] });
    });
}

function closeDropdown(): void {
  if (dropdownEl) {
    dropdownEl.remove();
    dropdownEl = null;
  }
  if (documentClickHandler) {
    document.removeEventListener('click', documentClickHandler);
    documentClickHandler = null;
  }
}

function renderIndicator(): void {
  if (!indicatorEl) return;

  const inFlight = getInFlight();
  const preserved = getPreserved();

  let nextMode: IndicatorMode;
  let nextTitle = '';
  if (preserved.length > 0) {
    nextMode = 'preserved';
    nextTitle = `${preserved.length} preserved worktree${preserved.length === 1 ? '' : 's'} need attention`;
  } else if (inFlight.length > 0) {
    nextMode = 'in-flight';
    nextTitle = `${inFlight.length} worktree merge${inFlight.length === 1 ? '' : 's'} in progress`;
  } else {
    nextMode = 'hidden';
  }

  if (nextMode === 'hidden') {
    closeDropdown();
  }

  // Skip DOM work if the visible state hasn't changed. The dropdown still
  // gets re-populated below so the user sees row updates while it's open.
  const modeChanged = nextMode !== currentMode || nextTitle !== currentTitle;
  if (modeChanged) {
    currentMode = nextMode;
    currentTitle = nextTitle;

    indicatorEl.classList.remove('hidden', 'in-flight', 'preserved');
    if (nextMode === 'hidden') {
      indicatorEl.replaceChildren();
      indicatorEl.classList.add('hidden');
      indicatorEl.removeAttribute('title');
    } else {
      indicatorEl.classList.add(nextMode);
      indicatorEl.title = nextTitle;
      indicatorEl.replaceChildren(
        nextMode === 'preserved'
          ? makeGlyph(WARNING_GLYPH)
          : makeGlyph(SPINNER_GLYPH, 'spinner'),
      );
    }
  }

  if (dropdownEl) {
    populateDropdown(dropdownEl);
  }
}

function buildInFlightRow(entry: { sessionId: string } & InFlightMerge): HTMLElement {
  const row = document.createElement('div');
  row.className = 'merge-row in-flight';

  const top = document.createElement('div');
  top.className = 'row-top';
  top.appendChild(makeGlyph(SPINNER_GLYPH, 'spinner'));
  const nameEl = document.createElement('span');
  nameEl.className = 'session-name';
  nameEl.textContent = entry.sessionName;
  top.appendChild(nameEl);
  row.appendChild(top);

  const sub = document.createElement('div');
  sub.className = 'reason';
  sub.textContent = `merging into ${entry.targetBranch}\u2026`;
  row.appendChild(sub);

  return row;
}

function buildStatusChip(label: string, variant: 'resolving' | 'resolved'): HTMLElement {
  const chip = document.createElement('span');
  chip.className = `status-chip ${variant}`;
  chip.textContent = label;
  return chip;
}

function buildPreservedRow(entry: PreservedWorktreeRecord): HTMLElement {
  const row = document.createElement('div');
  row.className = 'merge-row preserved';
  if (entry.resolvedAt) row.classList.add('resolved');
  if (entry.activeFixSessionId) row.classList.add('resolving');

  // Lazy-load conflict files on first render of each row.
  requestConflictFiles(entry);

  // --- Top line: session name + status chip ---
  const top = document.createElement('div');
  top.className = 'row-top';
  const nameEl = document.createElement('span');
  nameEl.className = 'session-name';
  nameEl.textContent = entry.sessionName;
  top.appendChild(nameEl);
  if (entry.resolvedAt) {
    top.appendChild(buildStatusChip('Resolved ✓', 'resolved'));
  } else if (entry.activeFixSessionId) {
    top.appendChild(buildStatusChip('Resolving…', 'resolving'));
  }
  row.appendChild(top);

  // --- Reason ---
  const reasonEl = document.createElement('div');
  reasonEl.className = 'reason';
  reasonEl.textContent = entry.reason;
  row.appendChild(reasonEl);

  // --- File list preview (if known) ---
  if (entry.conflictFiles && entry.conflictFiles.length > 0) {
    const filesEl = document.createElement('div');
    filesEl.className = 'file-preview';
    filesEl.textContent = summarizeFiles(entry.conflictFiles);
    filesEl.title = entry.conflictFiles.join('\n');
    row.appendChild(filesEl);
  }

  // --- Metadata: path + timestamp ---
  const metaEl = document.createElement('div');
  metaEl.className = 'meta';
  const pathEl = document.createElement('span');
  pathEl.className = 'path';
  pathEl.textContent = entry.worktreePath;
  metaEl.appendChild(pathEl);
  const timeEl = document.createElement('span');
  timeEl.className = 'timestamp';
  const rel = formatRelativeTime(entry.resolvedAt ?? entry.preservedAt);
  timeEl.textContent = entry.resolvedAt ? `Resolved ${rel}` : `Preserved ${rel}`;
  metaEl.appendChild(timeEl);
  row.appendChild(metaEl);

  // --- Actions row ---
  const actions = document.createElement('div');
  actions.className = 'actions';

  const fixBtn = document.createElement('button');
  fixBtn.className = 'action fix';
  fixBtn.textContent = entry.activeFixSessionId ? 'Open Fix Tab' : 'Fix';
  fixBtn.title = entry.activeFixSessionId
    ? 'Activate the existing Fix session for this conflict'
    : 'Launch a Fix session to resolve this conflict';
  fixBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    launchConflictFix(entry);
    closeDropdown();
  });
  actions.appendChild(fixBtn);

  const detailsBtn = document.createElement('button');
  detailsBtn.className = 'action details';
  detailsBtn.textContent = 'Details';
  detailsBtn.title = 'Show full details for this conflict';
  detailsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeDropdown();
    openConflictDetailsModal(entry);
  });
  actions.appendChild(detailsBtn);

  const dismissBtn = document.createElement('button');
  dismissBtn.className = 'action dismiss';
  dismissBtn.textContent = '\u00D7';
  dismissBtn.title = 'Dismiss (will not retry merge)';
  dismissBtn.setAttribute('aria-label', 'Dismiss preserved worktree');
  dismissBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    dismissPreservedWorktree(entry);
  });
  actions.appendChild(dismissBtn);

  row.appendChild(actions);

  return row;
}

function populateDropdown(el: HTMLElement): void {
  el.replaceChildren();

  const inFlight = getInFlight();
  const preserved = getPreserved();

  if (inFlight.length === 0 && preserved.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'merge-row empty';
    empty.textContent = 'No worktree merges';
    el.appendChild(empty);
    return;
  }

  if (inFlight.length > 0) {
    const header = document.createElement('div');
    header.className = 'group-header';
    header.textContent = `In progress (${inFlight.length})`;
    el.appendChild(header);
    for (const entry of inFlight) el.appendChild(buildInFlightRow(entry));
  }

  if (preserved.length > 0) {
    const header = document.createElement('div');
    header.className = 'group-header';
    header.textContent = `Conflicts (${preserved.length})`;
    el.appendChild(header);
    for (const entry of preserved) el.appendChild(buildPreservedRow(entry));
  }
}

function openDropdown(): void {
  if (!indicatorEl) return;
  closeDropdown();

  const el = document.createElement('div');
  el.className = 'tab-context-menu worktree-merge-dropdown';
  // Stop bubble so the document-click listener doesn't immediately close it.
  el.addEventListener('click', (e) => e.stopPropagation());

  populateDropdown(el);

  const rect = indicatorEl.getBoundingClientRect();
  el.style.left = `${rect.left}px`;
  el.style.top = `${rect.bottom + 4}px`;

  document.body.appendChild(el);
  dropdownEl = el;

  // Close on outside click. Defer attachment to next tick so the click that
  // opened the dropdown doesn't itself trigger close. Bail if the dropdown
  // was torn down between schedule and callback (e.g. by _resetForTesting).
  requestAnimationFrame(() => {
    if (dropdownEl !== el) return;
    documentClickHandler = () => closeDropdown();
    document.addEventListener('click', documentClickHandler);
  });
}

function onIndicatorClick(e: MouseEvent): void {
  e.stopPropagation();
  if (dropdownEl) {
    closeDropdown();
  } else if (hasInFlight() || getPreserved().length > 0) {
    openDropdown();
  }
}

export function initWorktreeMergeIndicator(): void {
  const tabBar = document.getElementById('tab-bar');
  const gitStatus = document.getElementById('git-status');
  if (!tabBar || !gitStatus) return;

  indicatorEl = document.createElement('div');
  indicatorEl.id = 'worktree-merge-indicator';
  indicatorEl.className = 'hidden';
  indicatorEl.setAttribute('role', 'button');
  indicatorEl.setAttribute('aria-label', 'Worktree merge status');
  indicatorEl.addEventListener('click', onIndicatorClick);

  // Insert immediately before #git-status so it sits to the LEFT of the
  // branch label.
  tabBar.insertBefore(indicatorEl, gitStatus);

  offMergeChange = onMergeChange(renderIndicator);
  offPreservedChange = appState.on('preserved-worktrees-changed', renderIndicator);
  // State is loaded AFTER this init runs (see renderer/index.ts), so the
  // first renderIndicator() below sees an empty preservedWorktrees. Re-render
  // once state-loaded fires so persisted conflicts surface on startup.
  offStateLoaded = appState.on('state-loaded', renderIndicator);
  renderIndicator();
}

/** @internal Test-only: reset module state, DOM, and listeners. */
export function _resetForTesting(): void {
  closeDropdown();
  if (offMergeChange) {
    offMergeChange();
    offMergeChange = null;
  }
  if (offPreservedChange) {
    offPreservedChange();
    offPreservedChange = null;
  }
  if (offStateLoaded) {
    offStateLoaded();
    offStateLoaded = null;
  }
  if (indicatorEl) {
    indicatorEl.remove();
    indicatorEl = null;
  }
  currentMode = 'hidden';
  currentTitle = '';
}
