/**
 * Vibeyard-rendered recovery UI for a dead/failed embedded <webview>. Lives in
 * the parent DOM so a crashed render process can't take it down with the
 * webview. Exposed via `createBrowserErrorOverlay` for pane.ts and by
 * `shouldIgnoreLoadFailure` for unit tests.
 */

export interface BrowserErrorOverlay {
  element: HTMLDivElement;
  show(args: { title: string; detail: string; onRetry: () => void }): void;
  hide(): void;
}

/**
 * Chromium fires did-fail-load with errorCode === -3 (ERR_ABORTED) on every
 * normal navigation interruption — user hit reload mid-load, navigated to a
 * new URL before the previous one finished, etc. Subframe failures leave the
 * main frame usable, so they aren't a dead-end for the user either. Only
 * main-frame non-aborted failures should trip the recovery UI.
 */
export function shouldIgnoreLoadFailure(errorCode: number, isMainFrame: boolean): boolean {
  if (errorCode === -3) return true;
  if (!isMainFrame) return true;
  return false;
}

export function createBrowserErrorOverlay(): BrowserErrorOverlay {
  const element = document.createElement('div');
  element.className = 'browser-error-overlay';

  const card = document.createElement('div');
  card.className = 'browser-error-card';

  const icon = document.createElement('div');
  icon.className = 'browser-error-icon';
  icon.textContent = '\u26A0';
  card.appendChild(icon);

  const titleEl = document.createElement('div');
  titleEl.className = 'browser-error-title';
  card.appendChild(titleEl);

  const detailEl = document.createElement('div');
  detailEl.className = 'browser-error-detail';
  card.appendChild(detailEl);

  const actions = document.createElement('div');
  actions.className = 'browser-error-actions';

  const retryBtn = document.createElement('button');
  retryBtn.className = 'browser-error-retry';
  retryBtn.textContent = 'Retry';

  const dismissBtn = document.createElement('button');
  dismissBtn.className = 'browser-error-dismiss';
  dismissBtn.textContent = 'Dismiss';

  actions.appendChild(retryBtn);
  actions.appendChild(dismissBtn);
  card.appendChild(actions);
  element.appendChild(card);

  let currentRetry: (() => void) | null = null;

  retryBtn.addEventListener('click', () => {
    currentRetry?.();
  });
  dismissBtn.addEventListener('click', () => {
    hide();
  });

  function show({ title, detail, onRetry }: { title: string; detail: string; onRetry: () => void }): void {
    titleEl.textContent = title;
    detailEl.textContent = detail;
    currentRetry = onRetry;
    element.classList.add('visible');
  }

  function hide(): void {
    if (!element.classList.contains('visible')) return;
    element.classList.remove('visible');
    currentRetry = null;
  }

  return { element, show, hide };
}
