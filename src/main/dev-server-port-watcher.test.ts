import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockExecFile, mockCollectDescendantPids } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
  mockCollectDescendantPids: vi.fn(),
}));

vi.mock('child_process', () => ({
  execFile: mockExecFile,
}));

vi.mock('./pty-manager', () => ({
  collectDescendantPids: mockCollectDescendantPids,
}));

import {
  startWatching,
  stopWatching,
  parseLsofListenPorts,
  _resetForTesting,
  INITIAL_TICK_MS,
  CADENCE_MS,
} from './dev-server-port-watcher';

const isWin = process.platform === 'win32';

type ExecFileCb = (err: (Error & { code?: number }) | null, stdout: string) => void;

function stubLsof(lines: string[]): void {
  mockExecFile.mockImplementationOnce(
    (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCb) => {
      cb(null, lines.join('\n') + '\n');
      return undefined as never;
    },
  );
}

function stubLsofError(): void {
  mockExecFile.mockImplementationOnce(
    (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCb) => {
      const err = new Error('lsof failed') as Error & { code?: number };
      err.code = 127;
      cb(err, '');
      return undefined as never;
    },
  );
}

/**
 * Advance fake timers to the end of the Nth watcher tick. The first tick
 * fires at t=INITIAL_TICK_MS, subsequent ticks at CADENCE_MS intervals.
 * `vi.advanceTimersByTimeAsync` flushes microtasks between timer firings
 * so each tick's async `scanListenPorts` chain resolves before the next
 * scheduled setTimeout is reached.
 */
async function runScans(n: number): Promise<void> {
  if (n <= 0) return;
  await vi.advanceTimersByTimeAsync(INITIAL_TICK_MS + (n - 1) * CADENCE_MS);
}

describe('parseLsofListenPorts', () => {
  it('parses IPv4 localhost ports', () => {
    const out = [
      'n127.0.0.1:5173',
      'n127.0.0.1:9229',
    ].join('\n');
    expect(parseLsofListenPorts(out)).toEqual([5173, 9229]);
  });

  it('parses wildcard, IPv6, and 0.0.0.0 binds', () => {
    const out = [
      'n*:3000',
      'n[::1]:5174',
      'n0.0.0.0:8080',
      'n[::]:4000',
    ].join('\n');
    expect(parseLsofListenPorts(out)).toEqual([3000, 4000, 5174, 8080]);
  });

  it('ignores non-name header lines', () => {
    const out = [
      'p12345',
      'n127.0.0.1:5173',
      'p12346',
      'n*:5174',
    ].join('\n');
    expect(parseLsofListenPorts(out)).toEqual([5173, 5174]);
  });

  it('ignores ports below 1024', () => {
    const out = [
      'n127.0.0.1:80',
      'n127.0.0.1:443',
      'n127.0.0.1:5173',
    ].join('\n');
    expect(parseLsofListenPorts(out)).toEqual([5173]);
  });

  it('ignores non-localhost binds', () => {
    const out = [
      'n10.0.0.5:5173',
      'n192.168.1.10:3000',
      'n127.0.0.1:5174',
    ].join('\n');
    expect(parseLsofListenPorts(out)).toEqual([5174]);
  });

  it('returns an empty array for empty input', () => {
    expect(parseLsofListenPorts('')).toEqual([]);
  });

  it('dedupes when a port appears on multiple interface names', () => {
    const out = [
      'n127.0.0.1:5173',
      'n[::1]:5173',
      'n*:5173',
    ].join('\n');
    expect(parseLsofListenPorts(out)).toEqual([5173]);
  });
});

