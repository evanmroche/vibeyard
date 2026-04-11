# Stats Page Usage in USD — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Today / This Month / All Time dollar figures, a 30-day daily-cost chart, and a per-model cost table to the Usage Stats modal by computing cost from `~/.claude/projects/**/*.jsonl` token logs × a bundled LiteLLM pricing snapshot.

**Architecture:** A new main-process module `claude-cost.ts` mirrors `claude-usage.ts`'s mtime-cached JSONL parser but captures `model` + token breakdown per entry. A bundled `assets/model-pricing.json` (LiteLLM snapshot) maps model names to per-token rates. A new IPC handler `stats:getCostSnapshot` returns `{today, thisMonth, allTime, last30Days, byModel}`, which `usage-modal.ts` fetches in parallel with the existing stats cache and renders as three new sections.

**Tech Stack:** TypeScript, Node (main process), vanilla DOM + esbuild (renderer), Vitest, LiteLLM `model_prices_and_context_window.json`.

**Spec:** `docs/superpowers/specs/2026-04-11-stats-usage-dollars-design.md`

---

## File Structure

**New:**
- `assets/model-pricing.json` — LiteLLM pricing snapshot (committed static asset).
- `src/main/claude-cost.ts` — JSONL parser + cost aggregator, exports `getCostSnapshot()`.
- `src/main/claude-cost.test.ts` — Vitest unit tests for the parser/aggregator.

**Modified:**
- `scripts/copy-assets.js` — copy `assets/model-pricing.json` into `dist/`.
- `src/shared/types.ts` — add `DailyCostEntry`, `ModelCostEntry`, `CostSnapshot` interfaces.
- `src/main/ipc-handlers.ts` — register `stats:getCostSnapshot` handler.
- `src/preload/preload.ts` — add `stats.getCostSnapshot()` bridge.
- `src/renderer/types.ts` — type the new preload method.
- `src/renderer/components/usage-modal.ts` — add three new sections + format helpers.
- `src/renderer/styles/usage.css` — three-column `.usage-model-row` grid + `.usage-model-cost` class, optional `.usage-summary-cost` variant.
- `CLAUDE.md` — brief note under Key Components describing `claude-cost.ts`.

---

## Task 1: Bundle the LiteLLM pricing snapshot

**Files:**
- Create: `assets/model-pricing.json`
- Modify: `scripts/copy-assets.js`

- [ ] **Step 1: Download the LiteLLM pricing file**

Run:
```bash
mkdir -p assets && curl -sSL https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json -o assets/model-pricing.json
```

Expected: file of ~1MB, valid JSON. Verify with:
```bash
node -e "const d=require('./assets/model-pricing.json'); console.log('models:', Object.keys(d).length); console.log('claude-opus-4:', d['claude-opus-4']||d['claude-opus-4-20250514']||'(not present under that exact key)');"
```
Expected: prints a model count > 400 and at least one claude entry.

- [ ] **Step 2: Teach `copy-assets.js` to copy the pricing file into `dist/main/assets/`**

The main process reads the file at runtime. It lives alongside `src/main/` when running from source and in `dist/main/` after build, so `claude-cost.ts` will locate it via a fallback path (handled in Task 3). `copy-assets.js` needs to copy into both `dist/main/assets/` so the compiled main process finds it.

Modify `scripts/copy-assets.js`. Find the existing block:

```js
copyFile(path.join(root, 'build', 'icon.png'), path.join(dist, 'icon.png'));
copyFile(path.join(root, 'CHANGELOG.md'), path.join(dist, 'CHANGELOG.md'));
```

Add, immediately after those two lines:

```js
// Model pricing snapshot (consumed by src/main/claude-cost.ts)
const distMainAssets = path.join(root, 'dist', 'main', 'assets');
mkdirp(distMainAssets);
copyFile(
  path.join(root, 'assets', 'model-pricing.json'),
  path.join(distMainAssets, 'model-pricing.json')
);
```

