import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import type { BrowserWindow } from 'electron';
import type { CliProvider } from './provider';
import type { CliProviderMeta, ProviderConfig, SettingsValidationResult } from '../../shared/types';
import { getFullPath } from '../pty-manager';
import { installStatusLineScript, cleanupAll as cleanupHookStatus } from '../hook-status';
import { startConfigWatcher as startConfigWatch, stopConfigWatcher as stopConfigWatch } from '../config-watcher';
import { installHooksOnly, installStatusLine, getClaudeConfig } from '../claude-cli';
import { guardedInstall, validateSettings, reinstallSettings } from '../settings-guard';
import { resolveBinary, validateBinaryExists } from './resolve-binary';
import { ensureExcludeEntry } from '../worktree-manager';
import type { WorktreeContext } from '../worktree-guardrail/env';

const binaryCache = { path: null as string | null };

/**
 * Claude CLI stores each session at
 *   `~/.claude/projects/<encoded-cwd>/<cliSessionId>.jsonl`
 * where `<encoded-cwd>` is the absolute working directory with both `/` and
 * `.` replaced by `-`. `claude -r <id>` resolves the session strictly within
 * the encoded dir for the *current* cwd, so a session created inside a
 * worktree cannot be resumed from the project root unless its file is
 * relocated.
 */
function encodeClaudeCwd(cwd: string): string {
  return cwd.replace(/[/.]/g, '-');
}

function claudeProjectDir(cwd: string): string {
  return path.join(os.homedir(), '.claude', 'projects', encodeClaudeCwd(cwd));
}

/**
 * In the packaged Electron app, `__dirname` lives inside `app.asar`, which is
 * opaque to plain `node` invocations spawned by Claude Code from outside the
 * Electron runtime. We ship the guardrail hook via `asarUnpack` so there's a
 * real on-disk copy next to the archive; remap the path here. Dev/unpacked
 * installs don't contain `/app.asar/` so this is a no-op for them.
 */
export function resolveGuardrailHookPath(fromDir: string = __dirname): string {
  const raw = path.join(fromDir, '..', 'worktree-guardrail', 'hook.js');
  const asarSegment = `${path.sep}app.asar${path.sep}`;
  const unpackedSegment = `${path.sep}app.asar.unpacked${path.sep}`;
  return raw.includes(asarSegment) ? raw.replace(asarSegment, unpackedSegment) : raw;
}

export class ClaudeProvider implements CliProvider {
  readonly meta: CliProviderMeta = {
    id: 'claude',
    displayName: 'Claude Code',
    binaryName: 'claude',
    capabilities: {
      sessionResume: true,
      costTracking: true,
      contextWindow: true,
      hookStatus: true,
      configReading: true,
      shiftEnterNewline: true,
      pendingPromptTrigger: 'startup-arg',
      planModeArg: '--permission-mode plan',
      interruptKey: 'Escape',
    },
    defaultContextWindowSize: 200_000,
  };

  resolveBinaryPath(): string {
    return resolveBinary('claude', binaryCache);
  }

  validatePrerequisites(): { ok: boolean; message: string } {
    return validateBinaryExists('claude', 'Claude Code CLI', 'npm install -g @anthropic-ai/claude-code');
  }

  buildEnv(sessionId: string, baseEnv: Record<string, string>): Record<string, string> {
    const env = { ...baseEnv };
    delete env.CLAUDE_CODE; // avoid subprocess detection conflicts
    env.CLAUDE_IDE_SESSION_ID = sessionId;
    env.PATH = getFullPath();
    return env;
  }

  buildArgs(opts: { cliSessionId: string | null; isResume: boolean; extraArgs: string; initialPrompt?: string; cwd?: string; superYolo?: boolean }): string[] {
    const args: string[] = [];
    if (opts.cliSessionId) {
      if (opts.isResume) {
        // Defensive diagnostic: claude -r looks strictly under the current cwd's
        // encoded project dir. If the file isn't there, the spawn will fail with
        // "No conversation found" and the tab will auto-close on PTY exit.
        if (opts.cwd) {
          const expected = path.join(claudeProjectDir(opts.cwd), `${opts.cliSessionId}.jsonl`);
          if (!fs.existsSync(expected)) {
            console.warn(
              '[claude-provider] resuming session but expected jsonl is missing — claude -r will fail:',
              expected,
            );
          }
        }
        args.push('-r', opts.cliSessionId);
      } else {
        args.push('--session-id', opts.cliSessionId);
      }
    }
    if (opts.superYolo) {
      args.push('--dangerously-skip-permissions');
    }
    if (opts.initialPrompt) {
      args.push(opts.initialPrompt);
    }
    if (opts.extraArgs) {
      args.push(...opts.extraArgs.split(/\s+/).filter(Boolean));
    }
    return args;
  }

  async installHooks(win?: BrowserWindow | null): Promise<void> {
    await guardedInstall(win ?? null);
  }

  installStatusScripts(): void {
    installStatusLineScript();
  }

  cleanup(): void {
    stopConfigWatch();
    cleanupHookStatus();
  }

  startConfigWatcher(win: BrowserWindow, projectPath: string): void {
    startConfigWatch(win, projectPath, 'claude');
  }

  stopConfigWatcher(): void {
    stopConfigWatch();
  }