describe('dev-server-port-watcher', () => {
  beforeEach(() => {
    _resetForTesting();
    mockExecFile.mockReset();
    mockCollectDescendantPids.mockReset();
    mockCollectDescendantPids.mockResolvedValue([1000, 1001]);
    vi.useFakeTimers();
  });

  afterEach(() => {
    _resetForTesting();
    vi.useRealTimers();
  });

  it.skipIf(isWin)('records baseline on first scan and emits new ports on later scans', async () => {
    // Baseline: one pre-existing socket that should be ignored.
    stubLsof(['n127.0.0.1:9229']);
    // Next scan: dev server appears.
    stubLsof(['n127.0.0.1:9229', 'n127.0.0.1:5173']);

    const onDetected = vi.fn();
    startWatching('s1', 1000, onDetected);

    await runScans(2);

    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(onDetected).toHaveBeenCalledWith('http://localhost:5173');
  });

  it.skipIf(isWin)('picks the smallest new port when multiple appear', async () => {
    stubLsof([]);
    stubLsof(['n127.0.0.1:24678', 'n127.0.0.1:5173', 'n127.0.0.1:9229']);

    const onDetected = vi.fn();
    startWatching('s1', 1000, onDetected);

    await runScans(2);

    expect(onDetected).toHaveBeenCalledWith('http://localhost:5173');
  });

  it.skipIf(isWin)('does not re-emit while the same port stays bound', async () => {
    stubLsof([]);
    stubLsof(['n127.0.0.1:5173']);
    stubLsof(['n127.0.0.1:5173']);
    stubLsof(['n127.0.0.1:5173']);

    const onDetected = vi.fn();
    startWatching('s1', 1000, onDetected);

    await runScans(4);

    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(onDetected).toHaveBeenCalledWith('http://localhost:5173');
  });

  it.skipIf(isWin)('re-emits after the server goes down and relaunches on a new port', async () => {
    stubLsof([]);                        // baseline: empty
    stubLsof(['n127.0.0.1:5173']);       // detect 5173
    stubLsof([]);                        // server stopped
    stubLsof(['n127.0.0.1:5175']);       // relaunched on a different port

    const onDetected = vi.fn();
    startWatching('s1', 1000, onDetected);

    await runScans(4);

    expect(onDetected).toHaveBeenCalledTimes(2);
    expect(onDetected).toHaveBeenNthCalledWith(1, 'http://localhost:5173');
    expect(onDetected).toHaveBeenNthCalledWith(2, 'http://localhost:5175');
  });

  it.skipIf(isWin)('survives lsof failures without emitting and keeps polling', async () => {
    stubLsofError();                     // baseline scan fails
    stubLsofError();                     // next scan also fails
    stubLsof([]);                        // now succeeds — becomes baseline
    stubLsof(['n127.0.0.1:5173']);       // new port appears

    const onDetected = vi.fn();
    startWatching('s1', 1000, onDetected);

    await runScans(4);

    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(onDetected).toHaveBeenCalledWith('http://localhost:5173');
  });

  it.skipIf(isWin)('stops polling after stopWatching and drops pending scans', async () => {
    stubLsof([]);
    stubLsof(['n127.0.0.1:5173']);

    const onDetected = vi.fn();
    startWatching('s1', 1000, onDetected);

    // Run the baseline scan only.
    await runScans(1);
    stopWatching('s1');

    // Advance time past the next tick — nothing should fire.
    await vi.advanceTimersByTimeAsync(5000);

    expect(onDetected).not.toHaveBeenCalled();
  });

  it.skipIf(isWin)('tracks two concurrent sessions independently', async () => {
    // s1: baseline empty, then 5173 appears.
    // s2: baseline with 5174, then 3000 appears.
    //
    // Scans interleave: s1 baseline → s2 baseline → s1 detect → s2 detect.
    stubLsof([]);                        // s1 baseline
    stubLsof(['n127.0.0.1:5174']);       // s2 baseline
    stubLsof(['n127.0.0.1:5173']);       // s1 detect
    stubLsof(['n127.0.0.1:5174', 'n127.0.0.1:3000']); // s2 detect

    const onS1 = vi.fn();
    const onS2 = vi.fn();
    mockCollectDescendantPids
      .mockResolvedValueOnce([1000])
      .mockResolvedValueOnce([2000])
      .mockResolvedValueOnce([1000])
      .mockResolvedValueOnce([2000]);

    startWatching('s1', 1000, onS1);
    startWatching('s2', 2000, onS2);

    await runScans(2);

    expect(onS1).toHaveBeenCalledWith('http://localhost:5173');
    expect(onS2).toHaveBeenCalledWith('http://localhost:3000');
  });
});

describe.runIf(isWin)('dev-server-port-watcher on Windows', () => {
  it('startWatching is a no-op', () => {
    const onDetected = vi.fn();
    startWatching('s1', 1000, onDetected);
    stopWatching('s1');
    expect(onDetected).not.toHaveBeenCalled();
    expect(mockExecFile).not.toHaveBeenCalled();
  });
});
