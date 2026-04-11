import { describe, it, expect, beforeEach } from 'vitest';
import {
  feedSessionOutput,
  clearSession,
  _resetForTesting,
} from './dev-server-detector';

describe('dev-server-detector', () => {
  beforeEach(() => {
    _resetForTesting();
  });

  it('detects a Vite "Local:" URL', () => {
    const out = [
      '',
      '  VITE v5.0.0  ready in 245 ms',
      '',
      '  ➜  Local:   http://localhost:5173/',
      '  ➜  Network: use --host to expose',
      '',
    ].join('\n');

    expect(feedSessionOutput('s1', out)).toBe('http://localhost:5173');
  });

  it('detects a Next.js "Local:" URL', () => {
    const out = [
      '> next dev',
      '',
      '- ready started server on 0.0.0.0:3000, url: http://localhost:3000',
      '- Local:        http://localhost:3000',
      '',
    ].join('\n');

    expect(feedSessionOutput('s1', out)).toBe('http://localhost:3000');
  });

  it('returns null when there is no localhost URL in the output', () => {
    expect(feedSessionOutput('s1', 'hello world\nnothing to see\n')).toBeNull();
  });

  it('handles a URL split across two feed() calls', () => {
    expect(
      feedSessionOutput('s1', '  ➜  Local:   http://localho'),
    ).toBeNull();
    expect(feedSessionOutput('s1', 'st:5174/\n')).toBe(
      'http://localhost:5174',
    );
  });

  it('debounces: same URL twice in a row returns null on the second call', () => {
    const out = '  ➜  Local:   http://localhost:5173/\n';
    expect(feedSessionOutput('s1', out)).toBe('http://localhost:5173');
    expect(feedSessionOutput('s1', out)).toBeNull();
  });

  it('re-emits when the detected URL changes (dev-server restart)', () => {
    expect(
      feedSessionOutput('s1', '  ➜  Local:   http://localhost:5173/\n'),
    ).toBe('http://localhost:5173');
    expect(
      feedSessionOutput('s1', '  ➜  Local:   http://localhost:5175/\n'),
    ).toBe('http://localhost:5175');
  });

  it('strips ANSI color codes before scanning', () => {
    const esc = '\x1b[';
    const colored = `  ${esc}32m➜${esc}0m  ${esc}1mLocal${esc}0m:   ${esc}36mhttp://localhost:5173/${esc}0m\n`;
    expect(feedSessionOutput('s1', colored)).toBe('http://localhost:5173');
  });

  it('prefers the "Local:" line over other localhost URLs', () => {
    const out = [
      'Starting dev server... connecting to http://localhost:9999/health',
      '  ➜  Local:   http://localhost:5173/',
      '',
    ].join('\n');
    expect(feedSessionOutput('s1', out)).toBe('http://localhost:5173');
  });

  it('falls back to the most recent URL when no "Local:" marker is present', () => {
    const out = [
      'Booting server at http://localhost:3000',
      'Retrying on http://localhost:3001',
      '',
    ].join('\n');
    expect(feedSessionOutput('s1', out)).toBe('http://localhost:3001');
  });

  it('normalizes trailing punctuation in the URL', () => {
    expect(
      feedSessionOutput('s1', 'Server running at http://localhost:3000/.\n'),
    ).toBe('http://localhost:3000');
  });

  it('keeps per-session state isolated', () => {
    expect(
      feedSessionOutput('s1', '  ➜  Local: http://localhost:5173/\n'),
    ).toBe('http://localhost:5173');
    // Different session should re-emit its own first detection.
    expect(
      feedSessionOutput('s2', '  ➜  Local: http://localhost:5173/\n'),
    ).toBe('http://localhost:5173');
    // Original session stays debounced.
    expect(
      feedSessionOutput('s1', '  ➜  Local: http://localhost:5173/\n'),
    ).toBeNull();
  });

  it('clearSession forgets last-known URL so the next feed re-emits', () => {
    expect(
      feedSessionOutput('s1', '  ➜  Local: http://localhost:5173/\n'),
    ).toBe('http://localhost:5173');
    clearSession('s1');
    expect(
      feedSessionOutput('s1', '  ➜  Local: http://localhost:5173/\n'),
    ).toBe('http://localhost:5173');
  });

  it('truncates the ring buffer but still detects recent URLs', () => {
    // Pump >2KB of noise first, then a real URL at the tail.
    const noise = 'x'.repeat(3000);
    feedSessionOutput('s1', noise);
    expect(
      feedSessionOutput('s1', '\n  ➜  Local:   http://localhost:5173/\n'),
    ).toBe('http://localhost:5173');
  });

  it('ignores empty chunks', () => {
    expect(feedSessionOutput('s1', '')).toBeNull();
  });

  // #11 — extended hostname families
  describe('extended loopback hostnames', () => {
    it('detects an IPv6 loopback [::1] URL', () => {
      expect(
        feedSessionOutput('s1', '  ➜  Local:   http://[::1]:5173/\n'),
      ).toBe('http://[::1]:5173');
    });

    it('detects a *.localhost URL (Tauri dev style)', () => {
      expect(
        feedSessionOutput('s1', '  ➜  Local:   http://tauri.localhost:1420/\n'),
      ).toBe('http://tauri.localhost:1420');
    });

    it('detects a *.local URL', () => {
      expect(
        feedSessionOutput('s1', '  Local: http://myapp.local:8080/\n'),
      ).toBe('http://myapp.local:8080');
    });

    it('detects a *.test URL (dnsmasq setup)', () => {
      expect(
        feedSessionOutput('s1', '  Local: http://myapp.test:3000/\n'),
      ).toBe('http://myapp.test:3000');
    });

    it('does not match random public hostnames', () => {
      expect(
        feedSessionOutput('s1', 'Visit http://example.com:80/ for docs\n'),
      ).toBeNull();
    });
  });
});
