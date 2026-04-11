#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook — Vibeyard worktree guardrail.
 *
 * Reads the hook JSON from stdin, delegates classification to the pure
 * `rules` module, and emits the Claude Code `hookSpecificOutput` envelope
 * for deny/ask decisions. Fail-open on every error path: a crashed hook
 * must never block Claude.
 *
 * Invoked directly by Claude Code as a child process via a `command` entry
 * in the worktree's `.claude/settings.json`. Session context is threaded in
 * via the VIBEYARD_* env vars that `spawnPty` sets on the PTY process.
 */
import { classifyCommand } from './rules';
import { readWorktreeContextFromEnv } from './env';

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

async function main(): Promise<void> {
  try {
    const raw = await readStdin();
    if (!raw) return;

    const input = JSON.parse(raw) as {
      tool_name?: string;
      tool_input?: { command?: string };
    };

    if (input?.tool_name && input.tool_name !== 'Bash') return;

    const command = input?.tool_input?.command ?? '';
    const ctx = readWorktreeContextFromEnv();
    if (!ctx.worktreePath) return;

    const decision = classifyCommand(command, ctx);
    if (decision.kind === 'allow') return;

    const payload = {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision.kind,
        permissionDecisionReason: `[Vibeyard worktree guard] ${decision.reason}`,
      },
    };
    process.stdout.write(JSON.stringify(payload));
  } catch {
    // Fail open. Do not wedge Claude on hook errors.
  }
}

main().then(
  () => process.exit(0),
  () => process.exit(0),
);