- [ ] **Step 3: Run the build and confirm the asset lands in dist/main/assets/**

Run:
```bash
npm run build && ls -la dist/main/assets/model-pricing.json
```
Expected: `model-pricing.json` present, >500KB.

- [ ] **Step 4: Commit**

```bash
git add assets/model-pricing.json scripts/copy-assets.js
git commit -m "add LiteLLM model-pricing snapshot asset"
```

Note: this uses the project's `/commit` convention (no manual message in shared repos usually, but since we're running TDD with frequent commits, the message is supplied here directly for speed).

---

## Task 2: Shared types for cost data

**Files:**
- Modify: `src/shared/types.ts`

- [ ] **Step 1: Add the three new interfaces at the bottom of the Usage Stats section**

Find this block in `src/shared/types.ts` (near line 548):

```ts
export interface StatsCache {
  version: number;
  lastComputedDate: string;
  dailyActivity: StatsDailyActivity[];
  dailyModelTokens: { date: string; tokensByModel: Record<string, number> }[];
  modelUsage: Record<string, StatsModelUsage>;
  totalSessions: number;
  totalMessages: number;
  longestSession: { sessionId: string; duration: number; messageCount: number; timestamp: string };
  firstSessionDate: string;
  hourCounts: Record<string, number>;
}
```

Immediately after that closing `}`, add:

```ts
// --- Cost Snapshot (computed from ~/.claude/projects jsonl × model-pricing.json) ---

export interface DailyCostEntry {
  date: string;    // YYYY-MM-DD, local time
  costUsd: number;
}

export interface ModelCostEntry {
  model: string;
  tokens: number;
  costUsd: number;
  priced: boolean;
}

export interface CostSnapshot {
  today: number;
  thisMonth: number;
  allTime: number;
  last30Days: DailyCostEntry[]; // length 30, oldest → newest, includes zero-days
  byModel: ModelCostEntry[];    // sorted costUsd desc, priced rows first
  computedAt: string;           // ISO
}
```

- [ ] **Step 2: Verify tsc still compiles the main and preload tsconfigs**

Run:
```bash
npx tsc -p tsconfig.main.json --noEmit && npx tsc -p tsconfig.preload.json --noEmit
```
Expected: no output (clean).

- [ ] **Step 3: Commit**

```bash
git add src/shared/types.ts
git commit -m "add CostSnapshot shared types"
```

---

## Task 3: `claude-cost.ts` — JSONL parser and pricing lookup (TDD)

**Files:**
- Create: `src/main/claude-cost.ts`
- Test: `src/main/claude-cost.test.ts`

This task follows strict TDD. Write the test first, run it red, implement, run it green, commit.

- [ ] **Step 1: Write the first failing test — pricing lookup for a known model**

Create `src/main/claude-cost.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Mock fs at module top BEFORE importing the module under test.
vi.mock('fs');
vi.mock('os');

const mockedFs = vi.mocked(fs);
const mockedOs = vi.mocked(os);

const FAKE_HOME = '/fake/home';

function setPricingFile(json: Record<string, unknown>): void {
  // claude-cost.ts loads pricing from either
  //   <cwd>/assets/model-pricing.json (dev)
  //   or <__dirname>/assets/model-pricing.json (dist)
  // In tests we intercept any readFileSync for a path ending in model-pricing.json.
  mockedFs.readFileSync.mockImplementation(((p: fs.PathOrFileDescriptor, _enc?: unknown) => {
    const s = String(p);
    if (s.endsWith('model-pricing.json')) return JSON.stringify(json);
    if (s.endsWith('.jsonl')) {
      const jsonl = (globalThis as any).__jsonlByPath?.[s];
      if (jsonl == null) throw new Error('ENOENT ' + s);
      return jsonl;
    }
    throw new Error('unexpected readFileSync: ' + s);
  }) as typeof fs.readFileSync);
}

function setJsonlFiles(files: Record<string, string>): void {
  (globalThis as any).__jsonlByPath = files;
  const entries = Object.keys(files).map((p) => ({
    name: path.basename(p),
    isDirectory: () => false,
    isFile: () => true,
  }));
  mockedFs.readdirSync.mockImplementation((() => entries) as unknown as typeof fs.readdirSync);
  mockedFs.statSync.mockImplementation(((p: fs.PathLike) => ({
    mtimeMs: 1,
    isDirectory: () => false,
    isFile: () => true,
  })) as unknown as typeof fs.statSync);
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mockedOs.homedir.mockReturnValue(FAKE_HOME);
  (globalThis as any).__jsonlByPath = {};
});

describe('claude-cost pricing lookup', () => {
  it('computes cost for a known model using input/output/cache rates', async () => {
    setPricingFile({
      'claude-opus-4-6': {
        input_cost_per_token: 0.000015,
        output_cost_per_token: 0.000075,
        cache_read_input_token_cost: 0.0000015,
        cache_creation_input_token_cost: 0.00001875,
      },
    });
    setJsonlFiles({
      [`${FAKE_HOME}/.claude/projects/p/session.jsonl`]: JSON.stringify({
        timestamp: '2026-04-11T12:00:00.000Z',
        message: {
          id: 'msg_1',
          model: 'claude-opus-4-6',
          usage: {
            input_tokens: 1000,
            output_tokens: 500,
            cache_read_input_tokens: 10000,
            cache_creation_input_tokens: 2000,
          },
        },
      }) + '\n',
    });

    const { getCostSnapshot, _resetForTesting } = await import('./claude-cost');
    _resetForTesting();
    const snap = getCostSnapshot();

    // 1000*0.000015 + 500*0.000075 + 10000*0.0000015 + 2000*0.00001875
    // = 0.015 + 0.0375 + 0.015 + 0.0375 = 0.105
    expect(snap.allTime).toBeCloseTo(0.105, 6);
    expect(snap.byModel).toHaveLength(1);
    expect(snap.byModel[0].model).toBe('claude-opus-4-6');
    expect(snap.byModel[0].priced).toBe(true);
    expect(snap.byModel[0].tokens).toBe(13500);
    expect(snap.byModel[0].costUsd).toBeCloseTo(0.105, 6);
  });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run:
```bash
npx vitest run src/main/claude-cost.test.ts
```
Expected: `Cannot find module './claude-cost'`.

- [ ] **Step 3: Create `claude-cost.ts` with a minimal implementation**

Create `src/main/claude-cost.ts`:

```ts
/**
 * Parses Claude Code session JSONL logs in ~/.claude/projects and computes
 * dollar costs per day / month / all-time × per-model, using a bundled LiteLLM
 * pricing snapshot (assets/model-pricing.json).
 *
 * Mirrors claude-usage.ts: walks all *.jsonl, in-memory mtime cache, dedupe by
 * message.id. Returns a single CostSnapshot.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { CostSnapshot, DailyCostEntry, ModelCostEntry } from '../shared/types';

interface ParsedCostEntry {
  timestampMs: number;
  messageId?: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

interface FileCacheEntry {
  mtimeMs: number;
  entries: ParsedCostEntry[];
}

interface ModelPricing {
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_read_input_token_cost?: number;
  cache_creation_input_token_cost?: number;
}

const fileCache = new Map<string, FileCacheEntry>();
let pricingTable: Record<string, ModelPricing> | null = null;

function claudeProjectsDir(): string {
  return path.join(os.homedir(), '.claude', 'projects');
}

function loadPricingTable(): Record<string, ModelPricing> {
  if (pricingTable) return pricingTable;
  const candidates = [
    path.resolve(__dirname, 'assets', 'model-pricing.json'),
    path.resolve(__dirname, '..', '..', 'assets', 'model-pricing.json'),
    path.resolve(process.cwd(), 'assets', 'model-pricing.json'),
  ];
  for (const p of candidates) {
    try {
      const raw = fs.readFileSync(p, 'utf-8');
      pricingTable = JSON.parse(raw) as Record<string, ModelPricing>;
      return pricingTable;
    } catch {
      // try next
    }
  }
  pricingTable = {};
  return pricingTable;
}

function priceFor(model: string): ModelPricing | null {
  const table = loadPricingTable();
  if (table[model]) return table[model];
  // Fallback: try with openrouter/ prefix (covers kimi, gemini-via-openrouter, etc.)
  const openrouter = `openrouter/${model}`;
  if (table[openrouter]) return table[openrouter];
  return null;
}

function costForEntry(e: ParsedCostEntry): { cost: number; priced: boolean } {
  const p = priceFor(e.model);
  if (!p) return { cost: 0, priced: false };
  const input = p.input_cost_per_token ?? 0;
  const output = p.output_cost_per_token ?? 0;
  const cacheRead = p.cache_read_input_token_cost ?? input;
  const cacheCreate = p.cache_creation_input_token_cost ?? input;
  const cost =
    e.inputTokens * input +
    e.outputTokens * output +
    e.cacheReadTokens * cacheRead +
    e.cacheCreationTokens * cacheCreate;
  return { cost, priced: true };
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
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(full);
    }
  }
  return out;
}

function parseJsonlFile(filePath: string): ParsedCostEntry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return [];
  }
  const out: ParsedCostEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let obj: any;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const usage = obj?.message?.usage;
    const timestamp = obj?.timestamp;
    const model = obj?.message?.model;
    if (!usage || typeof timestamp !== 'string' || typeof model !== 'string') continue;
    const ts = Date.parse(timestamp);
    if (Number.isNaN(ts)) continue;
    out.push({
      timestampMs: ts,
      messageId: typeof obj?.message?.id === 'string' ? obj.message.id : undefined,
      model,
      inputTokens: Number(usage.input_tokens) || 0,
      outputTokens: Number(usage.output_tokens) || 0,
      cacheCreationTokens: Number(usage.cache_creation_input_tokens) || 0,
      cacheReadTokens: Number(usage.cache_read_input_tokens) || 0,
    });
  }
  return out;
}

function refreshCache(): ParsedCostEntry[] {
  const root = claudeProjectsDir();
  const files = listJsonlFiles(root);
  const seen = new Set(files);

  for (const cached of [...fileCache.keys()]) {
    if (!seen.has(cached)) fileCache.delete(cached);
  }

  for (const filePath of files) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      fileCache.delete(filePath);
      continue;
    }
    const cached = fileCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs) continue;
    fileCache.set(filePath, {
      mtimeMs: stat.mtimeMs,
      entries: parseJsonlFile(filePath),
    });
  }

  const merged: ParsedCostEntry[] = [];
  const seenMsgIds = new Set<string>();
  for (const cached of fileCache.values()) {
    for (const e of cached.entries) {
      if (e.messageId) {
        if (seenMsgIds.has(e.messageId)) continue;
        seenMsgIds.add(e.messageId);
      }
      merged.push(e);
    }
  }
  merged.sort((a, b) => a.timestampMs - b.timestampMs);
  return merged;
}

function localDayKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getCostSnapshot(): CostSnapshot {
  const entries = refreshCache();
  const now = new Date();
  const todayKey = localDayKey(now.getTime());
  const monthKey = todayKey.slice(0, 7); // YYYY-MM

  let today = 0;
  let thisMonth = 0;
  let allTime = 0;

  const dailyMap = new Map<string, number>();
  const modelMap = new Map<string, { tokens: number; cost: number; priced: boolean }>();

  for (const e of entries) {
    const { cost, priced } = costForEntry(e);
    allTime += cost;

    const dayKey = localDayKey(e.timestampMs);
    dailyMap.set(dayKey, (dailyMap.get(dayKey) ?? 0) + cost);
    if (dayKey === todayKey) today += cost;
    if (dayKey.startsWith(monthKey)) thisMonth += cost;

    const tokens =
      e.inputTokens + e.outputTokens + e.cacheReadTokens + e.cacheCreationTokens;
    const m = modelMap.get(e.model) ?? { tokens: 0, cost: 0, priced };
    m.tokens += tokens;
    m.cost += cost;
    // If any entry for this model was priced, mark the model priced
    if (priced) m.priced = true;
    modelMap.set(e.model, m);
  }

  // Build last30Days: 30 buckets ending on today, oldest → newest.
  const last30Days: DailyCostEntry[] = [];
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY_MS = 24 * 60 * 60 * 1000;
  for (let i = 29; i >= 0; i--) {
    const ts = todayStart - i * DAY_MS;
    const key = localDayKey(ts);
    last30Days.push({ date: key, costUsd: dailyMap.get(key) ?? 0 });
  }

  const byModel: ModelCostEntry[] = [...modelMap.entries()]
    .map(([model, v]) => ({ model, tokens: v.tokens, costUsd: v.cost, priced: v.priced }))
    .sort((a, b) => {
      if (a.priced !== b.priced) return a.priced ? -1 : 1;
      if (b.costUsd !== a.costUsd) return b.costUsd - a.costUsd;
      return b.tokens - a.tokens;
    });

  return {
    today,
    thisMonth,
    allTime,
    last30Days,
    byModel,
    computedAt: now.toISOString(),
  };
}

/** Test-only: clear module-level caches between tests. */
export function _resetForTesting(): void {
  fileCache.clear();
  pricingTable = null;
}
```

- [ ] **Step 4: Run the test again and confirm it passes**

Run:
```bash
npx vitest run src/main/claude-cost.test.ts
```
Expected: 1 test passing.

- [ ] **Step 5: Commit**

```bash
git add src/main/claude-cost.ts src/main/claude-cost.test.ts
git commit -m "add claude-cost module with pricing lookup"
```

---

## Task 4: `claude-cost.ts` — unknown-model flagging (TDD)

**Files:**
- Modify: `src/main/claude-cost.test.ts`

- [ ] **Step 1: Add the failing test**

Append inside the existing `describe('claude-cost pricing lookup', ...)` block (after the first `it`):

```ts
  it('flags unknown models as priced=false and contributes 0 to totals', async () => {
    setPricingFile({
      'claude-opus-4-6': {
        input_cost_per_token: 0.000015,
        output_cost_per_token: 0.000075,
      },
    });
    setJsonlFiles({
      [`${FAKE_HOME}/.claude/projects/p/session.jsonl`]:
        JSON.stringify({
          timestamp: '2026-04-11T12:00:00.000Z',
          message: {
            id: 'msg_priced',
            model: 'claude-opus-4-6',
            usage: { input_tokens: 1000, output_tokens: 100 },
          },
        }) + '\n' +
        JSON.stringify({
          timestamp: '2026-04-11T12:05:00.000Z',
          message: {
            id: 'msg_unpriced',
            model: 'writer/palmyra-x5',
            usage: { input_tokens: 500, output_tokens: 200 },
          },
        }) + '\n',
    });

    const { getCostSnapshot, _resetForTesting } = await import('./claude-cost');
    _resetForTesting();
    const snap = getCostSnapshot();

    // 1000*0.000015 + 100*0.000075 = 0.015 + 0.0075 = 0.0225
    expect(snap.allTime).toBeCloseTo(0.0225, 6);

    const palmyra = snap.byModel.find((m) => m.model === 'writer/palmyra-x5');
    expect(palmyra).toBeDefined();
    expect(palmyra!.priced).toBe(false);
    expect(palmyra!.costUsd).toBe(0);
    expect(palmyra!.tokens).toBe(700);

    // Unpriced model sinks to the bottom of byModel.
    expect(snap.byModel[snap.byModel.length - 1].model).toBe('writer/palmyra-x5');
  });
