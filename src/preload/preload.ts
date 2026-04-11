import { contextBridge, ipcRenderer } from 'electron';
import type { CostData, ProviderId, CliProviderMeta, StatsCache, ReadinessResult, ToolFailureData, SettingsWarningData, SettingsValidationResult, StatusLineConflictData, InspectorEvent, ProviderConfig, WorktreeCreateResult, WorktreeCloseResult, WorktreeRebaseResult, WorktreeDiffResult, WorktreeGeneratedDescription, ClaudeUsageSnapshot, ForwardedInput } from '../shared/types';
import type { SyncRepoResult } from '../shared/git-sync-result';

export type { CostData } from '../shared/types';

export interface VibeyardApi {
  pty: {
    create(sessionId: string, cwd: string, cliSessionId: string | null, isResume: boolean, extraArgs?: string, providerId?: ProviderId, initialPrompt?: string): Promise<void>;
    createShell(sessionId: string, cwd: string): Promise<void>;
    write(sessionId: string, data: string): void;
    resize(sessionId: string, cols: number, rows: number): void;
    kill(sessionId: string): Promise<void>;
    getCwd(sessionId: string): Promise<string | null>;
    onData(callback: (sessionId: string, data: string) => void): () => void;
    onExit(callback: (sessionId: string, exitCode: number, signal?: number) => void): () => void;
  };
  session: {
    onHookStatus(callback: (sessionId: string, status: 'working' | 'waiting' | 'completed' | 'input', hookName: string) => void): () => void;
    onCliSessionId(callback: (sessionId: string, cliSessionId: string) => void): () => void;
    /** @deprecated Use onCliSessionId instead */
    onClaudeSessionId(callback: (sessionId: string, claudeSessionId: string) => void): () => void;
    onCostData(callback: (sessionId: string, costData: CostData) => void): () => void;
    onToolFailure(callback: (sessionId: string, data: ToolFailureData) => void): () => void;
    onInspectorEvents(callback: (sessionId: string, events: InspectorEvent[]) => void): () => void;
    onDevServerDetected(callback: (sessionId: string, url: string) => void): () => void;
    /**
     * Fires when the main process reserves a PORT for a worktree session
     * at PTY spawn time. Listeners stamp it onto the session record so the
     * UI can display it before the dev server has actually started.
     */
    onPortAssigned(callback: (sessionId: string, port: number) => void): () => void;
    /**
     * Fires when the main process synthesizes a new display name for a
     * session from its worktree commits. Listeners should apply the new
     * name to `session.derivedName` and persist.
     */
    onDerivedNameChanged(callback: (sessionId: string, derivedName: string, updatedAt: string) => void): () => void;
  };
  fs: {
    isDirectory(path: string): Promise<boolean>;
    expandPath(path: string): Promise<string>;
    listDirs(dirPath: string, prefix?: string): Promise<string[]>;
    browseDirectory(): Promise<string | null>;
    listFiles(cwd: string, query: string): Promise<string[]>;
    readFile(filePath: string): Promise<string>;
    watchFile(filePath: string): void;
    unwatchFile(filePath: string): void;
    onFileChanged(callback: (filePath: string) => void): () => void;
  };
  store: {
    load(): Promise<unknown>;
    save(state: unknown): Promise<void>;
  };
  provider: {
    getConfig(providerId: ProviderId, projectPath: string): Promise<ProviderConfig>;
    getMeta(providerId: ProviderId): Promise<CliProviderMeta>;
    listProviders(): Promise<CliProviderMeta[]>;
    checkBinary(providerId?: ProviderId): Promise<{ ok: boolean; message: string }>;
    watchProject(providerId: ProviderId, projectPath: string): void;
    onConfigChanged(callback: () => void): () => void;
  };
  /** @deprecated Use provider namespace instead */
  claude: {
    getConfig(projectPath: string): Promise<ProviderConfig>;
  };
  git: {
    getStatus(path: string): Promise<unknown>;
    getFiles(path: string): Promise<unknown>;
    getDiff(path: string, file: string, area: string): Promise<string>;
    getWorktrees(path: string): Promise<unknown>;
    getRemoteUrl(path: string): Promise<string | null>;
    stageFile(path: string, file: string): Promise<void>;
    unstageFile(path: string, file: string): Promise<void>;
    discardFile(path: string, file: string, area: string): Promise<void>;
    commit(path: string, message: string): Promise<{ hash: string }>;
    generateCommitMessage(path: string, requestId: string): Promise<{ message: string }>;
    cancelGenerateCommitMessage(requestId: string): Promise<void>;
    openInEditor(path: string, file: string): Promise<void>;
    listBranches(path: string): Promise<{ name: string; current: boolean }[]>;
    checkoutBranch(path: string, branch: string): Promise<void>;
    createBranch(path: string, branch: string): Promise<void>;
    syncRepo(path: string, liveBranches?: string[]): Promise<SyncRepoResult>;
    watchProject(path: string): void;
    onChanged(callback: () => void): () => void;
  };
  worktree: {
    create(projectPath: string, sessionId: string, sessionName: string): Promise<WorktreeCreateResult | null>;
    /**
     * Recreate a worktree at a previously-captured branch tip SHA. Used by
     * the Session History resume flow after the original branch was pruned.
     * Returns null when the SHA is unreachable or creation fails.
     */
    reviveFromSha(projectPath: string, sessionId: string, sessionName: string, baseBranch: string, tipSha: string): Promise<WorktreeCreateResult | null>;
    close(projectPath: string, worktreePath: string, branchName: string, baseBranch: string, sessionName: string, providerId?: string, agentWasRunning?: boolean, sessionId?: string, parentPreservedSessionId?: string): Promise<WorktreeCloseResult>;
    rebaseSibling(worktreePath: string, branchName: string, baseBranch: string): Promise<WorktreeRebaseResult>;
    reveal(projectPath: string, worktreePath: string): Promise<string>;
    getConflictFiles(projectPath: string, worktreePath: string): Promise<string[]>;
    isEmpty(projectPath: string, worktreePath: string, baseBranch: string): Promise<boolean>;
    /**
     * Ask the session's CLI provider (in headless mode) to synthesize a
     * short display name from the worktree's commits. Returns the
     * synthesized name or null if no commits / provider doesn't
     * support headless queries / the call failed.
     */
    summarize(worktreePath: string, worktreeBranch: string, baseBranch: string, providerId?: ProviderId): Promise<string | null>;
  };
  mergeLog: {
    markAbandoned(projectPath: string, sessionId: string): Promise<{ ok: boolean }>;
  };
  update: {
    checkNow(): Promise<void>;
    install(): Promise<void>;
    onAvailable(cb: (info: { version: string }) => void): () => void;
    onDownloadProgress(cb: (info: { percent: number }) => void): () => void;
    onDownloaded(cb: (info: { version: string }) => void): () => void;
    onError(cb: (info: { message: string }) => void): () => void;
  };
  app: {
    focus(): void;
    getVersion(): Promise<string>;
    openExternal(url: string): Promise<void>;
    getBrowserPreloadPath(): Promise<string>;
    onQuitting(callback: () => void): () => void;
  };
  mcp: {
    connect(id: string, url: string): Promise<{ success: boolean; data?: unknown; error?: string }>;
    disconnect(id: string): Promise<{ success: boolean; data?: unknown; error?: string }>;
    listTools(id: string): Promise<{ success: boolean; data?: unknown; error?: string }>;
    listResources(id: string): Promise<{ success: boolean; data?: unknown; error?: string }>;
    listPrompts(id: string): Promise<{ success: boolean; data?: unknown; error?: string }>;
    callTool(id: string, name: string, args: Record<string, unknown>): Promise<{ success: boolean; data?: unknown; error?: string }>;
    readResource(id: string, uri: string): Promise<{ success: boolean; data?: unknown; error?: string }>;
    getPrompt(id: string, name: string, args: Record<string, string>): Promise<{ success: boolean; data?: unknown; error?: string }>;
    addServer(name: string, config: unknown, scope: 'user' | 'project', projectPath?: string): Promise<{ success: boolean; error?: string }>;
    removeServer(name: string, filePath: string, scope: 'user' | 'project', projectPath?: string): Promise<{ success: boolean; error?: string }>;
  };
  readiness: {
    analyze(projectPath: string, excludedProviders?: string[]): Promise<ReadinessResult>;
  };
  stats: {
    getCache(): Promise<StatsCache | null>;
  };
  usage: {
    getSnapshot(): Promise<ClaudeUsageSnapshot>;
  };
  settings: {
    onWarning(callback: (data: SettingsWarningData) => void): () => void;
    onConflictDialog(callback: (data: StatusLineConflictData) => void): () => void;
    respondConflictDialog(choice: 'replace' | 'keep'): void;
    reinstall(providerId?: ProviderId): Promise<{ success: boolean }>;
    validate(providerId?: ProviderId): Promise<SettingsValidationResult>;
  };
  menu: {
    onNewProject(callback: () => void): () => void;
    onNewSession(callback: () => void): () => void;
    onToggleSplit(callback: () => void): () => void;
    onNextSession(callback: () => void): () => void;
    onPrevSession(callback: () => void): () => void;
    onGotoSession(callback: (index: number) => void): () => void;
    onToggleDebug(callback: () => void): () => void;
    onUsageStats(callback: () => void): () => void;
    onToggleInspector(callback: () => void): () => void;
    onCloseSession(callback: () => void): () => void;
    rebuild(debugMode: boolean): Promise<void>;
  };
  webview: {
    /** Tell main which accelerators to intercept in webview before-input-event. */
    setIntercepts(accels: string[]): void;
    /** Called when a webview guest key matched an intercepted accelerator. */
    onKeyForward(callback: (input: ForwardedInput) => void): () => void;
  };
}

