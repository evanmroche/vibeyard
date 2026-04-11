import { appState } from '../state.js';
import type { PreservedWorktreeRecord, ProviderId } from '../../shared/types.js';
import { getDisplayName } from '../../shared/session-display.js';
import {
  onChange as onMergeChange,
  getInFlight,
  type InFlightMerge,
} from '../worktree-merge-tracker.js';
import { getStatus as getSessionStatus } from '../session-activity.js';
import { performManualMerge } from '../worktree-merge-actions.js';
import { launchConflictFix } from './worktree-fix-launcher.js';
import { openConflictDetailsModal } from './worktree-conflict-details-modal.js';
import { openPendingDetailsModal } from './worktree-pending-details-modal.js';
import { dismissPreservedWorktree } from './worktree-dismiss.js';

/**
 * A worktree known to exist but not yet merged. Surfaces in the "Pending
 * merge" dropdown group alongside in-flight and preserved entries.
 *
 *  - 'active' rows come from open CLI sessions with `worktreePath` set.
 *    Merging them keeps the tab alive (terminal stays attached) and the
 *    user is asked to restart the tab to resume in the project root.
 *  - 'snapshot' rows come from `project.recentlyClosedTabs`. Merging them
 *    drops the snapshot entry on success (the tab is already gone).
 */
export interface PendingMergeEntry {
  origin: 'active' | 'snapshot';
  sessionId: string;
  sessionName: string;
  providerId: ProviderId;
  projectId: string;
  projectPath: string;
  worktreePath: string;
  worktreeBranch: string;
  worktreeBaseBranch: string;
}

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
const PENDING_GLYPH = '\u25CF'; // ●

type IndicatorMode = 'hidden' | 'pending' | 'in-flight' | 'preserved';

let indicatorEl: HTMLElement | null = null;
let dropdownEl: HTMLElement | null = null;
let documentClickHandler: ((e: MouseEvent) => void) | null = null;
let currentMode: IndicatorMode = 'hidden';
let currentTitle = '';
let offMergeChange: (() => void) | null = null;
let offPreservedChange: (() => void) | null = null;
let offStateLoaded: (() => void) | null = null;
let offSessionAdded: (() => void) | null = null;
let offSessionRemoved: (() => void) | null = null;
let offSessionChanged: (() => void) | null = null;
let offRecentlyClosedChanged: (() => void) | null = null;
let offProjectChanged: (() => void) | null = null;

function makeGlyph(glyph: string, extraClass?: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = extraClass ? `glyph ${extraClass}` : 'glyph';
  span.textContent = glyph;
  return span;
}

/**
 * The indicator scopes every group (in-flight, preserved, pending) to the
 * currently-active project so switching projects switches the dropdown.
 * When no project is active, nothing is surfaced.
 */
function getActiveProjectId(): string | null {
  return appState.activeProjectId ?? null;
}

function getPreserved(): PreservedWorktreeRecord[] {
  const activeId = getActiveProjectId();
  if (!activeId) return [];
  return appState.getPreservedWorktrees().filter(r => r.projectId === activeId);
}

/**
 * Returns true if a given sessionId belongs to the active project — either
 * as a live session or as a snapshot in recentlyClosedTabs. Used to filter
 * in-flight merges, whose tracker entries don't carry a projectId.
 */
function sessionInActiveProject(sessionId: string): boolean {
  const activeId = getActiveProjectId();
  if (!activeId) return false;
  const project = (appState.projects ?? []).find(p => p.id === activeId);
  if (!project) return false;
  if (project.sessions.some(s => s.id === sessionId)) return true;
  return (project.recentlyClosedTabs ?? []).some(e => e.session.id === sessionId);
}

function getScopedInFlight(): ReturnType<typeof getInFlight> {
  return getInFlight().filter(e => sessionInActiveProject(e.sessionId));
}

/**
 * Collect every worktree that *could* be merged right now — open sessions
 * with a worktree, plus recently-closed tab snapshots that still carry
 * worktree fields. Skips anything already surfaced under
 * Preserved/In-flight so rows don't double up.
 */
