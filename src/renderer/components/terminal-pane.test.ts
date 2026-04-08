import { beforeEach, describe, expect, it, vi } from 'vitest';

const providerCaps = new Map([
  ['claude', { costTracking: true, contextWindow: true, pendingPromptTrigger: 'startup-arg', interruptKey: 'Escape' }],
  ['gemini', { costTracking: false, contextWindow: false, pendingPromptTrigger: 'startup-arg', interruptKey: 'Escape' }],
  ['codex', { costTracking: false, contextWindow: false, pendingPromptTrigger: 'startup-arg', interruptKey: 'Escape' }],
  // Fixture provider with no interruptKey, for negative coverage of the new key handler.
  ['nokey', { costTracking: false, contextWindow: false, pendingPromptTrigger: 'startup-arg' }],
]);

const mockPtyWrite = vi.fn();
const mockPtyKill = vi.fn();

class FakeTerminal {
  cols = 120;
  rows = 30;
  private keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
  private _selection = '';

  loadAddon(): void {}
  attachCustomKeyEventHandler(handler: (e: KeyboardEvent) => boolean): void {
    this.keyHandler = handler;
  }
  simulateKey(event: Partial<KeyboardEvent>): boolean {
    return this.keyHandler ? this.keyHandler(event as KeyboardEvent) : true;
  }
  getSelection(): string { return this._selection; }
  setSelection(s: string): void { this._selection = s; }
  registerLinkProvider(): void {}
  onData(): void {}
  open(): void {}
  write(): void {}
  focus(): void {}
  dispose(): void {}
}

vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class FakeFitAddon {
    fit(): void {}
  },
}));

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class FakeWebglAddon {},
}));

vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class FakeSearchAddon {},
}));

vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class FakeWebLinksAddon {
    constructor(_cb: unknown) {}
  },
}));

vi.mock('../session-activity.js', () => ({
  initSession: vi.fn(),
  notifyInterrupt: vi.fn(),
  removeSession: vi.fn(),
  getStatus: vi.fn(() => 'idle'),
}));

vi.mock('../session-insights.js', () => ({
  markFreshSession: vi.fn(),
}));

vi.mock('../session-cost.js', () => ({
  removeSession: vi.fn(),
}));

vi.mock('../session-context.js', () => ({
  removeSession: vi.fn(),
}));

vi.mock('../provider-availability.js', () => ({
  getProviderCapabilities: vi.fn((providerId: string) => providerCaps.get(providerId) ?? null),
}));

vi.mock('./terminal-link-provider.js', () => ({
  FilePathLinkProvider: class FakeFilePathLinkProvider {},
  GithubLinkProvider: class FakeGithubLinkProvider {},
}));

class FakeClassList {
  private values = new Set<string>();

  add(...tokens: string[]): void {
    for (const token of tokens) this.values.add(token);
  }

  remove(...tokens: string[]): void {
    for (const token of tokens) this.values.delete(token);
  }

  toggle(token: string, force?: boolean): boolean {
    const shouldAdd = force ?? !this.values.has(token);
    if (shouldAdd) this.values.add(token);
    else this.values.delete(token);
    return shouldAdd;
  }

  contains(token: string): boolean {
    return this.values.has(token);
  }
}

class FakeElement {
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  className = '';
  classList = new FakeClassList();
  dataset: Record<string, string> = {};
  textContent = '';

  constructor(public tagName: string) {}

  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }

  addEventListener(): void {}

  querySelector(selector: string): FakeElement | null {
    if (selector.startsWith('.')) {
      const className = selector.slice(1);
      return this.find((child) => child.className.split(/\s+/).includes(className) || child.classList.contains(className));
    }
    return null;
  }

  private find(predicate: (el: FakeElement) => boolean): FakeElement | null {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const nested = child.find(predicate);
      if (nested) return nested;
    }
    return null;
  }
}

class FakeDocument {
  body = new FakeElement('body');
  activeElement: FakeElement | null = null;

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName);
  }
}

const mockClipboardWrite = vi.fn();

