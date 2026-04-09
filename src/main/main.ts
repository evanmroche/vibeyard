import { app, BrowserWindow, dialog, powerMonitor, shell } from 'electron';
import * as path from 'path';
import { registerIpcHandlers, resetHookWatcher } from './ipc-handlers';
import { killAllPtys } from './pty-manager';
import { flushState, loadState, saveStateSync } from './store';
import { createAppMenu } from './menu';
import { restartAndResync } from './hook-status';
import { initProviders, getAllProviders } from './providers/registry';
import { checkPythonAvailable } from './prerequisites';
import { initAutoUpdater } from './auto-updater';
import { stopGitWatcher } from './git-watcher';
import { closeSessionWorktree } from './worktree-manager';
import { getInterceptedAccelerators, inputMatchesAccelerator } from './webview-shortcut-forward';

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 500,
    title: 'Vibeyard',
    icon: path.join(__dirname, '..', '..', '..', 'build', 'icon.png'),
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, '..', '..', 'preload', 'preload', 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false, // needed for node-pty IPC
      webviewTag: true, // needed for browser-tab sessions
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', '..', 'renderer', 'index.html'));

  // Open external links in default browser instead of inside the app
  const isHttpUrl = (url: string) => url.startsWith('http://') || url.startsWith('https://');

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (isHttpUrl(url)) shell.openExternal(url);
    }
  });

  mainWindow.on('close', () => {
    flushState();
  });

  mainWindow.on('closed', () => {
    killAllPtys();
    resetHookWatcher();
    mainWindow = null;
  });
}

// Forward renderer-registered shortcuts from any `<webview>` guest (the
// browser tab) back to the host renderer. Without this, keys like Cmd+J
// get swallowed by the guest frame and the host's document-level keydown
// listener never fires. See webview-shortcut-forward.ts.
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return;
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (!inputMatchesAccelerator(input, getInterceptedAccelerators())) return;
    event.preventDefault();
    const host = contents.hostWebContents;
    if (host && !host.isDestroyed()) {
      host.send('webview:keyForward', {
        key: input.key,
        code: input.code,
        shift: input.shift,
        control: input.control,
        alt: input.alt,
        meta: input.meta,
      });
    }
  });
});

app.whenReady().then(async () => {
  initProviders();

  // Validate all registered providers; require at least one to be available.
  const providerResults = getAllProviders().map(provider => ({
    provider,
    prereq: provider.validatePrerequisites(),
  }));
  for (const { provider, prereq } of providerResults) {
    if (!prereq.ok) {
      console.warn(`Provider "${provider.meta.displayName}" not available: ${prereq.message}`);
    }
  }
  if (!providerResults.some(r => r.prereq.ok)) {
    const details = providerResults
      .map(r => `- ${r.provider.meta.displayName}:\n${r.prereq.message}`)
      .join('\n\n');
    dialog.showErrorBox(
      'Vibeyard — Missing Prerequisite',
      `Vibeyard requires at least one supported CLI provider to be installed.\n\n${details}\n\nAfter installing, restart Vibeyard.`,
    );
    app.quit();
    return;
  }

  registerIpcHandlers();
  const state = loadState();
  createAppMenu(state.preferences?.debugMode ?? false);
  createWindow();

  // Warn if Python is missing on Windows (hooks depend on it)
  const pythonWarning = checkPythonAvailable();
  if (pythonWarning) {
    console.warn(pythonWarning);
    dialog.showMessageBox(mainWindow!, {
      type: 'warning',
      title: 'Vibeyard — Python Not Found',
      message: pythonWarning,
    });
  }

  // Install hooks and status scripts for available providers (after window creation so dialogs can attach)
  for (const provider of getAllProviders()) {
    if (provider.validatePrerequisites().ok) {
      await provider.installHooks(mainWindow);
      provider.installStatusScripts();
    }
  }

  initAutoUpdater();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      const win = BrowserWindow.getAllWindows()[0];
      if (win && !win.isDestroyed()) {
        restartAndResync(win);
      }
    }
  });

  powerMonitor.on('resume', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) {
      restartAndResync(win);
    }
  });
});

let quitInProgress = false;

/**
 * Close every persisted session worktree sequentially; clear fields on
 * merged/skipped, preserve on conflict so the user can resume next launch.
 * Preserved conflicts are appended to state.preservedWorktrees (deduped by
 * sessionId) so the topbar merge indicator can surface them on relaunch —
 * mirrors the renderer-side addPreservedWorktree semantics in state.ts.
 */
async function closeAllSessionWorktreesOnQuit(): Promise<void> {
  const state = loadState();
  let mutated = false;

  for (const project of state.projects) {
    for (const session of project.sessions) {
      if (!session.worktreePath || !session.worktreeBranch || !session.worktreeBaseBranch) {
        continue;
      }
      const branchName = session.worktreeBranch;
      const baseBranch = session.worktreeBaseBranch;
      const worktreePath = session.worktreePath;
      try {
        const result = await closeSessionWorktree(
          project.path,
          worktreePath,
          branchName,
          baseBranch,
          session.name,
          session.providerId ?? 'claude',
        );
        if (result.status === 'merged' || result.status === 'skipped') {
          console.info(`[worktree] ${session.name}: ${result.reason}`);
          delete session.worktreePath;
          delete session.worktreeBranch;
          delete session.worktreeBaseBranch;
          // Clear any stale preserved record for this session from a previous
          // quit — if a prior attempt was preserved but this one succeeded,
          // the warning should not linger.
          if (state.preservedWorktrees) {
            state.preservedWorktrees = state.preservedWorktrees.filter(
              r => r.sessionId !== session.id,
            );
          }
          mutated = true;
        } else {
          console.warn(`[worktree] ${session.name}: preserved — ${result.reason}`);
          if (!state.preservedWorktrees) state.preservedWorktrees = [];
          state.preservedWorktrees = [
            ...state.preservedWorktrees.filter(r => r.sessionId !== session.id),
            {
              sessionId: session.id,
              projectId: project.id,
              sessionName: session.name,
              worktreePath: result.worktreePath ?? worktreePath,
              branchName,
              baseBranch,
              reason: result.reason,
              preservedAt: new Date().toISOString(),
            },
          ];
          mutated = true;
        }
      } catch (err) {
        console.warn(`[worktree] ${session.name}: close failed:`, err);
      }
    }
  }

  if (mutated) {
    saveStateSync(state);
  }
}

app.on('before-quit', async (event) => {
  if (quitInProgress) return; // second entry — let Electron actually exit
  event.preventDefault();
  quitInProgress = true;

  flushState();
  const win = BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed()) {
    win.webContents.send('app:quitting');
  }
  killAllPtys();
  stopGitWatcher();

  await closeAllSessionWorktreesOnQuit();

  for (const provider of getAllProviders()) {
    provider.cleanup();
  }

  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
