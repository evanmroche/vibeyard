// Shared test setup + helpers for the split state.*.test.ts files.
//
// Each state.*.test.ts file owns its own `vi.mock('./session-cost.js', ...)`
// and `vi.mock('./session-context.js', ...)` calls (they must be in the test
// file so Vitest's per-file hoisting picks them up before imports resolve).
//
// This module carries everything else: the window/crypto stubs, the shared
// store mocks, the uuid counter, and the `addProject` / `addProjectWithSessions`
// fixtures. Because `vi.stubGlobal` is a regular function call (not hoisted),
// importing this file from a test file runs those stubs *after* the test file's
// `vi.mock` calls have already been registered — which is the order Vitest
// needs.

import { vi } from 'vitest';

import { appState } from './state';

export const mockLoad = vi.fn();
export const mockSave = vi.fn();

vi.stubGlobal('window', {
  vibeyard: {
    store: { load: mockLoad, save: mockSave },
  },
});

let uuidCounter = 0;
vi.stubGlobal('crypto', {
  randomUUID: () => `uuid-${++uuidCounter}`,
});

export function resetUuidCounter(): void {
  uuidCounter = 0;
}

// Helper: add a project and return it
export function addProject(name = 'Test', path = '/test') {
  return appState.addProject(name, path);
}

// Helper: add a project with N sessions
export function addProjectWithSessions(count: number) {
  const project = addProject();
  const sessions = [];
  for (let i = 0; i < count; i++) {
    sessions.push(appState.addSession(project.id, `Session ${i + 1}`)!);
  }
  return { project, sessions };
}
