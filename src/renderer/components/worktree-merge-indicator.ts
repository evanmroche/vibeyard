import { appState } from '../state.js';
import type { PreservedWorktreeRecord } from '../../shared/types.js';
import {
  onChange as onMergeChange,
  getInFlight,
  hasInFlight,
  type InFlightMerge,
} from '../worktree-merge-tracker.js';
import { launchConflictFix } from './worktree-fix-launcher.js';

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
 *   are clickable: click launches a fix-mode CLI session rooted in the
 *   preserved worktree via launchConflictFix. A small × on each conflict
 *   row dismisses it without launching anything.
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

function buildPreservedRow(entry: PreservedWorktreeRecord): HTMLElement {
  const row = document.createElement('div');
  row.className = 'merge-row preserved';

  const dismissBtn = document.createElement('button');
  dismissBtn.className = 'dismiss';
  dismissBtn.textContent = '\u00D7';
  dismissBtn.title = 'Dismiss (will not retry merge)';
  dismissBtn.setAttribute('aria-label', 'Dismiss preserved worktree');
  dismissBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    appState.removePreservedWorktree(entry.sessionId);
  });

  const top = document.createElement('div');
  top.className = 'row-top';
  const nameEl = document.createElement('span');
  nameEl.className = 'session-name';
  nameEl.textContent = entry.sessionName;
  top.appendChild(nameEl);
  top.appendChild(dismissBtn);
  row.appendChild(top);

  const reasonEl = document.createElement('div');
  reasonEl.className = 'reason';
  reasonEl.textContent = entry.reason;
  row.appendChild(reasonEl);

  const pathEl = document.createElement('div');
  pathEl.className = 'path';
  pathEl.textContent = entry.worktreePath;
  row.appendChild(pathEl);

  row.addEventListener('click', () => {
    launchConflictFix(entry);
    closeDropdown();
  });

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
