/**
 * Fetches the 5-hour window utilization percentage from Anthropic's
 * `GET /api/oauth/usage` endpoint, using the Claude Code OAuth access token
 * from the platform credential store.
 *
 * Credential resolution order:
 *   1. macOS Keychain: `security find-generic-password -s "Claude Code-credentials" -w`
 *   2. Fallback file:   `~/.claude/.credentials.json`
 *
 * Both sources contain `{ claudeAiOauth: { accessToken: string } }`.
 *
 * Caching: in-memory only. Success TTL 180s, error TTL 30s, 429 honors
 * Retry-After (default 300s). The sidebar polls every 30s so this cache keeps
 * real network traffic to ~1 request per 3 minutes.
 */

import * as os from 'os';
import * as path from 'path';
import * as https from 'https';
import { execFileSync } from 'child_process';
import type { ClaudeOauthUsageError } from '../shared/types';
import { readJsonSafe } from './fs-utils';

const USAGE_API_HOST = 'api.anthropic.com';
const USAGE_API_PATH = '/api/oauth/usage';
const USAGE_API_TIMEOUT_MS = 5000;
const SUCCESS_CACHE_TTL_MS = 180_000;
const ERROR_CACHE_TTL_MS = 30_000;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 300_000;
const KEYCHAIN_SERVICE = 'Claude Code-credentials';

export interface OauthUsageResult {
  /** 0–100, or null when unavailable. */
  fiveHourUtilization: number | null;
  /** ISO timestamp of the 5h window reset, or null. */
  fiveHourResetsAt: string | null;
  error: ClaudeOauthUsageError | null;
}

interface CacheEntry {
  result: OauthUsageResult;
  expiresAtMs: number;
}

let cached: CacheEntry | null = null;

/**
 * Deliberately synchronous: runs at most once per 180s (success) or 30s
 * (error) via the cache below, so the brief main-process block is bounded.
 * Switching to async exec would require matching the TTL logic.
 */
function readKeychainToken(): string | null {
  if (process.platform !== 'darwin') return null;
  try {
    const blob = execFileSync(
      'security',
      ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'],
      { encoding: 'utf-8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return extractTokenFromBlob(blob.trim());
  } catch {
    return null;
  }
}

function readFileToken(): string | null {
  const parsed = readJsonSafe(path.join(os.homedir(), '.claude', '.credentials.json'));
  const token = (parsed as { claudeAiOauth?: { accessToken?: unknown } } | null)
    ?.claudeAiOauth?.accessToken;
  return typeof token === 'string' && token.length > 0 ? token : null;
}

function extractTokenFromBlob(blob: string): string | null {
  try {
    const parsed = JSON.parse(blob);
    const token = parsed?.claudeAiOauth?.accessToken;
    return typeof token === 'string' && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

function resolveAccessToken(): string | null {
  return readKeychainToken() ?? readFileToken();
}

interface HttpResponse {
  statusCode: number;
  body: string;
  retryAfterSeconds?: number;
}

function parseRetryAfterSeconds(header: string | string[] | undefined): number | undefined {
  if (!header) return undefined;
  const raw = Array.isArray(header) ? header[0] : header;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, Math.floor((dateMs - Date.now()) / 1000));
  }
  return undefined;
}

function requestUsage(token: string): Promise<HttpResponse | { kind: 'timeout' }> {
  return new Promise((resolve) => {
    // `done` guards against the post-destroy 'error' event clobbering a prior
    // timeout result, and against any double-resolve from racing listeners.
    let done = false;
    const finish = (value: HttpResponse | { kind: 'timeout' }) => {
      if (done) return;
      done = true;
      resolve(value);
    };

    try {
      const req = https.request(
        {
          method: 'GET',
          host: USAGE_API_HOST,
          path: USAGE_API_PATH,
          headers: {
            'Authorization': `Bearer ${token}`,
            'anthropic-beta': 'oauth-2025-04-20',
          },
          timeout: USAGE_API_TIMEOUT_MS,
        },
        (res) => {
          let body = '';
          res.setEncoding('utf-8');
          res.on('data', (chunk: string) => { body += chunk; });
          res.on('end', () => {
            finish({
              statusCode: res.statusCode ?? 0,
              body,
              retryAfterSeconds: parseRetryAfterSeconds(res.headers['retry-after']),
            });
          });
        },
      );

      req.on('timeout', () => {
        req.destroy();
        finish({ kind: 'timeout' });
      });
      req.on('error', () => {
        finish({ statusCode: 0, body: '' });
      });
      req.end();
    } catch {
      finish({ statusCode: 0, body: '' });
    }
  });
}

interface ParsedUsageBody {
  fiveHourUtilization: number | null;
  fiveHourResetsAt: string | null;
}

function parseUsageBody(body: string): ParsedUsageBody | null {
  let obj: unknown;
  try {
    obj = JSON.parse(body);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const five = (obj as { five_hour?: unknown }).five_hour;
  if (!five || typeof five !== 'object') {
    return { fiveHourUtilization: null, fiveHourResetsAt: null };
  }
  const util = (five as { utilization?: unknown }).utilization;
  const resets = (five as { resets_at?: unknown }).resets_at;
  return {
    fiveHourUtilization: typeof util === 'number' && Number.isFinite(util) ? util : null,
    fiveHourResetsAt: typeof resets === 'string' ? resets : null,
  };
}

function errorResult(error: ClaudeOauthUsageError): OauthUsageResult {
  return { fiveHourUtilization: null, fiveHourResetsAt: null, error };
}

function cacheAndReturn(result: OauthUsageResult, ttlMs: number): OauthUsageResult {
  cached = { result, expiresAtMs: Date.now() + ttlMs };
  return result;
}

/**
 * Fetch the current OAuth usage snapshot. Safe to call on every renderer
 * poll — at most one network request per 180 seconds thanks to the cache.
 */
export async function getOauthUsage(): Promise<OauthUsageResult> {
  const now = Date.now();
  if (cached && cached.expiresAtMs > now) {
    return cached.result;
  }

  const token = resolveAccessToken();
  if (!token) {
    return cacheAndReturn(errorResult('no-credentials'), ERROR_CACHE_TTL_MS);
  }

  const response = await requestUsage(token);
  if ('kind' in response) {
    return cacheAndReturn(errorResult('timeout'), ERROR_CACHE_TTL_MS);
  }

  if (response.statusCode === 429) {
    const ttl = (response.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_BACKOFF_MS / 1000) * 1000;
    return cacheAndReturn(errorResult('rate-limited'), ttl);
  }

  if (response.statusCode !== 200 || !response.body) {
    return cacheAndReturn(errorResult('api-error'), ERROR_CACHE_TTL_MS);
  }

  const parsed = parseUsageBody(response.body);
  if (!parsed) {
    return cacheAndReturn(errorResult('parse-error'), ERROR_CACHE_TTL_MS);
  }

  return cacheAndReturn(
    {
      fiveHourUtilization: parsed.fiveHourUtilization,
      fiveHourResetsAt: parsed.fiveHourResetsAt,
      error: null,
    },
    SUCCESS_CACHE_TTL_MS,
  );
}

/** @internal Test-only: reset the in-memory cache. */
export function _resetForTesting(): void {
  cached = null;
}