```

- [ ] **Step 2: Run the test — it should pass immediately**

Run:
```bash
npx vitest run src/main/claude-cost.test.ts
```
Expected: both tests pass. The Task 3 implementation already handles this — this test is here to lock the behavior.

- [ ] **Step 3: Commit**

```bash
git add src/main/claude-cost.test.ts
git commit -m "test unknown-model pricing fallback"
```

---

## Task 5: `claude-cost.ts` — today/month/last30Days bucketing (TDD)

**Files:**
- Modify: `src/main/claude-cost.test.ts`

- [ ] **Step 1: Add the failing test**

Append to the test file:

```ts
  it('buckets entries into today, this month, and last30Days correctly', async () => {
    setPricingFile({
      'claude-opus-4-6': {
        input_cost_per_token: 0.000001, // $1/M input
        output_cost_per_token: 0.000001,
      },
    });

    // Freeze "now" to mid-April so the math is stable.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-11T18:00:00'));

    const mkEntry = (id: string, iso: string, inTok: number, outTok: number) =>
      JSON.stringify({
        timestamp: iso,
        message: {
          id,
          model: 'claude-opus-4-6',
          usage: { input_tokens: inTok, output_tokens: outTok },
        },
      });

    setJsonlFiles({
      [`${FAKE_HOME}/.claude/projects/p/s.jsonl`]:
        [
          mkEntry('m1', '2026-04-11T09:00:00', 1_000_000, 0), // today → $1
          mkEntry('m2', '2026-04-01T09:00:00', 500_000, 0),   // this month, not today → $0.50
          mkEntry('m3', '2026-03-30T09:00:00', 250_000, 0),   // within 30d, prev month → $0.25
          mkEntry('m4', '2025-12-01T09:00:00', 750_000, 0),   // ancient → $0.75, only in allTime
        ].join('\n') + '\n',
    });

    const { getCostSnapshot, _resetForTesting } = await import('./claude-cost');
    _resetForTesting();
    const snap = getCostSnapshot();

    expect(snap.today).toBeCloseTo(1.0, 6);
    expect(snap.thisMonth).toBeCloseTo(1.5, 6); // m1 + m2
    expect(snap.allTime).toBeCloseTo(2.5, 6);   // m1 + m2 + m3 + m4
    expect(snap.last30Days).toHaveLength(30);

    const today = snap.last30Days[29];
    expect(today.date).toBe('2026-04-11');
    expect(today.costUsd).toBeCloseTo(1.0, 6);

    const mar30 = snap.last30Days.find((d) => d.date === '2026-03-30')!;
    expect(mar30.costUsd).toBeCloseTo(0.25, 6);

    // Ancient entry is NOT in last30Days.
    const dec = snap.last30Days.find((d) => d.date === '2025-12-01');
    expect(dec).toBeUndefined();

    vi.useRealTimers();
  });
