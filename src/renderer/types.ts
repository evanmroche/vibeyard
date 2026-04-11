export type { McpServer, Agent, Skill, Command, ProviderConfig, ClaudeConfig, GitWorktree, GitFileEntry, CostData, McpResult, ProviderId, CliProviderMeta, CliProviderCapabilities, StatsCache, ReadinessResult, ReadinessCategory, ReadinessCheck, ReadinessCheckStatus, WorktreeCreateResult, WorktreeCloseResult, WorktreeCloseStatus, WorktreeRebaseResult, WorktreeRebaseStatus, ClaudeUsageSnapshot, ClaudeUsageBlock, SidebarFooterMode } from '../shared/types.js';
import type { CostData, ProviderConfig, GitWorktree, McpResult, ProviderId, CliProviderMeta, StatsCache, ReadinessResult, WorktreeCreateResult, WorktreeCloseResult, WorktreeRebaseResult, ClaudeUsageSnapshot } from '../shared/types.js';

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
    /** @deprecated Use onCliSessionId */
    onClaudeSessionId(callback: (sessionId: string, claudeSessionId: string) => void): () => void;
    onCostData(callback: (sessionId: string, costData: CostData) => void): () => void;
    onDevServerDetected(callback: (sessionId: string, url: string) => void): () => void;
    onPortAssigned(callback: (sessionId: string, port: number) => void): () => void;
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
    watchProject(providerId: ProviderId, projectPath: string): void;
    onConfigChanged(callback: () => void): () => void;
  };
  /** @deprecated Use provider namespace */
  claude: {
    getConfig(projectPath: string): Promise<ProviderConfig>;
  };
  git: {
    getStatus(path: string): Promise<unknown>;
    getFiles(path: string): Promise<unknown>;
    getDiff(path: string, file: string, area: string): Promise<string>;
    getWorktrees(path: string): Promise<GitWorktree[]>;
    commit(path: string, message: string): Promise<{ hash: string }>;
    generateCommitMessage(path: string, requestId: string): Promise<{ message: string }>;
    cancelGenerateCommitMessage(requestId: string): Promise<void>;
    listBranches(path: string): Promise<Array<{ name: string; current: boolean }>>;
    checkoutBranch(path: string, branch: string): Promise<void>;
    createBranch(path: string, branch: string): Promise<void>;
    watchProject(path: string): void;
    onChanged(callback: () => void): () => void;
  };
  worktree: {
    create(projectPath: string, sessionId: string, sessionName: string): Promise<WorktreeCreateResult | null>;
    reviveFromSha(projectPath: string, sessionId: string, sessionName: string, baseBranch: string, tipSha: string): Promise<WorktreeCreateResult | null>;
    close(projectPath: string, worktreePath: string, branchName: string, baseBranch: string, sessionName: string, providerId?: ProviderId, agentWasRunning?: boolean, sessionId?: string, parentPreservedSessionId?: string): Promise<WorktreeCloseResult>;
    rebaseSibling(worktreePath: string, branchName: string, baseBranch: string): Promise<WorktreeRebaseResult>;
    reveal(projectPath: string, worktreePath: string): Promise<string>;
    getConflictFiles(projectPath: string, worktreePath: string): Promise<string[]>;
    isEmpty(projectPath: string, worktreePath: string, baseBranch: string): Promise<boolean>;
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
    onQuitting(callback: () => void): () => void;
  };
  mcp: {
    connect(id: string, url: string): Promise<McpResult>;
    disconnect(id: string): Promise<McpResult>;
    listTools(id: string): Promise<McpResult>;
    listResources(id: string): Promise<McpResult>;
    listPrompts(id: string): Promise<McpResult>;
    callTool(id: string, name: string, args: Record<string, unknown>): Promise<McpResult>;
    readResource(id: string, uri: string): Promise<McpResult>;
    getPrompt(id: string, name: string, args: Record<string, string>): Promise<McpResult>;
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
  };
}