function makeWindowStub() {
  return {
    vibeyard: {
      pty: {
        write: mockPtyWrite,
        kill: mockPtyKill,
        resize: vi.fn(),
        create: vi.fn(),
      },
      git: { getRemoteUrl: vi.fn(async () => null) },
      app: { openExternal: vi.fn() },
    },
  };
}

describe('terminal pending prompt injection', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();

    vi.stubGlobal('document', new FakeDocument());
    vi.stubGlobal('window', makeWindowStub());
    vi.stubGlobal('navigator', { clipboard: { writeText: mockClipboardWrite } });
  });

  it('passes pending prompt as initialPrompt to pty.create for claude', async () => {
    const { createTerminalPane, setPendingPrompt, spawnTerminal } = await import('./terminal-pane.js');
    const mockPtyCreate = (window as any).vibeyard.pty.create;

    createTerminalPane('claude-1', '/project', null, false, '', 'claude');
    setPendingPrompt('claude-1', 'fix the bug');
    await spawnTerminal('claude-1');

    expect(mockPtyCreate).toHaveBeenCalledWith('claude-1', '/project', null, false, '', 'claude', 'fix the bug');
    expect(mockPtyWrite).not.toHaveBeenCalled();
  });

  it('passes pending prompt as initialPrompt to pty.create for codex', async () => {
    const { createTerminalPane, setPendingPrompt, spawnTerminal } = await import('./terminal-pane.js');
    const mockPtyCreate = (window as any).vibeyard.pty.create;

    createTerminalPane('codex-1', '/project', null, false, '', 'codex');
    setPendingPrompt('codex-1', 'fix the bug');
    await spawnTerminal('codex-1');

    expect(mockPtyCreate).toHaveBeenCalledWith('codex-1', '/project', null, false, '', 'codex', 'fix the bug');
    expect(mockPtyWrite).not.toHaveBeenCalled();
  });

  it('does not pass initialPrompt when no pending prompt is set', async () => {
    const { createTerminalPane, spawnTerminal } = await import('./terminal-pane.js');
    const mockPtyCreate = (window as any).vibeyard.pty.create;

    createTerminalPane('claude-2', '/project', null, false, '', 'claude');
    await spawnTerminal('claude-2');

    expect(mockPtyCreate).toHaveBeenCalledWith('claude-2', '/project', null, false, '', 'claude', undefined);
  });

  it('does not inject pending prompt from PTY output', async () => {
    const { createTerminalPane, setPendingPrompt, handlePtyData, spawnTerminal } = await import('./terminal-pane.js');

    createTerminalPane('codex-2', '/project', null, false, '', 'codex');
    setPendingPrompt('codex-2', 'some prompt');
    await spawnTerminal('codex-2');

    handlePtyData('codex-2', 'some output');
    await vi.runAllTimersAsync();
    expect(mockPtyWrite).not.toHaveBeenCalled();
  });
});

describe('terminal awaitingSetup gate', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();

    vi.stubGlobal('document', new FakeDocument());
    vi.stubGlobal('window', makeWindowStub());
    vi.stubGlobal('navigator', { clipboard: { writeText: mockClipboardWrite } });
  });

  // Regression: when worktreePerSession is enabled, the session-added handler
  // awaits worktree creation while session-changed synchronously queues a
  // spawnTerminal RAF. Without the awaitingSetup gate, that RAF fires before
  // the worktree IPC resolves and spawns the PTY in the project root with the
  // base branch instead of the session worktree.
  it('bails out of spawnTerminal while awaitingSetup is true', async () => {
    const { createTerminalPane, setAwaitingSetup, spawnTerminal } = await import('./terminal-pane.js');
    const mockPtyCreate = (window as any).vibeyard.pty.create;

    const instance = createTerminalPane('s1', '/project', null, false, '', 'claude');
    setAwaitingSetup('s1', true);

    await spawnTerminal('s1');

    expect(mockPtyCreate).not.toHaveBeenCalled();
    expect(instance.spawned).toBe(false);
  });

  it('spawns with the patched projectPath after awaitingSetup clears', async () => {
    const { createTerminalPane, setAwaitingSetup, setTerminalProjectPath, spawnTerminal } = await import('./terminal-pane.js');
    const mockPtyCreate = (window as any).vibeyard.pty.create;

    // Simulate the onSessionAdded flow: create pane with project root, lock
    // spawning, later patch cwd to the worktree path and release the lock.
    createTerminalPane('s2', '/project', null, false, '', 'claude');
    setAwaitingSetup('s2', true);

    // Early RAF from renderLayout — must be a no-op.
    await spawnTerminal('s2');
    expect(mockPtyCreate).not.toHaveBeenCalled();

    // Worktree IPC resolves — patch cwd and release the lock.
    setTerminalProjectPath('s2', '/project/.vibeyard-worktrees/s2');
    setAwaitingSetup('s2', false);

    await spawnTerminal('s2');

    expect(mockPtyCreate).toHaveBeenCalledTimes(1);
    expect(mockPtyCreate).toHaveBeenCalledWith(
      's2',
      '/project/.vibeyard-worktrees/s2',
      null,
      false,
      '',
      'claude',
      undefined,
    );
  });
});

