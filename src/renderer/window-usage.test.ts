import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  computePercentage,
  formatTimeRemaining,
  renderProgressBar,
  DEFAULT_TOKEN_BUDGET,
  startPolling,
  stopPolling,
  onChange,
  getSnapshot,
  _resetForTesting,
} from './window-usage';
import type { ClaudeUsageSnapshot, ClaudeUsageBlock } from '../shared/types';

function makeBlock(totalTokens: number, endsAt: string = '2026-04-08T18:00:00Z'): ClaudeUsageBlock {
  return {
    startedAt: '2026-04-08T13:00:00Z',
    endsAt,
    totalTokens,
    inputTokens: totalTokens,
    outputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    isActive: true,
    entryCount: 1,
  };
}

function makeSnapshot(
  block: ClaudeUsageBlock | null,
  historicalMax = 0,
  apiOverride: Partial<Pick<ClaudeUsageSnapshot, 'fiveHourUtilization' | 'fiveHourResetsAt' | 'apiError'>> = {},
): ClaudeUsageSnapshot {
  return {
    currentBlock: block,
    historicalMaxTokens: historicalMax,
    computedAt: new Date().toISOString(),
    fiveHourUtilization: apiOverride.fiveHourUtilization ?? null,
    fiveHourResetsAt: apiOverride.fiveHourResetsAt ?? null,
    apiError: apiOverride.apiError ?? null,
  };
}

beforeEach(() => {
  _resetForTesting();
});

describe('computePercentage', () => {
  it('returns 0 for null snapshot', () => {
    expect(computePercentage(null)).toBe(0);
  });

  it('returns 0 when no current block and no API data', () => {
    expect(computePercentage(makeSnapshot(null))).toBe(0);
  });

  it('prefers Anthropic API utilization over historical max', () => {
    // currentBlock/historicalMax would yield 75%, but API says 20% — API wins.
    const snap = makeSnapshot(makeBlock(150_000), 200_000, { fiveHourUtilization: 20 });
    expect(computePercentage(snap)).toBe(20);
  });

  it('auto-scales API utilization in 0–1 range to 0–100', () => {
    const snap = makeSnapshot(makeBlock(1), 0, { fiveHourUtilization: 0.42 });
    expect(computePercentage(snap)).toBeCloseTo(42, 5);
  });

  it('clamps API utilization above 100', () => {
    const snap = makeSnapshot(makeBlock(1), 0, { fiveHourUtilization: 150 });
    expect(computePercentage(snap)).toBe(100);
  });

  it('uses API utilization even when there is no current block', () => {
    const snap = makeSnapshot(null, 0, { fiveHourUtilization: 33.3 });
    expect(computePercentage(snap)).toBeCloseTo(33.3, 5);
  });

  it('falls back to historical max when API utilization is unavailable', () => {
    const snap = makeSnapshot(makeBlock(75_000), 150_000, { apiError: 'no-credentials' });
    expect(computePercentage(snap)).toBe(50);
  });

  it('falls back to DEFAULT_TOKEN_BUDGET when both API and historical max are unavailable', () => {
    const snap = makeSnapshot(makeBlock(DEFAULT_TOKEN_BUDGET / 2), 0, { apiError: 'no-credentials' });
    expect(computePercentage(snap)).toBe(50);
  });

  it('clamps the fallback ratio above 100', () => {
    const snap = makeSnapshot(makeBlock(500_000), 100_000);
    expect(computePercentage(snap)).toBe(100);
  });
});

describe('formatTimeRemaining', () => {
  it('returns "2h 13m" for 2 hours 13 minutes', () => {
    const now = new Date('2026-04-08T12:00:00Z');
    expect(formatTimeRemaining('2026-04-08T14:13:00Z', now)).toBe('2h 13m');
  });

  it('returns minutes only when < 1h remaining', () => {
    const now = new Date('2026-04-08T12:00:00Z');
    expect(formatTimeRemaining('2026-04-08T12:47:00Z', now)).toBe('47m');
  });

  it('returns "expired" for past timestamps', () => {
    const now = new Date('2026-04-08T12:00:00Z');
    expect(formatTimeRemaining('2026-04-08T11:00:00Z', now)).toBe('expired');
  });

  it('returns "expired" at exactly 0 remaining', () => {
    const now = new Date('2026-04-08T12:00:00Z');
    expect(formatTimeRemaining('2026-04-08T12:00:00Z', now)).toBe('expired');
  });

  it('returns "—" for unparseable timestamps', () => {
    expect(formatTimeRemaining('garbage')).toBe('—');
  });
});

describe('renderProgressBar', () => {
  it('renders an empty bar at 0%', () => {
    expect(renderProgressBar(0)).toBe('[' + '-'.repeat(10) + ']');
  });

  it('renders a full bar at 100%', () => {
    expect(renderProgressBar(100)).toBe('[' + '='.repeat(10) + ']');
  });

  it('renders a half-full bar at 50%', () => {
    expect(renderProgressBar(50)).toBe('[' + '='.repeat(5) + '-'.repeat(5) + ']');
  });

  it('honors a custom width', () => {
    expect(renderProgressBar(50, 4)).toBe('[==--]');
  });

  it('clamps out-of-range values', () => {
    expect(renderProgressBar(-10)).toBe('[' + '-'.repeat(10) + ']');
    expect(renderProgressBar(150)).toBe('[' + '='.repeat(10) + ']');
  });
});

describe('polling + listeners', () => {
  /** Drain pending microtasks without advancing any fake timers. */
  async function flushMicrotasks(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    // Mock window.vibeyard.usage
    (global as any).window = {
      vibeyard: {
        usage: {
          getSnapshot: vi.fn().mockResolvedValue({
            currentBlock: makeBlock(1000),
            historicalMaxTokens: 5000,
            computedAt: new Date().toISOString(),
            fiveHourUtilization: null,
            fiveHourResetsAt: null,
            apiError: null,
          }),
        },
      },
    };
  });

  afterEach(() => {
    stopPolling();
    vi.useRealTimers();
    delete (global as any).window;
  });

  it('fetches immediately on startPolling and notifies listeners', async () => {
    const cb = vi.fn();
    onChange(cb);
    startPolling(60_000);
    await flushMicrotasks();
    expect((window.vibeyard.usage.getSnapshot as any)).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(getSnapshot()?.currentBlock?.totalTokens).toBe(1000);
  });

  it('is idempotent: calling startPolling twice only schedules one immediate fetch', async () => {
    startPolling(60_000);
    startPolling(60_000);
    await flushMicrotasks();
    expect((window.vibeyard.usage.getSnapshot as any)).toHaveBeenCalledTimes(1);
  });

  it('re-fetches after the configured interval', async () => {
    startPolling(60_000);
    await flushMicrotasks();
    expect((window.vibeyard.usage.getSnapshot as any)).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((window.vibeyard.usage.getSnapshot as any)).toHaveBeenCalledTimes(2);
  });

  it('stopPolling cancels future interval fetches', async () => {
    startPolling(60_000);
    await flushMicrotasks();
    stopPolling();
    await vi.advanceTimersByTimeAsync(120_000);
    expect((window.vibeyard.usage.getSnapshot as any)).toHaveBeenCalledTimes(1);
  });
});