```

- [ ] **Step 2: Run the test and confirm pass**

Run:
```bash
npx vitest run src/main/claude-cost.test.ts
```
Expected: 3 tests passing.

If it fails on the date comparisons because of timezone offset, the issue is in `localDayKey`. The test uses local-time ISO strings without `Z`, so `Date.parse` treats them as local — matching what the implementation does. Should be green on first run.

- [ ] **Step 3: Commit**

```bash
git add src/main/claude-cost.test.ts
git commit -m "test today/month/last30Days cost bucketing"
```

---

## Task 6: `claude-cost.ts` — mtime cache + dedupe (TDD)

**Files:**
- Modify: `src/main/claude-cost.test.ts`

- [ ] **Step 1: Add two tests**

Append:

```ts
  it('does not re-read unchanged files on second call', async () => {
    setPricingFile({
      'claude-opus-4-6': { input_cost_per_token: 0.000001, output_cost_per_token: 0.000001 },
    });
    setJsonlFiles({
      [`${FAKE_HOME}/.claude/projects/p/s.jsonl`]: JSON.stringify({
        timestamp: '2026-04-11T09:00:00.000Z',
        message: {
          id: 'm1',
          model: 'claude-opus-4-6',
          usage: { input_tokens: 1000, output_tokens: 0 },
        },
      }) + '\n',
    });

    const { getCostSnapshot, _resetForTesting } = await import('./claude-cost');
    _resetForTesting();

    getCostSnapshot(); // first call, loads pricing + jsonl
    const callsAfterFirst = mockedFs.readFileSync.mock.calls.filter((c) =>
      String(c[0]).endsWith('.jsonl')
    ).length;

    getCostSnapshot(); // second call — mtime unchanged, should not re-read jsonl
    const callsAfterSecond = mockedFs.readFileSync.mock.calls.filter((c) =>
      String(c[0]).endsWith('.jsonl')
    ).length;

    expect(callsAfterSecond).toBe(callsAfterFirst);
  });

  it('dedupes entries with the same message id across files', async () => {
    setPricingFile({
      'claude-opus-4-6': { input_cost_per_token: 0.000001, output_cost_per_token: 0.000001 },
    });
    const entry = JSON.stringify({
      timestamp: '2026-04-11T09:00:00.000Z',
      message: {
        id: 'dup',
        model: 'claude-opus-4-6',
        usage: { input_tokens: 1000, output_tokens: 0 },
      },
    }) + '\n';
    setJsonlFiles({
      [`${FAKE_HOME}/.claude/projects/p/a.jsonl`]: entry,
      [`${FAKE_HOME}/.claude/projects/p/b.jsonl`]: entry,
    });

    const { getCostSnapshot, _resetForTesting } = await import('./claude-cost');
    _resetForTesting();
    const snap = getCostSnapshot();

    // $0.001 not $0.002 — one entry, not two.
    expect(snap.allTime).toBeCloseTo(0.001, 6);
  });
