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
import { decidePreservedCloseAction, applyPreservedCloseAction } from '../shared/worktree-preserved';
import { getInterceptedAccelerators, inputMatchesAccelerator } from './webview-shortcut-forward';
import {
  setSummaryWatcherWindow,
  setEnabled as setSummaryWatcherEnabled,
} from './worktree-summary-watcher';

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

  // Wire the worktree-summary watcher to the main window + initial pref
  // state. Per-session watchers start lazily on `pty:create`.
  setSummaryWatcherWindow(mainWindow);
  setSummaryWatcherEnabled(state.preferences?.worktreeSummaries !== false);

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

  // Install hooks/status scripts and pre-warm binary caches for available providers
  for (const { provider, prereq } of providerResults) {
    if (prereq.ok) {
      provider.resolveBinaryPath();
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
 * Uses the same `decidePreservedCloseAction` as the renderer's
 * `onSessionRemoved` path so identity preservation for Fix sessions stays
 * in sync across both close paths.
 */
async function closeAllSessionWorktreesOnQuit(): Promise<void> {
  const state = loadState();
  let mutated = false;
  const autoClearOnMerged = state.preferences.autoClearResolvedConflicts !== false;

  for (const project of state.projects) {
    for (const session of project.sessions) {
      if (!session.worktreePath || !session.worktreeBranch || !session.worktreeBaseBranch) {
        continue;
      }
      const branchName = session.worktreeBranch;
      const baseBranch = session.worktreeBaseBranch;
      const worktreePath = session.worktreePath;
      const parent = state.preservedWorktrees?.find(
        r => r.activeFixSessionId === session.id,
      );
      try {
        const result = await closeSessionWorktree(
          project.path,
          worktreePath,
          branchName,
          baseBranch,
          session.name,
          session.providerId ?? 'claude',
          false,
          { sessionId: session.id, parentPreservedSessionId: parent?.sessionId },
        );
        if (result.status === 'merged' || result.status === 'skipped') {
          console.info(`[worktree] ${session.name}: ${result.reason}`);
          delete session.worktreePath;
          delete session.worktreeBranch;
          delete session.worktreeBaseBranch;
        } else {
          console.warn(`[worktree] ${session.name}: preserved — ${result.reason}`);
        }

        const action = decidePreservedCloseAction({
          parent,
          result,
          autoClearOnMerged,
          closingSessionId: session.id,
          closingSessionName: session.name,
          closingProjectId: project.id,
          worktreeBranch: branchName,
          worktreeBaseBranch: baseBranch,
          worktreePath,
        });
        state.preservedWorktrees = applyPreservedCloseAction(
          state.preservedWorktrees ?? [],
          action,
        );
        mutated = true;
      } catch (err) {
        console.warn(`[worktree] ${session.name}: close failed:`, err);
      }
    }
  }

  // Clean up deferred worktrees from recently-closed tab snapshots
  for (const project of state.projects) {
    if (!project.recentlyClosedTabs?.length) continue;
    for (const entry of project.recentlyClosedTabs) {
      const s = entry.session;
      if (!s.worktreePath || !s.worktreeBranch || !s.worktreeBaseBranch) continue;
      try {
        const result = await closeSessionWorktree(
          project.path, s.worktreePath, s.worktreeBranch,
          s.worktreeBaseBranch, s.name, s.providerId ?? 'claude',
          false,
          { sessionId: entry.session.id },
        );
        if (result.status === 'preserved') {
          console.warn(`[worktree] closed-tab ${s.name}: preserved — ${result.reason}`);
        } else {
          console.info(`[worktree] closed-tab ${s.name}: ${result.reason}`);
        }
        const action = decidePreservedCloseAction({
          parent: undefined,
          result,
          autoClearOnMerged,
          closingSessionId: s.id,
          closingSessionName: s.name,
          closingProjectId: project.id,
          worktreeBranch: s.worktreeBranch,
          worktreeBaseBranch: s.worktreeBaseBranch,
          worktreePath: s.worktreePath,
        });
        state.preservedWorktrees = applyPreservedCloseAction(
          state.preservedWorktrees ?? [],
          action,
        );
      } catch (err) {
        console.warn(`[worktree] closed-tab ${s.name}: close failed:`, err);
      }
    }
    project.recentlyClosedTabs = [];
    mutated = true;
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
