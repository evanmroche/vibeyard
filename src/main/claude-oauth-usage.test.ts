import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';

vi.mock('fs', () => ({
  readFileSync: vi.fn(),
}));

vi.mock('os', () => ({
  homedir: () => '/home/test',
}));

vi.mock('child_process', () => ({
  execFileSync: vi.fn(),
}));

vi.mock('https', () => ({
  request: vi.fn(),
}));

import * as fs from 'fs';
import * as https from 'https';
import { execFileSync } from 'child_process';
import { getOauthUsage, _resetForTesting } from './claude-oauth-usage';

const VALID_KEYCHAIN_BLOB = JSON.stringify({ claudeAiOauth: { accessToken: 'kc-token-123' } });
const VALID_FILE_BLOB = JSON.stringify({ claudeAiOauth: { accessToken: 'file-token-456' } });

/** Build a mock https.request that resolves through the real (req, res) event flow. */
function mockHttpsResponse(opts: {
  statusCode: number;
  body?: string;
  headers?: Record<string, string>;
  simulate?: 'timeout' | 'error' | 'sync-throw';
}): ReturnType<typeof vi.fn> {
  const request = vi.fn((_requestOptions: any, callback?: (res: any) => void) => {
    if (opts.simulate === 'sync-throw') {
      throw new Error('sync boom');
    }

    const req = new EventEmitter() as any;
    req.destroy = vi.fn();
    req.end = vi.fn(() => {
      queueMicrotask(() => {
        if (opts.simulate === 'timeout') {
          req.emit('timeout');
          return;
        }
        if (opts.simulate === 'error') {
          req.emit('error', new Error('boom'));
          return;
        }
        const res = new EventEmitter() as any;
        res.statusCode = opts.statusCode;
        res.headers = opts.headers ?? {};
        res.setEncoding = vi.fn();
        callback?.(res);
        queueMicrotask(() => {
          if (opts.body !== undefined) res.emit('data', opts.body);
          res.emit('end');
        });
      });
    });
    return req;
  });

  vi.mocked(https.request).mockImplementation(request as any);
  return request;
}

function setNoCredentials(): void {
  vi.mocked(execFileSync).mockImplementation(() => {
    throw new Error('keychain miss');
  });
  vi.mocked(fs.readFileSync).mockImplementation(() => {
    throw new Error('ENOENT');
  });
}

function setKeychainToken(blob: string): void {
  vi.mocked(execFileSync).mockReturnValue(blob);
  vi.mocked(fs.readFileSync).mockImplementation(() => {
    throw new Error('should not be called when keychain succeeds');
  });
}

function setFileToken(blob: string): void {
  vi.mocked(execFileSync).mockImplementation(() => {
    throw new Error('keychain miss');
  });
  vi.mocked(fs.readFileSync).mockReturnValue(blob as any);
}

const originalPlatform = process.platform;

function setPlatform(p: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: p, configurable: true });
}

beforeEach(() => {
  _resetForTesting();
  vi.clearAllMocks();
  setPlatform('darwin');
});

afterEach(() => {
  setPlatform(originalPlatform);
});