```

- [ ] **Step 2: Run the tests**

Run:
```bash
npx vitest run src/main/claude-cost.test.ts
```
Expected: 5 tests passing.

- [ ] **Step 3: Commit**

```bash
git add src/main/claude-cost.test.ts
git commit -m "test mtime cache and message-id dedupe"
```

---

## Task 7: Wire the IPC handler

**Files:**
- Modify: `src/main/ipc-handlers.ts`

- [ ] **Step 1: Add the import**

Find the existing imports near the top of `src/main/ipc-handlers.ts`. Locate this import:

```ts
import { getUsageSnapshot } from './claude-usage';
```

Replace with:

```ts
import { getUsageSnapshot } from './claude-usage';
import { getCostSnapshot } from './claude-cost';
```

- [ ] **Step 2: Register the handler next to the existing stats handler**

Find this block (around line 455):

```ts
  ipcMain.handle('stats:getCache', () => {
    try {
      const statsPath = path.join(os.homedir(), '.claude', 'stats-cache.json');
      const raw = fs.readFileSync(statsPath, 'utf-8');
      return JSON.parse(raw);
    } catch {
      return null;
    }
  });

  ipcMain.handle('usage:getSnapshot', () => getUsageSnapshot());
```

Insert between them:

```ts
  ipcMain.handle('stats:getCostSnapshot', () => {
    try {
      return getCostSnapshot();
    } catch (err) {
      console.error('stats:getCostSnapshot failed:', err);
      return null;
    }
  });
```

- [ ] **Step 3: Verify main compiles**

Run:
```bash
npx tsc -p tsconfig.main.json --noEmit
```
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add src/main/ipc-handlers.ts
git commit -m "wire stats:getCostSnapshot IPC handler"
```

---

## Task 8: Preload bridge and renderer types