  async getConfig(projectPath: string): Promise<ProviderConfig> {
    return getClaudeConfig(projectPath);
  }

  validateSettings(): SettingsValidationResult {
    return validateSettings();
  }

  reinstallSettings(): void {
    reinstallSettings();
    installStatusLineScript();
  }

  getShiftEnterSequence(): string | null {
    return '\x1b[13;2u';
  }

  /**
   * Move every `*.jsonl` session file out of the encoded-`fromCwd` project
   * directory and into the encoded-`toCwd` directory, so `claude -r <id>`
   * can find them after a per-session worktree has been pruned. Best-effort:
   * skips files whose name already exists at the destination, swallows IO
   * errors, and removes the source dir if it ends up empty.
   */
  relocateSessionFiles(fromCwd: string, toCwd: string): void {
    if (fromCwd === toCwd) return;
    const fromDir = claudeProjectDir(fromCwd);
    const toDir = claudeProjectDir(toCwd);
    if (!fs.existsSync(fromDir)) return;
    let movedAny = false;
    try {
      fs.mkdirSync(toDir, { recursive: true });
      for (const name of fs.readdirSync(fromDir)) {
        if (!name.endsWith('.jsonl')) continue;
        const src = path.join(fromDir, name);
        const dest = path.join(toDir, name);
        if (fs.existsSync(dest)) continue; // never clobber an existing session at the destination
        try {
          fs.renameSync(src, dest);
          movedAny = true;
        } catch {
          // Cross-device or permission edge case — fall back to copy + unlink
          try {
            fs.copyFileSync(src, dest);
            fs.unlinkSync(src);
            movedAny = true;
          } catch (copyErr) {
            console.warn('[claude-provider] relocateSessionFiles: failed to move', src, '->', dest, copyErr);
          }
        }
      }
    } catch (err) {
      console.warn('[claude-provider] relocateSessionFiles failed:', err);
    }
    // Best-effort: drop the now-empty source dir so it doesn't pollute Claude's project list.
    // Skip the rescan entirely if nothing moved — the dir's contents are unchanged.
    if (movedAny) {
      try {
        if (fs.readdirSync(fromDir).length === 0) fs.rmdirSync(fromDir);
      } catch { /* non-fatal */ }
    }
  }

  /**
   * Write a per-session `.claude/settings.local.json` into the worktree that
   * registers a PreToolUse hook pointing at Vibeyard's compiled guardrail
   * script.
   *
   * We target `settings.local.json` (not `settings.json`) because by Claude
   * Code convention the `.local` variant is gitignored — this avoids any
   * risk of Vibeyard's absolute hook script path leaking into the user's
   * main branch via the auto-merge lifecycle. We also defensively add the
   * file to the worktree's `.git/info/exclude` as a second line of defense.
   *
   * Best-effort: any filesystem error is logged and swallowed — a missing
   * guardrail is better than a session that won't start.
   */
  installWorktreeGuardrails(opts: WorktreeContext): void {
    try {
      const hookScriptPath = resolveGuardrailHookPath();
      const settingsDir = path.join(opts.worktreePath, '.claude');
      const settingsFile = path.join(settingsDir, 'settings.local.json');

      const settings = {
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash',
              hooks: [
                {
                  type: 'command',
                  command: `node ${hookScriptPath}`,
                },
              ],
            },
          ],
        },
      };

      fs.mkdirSync(settingsDir, { recursive: true });
      fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n', 'utf-8');

      ensureExcludeEntry(opts.worktreePath, '.claude/settings.local.json');
    } catch (err) {
      console.warn('[claude-provider] installWorktreeGuardrails failed:', err);
    }
  }

  /**
   * Runs `claude -p "<prompt>"` in `cwd` and returns the trimmed stdout.
   * Used to synthesize worktree summary labels using the user's existing
   * Claude auth — no extra config needed.
   *
   * Swallows all errors. Returns `null` on non-zero exit, timeout, empty
   * output, or any spawn failure so callers (background summarizers) can
   * fall back to the existing session name without surfacing noise.
   */
  runHeadlessQuery(prompt: string, cwd: string, opts?: { timeoutMs?: number }): Promise<string | null> {
    const timeoutMs = opts?.timeoutMs ?? 20_000;
    return new Promise<string | null>((resolve) => {
      let binary: string;
      try {
        binary = this.resolveBinaryPath();
      } catch {
        resolve(null);
        return;
      }
      const env = this.buildEnv('headless', process.env as Record<string, string>);
      execFile(
        binary,
        ['-p', prompt],
        { cwd, env, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          if (err) {
            resolve(null);
            return;
          }
          const trimmed = (stdout ?? '').toString().trim();
          resolve(trimmed.length > 0 ? trimmed : null);
        },
      );
    });
  }

  parseCostFromOutput(rawText: string): { totalCostUsd: number } | null {
    const COST_RE = /\$(\d+\.\d{2,})/g;
    let match: RegExpExecArray | null;
    let lastCost: string | null = null;
    while ((match = COST_RE.exec(rawText)) !== null) {
      lastCost = match[0];
    }
    if (lastCost) {
      return { totalCostUsd: parseFloat(lastCost.replace('$', '')) };
    }
    return null;
  }
}

/** @internal Test-only: reset cached binary path */
export function _resetCachedPath(): void {
  binaryCache.path = null;
}