describe('terminal Ctrl+Shift+C clipboard copy', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();

    vi.stubGlobal('document', new FakeDocument());
    vi.stubGlobal('window', makeWindowStub());
    vi.stubGlobal('navigator', { clipboard: { writeText: mockClipboardWrite } });
  });

  it('copies selected text to clipboard on Ctrl+Shift+C keydown', async () => {
    const { createTerminalPane } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s1', '/project', null);
    const term = instance.terminal as unknown as FakeTerminal;

    term.setSelection('hello world');
    term.simulateKey({ ctrlKey: true, shiftKey: true, key: 'C', type: 'keydown' });

    expect(mockClipboardWrite).toHaveBeenCalledWith('hello world');
  });

  it('does not copy on keyup', async () => {
    const { createTerminalPane } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s2', '/project', null);
    const term = instance.terminal as unknown as FakeTerminal;

    term.setSelection('hello world');
    term.simulateKey({ ctrlKey: true, shiftKey: true, key: 'C', type: 'keyup' });

    expect(mockClipboardWrite).not.toHaveBeenCalled();
  });

  it('does not copy when nothing is selected', async () => {
    const { createTerminalPane } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s3', '/project', null);
    const term = instance.terminal as unknown as FakeTerminal;

    term.setSelection('');
    term.simulateKey({ ctrlKey: true, shiftKey: true, key: 'C', type: 'keydown' });

    expect(mockClipboardWrite).not.toHaveBeenCalled();
  });

  it('returns false to prevent default on Ctrl+Shift+C', async () => {
    const { createTerminalPane } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s4', '/project', null);
    const term = instance.terminal as unknown as FakeTerminal;

    const result = term.simulateKey({ ctrlKey: true, shiftKey: true, key: 'C', type: 'keydown' });

    expect(result).toBe(false);
  });
});