**Files:**
- Modify: `src/preload/preload.ts`
- Modify: `src/renderer/types.ts`

- [ ] **Step 1: Expose the new method on the preload `stats` namespace**

In `src/preload/preload.ts`, find:

```ts
  stats: {
    getCache: () => ipcRenderer.invoke('stats:getCache'),
  },
```

Replace with:

```ts
  stats: {
    getCache: () => ipcRenderer.invoke('stats:getCache'),
    getCostSnapshot: () => ipcRenderer.invoke('stats:getCostSnapshot'),
  },
```

- [ ] **Step 2: Add the type to the renderer API shape**

In `src/renderer/types.ts`, find:

```ts
  stats: {
    getCache(): Promise<StatsCache | null>;
  };
```

Replace with:

```ts
  stats: {
    getCache(): Promise<StatsCache | null>;
    getCostSnapshot(): Promise<CostSnapshot | null>;
  };
```

Also ensure `CostSnapshot` is imported. Near the top of the file find the existing import that brings in `StatsCache`. It will look something like:

```ts
import type { StatsCache, /* … */ } from '../shared/types';
```

Add `CostSnapshot` to that import list:

```ts
import type { StatsCache, CostSnapshot, /* … */ } from '../shared/types';
```

(If the import uses a different spelling, match it — the goal is `CostSnapshot` in scope.)

- [ ] **Step 3: Typecheck both**

Run:
```bash
npx tsc -p tsconfig.preload.json --noEmit && npx tsc -p tsconfig.renderer.json --noEmit
```
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add src/preload/preload.ts src/renderer/types.ts
git commit -m "expose stats.getCostSnapshot on preload bridge"
```

---

## Task 9: Format helpers + cost summary cards

**Files:**
- Modify: `src/renderer/components/usage-modal.ts`

- [ ] **Step 1: Add the USD formatter and update the type import**

In `src/renderer/components/usage-modal.ts`, find:

```ts
import type { StatsCache } from '../types.js';
```

Replace with:

```ts
import type { StatsCache, CostSnapshot } from '../types.js';
```

Then, just below the existing `formatTokens` function:

```ts
function formatTokens(n: number): string {
  if (n >= 1_000_000_000) return (n / 1_000_000_000).toFixed(1) + 'B';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return n.toString();
}
```

Add:

```ts
function formatUsd(n: number): string {
  if (n <= 0) return '$0.00';
  if (n < 0.01) return '<$0.01';
  if (n >= 1_000_000) return '$' + (n / 1_000_000).toFixed(2) + 'M';
  if (n >= 1_000) return '$' + (n / 1_000).toFixed(2) + 'K';
  return '$' + n.toFixed(2);
}
```

- [ ] **Step 2: Teach `renderStats` to accept the cost snapshot**

Change the signature of `renderStats`. Find:

```ts
function renderStats(container: HTMLElement, stats: StatsCache): void {
```

Replace with:

```ts
function renderStats(container: HTMLElement, stats: StatsCache, cost: CostSnapshot | null): void {
```

Then, immediately after `container.appendChild(summary);` (the line following the existing "Summary cards" loop — around line 58), insert the cost summary row. The full new block looks like:

```ts
  container.appendChild(summary);

  // Cost summary row
  if (cost) {
    const costSummary = document.createElement('div');
    costSummary.className = 'usage-summary usage-summary-cost';
    const costCards: { value: string; label: string }[] = [
      { value: formatUsd(cost.today), label: 'Today' },
      { value: formatUsd(cost.thisMonth), label: 'This Month' },
      { value: formatUsd(cost.allTime), label: 'All Time' },
    ];
    for (const card of costCards) {
      const el = document.createElement('div');
      el.className = 'usage-stat-card';
      el.innerHTML = `<div class="usage-stat-value">${card.value}</div><div class="usage-stat-label">${card.label}</div>`;
      costSummary.appendChild(el);
    }
    container.appendChild(costSummary);
  }
```

- [ ] **Step 3: Update all `renderStats` call sites**

Find the two existing callers. First, the refresh button handler:

```ts
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.textContent = 'Loading...';
    refreshBtn.disabled = true;
    try {
      const fresh = await window.vibeyard.stats.getCache();
      container.innerHTML = '';
      if (fresh) {
        renderStats(container, fresh);
      } else {
        renderEmpty(container);
      }
    } catch {
      refreshBtn.textContent = 'Refresh';
      refreshBtn.disabled = false;
    }
  });
```

Replace with:

```ts
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.textContent = 'Loading...';
    refreshBtn.disabled = true;
    try {
      const [fresh, freshCost] = await Promise.all([
        window.vibeyard.stats.getCache(),
        window.vibeyard.stats.getCostSnapshot(),
      ]);
      container.innerHTML = '';
      if (fresh) {
        renderStats(container, fresh, freshCost);
      } else {
        renderEmpty(container);
      }
    } catch {
      refreshBtn.textContent = 'Refresh';
      refreshBtn.disabled = false;
    }
  });
```

Second, the initial load in `showUsageModal`:

```ts
  // Load stats
  try {
    const stats = await window.vibeyard.stats.getCache();
    content.innerHTML = '';
    if (stats) {
      renderStats(content, stats);
    } else {
      renderEmpty(content);
    }
  } catch {
    content.innerHTML = '';
    renderEmpty(content);
  }
