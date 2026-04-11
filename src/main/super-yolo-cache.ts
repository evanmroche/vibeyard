/**
 * Standalone hot cache for the `superYoloMode` preference, kept in its own
 * module so both `ipc-handlers.ts` (which refreshes it on `store:save` and
 * passes `--dangerously-skip-permissions` at spawn) and `hook-status.ts`
 * (which auto-injects `/decide\r` when a session enters the `input` state)
 * can read it without creating a circular import.
 */

let enabled = false;

export function setSuperYoloEnabled(value: boolean): void {
  enabled = value;
}

export function isSuperYoloEnabled(): boolean {
  return enabled;
}
