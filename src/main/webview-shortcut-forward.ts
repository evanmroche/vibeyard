/**
 * Webview shortcut forwarding.
 *
 * When a `<webview>` tag has focus, key events don't reach the host document,
 * so renderer-level shortcut listeners can't see them. We subscribe to
 * `before-input-event` on each webview guest's webContents in the main
 * process, and forward matched shortcuts back to the host renderer via IPC.
 *
 * This module owns the set of accelerators the host wants to intercept
 * (sync'd in from the renderer at startup and on keybinding changes) and the
 * normalizer that converts an Electron `Input` into the same string format
 * the renderer produces. The two sides must agree on format — if you change
 * the normalization here, mirror it in `normalizeAccelerator` in
 * `src/renderer/shortcuts.ts`, or intercepted shortcuts will silently stop
 * matching.
 */

import type { ForwardedInput } from '../shared/types';

type AcceleratorInput = Pick<ForwardedInput, 'key' | 'control' | 'meta' | 'shift' | 'alt'>;

let interceptedAccelerators: Set<string> = new Set();

export function setInterceptedAccelerators(accels: string[]): void {
  interceptedAccelerators = new Set(accels);
}

export function getInterceptedAccelerators(): Set<string> {
  return interceptedAccelerators;
}

/**
 * Convert an Electron Input event to a normalized accelerator string.
 *
 * Format: modifiers in fixed order `ctrl+meta+shift+alt`, followed by the
 * lowercased key. Returns null for bare modifier keys (never a shortcut on
 * their own).
 */
export function inputToAccelerator(input: AcceleratorInput): string | null {
  const key = input.key;
  if (!key) return null;
  if (key === 'Control' || key === 'Meta' || key === 'Shift' || key === 'Alt') return null;

  const parts: string[] = [];
  if (input.control) parts.push('ctrl');
  if (input.meta) parts.push('meta');
  if (input.shift) parts.push('shift');
  if (input.alt) parts.push('alt');
  parts.push(key.toLowerCase());
  return parts.join('+');
}

export function inputMatchesAccelerator(
  input: AcceleratorInput,
  set: Set<string>,
): boolean {
  const accel = inputToAccelerator(input);
  if (!accel) return false;
  return set.has(accel);
}
