import type { BrowserWindow } from 'electron';
import type { CliProviderMeta, ProviderConfig, SettingsValidationResult } from '../../shared/types';
import type { WorktreeContext } from '../worktree-guardrail/env';

export interface CliProvider {
  readonly meta: CliProviderMeta;
  resolveBinaryPath(): string;
  validatePrerequisites(): { ok: boolean; message: string };
  buildEnv(sessionId: string, baseEnv: Record<string, string>): Record<string, string>;
  buildArgs(opts: { cliSessionId: string | null; isResume: boolean; extraArgs: string; initialPrompt?: string; cwd?: string; superYolo?: boolean }): string[];
  installHooks(win?: BrowserWindow | null): Promise<void>;
  installStatusScripts(): void;
  cleanup(): void;
  getConfig(projectPath: string): Promise<ProviderConfig>;
  getShiftEnterSequence(): string | null;
  validateSettings(): SettingsValidationResult;
  reinstallSettings(): void;
  parseCostFromOutput?(rawText: string): { totalCostUsd: number } | null;
  startConfigWatcher?(win: BrowserWindow, projectPath: string): void;
  stopConfigWatcher?(): void;
  /**
   * Move CLI session files stored under `fromCwd` so they are discoverable
   * from `toCwd`. Used when a per-session worktree is about to be pruned, so
   * sessions created inside it remain resumable from the project root.
   *
   * Optional — providers that don't tie session storage to cwd omit it.
   */
  relocateSessionFiles?(fromCwd: string, toCwd: string): void;

  /**
   * Write provider-specific safety hooks into a freshly-created Vibeyard
   * worktree. Currently used to register a PreToolUse hook that guards
   * against self-destructive git operations and changes to the base branch.
   *
   * Optional — providers that don't support per-session hook configuration
   * omit it.
   */
  installWorktreeGuardrails?(opts: WorktreeContext): void;

  /**
   * Run a one-shot, non-interactive query against the provider's CLI and
   * return its stdout. Used to synthesize worktree summary labels from git
   * metadata. Runs in `cwd`, so the provider's own auth/config picks up
   * naturally.
   *
   * Implementations should:
   *  - Reject after `opts.timeoutMs` (default 20_000ms).
   *  - Return `null` on timeout, non-zero exit, empty output, or any error.
   *  - Never throw — callers use this in background flows that must not
   *    affect user-visible work on failure.
   *
   * Optional — providers without a headless / print mode omit it, in which
   * case features that depend on it (e.g. auto session names) become no-ops
   * for that provider.
   */
  runHeadlessQuery?(prompt: string, cwd: string, opts?: { timeoutMs?: number }): Promise<string | null>;
}
