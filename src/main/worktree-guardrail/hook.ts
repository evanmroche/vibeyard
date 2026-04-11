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
import { classifyCommand, classifyFileWrite, type Decision } from './rules';
import { readWorktreeContextFromEnv, type WorktreeContext } from './env';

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

interface HookInput {
  tool_name?: string;
  tool_input?: { command?: string; file_path?: string; notebook_path?: string };
}

/** Tools whose `tool_input.file_path` must live inside the worktree. */
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

function decideForInput(input: HookInput, ctx: WorktreeContext): Decision {
  const tool = input?.tool_name;
  if (!tool) return { kind: 'allow' };

  if (tool === 'Bash') {
    const command = input?.tool_input?.command ?? '';
    return classifyCommand(command, ctx);
  }

  if (WRITE_TOOLS.has(tool)) {
    // NotebookEdit historically used `notebook_path`; Write/Edit use `file_path`.
    const filePath = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path ?? '';
    return classifyFileWrite(filePath, ctx);
  }

  return { kind: 'allow' };
}

async function main(): Promise<void> {
  try {
    const raw = await readStdin();
    if (!raw) return;

    const input = JSON.parse(raw) as HookInput;

    const ctx = readWorktreeContextFromEnv();
    if (!ctx.worktreePath) return;

    const decision = decideForInput(input, ctx);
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
