import type { SessionRecord } from './types';

/**
 * Resolve the display name for a session. Prefers the auto-generated
 * `derivedName` when present, falls back to the user-facing `name`.
 *
 * EVERY surface that renders a session label (tab bar, split layout
 * headers, pending-merge dropdown, session history, notifications,
 * snapshots) must go through this helper — otherwise the display will
 * drift between surfaces when a summary lands asynchronously.
 */
export function getDisplayName(session: Pick<SessionRecord, 'name' | 'derivedName'>): string {
  return session.derivedName || session.name;
}