describe('getOauthUsage', () => {
  it('returns no-credentials when neither keychain nor file has a token', async () => {
    setNoCredentials();
    const result = await getOauthUsage();
    expect(result.error).toBe('no-credentials');
    expect(result.fiveHourUtilization).toBeNull();
    expect(result.fiveHourResetsAt).toBeNull();
    expect(https.request).not.toHaveBeenCalled();
  });

  it('reads token from macOS keychain and sends Bearer auth', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    const request = mockHttpsResponse({
      statusCode: 200,
      body: JSON.stringify({ five_hour: { utilization: 33.3, resets_at: '2026-04-08T17:00:00Z' } }),
    });

    const result = await getOauthUsage();
    expect(result.error).toBeNull();
    expect(result.fiveHourUtilization).toBe(33.3);
    expect(result.fiveHourResetsAt).toBe('2026-04-08T17:00:00Z');

    // Assert headers
    const firstCall = request.mock.calls[0]![0] as any;
    expect(firstCall.headers.Authorization).toBe('Bearer kc-token-123');
    expect(firstCall.headers['anthropic-beta']).toBe('oauth-2025-04-20');
    expect(firstCall.host).toBe('api.anthropic.com');
    expect(firstCall.path).toBe('/api/oauth/usage');
  });

  it('falls back to .credentials.json when keychain lookup fails', async () => {
    setFileToken(VALID_FILE_BLOB);
    const request = mockHttpsResponse({
      statusCode: 200,
      body: JSON.stringify({ five_hour: { utilization: 55 } }),
    });

    const result = await getOauthUsage();
    expect(result.error).toBeNull();
    expect(result.fiveHourUtilization).toBe(55);
    const firstCall = request.mock.calls[0]![0] as any;
    expect(firstCall.headers.Authorization).toBe('Bearer file-token-456');
  });

  it('skips the keychain entirely on non-darwin platforms', async () => {
    setPlatform('linux');
    vi.mocked(execFileSync).mockImplementation((() => 'should not run') as any);
    vi.mocked(fs.readFileSync).mockImplementation((() => VALID_FILE_BLOB) as any);
    mockHttpsResponse({
      statusCode: 200,
      body: JSON.stringify({ five_hour: { utilization: 12 } }),
    });

    const result = await getOauthUsage();
    expect(execFileSync).not.toHaveBeenCalled();
    expect(result.fiveHourUtilization).toBe(12);
  });

  it('returns rate-limited on HTTP 429 and honors Retry-After header', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    mockHttpsResponse({ statusCode: 429, headers: { 'retry-after': '600' } });

    const result = await getOauthUsage();
    expect(result.error).toBe('rate-limited');
    expect(result.fiveHourUtilization).toBeNull();
  });

  it('returns api-error on non-200/non-429 status', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    mockHttpsResponse({ statusCode: 500, body: 'server error' });

    const result = await getOauthUsage();
    expect(result.error).toBe('api-error');
  });

  it('returns parse-error when the body is not valid JSON', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    mockHttpsResponse({ statusCode: 200, body: 'not { json' });

    const result = await getOauthUsage();
    expect(result.error).toBe('parse-error');
  });

  it('returns timeout when the request times out', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    mockHttpsResponse({ statusCode: 0, simulate: 'timeout' });

    const result = await getOauthUsage();
    expect(result.error).toBe('timeout');
  });

  it('returns api-error when the underlying request errors', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    mockHttpsResponse({ statusCode: 0, simulate: 'error' });

    const result = await getOauthUsage();
    expect(result.error).toBe('api-error');
  });

  it('returns api-error when https.request throws synchronously', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    mockHttpsResponse({ statusCode: 0, simulate: 'sync-throw' });

    const result = await getOauthUsage();
    expect(result.error).toBe('api-error');
  });

  it('caches successful responses for 180s', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    const request = mockHttpsResponse({
      statusCode: 200,
      body: JSON.stringify({ five_hour: { utilization: 10 } }),
    });

    const first = await getOauthUsage();
    const second = await getOauthUsage();

    expect(first).toEqual(second);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('caches error responses briefly (no-credentials is cached)', async () => {
    setNoCredentials();
    await getOauthUsage();
    await getOauthUsage();
    // execFileSync only consulted once because the error result is cached.
    expect(execFileSync).toHaveBeenCalledTimes(1);
  });

  it('handles a five_hour object missing utilization gracefully', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    mockHttpsResponse({
      statusCode: 200,
      body: JSON.stringify({ five_hour: { resets_at: '2026-04-08T17:00:00Z' } }),
    });

    const result = await getOauthUsage();
    expect(result.error).toBeNull();
    expect(result.fiveHourUtilization).toBeNull();
    expect(result.fiveHourResetsAt).toBe('2026-04-08T17:00:00Z');
  });

  it('handles a body with no five_hour object', async () => {
    setKeychainToken(VALID_KEYCHAIN_BLOB);
    mockHttpsResponse({
      statusCode: 200,
      body: JSON.stringify({ seven_day: { utilization: 20 } }),
    });

    const result = await getOauthUsage();
    expect(result.error).toBeNull();
    expect(result.fiveHourUtilization).toBeNull();
  });

  it('rejects a keychain blob without an accessToken', async () => {
    vi.mocked(execFileSync).mockImplementation((() => JSON.stringify({ claudeAiOauth: {} })) as any);
    vi.mocked(fs.readFileSync).mockImplementation(() => {
      throw new Error('ENOENT');
    });

    const result = await getOauthUsage();
    expect(result.error).toBe('no-credentials');
  });
});
