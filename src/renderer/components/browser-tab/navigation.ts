import type { BrowserTabInstance } from './types.js';

const KNOWN_SCHEMES = /^(https?|file|ftp|ftps|about|chrome|data|blob|view-source|javascript|mailto):/i;

// Kept in sync with LOCALHOST_URL_REGEX in src/main/dev-server-detector.ts.
// Covers loopback hostnames (IPv4, IPv6, `*.localhost` / `*.local` / `*.test`)
// so that a manually-navigated dev-server URL is still recognized as "safe
// to overwrite with a freshly detected one."
const LOCAL_URL =
  /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[a-zA-Z0-9][a-zA-Z0-9-]*\.(?:localhost|local|test))(?::|\/|$)/;

/**
 * True when a browser-tab URL is either empty or still pointing at a
 * localhost-family URL — i.e. safe to overwrite with a freshly-detected
 * dev-server URL without stomping on the user's manual navigation.
 */
export function isStaleLocalUrl(url: string | undefined | null): boolean {
  if (!url) return true;
  return LOCAL_URL.test(url);
}

export function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed && !KNOWN_SCHEMES.test(trimmed)) {
    return 'http://' + trimmed;
  }
  return trimmed;
}

export function navigateTo(instance: BrowserTabInstance, url: string): void {
  const normalizedUrl = normalizeUrl(url);
  if (!normalizedUrl) return;
  instance.urlInput.value = normalizedUrl;
  instance.webview.src = normalizedUrl;
  instance.newTabPage.style.display = 'none';
}