function getPending(): PendingMergeEntry[] {
  const activeId = getActiveProjectId();
  if (!activeId) return [];
  // Use the global preserved + in-flight sets for dedupe (a session can
  // only be in one project anyway). Scoping happens implicitly via the
  // active-project filter on the iteration below.
  const inFlightIds = new Set(getInFlight().map(e => e.sessionId));
  const preservedIds = new Set(appState.getPreservedWorktrees().map(r => r.sessionId));
  const out: PendingMergeEntry[] = [];

  // Defensive: tests may mock appState without a projects array.
  const projects = (appState.projects ?? []).filter(p => p.id === activeId);
  for (const project of projects) {
    for (const session of project.sessions) {
      if (!session.worktreePath || !session.worktreeBranch || !session.worktreeBaseBranch) continue;
      if (inFlightIds.has(session.id) || preservedIds.has(session.id)) continue;
      out.push({
        origin: 'active',
        sessionId: session.id,
        sessionName: getDisplayName(session),
        providerId: session.providerId ?? 'claude',
        projectId: project.id,
        projectPath: project.path,
        worktreePath: session.worktreePath,
        worktreeBranch: session.worktreeBranch,
        worktreeBaseBranch: session.worktreeBaseBranch,
      });
    }

    for (const entry of project.recentlyClosedTabs ?? []) {
      const s = entry.session;
      if (!s.worktreePath || !s.worktreeBranch || !s.worktreeBaseBranch) continue;
      if (inFlightIds.has(s.id) || preservedIds.has(s.id)) continue;
      out.push({
        origin: 'snapshot',
        sessionId: s.id,
        sessionName: getDisplayName(s),
        providerId: s.providerId ?? 'claude',
        projectId: project.id,
        projectPath: project.path,
        worktreePath: s.worktreePath,
        worktreeBranch: s.worktreeBranch,
        worktreeBaseBranch: s.worktreeBaseBranch,
      });
    }
  }

  return out;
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

  const inFlight = getScopedInFlight();
  const preserved = getPreserved();
  const pending = getPending();

  let nextMode: IndicatorMode;
  let nextTitle = '';
  if (preserved.length > 0) {
    nextMode = 'preserved';
    nextTitle = `${preserved.length} preserved worktree${preserved.length === 1 ? '' : 's'} need attention`;
  } else if (inFlight.length > 0) {
    nextMode = 'in-flight';
    nextTitle = `${inFlight.length} worktree merge${inFlight.length === 1 ? '' : 's'} in progress`;
  } else if (pending.length > 0) {
    nextMode = 'pending';
    nextTitle = `${pending.length} worktree${pending.length === 1 ? '' : 's'} pending merge`;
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

    indicatorEl.classList.remove('hidden', 'pending', 'in-flight', 'preserved');
    if (nextMode === 'hidden') {
      indicatorEl.replaceChildren();
      indicatorEl.classList.add('hidden');
      indicatorEl.removeAttribute('title');
    } else {
      indicatorEl.classList.add(nextMode);
      indicatorEl.title = nextTitle;
      let glyph: HTMLSpanElement;
      if (nextMode === 'preserved') glyph = makeGlyph(WARNING_GLYPH);
      else if (nextMode === 'in-flight') glyph = makeGlyph(SPINNER_GLYPH, 'spinner');
      else glyph = makeGlyph(PENDING_GLYPH);
      indicatorEl.replaceChildren(glyph);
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

function buildPendingRow(entry: PendingMergeEntry): HTMLElement {
  const row = document.createElement('div');
  row.className = `merge-row pending ${entry.origin}`;

  // --- Top line: session name + origin chip ---
  const top = document.createElement('div');
  top.className = 'row-top';
  const nameEl = document.createElement('span');
  nameEl.className = 'session-name';
  nameEl.textContent = entry.sessionName;
  top.appendChild(nameEl);
  const chipLabel = entry.origin === 'active' ? 'Open tab' : 'Closed tab';
  const chip = document.createElement('span');
  chip.className = `status-chip ${entry.origin === 'active' ? 'resolving' : 'resolved'}`;
  chip.textContent = chipLabel;
  top.appendChild(chip);
  row.appendChild(top);

  // --- Reason / base branch line ---
  const reasonEl = document.createElement('div');
  reasonEl.className = 'reason';
  reasonEl.textContent = `will merge into ${entry.worktreeBaseBranch}`;
  row.appendChild(reasonEl);

  // --- Metadata: worktree path ---
  const metaEl = document.createElement('div');
  metaEl.className = 'meta';
  const pathEl = document.createElement('span');
  pathEl.className = 'path';
  pathEl.textContent = entry.worktreePath;
  metaEl.appendChild(pathEl);
  row.appendChild(metaEl);

  // --- Actions row ---
  const actions = document.createElement('div');
  actions.className = 'actions';

  const mergeBtn = document.createElement('button');
  mergeBtn.className = 'action fix';
  mergeBtn.textContent = 'Merge now';
  mergeBtn.title = entry.origin === 'active'
    ? 'Commit any WIP and merge this session\u2019s worktree into the base branch'
    : 'Merge this closed tab\u2019s worktree into the base branch';
  mergeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const agentWasRunning = entry.origin === 'active'
      && getSessionStatus(entry.sessionId) === 'working';
    mergeBtn.disabled = true;
    mergeBtn.textContent = 'Merging\u2026';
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
  });
  actions.appendChild(mergeBtn);

  const detailsBtn = document.createElement('button');
  detailsBtn.className = 'action details';
  detailsBtn.textContent = 'Details';
  detailsBtn.title = 'Show diff and AI-generated description for this worktree';
  detailsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeDropdown();
    openPendingDetailsModal(entry);
  });
  actions.appendChild(detailsBtn);

  row.appendChild(actions);

  return row;
}