function onChannel(channel: string, callback: (...args: unknown[]) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => callback(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: VibeyardApi = {
  pty: {
    create: (sessionId, cwd, cliSessionId, isResume, extraArgs, providerId, initialPrompt) =>
      ipcRenderer.invoke('pty:create', sessionId, cwd, cliSessionId, isResume, extraArgs || '', providerId || 'claude', initialPrompt),
    createShell: (sessionId, cwd) =>
      ipcRenderer.invoke('pty:createShell', sessionId, cwd),
    write: (sessionId, data) =>
      ipcRenderer.send('pty:write', sessionId, data),
    resize: (sessionId, cols, rows) =>
      ipcRenderer.send('pty:resize', sessionId, cols, rows),
    kill: (sessionId) =>
      ipcRenderer.invoke('pty:kill', sessionId),
    getCwd: (sessionId: string) =>
      ipcRenderer.invoke('pty:getCwd', sessionId),
    onData: (callback) =>
      onChannel('pty:data', (sessionId, data) => callback(sessionId as string, data as string)),
    onExit: (callback) =>
      onChannel('pty:exit', (sessionId, exitCode, signal) =>
        callback(sessionId as string, exitCode as number, signal as number | undefined)),
  },
  session: {
    onHookStatus: (callback) =>
      onChannel('session:hookStatus', (sessionId, status, hookName) =>
        callback(sessionId as string, status as 'working' | 'waiting' | 'completed' | 'input', (hookName as string) || '')),
    onCliSessionId: (callback) =>
      onChannel('session:cliSessionId', (sessionId, cliSessionId) =>
        callback(sessionId as string, cliSessionId as string)),
    onClaudeSessionId: (callback) =>
      onChannel('session:claudeSessionId', (sessionId, claudeSessionId) =>
        callback(sessionId as string, claudeSessionId as string)),
    onCostData: (callback) =>
      onChannel('session:costData', (sessionId, costData) =>
        callback(sessionId as string, costData as CostData)),
    onToolFailure: (callback) =>
      onChannel('session:toolFailure', (sessionId, data) =>
        callback(sessionId as string, data as ToolFailureData)),
    onInspectorEvents: (callback) =>
      onChannel('session:inspectorEvents', (sessionId, events) =>
        callback(sessionId as string, events as InspectorEvent[])),
    onDevServerDetected: (callback) =>
      onChannel('session:devServerDetected', (sessionId, url) =>
        callback(sessionId as string, url as string)),
    onPortAssigned: (callback) =>
      onChannel('session:portAssigned', (sessionId, port) =>
        callback(sessionId as string, port as number)),
    onDerivedNameChanged: (callback) =>
      onChannel('session:derivedNameChanged', (sessionId, derivedName, updatedAt) =>
        callback(sessionId as string, derivedName as string, updatedAt as string)),
  },
  fs: {
    isDirectory: (path) => ipcRenderer.invoke('fs:isDirectory', path),
    expandPath: (path: string) => ipcRenderer.invoke('fs:expandPath', path),
    listDirs: (dirPath: string, prefix?: string) => ipcRenderer.invoke('fs:listDirs', dirPath, prefix),
    browseDirectory: () => ipcRenderer.invoke('fs:browseDirectory'),
    listFiles: (cwd: string, query: string) => ipcRenderer.invoke('fs:listFiles', cwd, query),
    readFile: (filePath: string) => ipcRenderer.invoke('fs:readFile', filePath),
    watchFile: (filePath: string) => ipcRenderer.send('fs:watchFile', filePath),
    unwatchFile: (filePath: string) => ipcRenderer.send('fs:unwatchFile', filePath),
    onFileChanged: (callback: (filePath: string) => void) => onChannel('fs:fileChanged', (filePath) => callback(filePath as string)),
  },
  provider: {
    getConfig: (providerId, projectPath) => ipcRenderer.invoke('provider:getConfig', providerId, projectPath),
    getMeta: (providerId) => ipcRenderer.invoke('provider:getMeta', providerId),
    listProviders: () => ipcRenderer.invoke('provider:listProviders'),
    checkBinary: (providerId) => ipcRenderer.invoke('provider:checkBinary', providerId || 'claude'),
    watchProject: (providerId, projectPath) => ipcRenderer.send('config:watchProject', providerId, projectPath),
    onConfigChanged: (callback) => onChannel('config:changed', callback),
  },
  claude: {
    getConfig: (projectPath) => ipcRenderer.invoke('claude:getConfig', projectPath),
  },
  store: {
    load: () => ipcRenderer.invoke('store:load'),
    save: (state) => ipcRenderer.invoke('store:save', state),
  },
  git: {
    getStatus: (path) => ipcRenderer.invoke('git:getStatus', path),
    getFiles: (path) => ipcRenderer.invoke('git:getFiles', path),
    getDiff: (path: string, file: string, area: string) => ipcRenderer.invoke('git:getDiff', path, file, area),
    getWorktrees: (path: string) => ipcRenderer.invoke('git:getWorktrees', path),
    getRemoteUrl: (path: string) => ipcRenderer.invoke('git:getRemoteUrl', path),
    stageFile: (path: string, file: string) => ipcRenderer.invoke('git:stageFile', path, file),
    unstageFile: (path: string, file: string) => ipcRenderer.invoke('git:unstageFile', path, file),
    discardFile: (path: string, file: string, area: string) => ipcRenderer.invoke('git:discardFile', path, file, area),
    commit: (path: string, message: string) => ipcRenderer.invoke('git:commit', path, message),
    generateCommitMessage: (path: string, requestId: string) => ipcRenderer.invoke('git:generateCommitMessage', path, requestId),
    cancelGenerateCommitMessage: (requestId: string) => ipcRenderer.invoke('git:cancelGenerateCommitMessage', requestId),
    openInEditor: (path: string, file: string) => ipcRenderer.invoke('git:openInEditor', path, file),
    listBranches: (path: string) => ipcRenderer.invoke('git:listBranches', path),
    checkoutBranch: (path: string, branch: string) => ipcRenderer.invoke('git:checkoutBranch', path, branch),
    createBranch: (path: string, branch: string) => ipcRenderer.invoke('git:createBranch', path, branch),
    syncRepo: (path: string, liveBranches?: string[]) => ipcRenderer.invoke('git:syncRepo', path, liveBranches),
    watchProject: (path: string) => ipcRenderer.send('git:watchProject', path),
    onChanged: (callback: () => void) => onChannel('git:changed', callback),
  },
  worktree: {
    create: (projectPath: string, sessionId: string, sessionName: string) =>
      ipcRenderer.invoke('worktree:create', projectPath, sessionId, sessionName),
    reviveFromSha: (projectPath: string, sessionId: string, sessionName: string, baseBranch: string, tipSha: string) =>
      ipcRenderer.invoke('worktree:reviveFromSha', projectPath, sessionId, sessionName, baseBranch, tipSha),
    close: (projectPath: string, worktreePath: string, branchName: string, baseBranch: string, sessionName: string, providerId?: string, agentWasRunning?: boolean) =>
      ipcRenderer.invoke('worktree:close', projectPath, worktreePath, branchName, baseBranch, sessionName, providerId, agentWasRunning),
    rebaseSibling: (worktreePath: string, branchName: string, baseBranch: string) =>
      ipcRenderer.invoke('worktree:rebaseSibling', worktreePath, branchName, baseBranch),
    reveal: (projectPath: string, worktreePath: string) =>
      ipcRenderer.invoke('worktree:reveal', projectPath, worktreePath),
    getConflictFiles: (projectPath: string, worktreePath: string) =>
      ipcRenderer.invoke('worktree:getConflictFiles', projectPath, worktreePath),
    isEmpty: (projectPath: string, worktreePath: string, baseBranch: string) =>
      ipcRenderer.invoke('worktree:isEmpty', projectPath, worktreePath, baseBranch),
    summarize: (worktreePath: string, worktreeBranch: string, baseBranch: string, providerId?: ProviderId) =>
      ipcRenderer.invoke('worktree:summarize', worktreePath, worktreeBranch, baseBranch, providerId || 'claude'),
  },
  mergeLog: {
    markAbandoned: (projectPath: string, sessionId: string) =>
      ipcRenderer.invoke('mergeLog:markAbandoned', projectPath, sessionId),
  },
  update: {
    checkNow: () => ipcRenderer.invoke('update:checkNow'),
    install: () => ipcRenderer.invoke('update:install'),
    onAvailable: (cb) => onChannel('update:available', (info) => cb(info as { version: string })),
    onDownloadProgress: (cb) => onChannel('update:download-progress', (info) => cb(info as { percent: number })),
    onDownloaded: (cb) => onChannel('update:downloaded', (info) => cb(info as { version: string })),
    onError: (cb) => onChannel('update:error', (info) => cb(info as { message: string })),
  },
  app: {
    focus: () => { ipcRenderer.send('app:focus'); },
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),
    getBrowserPreloadPath: () => ipcRenderer.invoke('app:getBrowserPreloadPath'),
    onQuitting: (cb: () => void) => onChannel('app:quitting', cb),
  },
  mcp: {
    connect: (id: string, url: string) => ipcRenderer.invoke('mcp:connect', id, url),
    disconnect: (id: string) => ipcRenderer.invoke('mcp:disconnect', id),
    listTools: (id: string) => ipcRenderer.invoke('mcp:listTools', id),
    listResources: (id: string) => ipcRenderer.invoke('mcp:listResources', id),
    listPrompts: (id: string) => ipcRenderer.invoke('mcp:listPrompts', id),
    callTool: (id: string, name: string, args: Record<string, unknown>) => ipcRenderer.invoke('mcp:callTool', id, name, args),
    readResource: (id: string, uri: string) => ipcRenderer.invoke('mcp:readResource', id, uri),
    getPrompt: (id: string, name: string, args: Record<string, string>) => ipcRenderer.invoke('mcp:getPrompt', id, name, args),
    addServer: (name: string, config: unknown, scope: 'user' | 'project', projectPath?: string) => ipcRenderer.invoke('mcp:addServer', name, config, scope, projectPath),
    removeServer: (name: string, filePath: string, scope: 'user' | 'project', projectPath?: string) => ipcRenderer.invoke('mcp:removeServer', name, filePath, scope, projectPath),
  },
  readiness: {
    analyze: (projectPath: string, excludedProviders?: string[]) => ipcRenderer.invoke('readiness:analyze', projectPath, excludedProviders),
  },
  stats: {
    getCache: () => ipcRenderer.invoke('stats:getCache'),
  },
  usage: {
    getSnapshot: () => ipcRenderer.invoke('usage:getSnapshot'),
  },
  settings: {
    onWarning: (cb) => onChannel('settings:warning', (data) => cb(data as SettingsWarningData)),
    onConflictDialog: (cb) => onChannel('settings:showConflictDialog', (data) => cb(data as StatusLineConflictData)),
    respondConflictDialog: (choice) => ipcRenderer.send('settings:conflictDialogResponse', choice),
    reinstall: (providerId) => ipcRenderer.invoke('settings:reinstall', providerId || 'claude'),
    validate: (providerId) => ipcRenderer.invoke('settings:validate', providerId || 'claude'),
  },
  menu: {
    onNewProject: (cb) => onChannel('menu:new-project', cb),
    onNewSession: (cb) => onChannel('menu:new-session', cb),
    onToggleSplit: (cb) => onChannel('menu:toggle-split', cb),
    onNextSession: (cb) => onChannel('menu:next-session', cb),
    onPrevSession: (cb) => onChannel('menu:prev-session', cb),
    onGotoSession: (cb) => onChannel('menu:goto-session', (index) => cb(index as number)),
    onToggleDebug: (cb) => onChannel('menu:toggle-debug', cb),
    onUsageStats: (cb) => onChannel('menu:usage-stats', cb),
    onToggleInspector: (cb) => onChannel('menu:toggle-inspector', cb),
    onCloseSession: (cb) => onChannel('menu:close-session', cb),
    rebuild: (debugMode) => ipcRenderer.invoke('menu:rebuild', debugMode),
  },
  webview: {
    setIntercepts: (accels) => { ipcRenderer.send('webview:setIntercepts', accels); },
    onKeyForward: (cb) => onChannel('webview:keyForward', (input) => cb(input as ForwardedInput)),
  },
};

contextBridge.exposeInMainWorld('vibeyard', api);
