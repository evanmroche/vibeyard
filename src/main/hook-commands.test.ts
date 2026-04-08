import { describe, it, expect } from 'vitest';
import { wrapPythonHookCmd } from './hook-commands';

/**
 * Minimal POSIX shell decoder for the `sh -c '...'` strings that
 * wrapPythonHookCmd emits. It understands:
 *   - literal single-quoted spans: `'...'` (no escapes inside)
 *   - POSIX escaped single quote: `\'`
 *   - literal double-quoted spans: `"..."` with `\"` and `\\` escapes
 *   - unquoted whitespace-separated tokens
 *
 * It returns the logical argument string that `sh -c` would hand to its
 * child — enough to verify that our wrapping produces a command the shell
 * parses back into the intended Python invocation.
 */
function decodePosixShellCArg(wrapped: string): string {
  // Expect: sh -c '<body>'
  const m = /^sh -c '((?:[^'\\]|\\.|'\\'')*?)' ?$/.exec(wrapped);
  if (!m) throw new Error(`not an sh -c '...' string: ${wrapped}`);
  // Inside a POSIX single-quoted string, nothing is special. The only way
  // to include a literal `'` is to close the quote, emit `\'`, reopen.
  // So the decoder just replaces the composite `'\''` with a single quote.
  return m[1].replace(/'\\''/g, "'");
}

/**
 * Decode the inner double-quoted Python source out of the sh body:
 *   cat | /usr/bin/python3 -c "<python>" 2>/dev/null <marker>
 */
function extractInnerPython(shBody: string): string {
  const m = /-c "((?:[^"\\]|\\.)*)"/.exec(shBody);
  if (!m) throw new Error(`no python -c "..." in: ${shBody}`);
  // Shell double-quote rules: \" → ", \\ → \, other backslashes literal.
  return m[1].replace(/\\(.)/g, (_, c) => (c === '"' || c === '\\' ? c : '\\' + c));
}

describe('wrapPythonHookCmd', () => {
  it('round-trips Python code that contains single quotes', () => {
    // Regression: previously, single quotes in the Python source closed the
    // outer sh -c '...' wrapper early, corrupting the source and crashing the hook.
    const py = "status_dir=r'/var/folders/tmp/vibeyard'\nprint(status_dir)";
    const cmd = wrapPythonHookCmd('test.py', py, '# marker', false);

    const body = decodePosixShellCArg(cmd);
    expect(body).toContain('/usr/bin/python3');
    expect(body).toContain('# marker');
    expect(extractInnerPython(body)).toBe(py);
  });

  it('round-trips Python code with mixed single and double quotes', () => {
    const py = `e = {"type":"stop","path":'/tmp/a'}`;
    const cmd = wrapPythonHookCmd('test.py', py, '# marker');
    expect(extractInnerPython(decodePosixShellCArg(cmd))).toBe(py);
  });

  it('prepends `cat | ` when pipeStdin is true (default)', () => {
    const cmd = wrapPythonHookCmd('test.py', 'print(1)', '# marker');
    expect(decodePosixShellCArg(cmd)).toMatch(/^cat \| \/usr\/bin\/python3/);
  });

  it('omits `cat | ` when pipeStdin is false', () => {
    const cmd = wrapPythonHookCmd('test.py', 'print(1)', '# marker', false);
    expect(decodePosixShellCArg(cmd)).toMatch(/^\/usr\/bin\/python3/);
  });

  it('appends the hook marker so vibeyard hooks are identifiable', () => {
    const cmd = wrapPythonHookCmd('test.py', 'print(1)', '# vibeyard-hook', false);
    expect(cmd.endsWith("# vibeyard-hook'")).toBe(true);
  });
});
