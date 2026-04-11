import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserErrorOverlay, shouldIgnoreLoadFailure } from './browser-error-overlay.js';

describe('shouldIgnoreLoadFailure', () => {
  it('ignores ERR_ABORTED (-3) regardless of frame', () => {
    expect(shouldIgnoreLoadFailure(-3, true)).toBe(true);
    expect(shouldIgnoreLoadFailure(-3, false)).toBe(true);
  });

  it('ignores subframe failures', () => {
    expect(shouldIgnoreLoadFailure(-102, false)).toBe(true);
  });

  it('surfaces main-frame ERR_CONNECTION_REFUSED', () => {
    expect(shouldIgnoreLoadFailure(-102, true)).toBe(false);
  });

  it('surfaces main-frame ERR_NAME_NOT_RESOLVED', () => {
    expect(shouldIgnoreLoadFailure(-105, true)).toBe(false);
  });

  it('surfaces generic main-frame failures', () => {
    expect(shouldIgnoreLoadFailure(-2, true)).toBe(false);
  });
});

interface FakeClassList {
  classes: Set<string>;
  add(c: string): void;
  remove(c: string): void;
  contains(c: string): boolean;
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  children: FakeNode[];
  classList: FakeClassList;
  listeners: Map<string, Array<() => void>>;
  appendChild(c: FakeNode): FakeNode;
  addEventListener(type: string, cb: () => void): void;
  click(): void;
}

function makeFakeNode(tag: string): FakeNode {
  const classes = new Set<string>();
  const node: FakeNode = {
    tag,
    className: '',
    textContent: '',
    children: [],
    classList: {
      classes,
      add: (c) => { classes.add(c); },
      remove: (c) => { classes.delete(c); },
      contains: (c) => classes.has(c),
    },
    listeners: new Map(),
    appendChild(c) {
      node.children.push(c);
      return c;
    },
    addEventListener(type, cb) {
      const list = node.listeners.get(type) ?? [];
      list.push(cb);
      node.listeners.set(type, list);
    },
    click() {
      for (const cb of node.listeners.get('click') ?? []) cb();
    },
  };
  return node;
}

function findByClass(root: FakeNode, className: string): FakeNode | null {
  if (root.className === className) return root;
  for (const c of root.children) {
    const hit = findByClass(c, className);
    if (hit) return hit;
  }
  return null;
}

describe('createBrowserErrorOverlay', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setup() {
    vi.stubGlobal('document', {
      createElement: (tag: string) => makeFakeNode(tag),
    });
    const overlay = createBrowserErrorOverlay();
    const root = overlay.element as unknown as FakeNode;
    return { overlay, root };
  }

  it('starts hidden (no `visible` class)', () => {
    const { root } = setup();
    expect(root.classList.contains('visible')).toBe(false);
  });

  it('show() sets title + detail and adds the visible class', () => {
    const { overlay, root } = setup();
    overlay.show({ title: 'Boom', detail: 'ERR_CONNECTION_REFUSED', onRetry: () => {} });
    expect(root.classList.contains('visible')).toBe(true);
    expect(findByClass(root, 'browser-error-title')?.textContent).toBe('Boom');
    expect(findByClass(root, 'browser-error-detail')?.textContent).toBe('ERR_CONNECTION_REFUSED');
  });

  it('hide() removes the visible class', () => {
    const { overlay, root } = setup();
    overlay.show({ title: 't', detail: 'd', onRetry: () => {} });
    overlay.hide();
    expect(root.classList.contains('visible')).toBe(false);
  });

  it('clicking Retry invokes the most-recent onRetry callback', () => {
    const { overlay, root } = setup();
    const first = vi.fn();
    const second = vi.fn();
    overlay.show({ title: 't', detail: 'd', onRetry: first });
    overlay.show({ title: 't2', detail: 'd2', onRetry: second });
    findByClass(root, 'browser-error-retry')?.click();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('clicking Dismiss hides the overlay and clears the retry callback', () => {
    const { overlay, root } = setup();
    const retry = vi.fn();
    overlay.show({ title: 't', detail: 'd', onRetry: retry });
    findByClass(root, 'browser-error-dismiss')?.click();
    expect(root.classList.contains('visible')).toBe(false);
    // Subsequent retry click should be a no-op.
    findByClass(root, 'browser-error-retry')?.click();
    expect(retry).not.toHaveBeenCalled();
  });
});
