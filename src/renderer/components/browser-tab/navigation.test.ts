import { describe, it, expect } from 'vitest';
import { normalizeUrl, isStaleLocalUrl } from './navigation.js';

describe('normalizeUrl', () => {
  it('prepends http:// to bare hostnames', () => {
    expect(normalizeUrl('example.com')).toBe('http://example.com');
  });

  it('preserves http URLs', () => {
    expect(normalizeUrl('http://example.com')).toBe('http://example.com');
  });

  it('preserves https URLs', () => {
    expect(normalizeUrl('https://example.com')).toBe('https://example.com');
  });

  it('preserves file:// URLs', () => {
    expect(normalizeUrl('file:///Users/foo/index.html')).toBe('file:///Users/foo/index.html');
  });

  it('preserves about: URLs', () => {
    expect(normalizeUrl('about:blank')).toBe('about:blank');
  });

  it('trims whitespace', () => {
    expect(normalizeUrl('  example.com  ')).toBe('http://example.com');
  });

  it('returns empty string for empty input', () => {
    expect(normalizeUrl('   ')).toBe('');
  });

  it('wraps host:port with http://', () => {
    expect(normalizeUrl('localhost:3000')).toBe('http://localhost:3000');
  });

  it('wraps ip:port with http://', () => {
    expect(normalizeUrl('127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
  });

  it('preserves view-source: URLs', () => {
    expect(normalizeUrl('view-source:https://example.com')).toBe('view-source:https://example.com');
  });
});

describe('isStaleLocalUrl — #11 extended loopback families', () => {
  it('is stale when url is empty/null/undefined', () => {
    expect(isStaleLocalUrl('')).toBe(true);
    expect(isStaleLocalUrl(undefined)).toBe(true);
    expect(isStaleLocalUrl(null)).toBe(true);
  });

  it.each([
    'http://localhost:3000',
    'http://localhost:3000/admin',
    'http://127.0.0.1:8080',
    'http://0.0.0.0:5000',
    'http://[::1]:5173',
    'http://[::1]:5173/app',
    'http://tauri.localhost:1420',
    'http://myapp.local:8080',
    'http://myapp.test:3000',
    'https://localhost:443',
  ])('recognizes %s as a stale local URL (safe to overwrite)', (url) => {
    expect(isStaleLocalUrl(url)).toBe(true);
  });

  it.each([
    'https://example.com',
    'https://github.com/foo/bar',
    'https://vercel.com',
    'file:///Users/foo/index.html',
  ])('treats %s as NOT stale (preserve manual navigation)', (url) => {
    expect(isStaleLocalUrl(url)).toBe(false);
  });
});