```

Replace with:

```ts
  // Load stats + cost in parallel
  try {
    const [stats, cost] = await Promise.all([
      window.vibeyard.stats.getCache(),
      window.vibeyard.stats.getCostSnapshot(),
    ]);
    content.innerHTML = '';
    if (stats) {
      renderStats(content, stats, cost);
    } else {
      renderEmpty(content);
    }
  } catch {
    content.innerHTML = '';
    renderEmpty(content);
  }
```

- [ ] **Step 4: Build and sanity-check in the app**

Run:
```bash
npm run build
```
Expected: clean build.

Launch the app (`npm start`), open **Usage Stats** from the topbar (cmd+click or whatever the existing UX is). Verify:
- A new row of three cards appears at the top labeled **Today / This Month / All Time**.
- Values look plausible (`$X.YZ`, or `<$0.01` if you haven't used anything today).

- [ ] **Step 5: Commit**

```bash
git add src/renderer/components/usage-modal.ts
git commit -m "add daily/monthly/all-time USD cards to stats modal"
```

---

## Task 10: Last 30 Days cost chart

**Files:**
- Modify: `src/renderer/components/usage-modal.ts`

- [ ] **Step 1: Insert the 30-day chart section**

In `renderStats`, find the end of the existing "Last 7 Days" block — it ends with `container.appendChild(labels);` followed by a closing brace for the `if (recent.length > 0)` block:

```ts
    const labels = document.createElement('div');
    labels.className = 'usage-activity-labels';
    for (const day of recent) {
      const span = document.createElement('span');
      span.textContent = shortDay(day.date);
      labels.appendChild(span);
    }
    container.appendChild(labels);
  }
```

Immediately after that closing brace, insert:

```ts
  // Last 30 Days cost chart
  if (cost && cost.last30Days.some((d) => d.costUsd > 0)) {
    const sectionTitle = document.createElement('div');
    sectionTitle.className = 'usage-section-title';
    sectionTitle.textContent = 'Last 30 Days Cost';
    container.appendChild(sectionTitle);

    const maxCost = Math.max(...cost.last30Days.map((d) => d.costUsd), 0.0001);

    const chart = document.createElement('div');
    chart.className = 'usage-activity-chart';
    for (const day of cost.last30Days) {
      const bar = document.createElement('div');
      bar.className = 'usage-activity-bar';
      const pct = (day.costUsd / maxCost) * 100;
      bar.style.height = `${Math.max(pct, day.costUsd > 0 ? 3 : 1)}%`;
      bar.title = `${day.date} — ${formatUsd(day.costUsd)}`;
      chart.appendChild(bar);
    }
    container.appendChild(chart);

    // Week-interval labels (0, 7, 14, 21, 28 → ~5 labels so they fit)
    const labels = document.createElement('div');
    labels.className = 'usage-activity-labels';
    for (let i = 0; i < cost.last30Days.length; i++) {
      const span = document.createElement('span');
      if (i % 7 === 0 || i === cost.last30Days.length - 1) {
        const d = new Date(cost.last30Days[i].date + 'T00:00:00');
        span.textContent = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      } else {
        span.textContent = '';
      }
      labels.appendChild(span);
    }
    container.appendChild(labels);
  }
```

- [ ] **Step 2: Build and visually verify**

Run:
```bash
npm run build
```
Expected: clean.

Launch the app, open Usage Stats. Verify:
- "Last 30 Days Cost" section appears below "Last 7 Days".
- 30 bars, tallest bar corresponds to your biggest day, tooltip shows `YYYY-MM-DD — $X.YZ`.

- [ ] **Step 3: Commit**

```bash
git add src/renderer/components/usage-modal.ts
git commit -m "add last-30-days cost chart to stats modal"
```

---

## Task 11: Cost-by-model table + CSS

**Files:**
- Modify: `src/renderer/components/usage-modal.ts`
- Modify: `src/renderer/styles/usage.css`

- [ ] **Step 1: Add the three-column row styling**

In `src/renderer/styles/usage.css`, find:

```css
.usage-model-row {
  display: flex;
  justify-content: space-between;
  padding: 6px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--border);
}
```

Replace with:

```css
.usage-model-row {
  display: grid;
  grid-template-columns: 1fr auto auto;
  gap: 16px;
  align-items: baseline;
  padding: 6px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--border);
}

.usage-model-cost {
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  min-width: 60px;
  text-align: right;
}

.usage-model-cost.is-unpriced {
  color: var(--text-secondary);
}
```

- [ ] **Step 2: Render the Cost-by-Model section**

In `src/renderer/components/usage-modal.ts`, find the end of the existing "Model Usage" block — it ends with the inner `for` loop over `modelEntries`:

```ts
    for (const [model, usage] of modelEntries) {
      const row = document.createElement('div');
      row.className = 'usage-model-row';

      const totalTokens = usage.inputTokens + usage.outputTokens;
      const cacheTokens = usage.cacheReadInputTokens + usage.cacheCreationInputTokens;

      row.innerHTML = `
        <span class="usage-model-name">${prettyModelName(model)}</span>
        <span class="usage-model-tokens">${formatTokens(totalTokens)} tokens · ${formatTokens(cacheTokens)} cache</span>
      `;
      container.appendChild(row);
    }
  }
