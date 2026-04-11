/**
 * Scans a CLI session's PTY output for local dev-server URLs
 * (Vite/Next/Nuxt/Astro/SvelteKit all emit a "Local: http://localhost:PORT/" line).
 *
 * Public surface:
 *   - feedSessionOutput(sessionId, chunk) → the new URL if it changed, else null
 *   - clearSession(sessionId) → release per-session state on PTY close
 *
 * The detector keeps a small ring buffer (~2KB) of recent output per session,
 * strips ANSI codes, ranks URLs on a "Local" line above other localhost matches,
 * and debounces on the last-known URL so we only emit on change.
 */

const MAX_BUFFER = 2048;

// Matches ESC-based ANSI/VT escape sequences we're likely to see in PTY output.
// CSI-style (`\x1b[...<letter>`) and OSC-style (`\x1b]...\x07` or `\x1b]...\x1b\\`).
const ANSI_REGEX = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

// Hostnames we treat as "local dev server" for detection purposes:
//   - bare `localhost`
//   - loopback IPv4 (`127.0.0.1`, `0.0.0.0`)
//   - loopback IPv6 literal (`[::1]`) — Vite/Nuxt print this when `host: true`
//   - any `*.localhost` / `*.local` / `*.test` subdomain (Tauri uses
//     `tauri.localhost`; dnsmasq setups commonly use `*.test`)
const LOCALHOST_URL_REGEX =
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[a-zA-Z0-9][a-zA-Z0-9-]*\.(?:localhost|local|test)):\d+(?:\/[^\s"'<>)\]]*)?/g;

interface SessionState {
  buffer: string;
  lastUrl: string | null;
}

const state = new Map<string, SessionState>();

function stripAnsi(input: string): string {
  return input.replace(ANSI_REGEX, '');
}

function normalizeUrl(url: string): string {
  let trimmed = url.replace(/[).,;:!?]+$/, '');
  if (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1);
  return trimmed;
}

/**
 * Pick the best localhost URL from the buffer.
 * Priority:
 *   1. A URL on a line whose prefix contains `\bLocal\b` (Vite/Next/Nuxt/etc).
 *   2. Otherwise, the last URL in the buffer (most recent wins).
 */
function pickBestUrl(buffer: string): string | null {
  const matches: Array<{ url: string; index: number }> = [];
  let m: RegExpExecArray | null;
  LOCALHOST_URL_REGEX.lastIndex = 0;
  while ((m = LOCALHOST_URL_REGEX.exec(buffer)) !== null) {
    matches.push({ url: m[0], index: m.index });
  }
  if (matches.length === 0) return null;

  // Look for one whose line contains "Local" (case-insensitive, word boundary).
  for (let i = matches.length - 1; i >= 0; i--) {
    const match = matches[i]!;
    const lineStart = buffer.lastIndexOf('\n', match.index - 1) + 1;
    const lineSoFar = buffer.slice(lineStart, match.index);
    if (/\bLocal\b/i.test(lineSoFar)) {
      return normalizeUrl(match.url);
    }
  }

  // Fallback: most recent match wins.
  return normalizeUrl(matches[matches.length - 1]!.url);
}

/**
 * Feed a chunk of PTY output for a given session. Returns the newly-detected
 * URL if it differs from the previously emitted one, else null.
 */
export function feedSessionOutput(sessionId: string, chunk: string): string | null {
  if (!chunk) return null;
  let s = state.get(sessionId);
  if (!s) {
    s = { buffer: '', lastUrl: null };
    state.set(sessionId, s);
  }

  const cleaned = stripAnsi(chunk);
  const combined = s.buffer + cleaned;
  s.buffer = combined.length > MAX_BUFFER
    ? combined.slice(combined.length - MAX_BUFFER)
    : combined;

  // Fast path: a dev-server URL needs `://` somewhere. Skip the full-buffer
  // scan on chunks that are just prompts, keystrokes, or spinner frames.
  // We still scan when the buffer tail looks like a URL prefix so a URL
  // split across two chunks ("http" + "s://…") isn't missed.
  if (!cleaned.includes(':') && !s.buffer.endsWith('http') && !s.buffer.endsWith('https')) {
    return null;
  }

  const best = pickBestUrl(s.buffer);
  if (!best || best === s.lastUrl) return null;

  s.lastUrl = best;
  return best;
}

export function clearSession(sessionId: string): void {
  state.delete(sessionId);
}

/** Test-only: wipe all session state. */
export function _resetForTesting(): void {
  state.clear();
}
