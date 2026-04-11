# Stats Page: Daily / Monthly / All-Time Usage in USD

## Context

The Usage Stats modal (`src/renderer/components/usage-modal.ts`) currently shows session/message counts, a 7-day activity chart, a model-tokens breakdown, and an hour heatmap. It reads `~/.claude/stats-cache.json` — a file produced by the Claude CLI — which contains per-day tokens per model and cumulative input/output/cache tokens per model.

The stats cache has a `costUSD` field on each model entry, but the Claude CLI currently writes it as `0`. It is not a reliable source.

To show real dollar amounts we need to compute cost ourselves from token counts × a per-model pricing table. Vibeyard already parses `~/.claude/projects/**/*.jsonl` in `src/main/claude-usage.ts` for its 5-hour usage blocks, which confirms the approach works and the mtime-based caching is already proven in the codebase.

## Goal

Add **Today**, **This Month** (calendar month), and **All Time** dollar figures to the Usage Stats modal, plus a 30-day daily-cost chart and a per-model cost table, so the user can understand how much they are spending and which models are driving the cost.

## Non-Goals

- No preference toggles — this feature is purely additive display.
- No model include/exclude filtering.
- No non-USD currency support.
- No retroactive repricing when rates change — numbers always use currently-bundled rates.
- No changes to the existing 5-hour window tracker or status-line cost.

## Data Source

New module: `src/main/claude-cost.ts`.

Walks `~/.claude/projects/**/*.jsonl` using the same mtime-based file cache pattern as `claude-usage.ts`. For each `{message, usage, timestamp}` entry it captures:

- `timestampMs`
- `messageId` (for dedupe, same as existing parser)
- `model` (string from `message.model`)
- `inputTokens`, `outputTokens`, `cacheCreationTokens`, `cacheReadTokens`

Day bucketing uses **local time** (`new Date(timestampMs).toISOString().slice(0,10)` applied after local-timezone offset), so "Today" matches the user's wall clock — consistent with how the existing `dailyActivity` chart feels.

The module's public API:

```ts
export interface DailyCostEntry {
  date: string;    // YYYY-MM-DD, local time
  costUsd: number;
}

export interface ModelCostEntry {
  model: string;
  tokens: number;   // total across input/output/cache
  costUsd: number;
  priced: boolean;  // false if model not in pricing table
}

export interface CostSnapshot {
  today: number;
  thisMonth: number;           // current calendar month
  allTime: number;
  last30Days: DailyCostEntry[]; // length 30, includes zero-days
  byModel: ModelCostEntry[];   // sorted by costUsd desc
  computedAt: string;          // ISO
}

export function getCostSnapshot(): CostSnapshot;
```

Internally:
- File cache: `Map<filePath, { mtimeMs, entries: ParsedCostEntry[] }>`
- Aggregation cache: invalidated whenever any file was re-parsed; otherwise returns the memoized `CostSnapshot` with a fresh `today`/`thisMonth` rollup (cheap — iterates the already-parsed entries).
- Dedupe by `messageId` across files, matching the existing parser.

## Pricing

Bundle `assets/model-pricing.json` — a snapshot of LiteLLM's [`model_prices_and_context_window.json`](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json). Ships as a static asset, copied by the existing build asset step.

Loaded once at `claude-cost.ts` module init via `require()` against the on-disk path (main process, so no bundler complication). Pricing shape used:

```ts
interface ModelPricing {
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_read_input_token_cost?: number;
  cache_creation_input_token_cost?: number;
}
```

Cost for a single entry:

```
cost = inputTokens             * pricing.input_cost_per_token
     + outputTokens            * pricing.output_cost_per_token
     + cacheReadTokens         * (pricing.cache_read_input_token_cost ?? pricing.input_cost_per_token)
     + cacheCreationTokens     * (pricing.cache_creation_input_token_cost ?? pricing.input_cost_per_token)
```

