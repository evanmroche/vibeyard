/**
 * Parses Claude Code session JSONL logs in ~/.claude/projects and computes
 * 5-hour usage blocks, mirroring ccusage's block algorithm.
 *
 * Strategy:
 *  - Enumerate all *.jsonl under ~/.claude/projects (recursive).
 *  - For each file, re-parse only when its mtime has changed (in-memory cache).
 *  - Merge + sort all cached entries, dedupe by message.id, split into blocks
 *    where a new block starts on a 5h gap between entries OR when a block has
 *    spanned 5h from its own start.
 *  - Computed blocks are cached too: on calls where no files changed, we reuse
 *    them and only re-evaluate `isActive` on the tail (since `now` advances).
 *  - The "current block" is the last block whose end time is in the future.
 *  - The "historical max" is the max totalTokens across all blocks excluding
 *    the current active block (so a growing current block doesn't deflate its
 *    own percentage).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { ClaudeUsageBlock, ClaudeUsageSnapshot } from '../shared/types';
import { getOauthUsage } from './claude-oauth-usage';

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

interface ParsedEntry {
  timestampMs: number;
  messageId?: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

interface FileCacheEntry {
  mtimeMs: number;
  entries: ParsedEntry[];
}

const fileCache = new Map<string, FileCacheEntry>();
let cachedBlocks: ClaudeUsageBlock[] | null = null;

function claudeProjectsDir(): string {
  return path.join(os.homedir(), '.claude', 'projects');
}

function listJsonlFiles(root: string): string[] {
  const out: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        out.push(full);
      }
    }
  }
  return out;
}

function parseJsonlFile(filePath: string): ParsedEntry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return [];
  }
  const out: ParsedEntry[] = [];
  const lines = raw.split('\n');
  for (const line of lines) {
    if (!line) continue;
    let obj: any;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const usage = obj?.message?.usage;
    const timestamp = obj?.timestamp;
    if (!usage || typeof timestamp !== 'string') continue;
    const ts = Date.parse(timestamp);
    if (Number.isNaN(ts)) continue;
    out.push({
      timestampMs: ts,
      messageId: typeof obj?.message?.id === 'string' ? obj.message.id : undefined,
      inputTokens: Number(usage.input_tokens) || 0,
      outputTokens: Number(usage.output_tokens) || 0,
      cacheCreationTokens: Number(usage.cache_creation_input_tokens) || 0,
      cacheReadTokens: Number(usage.cache_read_input_tokens) || 0,
    });
  }
  return out;
}

/**
 * Refresh the in-memory cache: drop missing files, re-parse changed files.
 * Returns `changed: true` if any file was added, removed, or re-parsed — callers
 * use this to decide whether to re-sort+re-build blocks or reuse the cache.
 */
function refreshCache(): { entries: ParsedEntry[]; changed: boolean } {
  const root = claudeProjectsDir();
  const files = listJsonlFiles(root);
  const seen = new Set(files);
  let changed = false;

  for (const cached of [...fileCache.keys()]) {
    if (!seen.has(cached)) {
      fileCache.delete(cached);
      changed = true;
    }
  }

  for (const filePath of files) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      if (fileCache.delete(filePath)) changed = true;
      continue;
    }
    const cached = fileCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs) continue;
    fileCache.set(filePath, {
      mtimeMs: stat.mtimeMs,
      entries: parseJsonlFile(filePath),
    });
    changed = true;
  }

  const all: ParsedEntry[] = [];
  for (const cached of fileCache.values()) {
    for (const e of cached.entries) all.push(e);
  }
  return { entries: all, changed };
}

