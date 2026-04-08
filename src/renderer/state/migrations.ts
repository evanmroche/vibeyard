import type { PersistedState, Preferences, ProjectRecord, SessionGroup } from '../../shared/types.js';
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
 *   6. Tab groups: projects without `groups` are wrapped into a single default
 *      group containing all their sessions; orphaned / duplicate session IDs
 *      across groups are healed.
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

  // Tab groups migration + healing. Runs on every load (idempotent).
  for (const project of loaded.projects) {
    ensureDefaultGroup(project);
    healGroupMembership(project);
  }
}

/**
 * Create a default group for a legacy project (no `groups` field). The default
 * group inherits the project's current layout + activeSessionId + every
 * session, so behavior is identical for single-group users.
 */
function ensureDefaultGroup(project: ProjectRecord): void {
  if (project.groups && project.groups.length > 0) return;

  const defaultGroup: SessionGroup = {
    id: crypto.randomUUID(),
    sessionIds: project.sessions.map((s) => s.id),
    layoutMode: project.layout?.mode ?? 'swarm',
    splitDirection: project.layout?.splitDirection ?? 'horizontal',
    activeSessionId: project.activeSessionId ?? null,
  };
  project.groups = [defaultGroup];
  project.activeGroupId = defaultGroup.id;
}

/**
 * Ensure every session ID in `project.sessions` belongs to exactly one group.
 * - Orphans (sessions not in any group) are appended to the first group.
 * - Duplicates (same ID in multiple groups) keep the first occurrence.
 * - Stale IDs (in a group but not in `project.sessions`) are pruned.
 * - `project.activeGroupId` is reset to the first group if it's stale.
 */
function healGroupMembership(project: ProjectRecord): void {
  if (!project.groups || project.groups.length === 0) return;

  const validSessionIds = new Set(project.sessions.map((s) => s.id));
  const seen = new Set<string>();

  // Pass 1: prune stale IDs and dedupe across groups
  for (const group of project.groups) {
    group.sessionIds = group.sessionIds.filter((id) => {
      if (!validSessionIds.has(id)) return false;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  // Pass 2: adopt orphans into the first group
  const orphans = project.sessions.map((s) => s.id).filter((id) => !seen.has(id));
  if (orphans.length > 0) {
    project.groups[0].sessionIds.push(...orphans);
  }

  // Pass 3: reset stale activeGroupId
  if (!project.groups.some((g) => g.id === project.activeGroupId)) {
    project.activeGroupId = project.groups[0].id;
  }

  // Pass 4: each group's activeSessionId must be either null or in its sessionIds
  for (const group of project.groups) {
    if (group.activeSessionId && !group.sessionIds.includes(group.activeSessionId)) {
      group.activeSessionId = group.sessionIds[0] ?? null;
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
