import type { PersistedState, Preferences } from '../../shared/types.js';
import { restoreCost } from '../session-cost.js';
import { restoreContext } from '../session-context.js';
import { defaultPreferences } from './defaults.js';

type SidebarViewsShape = Partial<NonNullable<Preferences['sidebarViews']>> & { configSections?: boolean };

/**
 * Apply load-time migrations to a freshly-loaded `PersistedState`.
 * Mutates the input in place.
 *
 * Migrations applied (in order):
 *   1. Legacy `sidebarViews.costFooter` boolean → new `sidebarFooterMode` enum.
 *   2. Removed-field cleanup (e.g. `windowUsageTokenBudget`).
 *   3. Default-preferences merge for forward compatibility.
 *   4. Deprecated `configSections: false` toggle fans out to per-feature flags
 *      when none of the new flags are present yet.
 *   5. Duplicate archived session IDs (caused by `/clear` creating two entries
 *      with the same id) are reissued with fresh UUIDs.
 *   6. Strip legacy `groups` / `activeGroupId` project fields.
 */
export function migrateLoadedState(loaded: PersistedState): void {
  const legacyViews = loaded.preferences?.sidebarViews as { costFooter?: boolean } | undefined;
  if (legacyViews && 'costFooter' in legacyViews) {
    if (loaded.preferences.sidebarFooterMode === undefined) {
      loaded.preferences.sidebarFooterMode = legacyViews.costFooter ? 'cost' : 'off';
    }
    delete legacyViews.costFooter;
  }

  // Drop the removed `windowUsageTokenBudget` field from persisted state.
  if (loaded.preferences) {
    delete (loaded.preferences as unknown as Record<string, unknown>).windowUsageTokenBudget;
  }

  // Merge defaults for forward compatibility with old state files
  loaded.preferences = { ...defaultPreferences, ...loaded.preferences };

  // Migrate deprecated `configSections` toggle: a stored `false` fans out to all
  // four per-feature flags when none of the new flags are present yet.
  const sidebarViews: SidebarViewsShape = loaded.preferences.sidebarViews ?? {};
  const { configSections: legacy, ...storedRest } = sidebarViews;
  const fanOut = legacy === false &&
    storedRest.mcpServers === undefined && storedRest.agents === undefined &&
    storedRest.skills === undefined && storedRest.commands === undefined;
  loaded.preferences.sidebarViews = {
    ...defaultPreferences.sidebarViews!,
    ...storedRest,
    ...(fanOut ? { mcpServers: false, agents: false, skills: false, commands: false } : {}),
  };

  // Migrate duplicate archived session IDs (caused by /clear creating two entries with same id)
  for (const project of loaded.projects) {
    if (project.sessionHistory) {
      const seenIds = new Set<string>();
      for (const entry of project.sessionHistory) {
        if (seenIds.has(entry.id)) {
          entry.id = crypto.randomUUID();
        }
        seenIds.add(entry.id);
      }
    }
  }

  // Strip legacy per-project `groups` / `activeGroupId` fields from older state
  // files so they're gone after the next persist. Guarded to stay a true no-op
  // on subsequent loads.
  for (const project of loaded.projects) {
    const legacy = project as unknown as Record<string, unknown>;
    if ('groups' in legacy) delete legacy.groups;
    if ('activeGroupId' in legacy) delete legacy.activeGroupId;
  }

  // `detectedDevServerUrl` and `assignedDevPort` are runtime-only — dev
  // servers don't survive app restarts and ports are re-allocated on next
  // PTY spawn, so any persisted value is stale. Strip on every load.
  for (const project of loaded.projects) {
    for (const session of project.sessions) {
      if (session.detectedDevServerUrl !== undefined) {
        delete session.detectedDevServerUrl;
      }
      if (session.assignedDevPort !== undefined) {
        delete session.assignedDevPort;
      }
    }
  }

  // Recently-closed tab snapshots are runtime-only — PTYs don't survive
  // restart, and deferred worktrees were cleaned up by the quit handler.
  // Clear so stale entries don't confuse users.
  for (const project of loaded.projects) {
    if (project.recentlyClosedTabs) {
      delete (project as Record<string, unknown>).recentlyClosedTabs;
    }
  }

  // Any `browser-tab` session with a `linkedCliSessionId` was auto-created
  // by the pre-embedded-view flow as a standalone sibling tab. Hide it so
  // it renders as an embedded view behind the 🌐 toggle instead of a
  // separate tab. Fix any `activeSessionId` or split pane pointing at a
  // now-hidden session.
  for (const project of loaded.projects) {
    for (const session of project.sessions) {
      if (session.type === 'browser-tab' && session.linkedCliSessionId && !session.hiddenFromTabBar) {
        session.hiddenFromTabBar = true;
      }
    }

    const hiddenIds = new Set(project.sessions.filter((s) => s.hiddenFromTabBar).map((s) => s.id));
    if (hiddenIds.size === 0) continue;

    if (project.activeSessionId && hiddenIds.has(project.activeSessionId)) {
      const hiddenSession = project.sessions.find((s) => s.id === project.activeSessionId);
      const linkedId = hiddenSession?.linkedCliSessionId;
      const linkedVisible = linkedId ? project.sessions.find((s) => s.id === linkedId && !s.hiddenFromTabBar) : undefined;
      project.activeSessionId = linkedVisible?.id
        ?? project.sessions.find((s) => !s.hiddenFromTabBar)?.id
        ?? null;
    }

    if (project.layout?.splitPanes?.length) {
      project.layout.splitPanes = project.layout.splitPanes.filter((id) => !hiddenIds.has(id));
    }
  }
}

/**
 * Restore persisted cost and context-window data into the in-memory trackers
 * for every session in a freshly-loaded state.
 */
export function restoreSessionRuntime(loaded: PersistedState): void {
  for (const project of loaded.projects) {
    for (const session of project.sessions) {
      if (session.cost) {
        restoreCost(session.id, session.cost);
      }
      if (session.contextWindow) {
        restoreContext(session.id, session.contextWindow);
      }
    }
  }
}