// Regression: previously, src/renderer/index.ts scanned every PTY data chunk
// for the literal substring "Interrupted" and called notifyInterrupt on any
// match, which trivially false-fired during planning whenever streamed text
// or file reads contained that word. The fix replaces the substring scan with
// a per-keypress check on the provider's declared interruptKey (Escape for
// claude/gemini/codex). These tests cover the new keypress trigger and assert
// that other keys never reach notifyInterrupt.
describe('terminal interrupt key detection', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();

    vi.stubGlobal('document', new FakeDocument());
    vi.stubGlobal('window', makeWindowStub());
    vi.stubGlobal('navigator', { clipboard: { writeText: mockClipboardWrite } });
  });

  it('calls notifyInterrupt on Escape keydown for providers with interruptKey', async () => {
    const sessionActivity = await import('../session-activity.js');
    const { createTerminalPane } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s1', '/project', null, false, '', 'claude');
    const term = instance.terminal as unknown as FakeTerminal;

    term.simulateKey({ key: 'Escape', type: 'keydown' });

    expect(sessionActivity.notifyInterrupt).toHaveBeenCalledTimes(1);
    expect(sessionActivity.notifyInterrupt).toHaveBeenCalledWith('s1');
  });

  it('does not call notifyInterrupt on Escape keyup', async () => {
    const sessionActivity = await import('../session-activity.js');
    const { createTerminalPane } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s2', '/project', null, false, '', 'claude');
    const term = instance.terminal as unknown as FakeTerminal;

    term.simulateKey({ key: 'Escape', type: 'keyup' });

    expect(sessionActivity.notifyInterrupt).not.toHaveBeenCalled();
  });

  it('does not call notifyInterrupt on non-interrupt keys', async () => {
    const sessionActivity = await import('../session-activity.js');
    const { createTerminalPane } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s3', '/project', null, false, '', 'claude');
    const term = instance.terminal as unknown as FakeTerminal;

    term.simulateKey({ key: 'a', type: 'keydown' });
    term.simulateKey({ key: 'Enter', type: 'keydown' });
    term.simulateKey({ key: 'Tab', type: 'keydown' });
    term.simulateKey({ key: 'ArrowUp', type: 'keydown' });

    expect(sessionActivity.notifyInterrupt).not.toHaveBeenCalled();
  });

  it('does not call notifyInterrupt for providers without interruptKey', async () => {
    const sessionActivity = await import('../session-activity.js');
    const { createTerminalPane } = await import('./terminal-pane.js');
    // 'nokey' is a fixture provider in providerCaps with no interruptKey set.
    const instance = createTerminalPane('s4', '/project', null, false, '', 'nokey' as never);
    const term = instance.terminal as unknown as FakeTerminal;

    term.simulateKey({ key: 'Escape', type: 'keydown' });

    expect(sessionActivity.notifyInterrupt).not.toHaveBeenCalled();
  });

  it('returns the default (truthy) on Escape so xterm still forwards the key to the PTY', async () => {
    const { createTerminalPane } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s5', '/project', null, false, '', 'claude');
    const term = instance.terminal as unknown as FakeTerminal;

    const result = term.simulateKey({ key: 'Escape', type: 'keydown' });

    // Must NOT be false — the CLI tool needs the actual Escape byte to interrupt.
    expect(result).not.toBe(false);
  });
});

describe('swarm pane header helpers', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();

    vi.stubGlobal('document', new FakeDocument());
    vi.stubGlobal('window', makeWindowStub());
    vi.stubGlobal('navigator', { clipboard: { writeText: mockClipboardWrite } });
  });

  it('builds the swarm header with a name span and a status dot at creation', async () => {
    const { createTerminalPane } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s1', '/project', null, false, '', 'claude');

    const dot = instance.element.querySelector('.session-pane-header-dot') as FakeElement | null;
    const nameEl = instance.element.querySelector('.session-pane-header-name') as FakeElement | null;
    expect(dot).not.toBeNull();
    expect(nameEl).not.toBeNull();
    // Initial dot class includes both the stable identifier and the activity status from getStatus.
    expect(dot!.className).toBe('session-pane-header-dot tab-status idle');
  });

  it('updateSessionPaneLabel writes the name into the header', async () => {
    const { createTerminalPane, updateSessionPaneLabel } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s1', '/project', null, false, '', 'claude');

    updateSessionPaneLabel('s1', 'my agent');

    const nameEl = instance.element.querySelector('.session-pane-header-name') as FakeElement;
    expect(nameEl.textContent).toBe('my agent');
  });

  it('updateSessionPaneStatus rewrites the dot class while preserving the stable identifier', async () => {
    const { createTerminalPane, updateSessionPaneStatus } = await import('./terminal-pane.js');
    const instance = createTerminalPane('s1', '/project', null, false, '', 'claude');

    updateSessionPaneStatus('s1', 'working');

    const dot = instance.element.querySelector('.session-pane-header-dot') as FakeElement;
    // Stable class must remain so future querySelector calls still find the dot.
    expect(dot.className).toBe('session-pane-header-dot tab-status working');
  });

  it('update helpers no-op for unknown session ids', async () => {
    const { updateSessionPaneLabel, updateSessionPaneStatus } = await import('./terminal-pane.js');
    // Should not throw — guards return early when the instance is missing.
    expect(() => updateSessionPaneLabel('does-not-exist', 'x')).not.toThrow();
    expect(() => updateSessionPaneStatus('does-not-exist', 'working')).not.toThrow();
  });
});