```

Immediately after the closing `}` of the outer `if (modelEntries.length > 0)`, insert:

```ts
  // Cost by Model
  if (cost && cost.byModel.length > 0) {
    const sectionTitle = document.createElement('div');
    sectionTitle.className = 'usage-section-title';
    sectionTitle.textContent = 'Cost by Model';
    container.appendChild(sectionTitle);

    for (const m of cost.byModel) {
      const row = document.createElement('div');
      row.className = 'usage-model-row';
      const costText = m.priced ? formatUsd(m.costUsd) : '—';
      const costClass = m.priced ? 'usage-model-cost' : 'usage-model-cost is-unpriced';
      row.innerHTML = `
        <span class="usage-model-name">${prettyModelName(m.model)}</span>
        <span class="usage-model-tokens">${formatTokens(m.tokens)} tokens</span>
        <span class="${costClass}">${costText}</span>
      `;
      container.appendChild(row);
    }
  }
```

- [ ] **Step 3: Build and visually verify**

Run:
```bash
npm run build
```
Expected: clean.

Launch the app, open Usage Stats. Verify:
- "Cost by Model" section appears below "Model Usage".
- Rows are three-column (name | tokens | cost), tabular-aligned.
- Highest-cost model is first.
- Any unpriced model (e.g. `writer/palmyra-x5`) shows `—` in the cost column in secondary color, sorted last.

- [ ] **Step 4: Commit**

```bash
git add src/renderer/components/usage-modal.ts src/renderer/styles/usage.css
git commit -m "add cost-by-model table to stats modal"
```

---

## Task 12: Run the simplify skill + full test suite

**Files:**
- Potentially: `src/main/claude-cost.ts`, `src/renderer/components/usage-modal.ts`

- [ ] **Step 1: Run the simplify skill**

Per `CLAUDE.md`, after implementation always run `/simplify` on the changed code. Invoke it via the Skill tool:

```
Skill: simplify
```

The skill will review `claude-cost.ts`, `claude-cost.test.ts`, and `usage-modal.ts` for reuse/quality/efficiency issues and propose fixes. Apply the fixes it suggests (if any), re-run the full test suite after each non-trivial change, and commit the results.

- [ ] **Step 2: Run the full test suite**

Run:
```bash
npm test
```
Expected: all tests pass (1179 + the 5 new ones = 1184, though the exact count may shift if simplify consolidates).

- [ ] **Step 3: Commit any simplify fixups**

If simplify produced changes:

```bash
git add -u
git commit -m "simplify cost-snapshot implementation"
```

---

## Task 13: Update CLAUDE.md with the new key component

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: Add the `claude-cost.ts` entry under "Key Components"**

Find this entry in `CLAUDE.md`:

```md
- `claude-usage.ts` (main) — Parses `~/.claude/projects/**/*.jsonl` to compute Claude's 5-hour rate-limit blocks (ccusage-style algorithm) as a **fallback** for when OAuth credentials aren't available. Uses an in-memory cache keyed by file path + mtime so repeated calls only re-read changed files. `getUsageSnapshot()` is async — it merges block data with the result of `getOauthUsage()` and is exposed via IPC `usage:getSnapshot` returning `{ currentBlock, historicalMaxTokens, computedAt, fiveHourUtilization, fiveHourResetsAt, apiError }`.
```

Immediately after it, insert a new bullet:

```md
- `claude-cost.ts` (main) — Parses `~/.claude/projects/**/*.jsonl` and computes dollar costs (today/this month/all time, last-30-days daily series, and per-model breakdown) by multiplying per-entry token counts against a bundled LiteLLM pricing snapshot at `assets/model-pricing.json`. Same mtime-cached parser pattern as `claude-usage.ts`. Dedupes by `message.id`. Unknown models contribute $0 and are flagged `priced: false` so the UI can render them with `—`. Exposed via IPC `stats:getCostSnapshot`. Consumed by the Usage Stats modal alongside the existing `stats:getCache` call.
```

- [ ] **Step 2: Commit**

```bash
git add CLAUDE.md
git commit -m "document claude-cost.ts in CLAUDE.md"
```

---

## Self-Review Checklist

**Spec coverage:**
- Data source `claude-cost.ts` + mtime cache + dedupe → Task 3, 6.
- Local-time day bucketing → Task 3 (`localDayKey`) + Task 5 test.
- `CostSnapshot`/`DailyCostEntry`/`ModelCostEntry` shared types → Task 2.
- Bundled LiteLLM pricing + fallback lookup → Task 1, 3.
- IPC handler `stats:getCostSnapshot` → Task 7.
- Preload bridge + renderer types → Task 8.
- Cost summary row (Today/This Month/All Time) → Task 9.
- Last 30 Days cost chart → Task 10.
- Cost by Model table + unpriced handling → Task 11.
- Parallel load in modal → Task 9.
- CSS three-column grid → Task 11.
- Tests: pricing lookup, unknown-model fallback, bucketing, mtime cache, dedupe → Tasks 3–6.
- CLAUDE.md update → Task 13.
- `/simplify` per project convention → Task 12.
- All covered.

**Placeholder scan:** none found. Every code block is complete.

**Type consistency:**
- `CostSnapshot`/`DailyCostEntry`/`ModelCostEntry` shape defined in Task 2 matches usage in Tasks 3, 7, 8, 9, 10, 11.
- `getCostSnapshot()` return type matches the handler's return and the preload method's `Promise<CostSnapshot | null>` (null only on main-side catch in Task 7).
- `renderStats(container, stats, cost)` signature updated in Task 9 and all call sites updated in the same task.
- `formatUsd` defined in Task 9 and used in Tasks 9, 10, 11.

Plan is ready for execution.