Unknown model → contributes `0` to the aggregate totals and is flagged `priced: false` in the per-model table so the UI can render "—" in its cost column (the user still sees it exists and that it wasn't priced).

Model-name matching: exact first, then `openrouter/<x>` and `<provider>/<x>` fallbacks mirroring LiteLLM's own lookup (e.g. `moonshotai/kimi-k2-thinking` → try as-is, then with `openrouter/` prefix). Kept simple — no regex, no heuristics.

## IPC

New handler in `src/main/ipc-handlers.ts`:

```ts
ipcMain.handle('stats:getCostSnapshot', () => getCostSnapshot());
```

Exposed via `src/preload/preload.ts` under the existing `stats` namespace:

```ts
stats: {
  getCache: () => ipcRenderer.invoke('stats:getCache'),
  getCostSnapshot: () => ipcRenderer.invoke('stats:getCostSnapshot'),
}
```

Typed in `src/renderer/types.ts`. No changes to `src/shared/types.ts` beyond exporting the new `CostSnapshot`/`DailyCostEntry`/`ModelCostEntry` interfaces so both sides share them.

## UI (`src/renderer/components/usage-modal.ts`)

Modal load kicks off both IPC calls in parallel:

```ts
const [stats, cost] = await Promise.all([
  window.vibeyard.stats.getCache(),
  window.vibeyard.stats.getCostSnapshot(),
]);
```

Three additions to `renderStats`, in visual order:

### 1. Cost summary row (new)

Rendered **above** the existing `usage-summary` row. New class `usage-summary usage-summary-cost` so it can style slightly differently if desired (same card shape, just different row).

Three cards: `Today`, `This Month`, `All Time`.

Formatting:
- `< $0.01` → `<$0.01`
- `< $1000` → `$12.34`
- `≥ $1000` → `$1.23K`
- `≥ $1M` → `$1.23M`

If `cost` is `null` (e.g. no `~/.claude/projects` directory), the row is omitted — no empty-state needed, it just doesn't render.

### 2. "Last 30 Days" cost chart (new)

New section below the existing "Last 7 Days" block. Reuses the same `usage-activity-chart` / `usage-activity-bar` CSS classes so visual language is consistent. 30 bars, bar tooltip: `YYYY-MM-DD — $X.YZ`. Labels under the chart show week markers (every 7 days) rather than per-bar day names (24 labels would be unreadable).

If every day in the window is `0`, the section is skipped.

### 3. "Cost by Model" table (new)

New section below the existing "Model Usage" block. Simple rows reusing `usage-model-row`:

```
<span class="usage-model-name">{prettyModelName}</span>
<span class="usage-model-tokens">{tokens} tokens</span>
<span class="usage-model-cost">{cost or —}</span>
```

Sorted by `costUsd` descending, then by `tokens` descending. Models with `priced: false` render `—` and sink to the bottom. Minor CSS tweak to `.usage-model-row` to handle the three-column layout.

## Testing

`src/main/claude-cost.test.ts`:

- Given a fixture set of JSONL entries across multiple days/models, `getCostSnapshot()` returns correct `today`/`thisMonth`/`allTime` totals.
- Unknown model is flagged `priced: false` and contributes `0` to totals.
- mtime cache: second call with no file changes does not re-read from disk (verified via `fs.readFileSync` spy).
- Dedupe: same `messageId` across two files only counted once.
- Local-time day bucketing: entries straddling UTC midnight land in the correct local day.

`src/renderer/components/usage-modal.test.ts` (if this file exists — otherwise inline tests skipped per project convention):

- Cost summary row renders with the three expected labels.
- "Last 30 Days" section is omitted when all days are zero.
- Per-model table sorts priced rows above unpriced.

## Performance

- First modal open after app start: parses all jsonl files once (bounded by disk speed — `claude-usage.ts` already does this and it's tolerable).
- Subsequent opens: `fs.statSync` per file + zero re-reads → effectively instant.
- Aggregation is O(n) over parsed entries and runs once per `getCostSnapshot()` call.

## File Touch List

- **new** `src/main/claude-cost.ts`
- **new** `src/main/claude-cost.test.ts`
- **new** `assets/model-pricing.json`
- `src/shared/types.ts` — add `CostSnapshot`, `DailyCostEntry`, `ModelCostEntry` exports
- `src/main/ipc-handlers.ts` — register `stats:getCostSnapshot`
- `src/preload/preload.ts` — expose on `stats` namespace
- `src/renderer/types.ts` — type the new preload method
- `src/renderer/components/usage-modal.ts` — three new sections in `renderStats`
- `src/renderer/styles/*.css` — tweaks to model-row grid + cost card styling
- Build script (`package.json` or equivalent) — copy `assets/model-pricing.json` into the packaged app
- `CLAUDE.md` — brief note under Key Components describing `claude-cost.ts`

## Open Risks

- **Pricing drift**: LiteLLM's JSON is a snapshot; rates will go stale. Acceptable — we will re-snapshot on demand. A stale price is still closer to reality than "$0".
- **Non-Anthropic model coverage**: Users running kimi/gemini/etc through Claude Code may see `—` for models LiteLLM doesn't cover. Acceptable — they can see the tokens and know why the cost is blank.
- **Local-time bucketing at timezone changes**: DST transitions produce 23- or 25-hour "days". Acceptable — same as every other daily chart in the app.
