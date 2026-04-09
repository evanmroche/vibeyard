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
 *   6. Dead tab-groups fields (`groups`, `activeGroupId`) are stripped from
 *      every project — the tab groups feature has been removed and these
 *      fields are no longer part of `ProjectRecord`.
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

  // Strip dead tab-groups fields from every project. These fields are no
  // longer part of `ProjectRecord` after the tab groups feature was removed.
  for (const project of loaded.projects) {
    delete (project as unknown as Record<string, unknown>).groups;
    delete (project as unknown as Record<string, unknown>).activeGroupId;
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