function floorToHour(timestampMs: number): number {
  const d = new Date(timestampMs);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

interface MutableBlock {
  startedAtMs: number;
  endsAtMs: number;
  lastEntryMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  entryCount: number;
}

function newBlock(entry: ParsedEntry): MutableBlock {
  const start = floorToHour(entry.timestampMs);
  return {
    startedAtMs: start,
    endsAtMs: start + FIVE_HOURS_MS,
    lastEntryMs: entry.timestampMs,
    inputTokens: entry.inputTokens,
    outputTokens: entry.outputTokens,
    cacheCreationTokens: entry.cacheCreationTokens,
    cacheReadTokens: entry.cacheReadTokens,
    entryCount: 1,
  };
}

function finalizeBlock(b: MutableBlock, now: number): ClaudeUsageBlock {
  return {
    startedAt: new Date(b.startedAtMs).toISOString(),
    endsAt: new Date(b.endsAtMs).toISOString(),
    totalTokens:
      b.inputTokens + b.outputTokens + b.cacheCreationTokens + b.cacheReadTokens,
    inputTokens: b.inputTokens,
    outputTokens: b.outputTokens,
    cacheCreationTokens: b.cacheCreationTokens,
    cacheReadTokens: b.cacheReadTokens,
    isActive: b.endsAtMs > now,
    entryCount: b.entryCount,
  };
}

/**
 * Group sorted + deduped entries into 5-hour blocks.
 * A new block starts when:
 *  - no current block, OR
 *  - the entry is >= 5h after the current block's start, OR
 *  - the entry is >5h after the last entry in the current block (gap rule).
 */
function buildBlocks(entries: ParsedEntry[], now: number): ClaudeUsageBlock[] {
  const out: ClaudeUsageBlock[] = [];
  let current: MutableBlock | null = null;
  for (const entry of entries) {
    if (
      current === null ||
      entry.timestampMs - current.startedAtMs >= FIVE_HOURS_MS ||
      entry.timestampMs - current.lastEntryMs > FIVE_HOURS_MS
    ) {
      if (current) out.push(finalizeBlock(current, now));
      current = newBlock(entry);
      continue;
    }
    current.lastEntryMs = entry.timestampMs;
    current.inputTokens += entry.inputTokens;
    current.outputTokens += entry.outputTokens;
    current.cacheCreationTokens += entry.cacheCreationTokens;
    current.cacheReadTokens += entry.cacheReadTokens;
    current.entryCount += 1;
  }
  if (current) out.push(finalizeBlock(current, now));
  return out;
}

/**
 * Compute the latest Claude usage snapshot. Safe to call frequently — uses
 * mtime-based caching to avoid re-parsing unchanged files, and caches computed
 * blocks so idle polls don't redo sort/dedupe/block-build.
 *
 * Also merges in the authoritative 5h utilization from Anthropic's
 * `/api/oauth/usage` endpoint when OAuth credentials are available. The API
 * fetch has its own in-memory cache (180s TTL) so calling this frequently is
 * still cheap.
 */
export async function getUsageSnapshot(): Promise<ClaudeUsageSnapshot> {
  const now = Date.now();
  const { entries, changed } = refreshCache();

  let blocks: ClaudeUsageBlock[];
  if (cachedBlocks !== null && !changed) {
    blocks = cachedBlocks;
  } else {
    entries.sort((a, b) => a.timestampMs - b.timestampMs);

    // Dedupe on messageId (ccusage behavior). Untagged entries pass through.
    const seenIds = new Set<string>();
    const deduped: ParsedEntry[] = [];
    for (const entry of entries) {
      if (entry.messageId) {
        if (seenIds.has(entry.messageId)) continue;
        seenIds.add(entry.messageId);
      }
      deduped.push(entry);
    }

    blocks = buildBlocks(deduped, now);
    cachedBlocks = blocks;
  }

  // The last block's `isActive` is evaluated against `now` — on a cache hit it
  // may have been true when stored and false now. Replace just that tail entry
  // if it has expired so the caller sees the correct value.
  if (blocks.length > 0) {
    const last = blocks[blocks.length - 1];
    const shouldBeActive = Date.parse(last.endsAt) > now;
    if (last.isActive !== shouldBeActive) {
      const updated = { ...last, isActive: shouldBeActive };
      blocks = [...blocks.slice(0, -1), updated];
      cachedBlocks = blocks;
    }
  }

  let currentBlock: ClaudeUsageBlock | null = null;
  if (blocks.length > 0) {
    const last = blocks[blocks.length - 1];
    if (last.isActive) currentBlock = last;
  }

  let historicalMaxTokens = 0;
  for (const b of blocks) {
    if (b === currentBlock) continue;
    if (b.totalTokens > historicalMaxTokens) historicalMaxTokens = b.totalTokens;
  }

  const api = await getOauthUsage();

  return {
    currentBlock,
    historicalMaxTokens,
    computedAt: new Date(now).toISOString(),
    fiveHourUtilization: api.fiveHourUtilization,
    fiveHourResetsAt: api.fiveHourResetsAt,
    apiError: api.error,
  };
}

/** @internal Test-only: reset module state. */
export function _resetForTesting(): void {
  fileCache.clear();
  cachedBlocks = null;
}
