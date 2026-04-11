import { appState } from '../state.js';
import type { ProjectRecord, SessionRecord } from '../../shared/types.js';
import { findLinkedBrowserTab } from '../state/sessions.js';

/**
 * Tracks which CLI sessions currently have their embedded browser view
 * showing (instead of the terminal). Keyed by CLI session id. Applies
 * to tab, split, and swarm modes — in split/swarm the toggled session's
 * terminal is swapped for its linked browser in the same grid cell.
 */
const visibleCliSessionIds = new Set<string>();

export function isBrowserViewActive(cliSessionId: string): boolean {
  return visibleCliSessionIds.has(cliSessionId);
}

export function findLinkedHiddenBrowser(
  project: ProjectRecord,
  cliSessionId: string,
): SessionRecord | undefined {
  const linked = findLinkedBrowserTab(project, cliSessionId);
  return linked?.hiddenFromTabBar ? linked : undefined;
}

/**
 * Flip the embedded browser view for `cliSessionId`. If turning on and no
 * hidden linked browser exists yet, does nothing — the detector must have
 * fired at least once to pre-create it.
 */
export function toggleBrowserView(projectId: string, cliSessionId: string): void {
  const project = appState.projects.find((p) => p.id === projectId);
  if (!project) return;

  const willShow = !visibleCliSessionIds.has(cliSessionId);
  if (willShow && !findLinkedHiddenBrowser(project, cliSessionId)) return;

  if (willShow) {
    visibleCliSessionIds.add(cliSessionId);
  } else {
    visibleCliSessionIds.delete(cliSessionId);
  }

  appState.emit('session-changed');
}

/** Called on session removal to forget any stale toggle state. */
export function clearBrowserView(cliSessionId: string): void {
  visibleCliSessionIds.delete(cliSessionId);
}

/** Test-only: wipe all toggle state. */
export function _resetForTesting(): void {
  visibleCliSessionIds.clear();
}