function populateDropdown(el: HTMLElement): void {
  el.replaceChildren();

  const inFlight = getScopedInFlight();
  const preserved = getPreserved();
  const pending = getPending();

  if (inFlight.length === 0 && preserved.length === 0 && pending.length === 0) {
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

  if (pending.length > 0) {
    const header = document.createElement('div');
    header.className = 'group-header';
    header.textContent = `Pending merge (${pending.length})`;
    el.appendChild(header);
    for (const entry of pending) el.appendChild(buildPendingRow(entry));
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
  el.style.top = `${rect.bottom + 4}px`;
  // Position off-screen first so measurement doesn't flash, then clamp.
  el.style.left = '-9999px';

  document.body.appendChild(el);
  dropdownEl = el;

  // Clamp horizontally so the dropdown never clips past the right edge of
  // the viewport. Prefer aligning the dropdown's right edge with the
  // indicator's right edge when there isn't room to align left-to-left.
  const margin = 8;
  const dropdownWidth = el.offsetWidth;
  const viewportWidth = document.documentElement.clientWidth;
  let left = rect.left;
  if (left + dropdownWidth + margin > viewportWidth) {
    left = Math.max(margin, rect.right - dropdownWidth);
  }
  if (left < margin) left = margin;
  el.style.left = `${left}px`;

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
  } else if (getScopedInFlight().length > 0 || getPreserved().length > 0 || getPending().length > 0) {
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
  // Pending-merge visibility tracks session + recently-closed lifecycles.
  // We subscribe broadly so the indicator wakes up whenever a worktree is
  // created (session-added), torn down (session-removed / session-changed
  // after a manual merge clears fields), or shuffled through the
  // recently-closed stack.
  offSessionAdded = appState.on('session-added', renderIndicator);
  offSessionRemoved = appState.on('session-removed', renderIndicator);
  offSessionChanged = appState.on('session-changed', renderIndicator);
  offRecentlyClosedChanged = appState.on('recently-closed-changed', renderIndicator);
  // Indicator is scoped to the active project — re-render when the user
  // switches so both the glyph state and dropdown contents swap over.
  offProjectChanged = appState.on('project-changed', renderIndicator);
  renderIndicator();
}

/** @internal Test-only: reset module state, DOM, and listeners. */
export function _resetForTesting(): void {
  closeDropdown();
  const offs: Array<(() => void) | null> = [
    offMergeChange,
    offPreservedChange,
    offStateLoaded,
    offSessionAdded,
    offSessionRemoved,
    offSessionChanged,
    offRecentlyClosedChanged,
    offProjectChanged,
  ];
  for (const off of offs) if (off) off();
  offMergeChange = null;
  offPreservedChange = null;
  offStateLoaded = null;
  offSessionAdded = null;
  offSessionRemoved = null;
  offSessionChanged = null;
  offRecentlyClosedChanged = null;
  offProjectChanged = null;
  if (indicatorEl) {
    indicatorEl.remove();
    indicatorEl = null;
  }
  currentMode = 'hidden';
  currentTitle = '';
}
