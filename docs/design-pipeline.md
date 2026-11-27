# Design pipeline

## Advanced paper orders and execution markers · November 27, 2026

The ticket, the broker and the chart share the selected account. Vue builds a typed intent with a stable request ID. FastAPI supplies the submission boundary. Python evaluates eligible recorded receipts and atomically commits fills, balances, position changes, protective exits and the receipt cursor. Entry protection becomes active at the fill boundary. The same broker advances stops, resizes protected quantities and cancels OCO siblings without a browser or an active strategy.

The chart reads the account snapshot already used by the ticket, joins completed fills to their orders, and groups them with the displayed candle coverage. Buy and sell stacks have independent counts. A price-series primitive anchors the shared-shaft gray chevrons to the candle wicks. Replay additionally limits fills to its account and revealed receipt ID. The ticket component can move within the Vue layout while preserving its controller, payload builder, account poll and API. [Component responsibilities, execution policy and fixture commands](paper-trading.md) · [Implementation plan](advanced-paper-plan.md)

## Watchlist · November 26, 2026

All five tabs share one responsive sidebar width. The eye tab reads the shared roster and requests quotes for displayed symbols. During regular hours, FastAPI shares one Yahoo streaming connection across recently requested watchlist symbols. The visible panel reads its latest prices, percentage changes and day-volume counters once per second. Cached regular-session bars supply reference prices, comparable-window RVOL and a fallback when ticks are unavailable. Row selection follows the chart’s existing symbol and timeframe flow. Weekly sector views add a 30-week simple moving average and an aligned S&P 500 price ratio. Replay uses its own recorded history. See the [roster](watchlist-roster.md) and [verification record](verification.md#watchlist-implementation--november-26-2026).

## Implemented storage hierarchy · November 22, 2026

Yahoo observations first commit to the existing recorder. Live chart builds pin
the receipt revision and evaluation time across all requested indicator frames.
The RAM cache validates source and settings revisions on reuse. Rebuildable
SQLite minute rows and their receipt checkpoint commit together. Ordinary
appends update the affected tail with its preceding volume baseline. Late
receipts, corrections and ambiguous timestamps can trigger a full rebuild.

One completed UTC symbol-day can be exported to a checksum-addressed Parquet
file and published in the SQLite archive catalog. Verified Parquet and indexed
SQLite ranges join at half-open UTC boundaries. Cold builds may read older
bars for indicator warm-up. The UI requests additional pages on demand and
retains its viewport. Deep local observations remain visible beyond the
download window. The receipt stream is the point-in-time source for replay
and the fixed daily research dataset remains the strategy reference.
See the [operating instructions](../README.md#chart-storage-and-latency) and
[step-by-step evidence](verification.md#staged-latency-implementation--november-22-2026).

## Proposed latency implementation · November 22, 2026

Scope is one Omarchy workstation, one FastAPI process, and the existing Vue
chart. RAM serves active views, SQLite holds durable receipts and recent
derived bars, and Parquet serves older history. Each numbered step ends
with a recorded pass before work begins on the next one. Each change can
be removed independently or routed back to the existing calculation.

1. **Establish the reference and measure the user's wait.** Extend the existing
   Chromium smoke drivers to time a cold open, AAPL → second ticker → AAPL,
   1m → 1d → 1m, a study change, Backtest reopen and paging older history.
   Measure click to first painted *correct* candles/studies or Backtest result.
   Also time receipt commit to visible update under a fixed playback schedule.
   Report server calculation, payload bytes, arrival and browser display
   separately to identify where time goes. Pin the data, clock, settings,
   request sequence and machine. Keep cold starts separate from repeated
   clicks, with at least 30 warm samples per interaction and median/p95.
   Include a larger deterministic history for the paging measurement.
   Pass when repeated baseline runs show consistent results, independently
   checked fixture values agree, and timings clearly identify the slow path.
   Initial local targets are p95 under 100 ms for a warm chart switch or Backtest
   reopen and at least a 50% reduction for the largest reproducible slow switch.
   Record baseline variability before judging regressions. These are targets
   to validate, not measured performance.
2. **Remove the repeat Backtest download.** Keep successful results across
   tab unmounts for the three supported variants. Validate the dataset and
   rule version before reuse, e.g. with a cheap conditional HTTP response.
   Share a pending request for the same inputs and retain the existing
   protection against out-of-order responses. Pass when reopening transfers
   zero repeated result-body bytes, bars, facts, orders and returns match the
   reference, a changed version reloads, and a failed load can be retried.
   Compare first open and warm reopen against step 1.
3. **Reuse the expensive part of a live chart in RAM.** Start with the
   measured bottleneck in the current shared snapshot builder. Cache bounded
   derived data by symbol, interval and relevant settings. Reuse a completed
   calculation only for the input revision it actually read. Account for
   committed receipts, provider refreshes, and study changes. Evaluate feed
   freshness and time-based candle completion even during a quiet market.
   Publish only to the matching request generation. Prewarm another interval
   only if measurements justify the cost. Pass when warm switching meets its
   agreed budget and rapid switches,
   concurrent readers, a late receipt, a quiet boundary and reconnect all match
   a fresh calculation. Verify the cache bound under ticker churn. A cached
   frame counts as current only after its revision is validated.
4. **Use SQLite for fast recent-history reads on a memory miss.** Profile the
   existing SQL and use the smallest effective indexed read first. If candle
   reconstruction still dominates, materialize one rebuildable minute-bar
   series using the existing rules. Commit derived rows and their processed
   receipt position together. A late or superseding observation must rebuild
   the affected buckets, subsequent volume baseline and dependent studies.
   Continue using receipt-bounded reads for historical replay. Keep the raw
   observations and receipts immutable. Compare the new reads against the
   old path before enabling them. Pass on exact parity, an indexed range read,
   a measured cold/miss improvement, and the same result after interruption,
   retry and restart. Race a reader with a writer and require a consistent
   snapshot through one committed revision.
5. **Serve deep history from Parquet.** Start with one symbol and one completed
   historical range. Propose a compatible reader/writer and obtain dependency
   approval before installation. Write a temporary partition, read it back,
   compare rows and coverage, then publish it atomically with its source
   revision. Keep SQLite originals. Route eligible old ranges to Parquet,
   recent ranges to SQLite and reuse active results in RAM. Assign a single
   owner to each interval at the join. A late correction invalidates affected
   partitions until rebuilt. Fall back to the reference path on a missing,
   stale or damaged partition. Keep replay on the receipt-aware path whenever
   the archive cannot prove what was known at the selected cutoff. Pass when
   an actual chart request reads the archive, cross-boundary paging matches
   SQLite row for row with no gaps or duplicates, interruption and retry work,
   and archived reads leave warm-switch and quote-update latency intact.

**Release rule.** For every changed path compare matching cutoffs and source
revisions, including timestamps, OHLC, integer or null volume, provenance,
completion, coverage, and indicator warm-up and values. Exercise duplicate
receipts, equal source times, counter resets, missing baselines, explicit
corrections and session boundaries. Compare replay before and after a late
receipt and keep future data out of strategy decisions, fills and P&L.
Test both cold and warm behavior with the current SQL-to-browser frozen Yahoo
check and affected history, replay or strategy smoke. Record expected and
observed results, sample counts, timings and fallback behavior. An accuracy
mismatch blocks promotion. For a performance miss, fix and rerun the current
step or narrow it to a proven improvement and document the residual work
before proposing a change of scope. Follow the project's five-cycle AutoLoop.
After the last step, run the combined workstation smoke and show the diff and
before/after table for student review.

The [swing chart-review knowledge base](swing-knowledge.md) provides offline topic search and a reviewer packet from 20 videos. The read-only desk agent calls topic search. The full reviewer packet is available through the CLI. Blinded chart evaluation and strategy evaluation remain open.

## Submission artifacts · November 16, 2026

The supplied [Assignment 4.1 demonstration](../demos/Assignment%204.1%20Demo.mov)
is preserved unchanged in `demos/` and linked from the README. The local
`report.md` links to the same video and is excluded from Git. The recording
is a supplied artifact; adding it does not constitute a fresh application check.

## Observed volume correction · November 16, 2026

Yahoo updates in the saved capture share source timestamps while cumulative day
volume increases. Minute formation now accepts nondecreasing totals in source
time/first-receipt order; price-order ambiguity remains independent. Missing
values, gaps, resets, decreases and invalid/decreasing tied baselines retain
null volume. No raw observation is replaced or assigned a guessed subsecond time.
History and replay label the result `volume_provenance=yahoo_quote_counter`;
The hover card labels this as observed volume, and Feed details explains the basis. This does not claim
the stream is a complete trade tape or matches downloaded provider bar volume.
Intraday live overlays use this observed delta rather than dropping it or adding
it to cached provider volume. The recorded-volume SmokeTest independently queries
endpoint counters, compares HTTP and browser WebSocket candles, inspects the
visible chart, saves screenshots and cleans up. See [evidence](part-41-evidence.md).

## Current trading desk

Moving-average color identifies type: EMA orange (`#c87519`), SMA blue (`#307492`),
across all periods, intervals, custom averages, Signals, legends, selection borders
and frozen chart images. Existing EMA dashes and two-pixel line weights remain;
lookback-dependent styling is a proposal pending student choice.

The volume shares axis scales from zero for wheel input and pointer dragging.
Its bottom scale margin is zero, keeping the histogram baseline at the pane's
bottom during manual scaling and automatic reset. Price and other study axes
retain center-based scaling. `scripts.history_smoke` verifies rendered volume
bar heights and the fixed baseline alongside existing chart gestures.
The shared right axis reserves a 96px minimum width so changing volume tick
formats does not resize the plot and shift bars sideways. The history browser
check scrolls across numeric/K/M ranges in both directions and checks plot width.

Live chart snapshots use a three-calendar-month window anchored to the New York market date.
ProviderHistory serves native Yahoo 1m, 5m, 15m, 30m and 1h candles and aggregates daily
prices into exchange-aligned weekly and monthly periods. Shorter Yahoo archives accumulate
across refreshes in per-interval caches beside the observations database. The date picker includes the
earliest loaded period. D/W/M initially fit the full window. Replay and paper trading read recorded
observations. The repeatable backfill and browser checks are documented in the README.

The instrument heading leads straight into timeframe controls. Prompt67 removes
the separate latest-price label, value and candle-to-candle change row.

The header wordmark links home to the chart using existing in-app navigation, with keyboard activation and preserved chart state.

The main chart height is 20% taller: desktop `clamp(366px, 55.2vh, 588px)` and phone `clamp(306px, 46.8vh, 426px)`.

The default workspace pairs the chart with the Indicators menu. The AI diamond opens a summary of the selected candle. The summary compares its close (or latest price) with its own open, displays its Eastern Time, and distinguishes a forming interval and partial coverage. Hover inspects OHLC and available share volume without changing the selection. Clicking a candle or choosing a confirmed crossover pins the candle for review. AI summary and voice chat share the emerald rail on desktop and the expandable tool area above the chart on phones.

Chart axes, crosshairs, hover cards and saved chart images use America/New_York. The same zone applies to replay, signals, paper records and backtest displays. Replay bounds show an explicit Eastern offset and retain subsecond precision. APIs, storage and raw audit payloads retain UTC timestamps.

Dragging or horizontal scrolling toward the first loaded candle requests earlier history. Replay retains its receipt-prefix limit. Live revisions and rollover retain the visible logical range when the reader is away from the tail. Live charts use the provider history described above. Vertical wheel input on the price plot and ctrl-wheel pinch use an amplified exponential change to the logical horizontal range, anchored under the pointer. Horizontal wheel swipes use the same range controller for panning. Main-chart zoom uses a 0.0088-per-pixel logarithmic coefficient and horizontal wheel pan uses a 0.8 multiplier, both 20% below prompt61; right-axis scaling retains its separate sensitivity. `chart-gestures.js` adds frame-driven exponential decay after wheel/pinch release, using zoom/pan decay times of 300/360ms and a 2.2-second safety limit; each new input replaces the previous release tail, including small OS momentum events. Mouse and touch drags use the library kinetic scrolling. Per-event limits and an eight-interval minimum bound zoom. New input, pinned selections, reconnects, blur and unmount cancel custom momentum; animation frames and listeners are cleaned up. The right-hand price axis uses a more sensitive center-preserving vertical transform for pointer dragging and wheel input, through the public price-range API. Pointer capture keeps dragging responsive outside the axis; release/blur cancels the drag, and double-click restores auto scaling. Horizontal time range is preserved during price scaling. Vertical wheel input over the volume pane scales only the histogram from zero. Both panes share horizontal panning and pinch zoom.

The emerald sidebar has five keyboard-accessible icon tabs and a collapse button. Indicators toggles 10/20/30/50/100/200-period SMA and EMA overlays and exposes named SMA, EMA and rolling-range settings. Signals focuses the chart on the selected strategy's two SMAs. Its newest-first list, chart marker and evidence card share the pinned candle timestamp. Switching tabs preserves the replay position and restores the chosen overlays.

The chart uses eight exchange-session intervals. Python calculates EMA from an initial SMA and weights each subsequent completed close by `2 / (window + 1)`. Weekly and monthly bars aggregate scheduled sessions up to the first or last trading day of their period. The same calendar and receipt cutoff govern live/history, replay and frozen decisions. The existing chart configuration database stores explicit preset choices by symbol, timeframe, type and period.

The parchment header contains the wordmark, mode and an emerald Trade toggle. It opens an inset parchment paper account card with cream space above and below and a maroon top rule beside the chart, or as a drawer on smaller screens. Closing it restores the full desktop chart width. Orders holds orders and P&L, and Automation holds the controls and audit. The header provides a stop control throughout an active run. Indicators and Signals have panel headings, with smaller SMA and EMA subheadings under Indicators. Five fixed icon positions sit above independently scrolling controls. A horizontal slide passes through the menus in icon order and respects reduced motion. Pointer selection uses an underline, which becomes thicker for keyboard focus. When collapsed, the panel leaves a 4.6 px green strip. Its full-size chevron handle projects from the right edge on desktop and from the bottom on phones. The AI tab uses the blue brand diamond. It presents observed prices and indicators immediately. Decision API captures the actual visible chart and requests long/short/wait using pixels and identifying context only. The summary prioritizes the choice/status and compact freshness/volume context; model metadata and saved context/question/answer are under Decision details. A short expandable flow explains the process. Images remain saved without a screenshot preview or image link. Review paper proposal opens the separate frozen-data, position-aware analyst/reviewer workflow; paper automation retains that workflow. Voice chat discusses saved paper decisions by ID. See [classroom contract](classroom-decisions.md).

`main.js` keeps the chart and tool components mounted as navigation changes. Inactive panels leave the tab order, and a mounted chart canvas can still produce the native PNG used by automation. Draft SMA inputs become active strategy windows when the user applies them. The price and volume panes fill the workspace below the timeframe controls and active study legend. The Indicators tab ends with Feed details, which contains source timestamps, upstream status and age, FastAPI transport, cache status and the health check.

The [assignment](assignment-4.md) allows students to choose navigation. Part 4.1 is demonstrated through the chart, source status, recording, replay and outage evidence. The other panels expose existing later-stage work. Historical strategy backtesting with performance results and the final presentation are separate assignment deliverables.

Implemented flow as of prompt 08:

```text
Yahoo AsyncWebSocket.subscribe([ticker]), provider heartbeat and decoder
  -> one shared receiver per ticker (AAPL remains owned by the FastAPI lifespan)
  -> UTC receipt + describe_update -> ObservationStore.record -> SQLite commit
  -> history_response(source=observations, requested ticker and timeframe)
  -> form_candles: source-time OHLC, valid cumulative-volume deltas
  -> derive_timeframe: regular exchange session aggregation
  -> /api/live: initial snapshot, candle replacements/appends, status heartbeat
  -> Vite WebSocket proxy -> Vue selector and candle/volume panes
```

The backend recomputes snapshots once per second per connected browser and
sends only changed candles/completion plus feed status. Same timestamps replace
candles; later timestamps add intervals; late corrections can replace older
bars. A disappearing candle triggers a complete snapshot. Completion advances
without a new quote. Feed loss is detected from the upstream transport within
about 250ms plus scheduling; browser status arrives on the next one-second
update. Reconnect uses a new subscribed client after a three-second backoff.

Vue defaults to AAPL at 1m. The Live ticker field normalizes the submitted
symbol and opens matching history plus live updates for the current timeframe.
When the ticker changes, the chart restores automatic price and volume scaling.
When the first candles arrive, the newest sits about 90% across the price pane.
Automatic price scaling uses the visible candle highs and lows with equal top
and bottom margins. Price overlays and signal markers share that scale.
Other tickers have separate Yahoo caches and share their upstream subscription
between active charts and the live paper account. The chart uses the U.S.
regular-session calendar.
Switching to 5m, 15m, 30m, 1h, 1d, 1w or 1mo preserves the active ticker.
Generation checks discard old subscription events. Replay uses selected saved
receipts. Manual paper orders use the selected ticker. Automation and the
frozen daily backtest use AAPL.
Unknown volume is histogram whitespace. Selected candles show forming/ended
and complete/partial coverage separately. Chart connection and Yahoo feed
status are separate. Source age comes from source time and advances locally.

The existing HTTP route remains backward compatible:

```text
GET /api/history -> default sample CSV, or selectable observation history
 -> base minute versions -> same backend timeframe/calendar aggregation
 -> six-field array, or metadata envelope with include_status=true
```

Health checks remain independent of Yahoo health. The Check connection button in Feed details
only checks FastAPI health. Synthetic CSV history is available by HTTP but is
no longer the dashboard source. The standalone Yahoo CLI remains a bounded
one-quote recorder.

Storage, replay and session rules are defined in candle-rules.md and
higher-timeframes.md. WebSocket envelope and implementation limits are in
live-updates.md. Observed checks and failures are in verification.md.

The automated UI flow is implemented and passed on Omarchy:

```text
scripts/ui_smoke.py -> disposable SQLite + FastAPI + Vite
  -> scripts/ui_smoke.mjs -> project-scoped playwright-core
  -> system Chromium -> real Vue connection button and timeframe controls
  -> visible hover card compared with stored-observation aggregation
  -> same-minute change / rollover / feed disconnect / mobile viewport
  -> screenshots + JSON report -> browser and service cleanup
```

Constructed replay data is explicitly labeled. Backend completion uses its
fixed evaluation time; the displayed source age continues to use real time.
The chart now fits its first streamed data after an empty snapshot and follows
new intervals when the inspected selection is following the latest bar.

A previous actual quote was verified from storage through WebSocket transport.
The evening live browser attempt received only after-hours quotes, which are
excluded from the regular-session chart. Its screenshot shows FastAPI connected,
Yahoo source age/status and the waiting message. Actual in-session receipt
through to visible candle remains pending. This is independent of the passing
constructed UI SmokeTest. The integrated browser bridge was not repaired;
explicitly approved Playwright automation supplies the project testing path.


Prompt 12 adds recorded-session replay alongside the live path:

```text
Saved SQLite opened mode=ro -> selected inclusive receipt-time range
 -> immutable selection ordered by receipt ID
 -> one step inserts original observation/receipt into connection-local memory
 -> existing form_candles + derive_timeframe at recorded receipt clock
 -> /api/replay snapshot + source time / receipt time / progress
 -> Vue Replay controls -> candle/volume chart and hover card
```

No replay route writes the saved database. Late arrivals and explicit revisions
become visible at their own receipt steps. Exact repeats retain receipt progress
without duplicating source values. Only selected receipts provide volume
context. Play advances at 500 ms per receipt rather than original elapsed time;
timeframe changes restart the selection. `ARBITRADE_LIVE_FEED=off` skips the
Yahoo lifecycle and store initialization, enabling disconnected review.

The replay SmokeTest starts isolated feed-off services, drives Chromium through
two replays, compares visible OHLCV and unchanged storage counts, tests an empty
selection and cleans up. Actual capture and separate constructed-data runs
passed. See [replay.md](replay.md) and [verification.md](verification.md).


Prompt 13 adds backend SMAs after session/timeframe aggregation:

```text
Candle snapshot + per-candle ended flags + chosen short/long windows
 -> Python exact decimal-rational rolling sums -> completed-candle SMA rows
 -> first comparable side / ties retain side / side-change signals
 -> HTTP metadata or live/replay WebSocket moving_averages envelope
 -> Vue blue/brown LineSeries + candle arrow markers + inspector/crossover list
```

Live status updates refresh indicators when an interval ends without a quote.
Replay recomputes only from its already revealed receipts; late corrections can
replace or remove historical signals. Forming candles and warm-up rows remain
unavailable. Window changes restart a replay, and each symbol/timeframe uses
its own derived candles. No indicator writes to saved SQLite or extra packages.

The new scripts.sma_smoke command starts/cleans up isolated services and Chromium,
compares the seven-close hand reference with batch and every replay prefix,
checks warm-up/unfinished gaps and visible markers, and verifies test storage.
See [moving-averages.md](moving-averages.md) and [verification.md](verification.md).


Prompt 14 adds a generic named-indicator path:

```text
Python INDICATOR_TYPES registry -> /api/indicators/types -> Vue type/settings form
 -> validated POST /api/indicators -> separate SQLite chart_indicators settings
 -> current symbol/timeframe snapshot + independently saved instances
 -> indicator_rows: completed candle inputs -> calculator -> aligned value/gap rows
 -> HTTP metadata / live periodic status / replay snapshot -> generic Vue lines
 -> candle selection -> each named instance's value and units
```

SMA and rolling price range use this same calculation contract; the paired SMA
crossover path also calls the registered SMA with exact values. Named SMA lines
use the price pane, range uses a separate pane. A configuration is scoped by
symbol/timeframe, survives refresh, and cannot be overwritten by an invalid
creation. Observation storage stays separate/read-only for replay. Replay
refresh can load a new configuration without advancing its receipt position.

scripts.indicator_smoke uses isolated observation/settings databases and services,
creates Range 2/Range 3 in Chromium, compares third-candle values 5/6, refreshes,
checks zero-window handling and saved SQLite settings, creates an SMA through the
same UI, compares replay/batch/forming outputs and cleans up. See
[chart-indicators.md](chart-indicators.md) and [verification.md](verification.md).


Prompt 15 adds local paper execution.

Prompt 120 uses this same path for supported U.S. stock tickers. The broker
matches order and quote tickers, and marks each open position from its own
completed one-minute candle. A FastAPI background task catches up to committed
receipts and advances completed marks without a browser. Startup restores
subscriptions from pending orders and open positions in the live account.
The last chart can close while an order or position is still active. Replay
orders match that session's saved ticker and receipt boundary.

```text
Vue buy/sell/close/hold/wait + stable request UUID
 -> FastAPI /api/paper/actions -> PaperBroker.execute (shared with future agent)
 -> existing mutable config SQLite: audited pending/rejected order or no-order request
 -> next eligible newly received quote (live durable catch-up / replay next only)
 -> recheck FIFO cash/shares -> one transaction: fill + order + balances + receipt cursor
 -> /api/paper/account -> Vue balances/history, with explicit retry of same intent
```

Paper tables share chart-config.sqlite3; recorded observations stay separate.
Live account persists through restart; replay connections have independent
accounts and never consult future stored prices. Startup/receiver/account reads
recover committed live receipts after its saved cursor. Repeated requests and
already processed receipts are idempotent. Fill failure rolls back resources,
status, fill and cursor together. Fees zero; current/displayed prices do not fill
new requests. See [paper-trading.md](paper-trading.md) for precise eligibility.

scripts.paper_smoke runs a labeled disposable fixture, browser-operated $1,000
buy/sell/close sequence, SQL comparisons, duplicate retry, empty sale rejection,
actual backend restart and replay no-lookahead check. It cleans up services and
both test databases. Expected final $1,025/0 and exactly three fills passed.
Named-indicator browser regression also passed after paper integration.


Prompt 16 adds durable P&L after paper execution/market completion:

```text
Fill transaction -> exact weighted purchase cost + cumulative realized P&L
 -> append stable fill-linked P&L row alongside atomic account/fill updates
Completed regular-session 1m close available at receipt/clock boundary
 -> prior open holding + exact average cost -> append valuation row (or unavailable)
 -> durable event/receipt dedup + retain earlier rows/revisions
 -> existing paper account API pnl_history/pnl_summary -> Vue USD history table
```

Valuations use canonical 1m candles independently of chart timeframe. Live
candles are restricted by available time and receipt ID; replay uses only its
visible in-memory observations and recorded clock. Newly completed valuations
precede fills at the same market event. Bars ending before the latest fill do
not retroactively value later holdings. Flat positions keep prior rows and
realized totals. Missing open price yields unavailable unrealized/total.

Two P&L tables share the existing state SQLite; old fills backfill once while
balances/orders stay intact. A repeated fill/candle event adds no second entry.
The scripts.pnl_smoke fixture uses a controlled clock, real Vue operations,
direct SQL comparisons and an actual backend restart; all five reference rows
matched. See [profit-and-loss.md](profit-and-loss.md) and verification.md.


November 11 live runtime check completed actual in-session quote-to-screen
verification: feed had remained deliberately disabled from fixture work. After
restarting with ARBITRADE_LIVE_FEED=on, Yahoo source/age, saved SQLite quote,
backend frame and visibly changing Vue OHLC agree. Evidence:
screenshots/live-check-2026-11-11/. This supersedes earlier pending live-candle
checks, while actual live paper-order/P&L checks remain separate and pending.


Prompt 18 adds independent candle-close snapshots and proposal-only decisions:

```text
Selected completed candle + applied SMA windows + paper account
 -> POST /api/decision-snapshots -> receipt/source-time cutoff + as-of fill ledger
 -> immutable payload/evidence + hashes in state SQLite -> Vue frozen chart/facts
 -> explicit POST /api/decisions(snapshot_id)
 -> Python OpenAI /v1/decisions named choice -> frozen-account validation
 -> factual backend explanation + durable decision ID/status -> Vue proposal
```

No arrow leads to PaperBroker.execute. Buy/sell sizes use the frozen configured
whole-share size, close uses all shares, hold/wait create no order. Missing inputs,
timeouts and malformed answers have distinct saved statuses. Constructed snapshots
remain ineligible for orders. Model-call kind and market-data kind are independent
labels. The API key is loaded only by normal backend startup from backend/.env;
controlled fixtures do not load it. See decisions.md and verification.md.


Prompt 19 adds chart-image questions to the same decision route:

```text
Ask about chart -> freeze visible range through selected completed candle
 -> render saved candles/volume/paired SMAs/configured indicators
 -> Lightweight Charts.takeScreenshot -> PNG with snapshot binding
 -> immutable preview + exact three questions -> explicit Analyze captured chart
 -> POST /api/decisions(snapshot_id,capture)
 -> validate/decode PNG and SQLite binding
 -> one OpenAI user message: input_image + input_json.data
 -> validate action/crossover/evidence by name -> compare visual claim vs Python
 -> save PNG/questions/answers/comparison under decision ID -> visible result
```

The route never submits orders. Missing answers, unreadable/insufficient evidence
and conflicts reject execution eligibility. Controlled Chromium PNG/provider/SQL
checks passed; separately the actual live model's none claim disagreed with Python
down and correctly produced conflicting_signal. See chart-questions.md and
verification.md. Yahoo review feed stays enabled; no packages installed.


Prompt20 adds an independent reviewer to both existing decision paths:

```text
Frozen snapshot (+ saved PNG for chart) -> analyst call once
 -> validated actual choice/named answers + Python facts + same snapshot/image
 -> separate reviewer call once -> named review_verdict
 -> Python rechecks account, crossover strategy, input/image and reviewer status
 -> same decision ID + additive decision_reviews record -> visible two-role audit
```

Each role has a bounded timeout, no retries. Analyst failures skip review; reviewer
rejection/timeout/invalid output blocks eligibility. Pending reviews remain
ineligible. Buy requires up and sell/close down; account rules always apply even
when reviewer accepts. A valid hold/wait passes checks without an order. Controlled
browser/SQL audits cover acceptance, rejection and jointly accepted unaffordable
buy; a separate live wait/down/sufficient plus reviewer accept matched Python and
saved snapshot/image. No call leads to execution. See agent-review.md/verification.md.


Prompt21 connects explicitly enabled reviewed decisions to the paper simulator:

```text
Start -> durable run/account/strategy and baseline time
 -> newly completed live-chart candle -> unique durable claim
 -> saved cutoff snapshot -> shared frozen renderer/native PNG capture
 -> analyst + reviewer once -> saved decision ID -> enabled/account/image/age checks
 -> simulator pending order (or no_order/skip)
 -> next eligible fresh quote -> current cash/shares/age/run/dedup recheck
 -> one transaction: order/fill + cash/shares + P&L + decision/application link
 -> Vue signal/decision/review/fill-or-skip/resulting-account audit
Stop -> revoke run + cancel pending orders; late replies cannot submit/fill
Restart -> cancel/revoke before receipt catch-up; candle keys survive
```

Known constructed sources route to a separate test account. Manual chart requests
never enter application. Browser open/capture required; replay remains manual.
Controlled browser/SQL/restart proof uses1000cash, approvedbuy4 at20 ->920/4,
duplicateApply stays one fill, reviewer veto stays unchanged. No live automation
trade/provider call claimed. See paper-automation.md and verification.md.


Prompt22 adds a read-only two-way conversation about a selected saved decision:

```text
Selected decision ID -> SQLite mode=ro summary: snapshot/agents/validation/outcome
Start voice -> Mac/browser microphone + native RTCPeerConnection + oai-events
 -> local SDP + ICE -> FastAPI with decision ID
 -> server-owned GPT-Live configuration/summary + SDP -> /v1/live/sessions
 -> returned answer -> browser remote description -> wait session.started
 -> bidirectional audio tracks + transcript fragments, same session for follow-up
End/error/disconnect/selection change -> release microphone and close peer/audio
```

No arrow leads to orders, automation mutation or SQLite writes. Remote code can
use local Mac audio; the tunnel carries app signaling and WebRTC connects browser
to provider directly. Mocked browser lifecycle/readonly checks and separate actual
provider synthetic-input audio/captions passed. Human Mac hardware check remains
pending. See live-speech.md and verification.md; no dependency installation.

Prompt23 adds one offline workstation SmokeTest command, `./scripts/smoke-test`:

```text
wrapper (/usr/bin/python + backend/.packages)
 -> new temporary market/config SQLite + explicit clock + feed/model stubs
 -> FastAPI fixture lifespan (no .env/Yahoo) + real Vue/Vite, ports18000/15173
 -> real Playwright Chromium: replay -> add SMA -> PATCH saved window -> inspect
 -> native chart PNG -> actual analyst/reviewer pipeline -> known answers/failure
 -> browser Start -> completed candles -> snapshot/PNG -> rules/review -> order
 -> next eligible marks: buy4@100 -> sell1@110 -> close3@105
 -> UI cash1025/shares0/realized25/unrealized0 + independent SQLite audit
 -> duplicate/veto/Stop guards -> close browser/process groups -> discard DBs
```

Named indicator window edits now persist through PATCH /api/indicators/{id};
existing type-specific validation protects other settings/instances. Automation
panel now shows realized/unrealized P&L from its existing account snapshot.
Only fixture controls change the configured buy/sell sizes during the test.
Production feed/decision/execution rules remain in use; no trading logic bypass.
GitHub Actions workflow repeats the same command twice with offline fixtures;
its hosted provisioning/run is still unverified and requires installation review
before first activation. No Git repository exists here. Separate prior actual
Yahoo/image-model observations and deferred physical voice check remain as
recorded. See workstation-smoke-test.md and verification.md.


Unknown-volume labels are hidden in the hover card, chart key
and decision summary. Available volume still appears; missing volume remains null
and leaves a histogram gap. The volume pane and decision context are retained.

Moving Averages groups each SMA and EMA window by its source interval. FastAPI calculates selected lines from the matching live history or the current replay receipt prefix. At each chart candle it samples the latest value available by that candle’s close or the snapshot time, whichever comes first. Each series uses the display candle timestamps so overlays keep the price and volume panes aligned.

Drawing Tools presents Trend Line, Freehand and Eraser in individual labeled icon rows above the ratio presets. It uses price-pane coordinates for trend lines, freehand strokes, and entry boxes. Dragging opposite corners sets the box bounds and previews the selected ratio before release. The contact eraser removes whole drawings, and undo tracks edits per mode, symbol and timeframe. Each box stores entry and risk per share and derives its target from the fixed reward multiple. The emerald and maroon fills use 50% opacity. The visible-chart Decision API capture includes the drawing overlay.

Live chart delivery shares each in-flight calculation and briefly reuses its
result across identical chart settings. Indicators use the full history before
the server limits the displayed range. The client requests older bars near the
left edge and sends its earliest loaded timestamp on automatic reconnect.


Saved-list recovery: voice decisions and replay ranges use ten-second request
deadlines and retry failed loads after three seconds. A successful list load
clears its outage message; voice loads the selected record before enabling
Start voice. If Replay was selected before its range arrived, range recovery
connects that replay automatically. Unmount clears retry timers. Explicitly
entered replay ranges are preserved when a delayed list arrives.

### Read-only Desk Assistant

Browser request → FastAPI validates the question and optional visible chart
PNG/context → Agents SDK holds the capture in request-local tool context.
`lookup_trading_rules(topic)` returns the existing paper strategy rules and
swing research search results. `assess_visible_chart()` sends only the bound
capture through the existing classroom Decision API service. Repeated calls
in the same run share one assessment. The service validates and archives the
result, and the agent endpoint returns each tool's payload alongside the
assistant answer. Credentials remain in the backend. The Desk Assistant
panel in the AI rail captures the visible chart when a message is sent.
Rule questions use rule lookup alone. An ambiguous request prompts a
question about intent before any tool call. The panel exposes actual tool
records and uses the chart result's context, choice and probability for its
assessment summary. A result updates the chart's Decision API display only
when its ticker, interval and timestamps match the submitted capture and
the chart is still on that snapshot. Delayed results remain in the chat
transcript with their original context.

Each chat uses a separate conversation ID. Successful chat decisions are
associated with that ID, the captured ticker and the selected Live or Replay
mode in the existing decision database. The next turn retrieves the latest
matching assessment and gives its original result and candle time to the
agent as evidence. The chart receives the new result only. Failed
assessments do not replace the comparison baseline. New chat clears the
transcript and starts a separate history.

## Daily crossover backtest and shared assessment evidence

The frozen [AAPL daily file](../backend/data/research/aapl-daily-2026-11-16.json)
is independent of live quote receipts, replay storage and the shorter chart caches.
The loader verifies its digest and regular-session coverage with the NASDAQ
calendar. The indicator engine uses as-returned closes, a full-window SMA seed
for EMA, and the last non-equal side for 20/50 crossovers. All three simulations
start flat on the same first eligible session. Each close can create one
simulated market order. Only a subsequent regular-session open can fill it.
The shared weighted-average fill arithmetic tracks realized cost. The close
marks open positions for equity and peak-to-trough drawdown.

`GET /api/backtests/daily?variant=sma200` returns the selected ledger, as-of
facts and a comparison with baseline and EMA 200. The rule version, input
digest, ticker, variant and UTC close identify a reproducible decision.
Indicators, simulated shares, cash, P&L, rule verdict and reason are available
at that cutoff. Subsequent fills and full-run statistics stay outside the
assessment packet. Runs are deterministic and reconstructed from the frozen
file. Decision requests persist the actual facts, image and provider result
in the existing SQLite audit.

The historical chart draws only prices and studies through the selected
session. Its PNG embeds the dataset, rule, ticker, variant and cutoff. The
Decision API checks that binding before sending the image and server-computed
facts to its provider. In the ordinary chart's daily strategy mode, the visible
bar end and capture or replay clock bound the latest available daily close.
The frozen dataset ends November 16, 2026. After the next regular session
closes, the daily study has a gap and the strategy tool reports missing history.

The SDK registers `read_strategy_facts` in strategy mode. General rule
questions use the lookup tool. Requests for a new assessment use the existing
`assess_visible_chart` tool and the same service as `POST /api/decisions/strategy`.
A provider decision can disagree with the simulated action. Conversation
comparisons select successful assessments from the same chat, ticker, data mode,
variant, version and dataset through the current chart time. The simulation
runs locally and has no model or paper-order dependency.

### Reviewing a signal and its outcome

The Backtest view starts at the latest actionable or skipped crossover in the
selected run. An entry-filter change preserves the review date. The explanation
reads the simulated action, account position and moving averages from that
session's facts. The chart, date selector and signal navigation share this
selection.

The optional outcome view counts 1, 5 and 20 rows forward in the saved daily
bars. Price change uses the signal close as its reference. Account change uses
the selected run's equity at each close and includes any intervening trades.
For a filtered-out buy, the per-trade comparison uses the baseline's actual
next-open fill and values one share at each later close until its exit fills.
From that sale onward the comparison holds the proceeds in cash. Unavailable
horizons are marked explicitly.

A separate chart instance renders the later candles for human review. Both AI
entry points capture the decision-time chart, which receives only bars and
indicator rows through the selected close. The server supplies the facts for
that cutoff. The outcome table, later candles and account results stay local
to the review screen.

The review chart receives up to 50 saved sessions on each side of the signal.
Dragging and the keyboard-accessible slider move a 31-candle viewport. The
signal line uses the decision close. Entry and exit lines map actual fill
timestamps to their daily candles. The timeline displays Eastern fill times
and prices, including fills outside the window. With no fill, the tint changes
at the selected signal. A skipped trade's baseline comparison stays in the
outcome table.

The SDK receives validated current-session facts with its instructions and
can return the same evidence via the fact tool. The backend saves completed
question/answer pairs in local SQLite. Each new turn reads up to 12 recent
pairs from its conversation, ticker, mode, interval, rule variant and dataset
at or before the selected chart time. Earlier questions are stamped with
their own chart time. An earlier selection cannot inherit a later session's
turns. A new chat uses a new conversation ID. The Decision API continues to
receive only the selected chart capture and its computed facts.
[Browser evidence](verification.md#desk-assistant-context-and-trade-timeline)
