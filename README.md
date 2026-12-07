# arbitrade

A local trading workstation with a Vue frontend, a Python/FastAPI backend, and SQLite market and simulation records. The chart, indicators, AI analysis, and simulated account share the same candle context. [Assignment 4 description](docs/assignment-4.md).

Search the [swing chart-review knowledge base](docs/swing-knowledge.md) for 33 research lessons from 20 videos, source evidence, risk checks and example chart assessments.

See the [proposed platform and indicator priorities](docs/platform-and-indicator-research.md) for the daily and weekly swing-trading workflow.

## Demonstration

[Download the submitted Part 4.2 demo (58 seconds)](https://github.com/jclee2044/arbitrade/releases/download/assignment-4-2-demo/assignment-4-2-demo.mp4).
To reproduce the paper-fill example from the [45-second test recording](demos/Assignment%204.2%20Demo.mp4) with disposable AAPL data, run `/usr/bin/python -m scripts.part42_demo` from the project root and follow the terminal prompts.

[Watch or download the Assignment 4.1 demo](demos/Assignment%204.1%20Demo.mov)
(QuickTime `.mov`, about 72.4 MiB). The submission report is maintained locally
as `report.md` and excluded from Git.

## Mobile workspace

The browser tab reads **arbitrade**. The installed app uses **Arbitrade** as its notification source and pairs a lowercase i with the blue diamond on the Home Screen icon.

At 700 px wide and below, use Watchlist, Chart, AI, and Backtest along the bottom. Trade on the chart opens the paper account in a charcoal sheet. AI shows the latest Live market report, Desk Assistant and tools for the current chart. Backtest opens the daily strategy directly.

The bottom highlight slides between tabs, and the incoming screen slides and fades into place. With reduced motion enabled, the switch is immediate. The AI screen uses the shared cream background with light-blue accents on the market and assistant frames and their controls. [Omarchy rollout verification](docs/verification.md#mobile-transitions-rollout-on-omarchy).

On a Live chart, tap the bell to choose **Closes above**, **Closes below**, or an **MA cross** above, below or in either direction. You can edit as soon as the popover opens. Saved rules load in the background and preserve your edits. The selector starts on the current chart interval. Use `1m`, `5m`, `15m`, `30m`, `1hr`, `D`, or `W` to view and edit alerts for that ticker while the chart stays on its current interval. A dot marks each interval with an enabled rule. Omarchy watches confirmed regular-session candles and sends each enabled rule once. Open the bell again to edit, clear or rearm it. A price notification titles the alert with the ticker and gives the saved level in the body, for example `TTWO` and `Closed above $245.00`. Tap the notification to open its chart and interval.

On iPhone, open the private HTTPS dashboard through the Home Screen app and allow notifications when you first tap **Save alerts**. Omarchy continues to check while the app is closed. Its alert database retains the rules and the push identity across service restarts. Run `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_alerts_smoke` to exercise the layout, rule persistence and service-worker notification with disposable services and controlled closes.

On the mobile Chart tab, pinch with fingers stacked to scale prices or side by side to scale time. Horizontal zoom keeps the center of the plot fixed, including at the latest candle. Hold one finger in place and move the other to zoom around the time under the stationary finger. If one finger lifts first, the chart holds its position until both fingers are up. A fresh drag pans again. Tap a bottom tab or swipe horizontally along the bar and release on a destination. Upward and diagonal swipes keep the current page. The mobile moving-average layout starts with the 200-day SMA on the daily chart. Added or removed presets carry across tickers in Live and Replay. Plotted indicator labels occupy one horizontally scrollable row. Indicators, Draw and Trade slide up from the bottom. Drag down slowly from anywhere in the upper half of the screen to lower the sheet. Release to keep its position, or flick down to close it. The handle also moves the sheet up or down. Below the midpoint, scroll the sheet contents as usual. Tap the handle or the dimmed chart to dismiss it. To remove a drawing, tap it, hold it, then tap **Delete drawing**. Touch drags on the volume bars and their right axis scale volume vertically. Drag the candlestick plot with one finger to pan through time. Press and hold a candle to see its date, time, prices and available volume above your finger. Slide to inspect another candle, or lift to dismiss the popup. Drag across the timeframe row and release to load the highlighted interval. Pull down from the emerald masthead to reveal the segmented refresh wheel above the logo, then release after a full pull. The area above the masthead stays emerald during the refresh. The app checks for a new version and reloads itself when one is available. Otherwise the wheel stays in place while the chart reconnects and fades as the masthead settles. Browser reloads and masthead refreshes restore the selected bottom tab in the same browser tab. Reloading clears session-only drawings.

The phone navigation highlight appears directly on the selected tab as you tap or drag across the row. The mobile Watchlist opens directly to the Market section. Its tables show the desktop fields in order: price or index level, change since open, change since previous close, volume, and RVOL. Wide rows scroll horizontally inside the table.

On Chart, swipe right from the left edge to open Watchlist, or swipe left from the right edge to open AI. Swipe left from the right edge of Watchlist to reopen the current chart. On AI, swipe right from the left edge to open Chart, or swipe left from the right edge to open Backtest. On Backtest, swipe right from the left edge to return to AI. Start between the masthead and bottom navigation and release to switch. The outgoing and incoming workspaces slide together in the swipe direction in browsers that support view transitions. Reduce Motion switches immediately. In Market analysis, use **Back to AI** or tap **AI** in the bottom navigation to return to the summary. Run `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.market_analysis_smoke` to check report navigation and the Watchlist gesture in Chromium.

The mobile Trade sheet opens at the top and keeps the Paper trading title centered below the drag handle as the account scrolls.

Run the isolated workspace SmokeTest with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.mobile_smoke`. It checks that the chart omits the TradingView logo on both layouts and after resizing to desktop, and opens the text credit in **Indicators → Feed details**. It also checks the initial 200-day SMA on both layouts, desktop ticker submission and focus, desktop preset persistence, Chart, AI and Backtest edge swipes and their slide animations, and bottom navigation motion and alignment, including switches from scrolled screens and reduced motion. It checks bottom tab spacing at several phone safe-area sizes, sheet resizing and dismissal, the Trade heading and tab restoration after a browser reload, a workspace refresh and a simulated app update.

## Around the desk

Click the arbitrade logo above the Watchlist icon to return to the chart home view.

On desktop, animated diamond-blue facets sit behind the AI cards alongside the emerald sidebar and ice-blue selection bar. Market Analysis reveals more of the same pattern at a fixed scale while the AI and report cards slide through the transition. The facets have antialiased edges and hold still when reduced motion is enabled. The report keeps the Warm parchment desktop masthead, and its scrollbar appears at the outer right edge on hover. [Omarchy rollout verification](docs/verification.md#market-analysis-parchment-scrollbar-and-antialiased-facets-on-omarchy).

- **Chart** opens the last Live ticker selected in this browser, with AAPL as the first-visit default. In Live mode, enter a ticker to the left of the instrument name and press Enter or click outside the field to load its chart. On desktop, Enter also exits the ticker field so typing no longer edits the symbol. The field keeps only letters A–Z and converts them to uppercase. Submitting an empty field restores the current ticker. Press `/` to focus the ticker field and select its contents. Click or tap the ticker field to select the whole symbol for replacement. The app includes names for all watchlist instruments and chart-only entries such as TTWO. FastAPI checks the U.S. exchange listing directories for other exact symbols, with Yahoo Finance as a fallback. Hover for OHLC and reported volume. Click a candle to select it for review. The chart fills the screen below the timeframe controls. Open **Feed details** at the bottom of **Indicators** for source timestamps, status, age and the connection check.
- **Watchlist** is the leftmost eye tab. Click the arrow or any sector metric to show or hide its stocks. The Sector table covers Technology/AI, Industrials, Financials and Healthcare. Use the plus or minus button in the top-right corner of the Sector frame to expand or collapse all four groups. Existing rows keep their quotes while the new subscription connects. Pending rows show no price-status pill. Select a stock, index or ETF to load it in the main chart. Sector names open the fund’s weekly chart with a 30-week average and relative strength against the S&P 500. The visible Watchlist subscribes to its current roster and receives changed rows from FastAPI. It reconnects from a full snapshot after a sequence gap and can fall back to HTTP. Prices, session returns, trading volume and return colors follow incoming quotes. Completed five-minute bars supply fallback quotes and RVOL comparisons against the same interval in the previous ten sessions. **Close** marks a regular-session closing price from Yahoo’s daily data. Row labels also identify prior, delayed, disconnected and unknown prices. Hover the price, volume and RVOL cells for their separate source times. A temporary refresh failure preserves the last received quotes. Dashes indicate unavailable data. Replay hides current quotes. [Roster](docs/watchlist-roster.md) · [Company chart](docs/watchlist-company-chart.md) · [Desktop screenshot](docs/screenshots/watchlist/desktop.png).
- **Indicators** in the emerald sidebar has a **Moving Averages** grid for SMA and EMA. On desktop and mobile, only the 200-day SMA starts enabled by default. Toggle 10, 20, 30, 50, 100 or 200 candles independently for 1m, 5m, 15m, 1hr, 1D and 1W. SMA uses solid royal blue and EMA uses dashed amber. Shorter lookbacks are lighter and thinner, from 0.5 px at 10 periods to 2 px at 200. The chart legend uses rising diagonal swatches that match the plotted colors, widths and dash patterns. On phones the legend scrolls horizontally as needed. Selections stay on the chart when its timeframe changes. Lines start once the source interval has enough completed candles. Selected buttons have a checkmark and a border matching the chart line. Desktop selections are saved per symbol. Mobile selections carry across symbols.
- **Smart Money Concepts** in Indicators turns on swing points, BOS and CHoCH. Swing labels sit above highs or below lows. BOS and CHoCH labels sit at the center of their visible break lines. **Overlays and recent signals** lets you choose which marks are visible and select a signal to inspect its confirming candle. [Calculation and browser check](docs/chart-indicators.md#market-structure)
- **Relative Strength**, under **Indicators → Smart Money Concepts**, opens a Mansfield-style curve and percentage scale between price and volume. Drag within the panel vertically on a phone to scale around zero. Drag either divider to resize neighboring panes. [Benchmark and calculation](docs/chart-indicators.md#relative-strength)
- **Confirmed crossovers** starts collapsed below Moving Averages in Indicators. Expand it to plot the strategy pair and see confirmed SMA crossovers newest first. Choose one to select its candle. **Crossover windows** sets the pair, initially 20 and 50. Closing the disclosure restores your selected overlays.
- **Drawing Tools**, the pencil between Indicators and AI, has icon rows for Trend Line, Zigzag, Freehand and Eraser. Select **Zigzag** and click or tap each point. The second point draws the first segment, and each additional point extends it. On mobile, drag your thumb to draw straight segments that add corners at clear changes in direction. Lift and drag again to continue the same zigzag. Press Enter or Escape to finish, or tap the active Zigzag button again in Draw on mobile. One undo removes the whole zigzag. After drawing a trend line, click it to show two handles, then drag either handle to adjust that endpoint. Under **Overlays**, select **Fibonacci Retracement**, then drag from the start of a price swing to its end. The chart previews six shaded bands with percentage and price labels. The swing end is 0% and the start is 100%. For risk/reward, select 1:2, 1:3, or 1:4 and drag between opposite corners to size the box. Click either overlay to show its four corner handles. Drag a corner to resize the overlay, drag the filled area to move it, or press Delete or Backspace to remove the selected overlay. Risk/Reward keeps the chosen ratio and also offers handles for width and for resizing around the entry price. Select Eraser, then press and drag across drawings to remove them. One undo restores the drawings removed by a single sweep. Command-Z on Mac or Ctrl-Z on Windows and Linux undoes the latest drawing, move, resize, or erasure. Drawings stay with their symbol, timeframe, and mode until page reload.
- **Drawing Tools → Overlays → Extended Hours Shading** highlights actual premarket and after-hours candles with yellow backgrounds behind the price and volume charts. The mobile chart uses stronger shades for both sessions. The price chart labels each region Pre or Post when space permits. Choose an intraday interval from **1m** through **1hr**. Live uses recent Yahoo extended-hours history and stored quotes when available. Replay uses only receipts revealed so far. Daily and weekly candles use regular-session trades.
- On desktop and mobile intraday charts, a vertical dotted line runs through the first plotted candle of each new Eastern trading day, including premarket when available.
- **AI**, the blue diamond in the sidebar, opens the Live market summary, Desk Assistant and the current chart assessment. Click anywhere in the market summary to open the full report. In its default **Chart image** mode, **Decision API** captures the visible chart and asks for **long**, **short**, or **wait** using only the PNG and identifying context. The choice and data quality appear first; audit metadata stays under Decision details. Captures are saved without an on-page screenshot. **Review paper proposal** opens the separate position-aware workflow used by paper automation. The waveform in Desk Assistant starts a voice conversation about a saved paper decision.
- **Backtest** opens on the latest AAPL daily 20/50 crossover. Use **Previous signal** to step back and see which averages crossed, why the strategy acted, and whether it placed a simulated order. Under **What else must be true before buying?**, try a close above the 200-day simple or exponential average. The selected date stays in place so you can compare the decisions.
  Returning to Backtest keeps your selected variant and session. The browser
  validates the saved result against the server before displaying it again.
  An unchanged run transfers only response headers.
- Drag the backtest chart or use its slider to explore up to **50 daily candles on either side** of the selected session. The dashed line marks the signal. **Entry** and **Exit** mark actual simulated fills. The timeline gives the fill times and prices, including an exit outside the chart window. Use **Review exit signal** to see why the position closed. **What happened next?** shows the 1-, 5- and 20-session results.
- **Ask about this signal** identifies the ticker, session and entry filter above the chat. Follow-ups use the selected session and recent messages in that conversation. **New chat** starts fresh. Chat and **Get AI assessment** always use the chart through the selected close, even when you scroll forward. [Tested example and screenshot](docs/verification.md#desk-assistant-context-and-trade-timeline).
- **Trade**, the emerald button at the top right, toggles an inset parchment paper account card with a maroon top rule. Closing it expands the desktop chart. Use **Orders** to buy, sell, or close the selected U.S. stock. **Open positions** shows holdings and valuations across tickers in the same paper account. **Automation** contains the bot controls and its decision history. While automation runs, **Stop automation** is also available in the header.

The main chart is 20% taller across desktop and phone layouts. Timeframe controls
sit directly below the instrument heading; the separate last-price/change row is removed.

All four tabs share the same sidebar width. Scroll over the green sidebar to move through its controls while the tab bar stays in place. Use the green edge handle to collapse the sidebar to a 4.6 px strip or open it again. The menus slide horizontally beneath the fixed icons. A thin underline identifies the selected tab. Panel transitions honor the device’s reduced-motion setting. On phones the sidebar starts collapsed and Trade opens a drawer beneath the header. [AI and paper trading](docs/screenshots/chart-trade/ai-and-paper.png) · [Expanded chart](docs/screenshots/chart-trade/expanded-chart.png).

**Starred** appears between Market and Sector on desktop and phone. Select a row to open its chart. Add or remove a ticker using the star in that chart’s header. The icon fills when the chart is starred. Confirm when prompted to remove it. Starred tickers are saved in this browser, and roster instruments show the available watchlist quotes.

In the Watchlist Sector header, outward chevrons open all sectors and inward chevrons close them on desktop and phone. Run the repeatable watchlist browser check with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.watchlist_smoke`. It starts and stops isolated services and checks Starred, the sector toggle, chart selection, quote calculations, weekly studies and phone layout with disposable data.

Run `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.paper_smoke` to check that Indicators stays visible through the slide to Drawing Tools. The check also covers sidebar keyboard navigation, reduced motion, and paper trades in disposable storage.

## Run

Use the existing `/usr/bin/python` environment and approved local packages:

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

For the Omarchy dashboard, build the browser bundle and serve it on port 5173.
The frontend proxies HTTP and WebSocket requests under `/api` to the backend.

```bash
npm --prefix frontend run build
npm --prefix frontend run preview
```

Rebuild after frontend edits to update the served bundle. For development with
hot reload alongside the dashboard, use
`ARBITRADE_FRONTEND_PORT=5174 npm --prefix frontend run dev`.
The current Omarchy session runs the bundled frontend as the user service
`arbitrade-dashboard.service`. Check it with `systemctl --user status arbitrade-dashboard`
before starting another listener.

On a fresh page load, **Opening Arbitrade** sits just below the blue diamond in the upper half of the screen,
which flicks from right to left every 1.5 seconds and coasts to rest. The 20 parchment
status lines use a gerund and noun phrase in five words or fewer. They shuffle on launch and rotate every two seconds
below the title while Vue loads the initial data. The opening screen stays up for at least two seconds
and until the starting view is laid out with data or a settled unavailable state.
The live chart stays covered while it reconnects. If the wait reaches 15 seconds,
the status reads **Still waiting for workspace data…**. When the view is ready, the app
measures the diamond and expands the cutout to reveal the painted workspace through its facets.
On phones, emerald spreads down
from the status-bar edge during the reveal, and the diamond outline turns emerald
as it crosses the solid masthead.
The reveal includes the top safe area when the Home Screen app can draw there. Reduced motion uses the still diamond
and reveals the workspace directly after the same readiness checks.
Run the opening SmokeTest with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.opening_smoke`.

To measure three empty-cache Chromium visits with 150 ms simulated latency
and 10 Mbps throughput, run `node scripts/startup_benchmark.mjs http://127.0.0.1:5173/ 150 3`.
The check fails if either document load or the populated chart takes over five seconds. On a forwarded
browser, **Indicators → Feed details → Check connection** shows the timing of
that particular navigation, including time to the first HTML byte.

Open [the dashboard](http://127.0.0.1:5173). Stop both commands with Ctrl+C. Run one backend
worker. Its lifespan keeps the AAPL Yahoo subscription recording continuously
and closes it at shutdown. Each other ticker shares one Yahoo subscription
while a chart is watching it or the live paper account has a pending order
or an open position. Startup restores subscriptions from the saved paper
account. Independent backend workers would each subscribe.
No authentication or credentials are used for Yahoo quotes.

The live chart opens on AAPL with daily candles on the first visit. The desktop
and mobile chart selectors offer 1m, 5m, 15m, 30m, 1hr, daily and weekly candles. Switching ticker or timeframe
opens a new WebSocket with matching stored history, followed by backend-derived
updates. Entering a ticker or selecting a stock, index, or benchmark ETF in the
Watchlist keeps the selected timeframe. Changing ticker places its latest candle
near the right edge and centers the visible candles vertically, with equal space above the highest wick and
below the lowest wick. Feed details displays the source, latest source timestamp and age,
and upstream feed status separately from the browser connection. The AI summary
shows interval and coverage status for the selected candle. Unavailable volume
is omitted from hover cards and leaves a gap in the histogram.

Replay uses its saved-symbol selector and restores the active Live ticker when
returning to Live mode. Manual orders use the selected ticker's recorded USD
stock quotes and completed one-minute candles for fills and P&L. Automation
and the frozen daily backtest use AAPL. Changing the chart symbol stops active
paper automation, consistent with changing its timeframe or mode.

Volume from saved streaming quotes is the observed change in Yahoo's cumulative
day counter. Increasing updates sharing a source timestamp are accepted in
receipt order; resets, decreases and missing baselines remain unavailable.
The hover card labels this as **Observed volume**. Downloaded Yahoo bar volume is a separate
measurement; when fresh quotes revise a cached intraday bar, the observed delta
replaces its volume without adding the two. See [volume evidence](docs/part-41-evidence.md).

Reproduce the saved real-Yahoo SQL → HTTP/WebSocket → chart volume check:

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.recorded_volume_smoke
```

It loads the included 177-observation capture into a disposable database,
starts isolated services and Chromium, checks the visible 67,670-share delta,
saves evidence, and cleans up. It makes no new Yahoo request and does not write
the saved observation database.

For a new Yahoo check during a regular AAPL session, use
`ARBITRADE_BACKEND_PORT=18241 ARBITRADE_FRONTEND_PORT=15441 PYTHONPATH=backend/.packages /usr/bin/python -m scripts.ui_smoke --live --require-volume`.
It waits up to 90 seconds for a computable observed volume and freezes reception
for exact database/chart comparisons, then checks upstream disconnection and
cleans up. The November 16 run verified price354.385 and observed volume1,030.

Drag the chart right to look back and load earlier candles. Vertical scrolling over
the price plot and trackpad pinch zoom the shared time axis with a pointer-centered
response. Outside the chart, two-finger pinches leave the dashboard at its current size.
Command/Ctrl plus or minus still zooms the whole page. Horizontal swipes on the chart pan.
Quick zooms and swipes continue after release with a moderate, gradual slowdown,
and mouse/touch dragging has momentum too. A new gesture interrupts the release motion. Drag the right-hand price labels up or down
to expand or compress candles vertically; scrolling over those labels also scales
vertically. Double-click the labels to restore automatic price scaling.
Vertical scrolling over the volume pane scales only volume, keeping zero at the
bottom and leaving candle prices and the time range fixed. Drag the volume axis
for the same scaling. Double-click the axis to restore automatic volume scaling.
The shared right axis reserves label space so volume scaling keeps bars in the
same horizontal position as the labels change.
Pan left to return to newer candles. Live updates preserve an earlier viewport.
Replay exposes only candles revealed so far.
Downloaded history uses a rolling three-calendar-month window, with separate caches
for each ticker and the U.S. regular-session calendar. Older locally recorded
minutes remain available when scrolling back. Hourly provider bars come
from Yahoo. Daily bars also supply weekly chart candles and the backend's
monthly interval. Their first and last periods can be partial. The five intraday charts use unadjusted Yahoo
bars at their native resolution. Yahoo supplies a shorter initial archive for
1m and 5m–30m. Refreshes retain
older intraday bars within the window. Pan the chart to inspect those candles. Replay and paper execution use recorded observations.

Refresh all local chart caches with
`PYTHONPATH=backend/.packages /usr/bin/python -m scripts.backfill_history`.
The command prints actual counts and first/last timestamps for every frame.
The live chart refreshes its active cache every five minutes and retries a failed
download after one minute. Repeat the isolated all-timeframe browser check with
`PYTHONPATH=backend/.packages /usr/bin/python -m scripts.provider_history_smoke`.
It uses constructed provider data, starts local services, verifies chart/date
selection and outage behavior in Chromium, checks the cache, and cleans up.
Repeat the isolated history UI check with
`PYTHONPATH=backend/.packages /usr/bin/python -m scripts.history_smoke`.
It verifies the daily startup chart and 30-minute interval retention when
switching tickers through the chart header and Watchlist.

### Chart storage and latency

The [November 26 retrieval audit and execution plan](docs/watchlist-latency-plan.md) measures first load, accepted watchlist ticks, repeat chart visits and recovery from saved market data. The [benchmark instructions](scripts/retrieval_benchmark/README.md) describe how to repeat the comparison on Omarchy.

Recent Live charts retain their viewport, candles and studies within a six-view, 24,000-row limit. Returning to a chart shows a dated preview until the server verifies its revision. Decisions and captures wait for verification. Weekly sector charts refetch their independent benchmark. Run the isolated recovery checks with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_benchmark --verify-cache` and `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.watchlist_smoke --stage stream`. [Measured before and after](docs/evidence/retrieval-latency-2026-11-26/execution-summary.md)

The chart initially receives up to 256 candles. Daily, weekly and monthly
charts open on the recent window and can page through up to two years of
downloaded daily prices, alongside any older stored observations. When you
scroll or zoom past the first loaded candle, the chart immediately asks
FastAPI for up to 256 earlier candles if more are available. A stable page
adds only the new candles and study rows while keeping the visible candles
in place. A concurrent revision can refresh the loaded range to keep prices,
volume and indicators aligned.

Live daily SMA and EMA presets use up to one additional year of downloaded
closes for warm-up, and their values arrive with the older candles. A ticker
with fewer than 200 completed trading sessions still has a gap before its
first 200-day average.

FastAPI keeps active chart results in bounded memory and verifies the receipt
position, provider data, clock and study settings before reuse. On a memory
miss it can recover observed minute bars from `observations.minutes.sqlite3`.
The app builds this derived SQLite file automatically beside the recorder
database. The original observations and receipts support replay at its exact
cutoff. The daily strategy Backtest uses its checksum-pinned research dataset.

To archive a completed UTC day of observed minutes, use the approved
project-local PyArrow dependency from `backend/requirements-parquet.txt` and run

```sh
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.archive_history --symbol AAPL --day 2026-11-16
```

The command checks the Parquet rows against SQLite and prints the published
path, checksum, row count and receipt position. Add `--database PATH` to
operate on a copy. Each run covers one symbol and date. Live charts read
verified partitions and use SQLite for the other dates or when a file is
unavailable. A relevant correction retires the partition. Running the same
command again publishes the corrected version. A cold chart can read older
minutes to calculate the visible indicators accurately. A new tick can reuse
the valid history already in memory.

Run the offline end-to-end archive SmokeTest with
`PYTHONPATH=backend/.packages /usr/bin/python -m scripts.archive_smoke`.
Add `--benchmark` for a 30-repetition local timing run. The
[verification record](docs/verification.md#staged-latency-implementation--november-22-2026)
includes workstation results and distinguishes cold starts from repeat visits.

Only regular NASDAQ-session candles are charted. Extended-session quotes remain
stored but are excluded by the existing calendar aggregation. A connected feed
can be stale; no matching quote in 30 source-time seconds marks it stale.
Recorded streaming observations are not backfilled; gaps in those records stay gaps.
Downloaded chart history uses the separate provider cache described above. Daily volume can remain unknown if an
available minute lacks a valid cumulative-volume baseline.

Default database: `backend/data/observations.sqlite3`. Set
`ARBITRADE_DATABASE=/absolute/path/observations.sqlite3` to use another file
for both the live receiver and HTTP observation history. Automated fixture checks use disposable databases. A separately labeled live
decision check saves its snapshot/result in the state database without placing
trades. Prior observations are retained.

## Replay saved observations

Choose **Replay**, select the saved symbol and inclusive receipt-time range,
then **Load / restart replay** and **Next observation** or **Play replay**.
The chart shows replay progress, source time and receipt time in Eastern Time.
The range fields use an explicit Eastern offset and retain receipt precision.
Saved replay ranges and voice decisions retry automatically after temporary
connection failures. Voice becomes available when a saved decision has loaded;
replay begins empty until **Next observation** or **Play replay** advances it.
Selections preserve arrival order and corrections without writing saved data.
Start the backend with `ARBITRADE_LIVE_FEED=off` to disconnect Yahoo.

```bash
ARBITRADE_LIVE_FEED=off PYTHONPATH=backend/.packages /usr/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.replay_smoke --output /tmp/arbitrade-replay-results
```

The replay SmokeTest starts and cleans up isolated feed-off services on
18000/15173 and uses real Chromium. Actual saved AAPL close **348.58** and
Unknown volume matched twice; recorded counts stayed unchanged. A separate
`--constructed` run verifies close **103**, volume **11**, late correction and
repeat handling. The replay feature passed 44 backend tests and the frontend build when added.
[Replay behavior, API, test data and limits](docs/replay.md).

## Moving averages

In **Indicators → Confirmed crossovers → Crossover windows**, choose positive whole numbers for the short and long SMA windows,
with short smaller than long, then click **Apply SMA windows**. Defaults are
20/50; applying changes restarts a replay. Python calculates both lines from
ended candle closes. Warm-up and forming candles show Unavailable. Ties retain
the previous side; confirmed changes produce arrows and an accessible crossover
list. Vue draws the results. The existing coverage label remains separate from
whether an interval has ended.

The 2/3 hand reference passes in batch and step-by-step browser replay: upward
at **16/13**, downward at **4/9**; a forming candle produces no confirmed signal.
The SMA feature passed 48 backend tests, the frontend build and its UI SmokeTest when added.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.sma_smoke --output /tmp/arbitrade-sma-results
```

This uses isolated services on 18000/15173 and a labeled disposable test database.
[Calculation rules, API and reference table](docs/moving-averages.md).

## Named chart indicators

Use the chart indicator API to choose a type, name an instance and set its window. Saved instances appear on their matching chart.
SMA, EMA and rolling price range share a Python calculation interface. Each instance
keeps its own settings in `backend/data/chart-config.sqlite3`, separately from
recorded observations, and returns when the same symbol/timeframe is reopened.
`ARBITRADE_CONFIG_DATABASE` selects another settings file. Inspect values for
the selected candle; warm-up/forming candles remain Unavailable. Range lines
use a separate pane, with values in quote-price difference units.

The API provides type and settings metadata. The constructed browser check
verifies **Range 2 = 5** and **Range 3 = 6** at the third candle after reloading
the chart. The API check verifies that a zero window leaves valid instances intact.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.indicator_smoke --output /tmp/arbitrade-indicator-results
```

[Indicator inputs, units, extension contract, persistence and API](docs/chart-indicators.md).

## Paper trading

Orders and Automation share one panel. Drag the phone grip to resize it. The up chevron buys, the down chevron sells, and the exit arrow closes the selected position. Expand P&L for the valuation breakdown and Protection for advanced orders when the account supports them.

The advanced ticket and cancellation controls require a backend that advertises
paper order protocol version 2. The running Omarchy dashboard was verified on
November 28 with the older API, so its ticket still shows the market-order
controls. [Deployment check](docs/verification.md#paper-trading-ui-inventory--november-28-2026)

Open **Trade → Orders** to submit whole-share market, limit, stop and stop-limit
orders. A buy can carry a take-profit paired with a fixed
or trailing stop. Trails use dollars or percentages, and pending orders can be
cancelled. In Automation, Hold and Wait record a strategy decision without
placing an order. Accounts start with
**$1,000** and zero fees. The Python broker checks eligible receipts and available
cash or shares, then commits the fill, position, protection and P&L together.
If a request fails, the dialog shows the reason. **Retry** appears when the
result is unconfirmed and reuses the original intent ID. A confirmed manual fill
shows its price and quantity and plays the metallic D6–D7 chime with 115 ms
between strikes and a longer stereo ring.

Gray arrows on the chart identify completed paper executions for the selected
account and ticker. A buy points up beneath its candle and a sell points down
above it. Each chevron counts one fill, so the displayed stack can change when
you switch Live timeframes. In **Pending orders**, inspect stop-limit activation
and the current trailing trigger or cancel a pending order. [Execution and chart
rules](docs/paper-trading.md) · [Advanced ticket](docs/evidence/advanced-paper-2026-11-27/advanced-stop-limit-controls.png)

Paper accounts reuse the existing `backend/data/chart-config.sqlite3`, separate
from recorded market data. The live account survives restart. Each replay
connection has a separate account and can execute only on newly revealed
observations; restarting replay creates a new $1,000 account. Live orders wait
when Yahoo is disabled.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.paper_smoke --output /tmp/arbitrade-paper-results
```

Run the offline multi-ticker browser and SQLite check with
`PYTHONPATH=backend/.packages /usr/bin/python -m scripts.multi_ticker_paper_smoke`.
It verifies ticker-specific fills and marks, feed tracking with the page closed,
and Replay account isolation.

Browser/SQLite check passed: buy 4 at $100 → **$600 / 4**, sell 1 at $110 →
**$710 / 3**, close at $105 → **$1,025 / 0**. Retry added no duplicate; empty sale
was rejected; exactly **3 fills** survived an actual backend restart. The initial paper feature passed 59 backend tests and the frontend build when added. [Fill rules, API, persistence and test
command](docs/paper-trading.md).

## Profit and loss

Open **P&L history** in the paper panel to browse 50 rows at a time on desktop
or mobile. The table records weighted average cost, cumulative realized profit,
unrealized profit and their total. Fill events and
completed **1m** candle marks show the price/time/source used. Partial sales keep
the remaining average cost; closed positions retain realized profit and earlier
rows. Missing open valuation displays Unavailable. Reprocessing events or
restarting the backend preserves single entries. Existing fills are backfilled
once without changing balances or inventing historical candle marks.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.pnl_smoke --output /tmp/arbitrade-pnl-results
```

Browser/SQLite reference matched before and after backend restart: total P&L
**$0 → $40 → $40 → -$5 → $25**, with $1,025 cash and no shares after close.
All **65 backend tests** and frontend build pass.
[Cost rules, event timing, storage and checked table](docs/profit-and-loss.md).

## Verification

Current offline workstation SmokeTest (free ports 18000/15173):

```bash
./scripts/smoke-test
```

Starts FastAPI/Vue and real Chromium, opens recorded replay, selects an EMA preset and inspects a confirmed crossover,
checks chart PNG questions plus provider failure, then runs reviewed paper
buy4@100/sell1@110/close3@105. Expected UI and independent SQLite result:
**cash1,025 / shares0 / realized25 / unrealized0**. Vetoes, duplicates and Stop
must not add orders/fills. New temporary databases each run; services/browser
cleaned on success/failure. Local existing tools only, no credentials or installs.
[Command, evidence and hosted workflow prerequisites](docs/workstation-smoke-test.md).
The push workflow uses the same SmokeTest. See the verification log for local results and evidence from separate Yahoo, model and audio checks.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m unittest discover -s backend -v
npm --prefix frontend run build
/usr/bin/python scripts/smoke_test.py --http-only
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.verify_live --recorded
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.verify_live
```

Earlier live-feature verification on November 10, 2026: 43 backend tests and the frontend build passed.
HTTP and recorded/actual WebSocket transport checks passed earlier. Automated
**UI SmokeTest now passes using Playwright and Chromium on Omarchy**: connection
button, matching OHLCV, same-minute replacement, rollover, the five original timeframes,
forming/ended labels, source age and separate feed/transport status. Desktop
and mobile screenshots were inspected. A visual viewport issue found during
that inspection was fixed: the first streamed candles now fit an initially
empty chart and new intervals remain visible while following the latest bar.

The current UI SmokeTest checks the full-height chart and seven timeframe buttons on desktop and mobile, Feed details under Indicators, and Eastern hover timestamps and visible OHLCV across all seven selectable timeframes. It uses free ports 8000/5173 by default. Set `ARBITRADE_BACKEND_PORT` and `ARBITRADE_FRONTEND_PORT` to use other local ports.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.ui_smoke --output /tmp/arbitrade-ui-results
```

This starts FastAPI and Vite, launches the installed `/usr/bin/chromium` with
Playwright, performs user operations on the real Vue page, checks visible values
against disposable SQLite data and stops all test services/browser. The default
input is explicitly labeled **CONSTRUCTED replay**, with a fixed replay time
for forming/ended checks. It writes screenshots and report.json, including
stored observations, receipts and backend snapshots. It does not require the
Codex integrated browser or an extension. The approved dev dependency is
playwright-core 1.65.0 in frontend/node_modules; existing Chromium worked, with
no browser download, sudo or system packages needed.

[Desktop screenshot](docs/screenshots/ui-smoke-2026-11-10/disconnected-desktop.png),
[mobile screenshot](docs/screenshots/ui-smoke-2026-11-10/mobile.png),
[daily screenshot](docs/screenshots/ui-smoke-2026-11-10/timeframe-1d.png),
[detailed UI report](docs/screenshots/ui-smoke-2026-11-10/report.json).

Attempt actual Yahoo input with `--live`. The November 10 evening attempt
received an actual after-hours AAPL quote, displayed the connected chart,
source timestamp/age and waiting message, and reported **PENDING** because
regular-session rules excluded that quote. On November 11 the actual in-session
candle-to-screen comparison **passed** after re-enabling Yahoo: saved quotes,
backend frames and changing visible OHLC agreed. That check used an enabled Yahoo feed.
[Actual live report](docs/screenshots/live-check-2026-11-11/report.json). Read report.json's result field: a completed live attempt may report
PENDING rather than PASS. Its page is captured in
[the live pending screenshot](docs/screenshots/ui-live-2026-11-10/pending-live.png).

The older manual command remains available:

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.verify_live --recorded --browser
```

HTTP-only and non-browser transport checks are separate from UI SmokeTest.

Details, failures and pending checks: [docs/verification.md](docs/verification.md).
Protocol and limitations: [docs/live-updates.md](docs/live-updates.md).

## API and data rules

- `GET /api/health` returns `{"status":"ok"}` independently of feed health.
- `GET /api/history` preserves the three-row synthetic sample array by default.
- `GET /api/history?symbol=AAPL&timeframe=5m&source=observations&include_status=true`
  returns observation history plus external completion/coverage metadata.
- `WS /api/live?symbol=AAPL&timeframe=1m` sends stored observation history,
  changed candles and periodic upstream status. It never mixes sample and live data.

All candles retain exactly `timestamp,open,high,low,close,volume`. See
[docs/candle-rules.md](docs/candle-rules.md) for deduplication, explicit
corrections, cumulative-volume baselines and source ordering, and
[docs/higher-timeframes.md](docs/higher-timeframes.md) for session alignment,
calendar boundaries and receipt-aware replay.

Useful standalone commands:

```bash
/usr/bin/python -m backend.observations list
/usr/bin/python -m backend.candles --ticker AAPL
PYTHONPATH=backend/.packages /usr/bin/python -m backend.yahoo_stream --ticker AAPL --timeout 30
/usr/bin/python -m scripts.verify_recorder
```

The standalone Yahoo command remains bounded to one observation; the server
uses the continuous receiver. Recorder verification uses constructed data.

## Decision API: assignment chart reading

Click **Decision API** beside the chart. Vue captures the actual visible chart,
including its volume pane and displayed indicators. FastAPI sends only that PNG
and ticker, interval, capture/candle timestamps, visible-candle count, receipt/source
times, freshness and volume status to OpenAI. No candle arrays, numeric indicator
values, account balances, positions or calculated signals are sent as JSON.
The model chooses **long**, **short**, or **wait**. A forming candle or incomplete
indicator warm-up does not block this chart-reading exercise. Stale or unclear
context instructs the model to choose wait; an API error never becomes wait.

The image, context, question and answer are saved; optional probabilities are
available under **Decision details**. The panel shows the choice/status and a compact
freshness/volume line without a screenshot preview or image link. **How the Decision API
works** opens the educational flowchart. No paper order, analyst/reviewer cycle,
or automation attempt is created by this control.

Put `OPENAI_API_KEY=your_actual_key` in the project-root `.env` (beside `frontend/`
and `backend/`), using `.env.example` as a template, and restart FastAPI. Process
settings take precedence, then root `.env`, then legacy `backend/.env` fallback.
Both private locations are ignored by Git. Never put credentials in frontend code.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.classroom_smoke --output /tmp/arbitrade-classroom-results
```

This command starts disposable services, exercises Chromium, checks the actual
provider payload and stored capture/result, verifies unchanged paper records and
cleans up. It uses controlled responses and makes no live model request.
See [assignment implementation](docs/classroom-decisions.md).

### Market analysis

In Live mode, the card at the top of **AI** shows the latest recommendation, summary, run time and session breadth. On desktop, the panel initially opens to 70% of the window. Drag the outer right edge, just past the scrollbar, to set the width for future visits in this browser. Hover over the scroll thumb to reveal it. The green tab strip extends with the panel and its controls fade into the report header. The report body shares the AI tab’s background, scrolls independently and keeps the chart visible on the right. On a phone, tap the card to open the full-screen report. **Back to AI** returns to the card and your current chat. On desktop, **Escape** also goes back. The report opens with
an overall recommendation, a market summary of up to three short sentences and session breadth across the
watched tickers. Each ranked row plots weekly candles with a thin blue 50-day
SMA and a thicker, darker dashed 200-day SMA, sampled at each weekly close. The desktop rows also show the sector ETF, session move, 13-week strength versus SPY, weekly volume versus its prior four-week average, breakout level, and where the last completed daily close sits relative to the SMAs. Select the row
to open its findings. On desktop the thumbnail slides down and left, expanding to 45% of the detail area,
with the ticker paragraph beside it and the decision, indicators and checks below.
On phones the expanded chart uses the row width. Closing the row returns the chart to its thumbnail. Both layouts honor reduced motion.
**Ask about this report** stays at the bottom, with a compact input and Send button on desktop. Drag its top edge to set the reply height, or use the caret to slide the conversation open or closed. Ask about a ticker, compare
findings or ask a follow-up. Replies use the saved cutoff and the agent’s findings.
A new report starts a new conversation.
Back, Settings, the reply caret and Send stay borderless and still on hover. Keyboard focus tints the icon buttons and underlines Send.
When the backend has an OpenAI key, each report sends one Decisions
request per available chart and one Responses request for the market overview.
Open a ticker row to generate its paragraph from the saved chart and cutoff evidence.
Reopening the row reuses the paragraph saved for that report, including after a reload.
A row without a generated paragraph identifies the available saved evidence.
The requests use Weinstein’s weekly market, sector and stock review and take
daily trend, comparative strength and volume into account. Summaries can name
stages and chart patterns when the completed bars support them.
Tap **Run fresh analysis** below the ranked tickers to run the
report using prices through the time you tap. The previous report stays visible
while the new one runs. If the run fails, you can try again from the same button.
Use the top-right gear to edit up to 50 tickers and their daily Eastern run times.
Type a ticker and press **Enter** to add a pill. Use its **×** to remove it,
then choose **Save**. Enter a pair such as `TGT/XLP` to set a sector ETF.
The ticker and schedule panels fit the usual settings on one screen. Long lists
can scroll within their panels while **Cancel** and **Save** stay visible.
Use **Add from watchlist** to include Starred, Sector ETFs, an individual sector,
or Benchmark ETFs. Group additions skip tickers already in the list.
New installations start with 15 tickers and 10 am, 1 pm and 4 pm runs. Manual runs
use the saved ticker list and leave those scheduled times in place. The AI card
signals when a new report is available. On closed days the report carries the
latest regular close. [Method and three-iteration evaluation](docs/weinstein-market-analysis.md).

Run the isolated browser SmokeTest with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.market_analysis_smoke`.

### Compare tickers and read the market

In Live, open **AI → Compare tickers and market**. Upload a watchlist or
multi-chart screenshot with readable ticker labels, review the suggested
symbols, and select **Compare tickers**. You can also enter two to eight
symbols directly. The app uses the latest completed daily session and its
existing 20/50 crossover rules with the baseline, SMA 200 and EMA 200 entry
filters. The result shows which rules passed, which tickers are waiting,
and where history is unavailable. The top rank is a paper-research signal.

**Market overview** shows the latest completed regular-session change from
the previous close for the S&P 500, Dow, Nasdaq-100 and Russell 2000. It
summarizes their direction and gives a paper-research next step. Screenshot
reading runs locally with Tesseract and its English language data. Both
research views work without an OpenAI key.
[Research API and ranking rules](docs/classroom-decisions.md#ticker-comparison-and-market-overview).

## Review a paper decision proposal

Select a completed candle and open **Review paper proposal** in the summary. Choose **Freeze selected candle**, inspect its saved
chart/facts, then **Request model proposal**. Python calls OpenAI Decisions;
SQLite retains the snapshot and result. This operation does not submit a paper
order. Set `OPENAI_API_KEY=your_actual_key` in the project-root `.env` and restart the
backend; process environment takes precedence. Keep the key backend-only.
`.env.example` contains placeholders; legacy `backend/.env` remains a fallback. See [docs/decisions.md](docs/decisions.md)
for API, cutoff rules, statuses and configured whole-share order size.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.decision_smoke --output /tmp/arbitrade-decision-results
```

This repeatable browser check uses a controlled provider and constructed data,
compares saved decisions and unchanged paper tables, and cleans up its services.

## Ask about a chart image

In **Review paper proposal**, select a completed candle, click **Ask about chart**, and inspect the frozen PNG,
cutoff and questions. **Analyze captured chart** asks the model for action,
visual crossover and evidence sufficiency. Python compares its visual answer with
the calculated crossover; disagreements and unreadable evidence are ineligible
for execution. The PNG, questions and answers are saved together. Orders and
balances stay untouched. See [docs/chart-questions.md](docs/chart-questions.md).

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_smoke --output /tmp/arbitrade-chart-results
```

The controlled browser check is separate from the single live image check:
that actual model answered wait/none/sufficient while Python found down, and the
application flagged the conflict. Both checks and their evidence are recorded.

## Inspect analyst and reviewer

Every new analysis uses at most one analyst call and one separate reviewer call
on the same frozen snapshot (and PNG for chart questions). The result displays
both outputs/models, reviewer verdict and Python's final account/strategy checks.
A reviewer acceptance cannot permit an unaffordable purchase or unsupported
signal. Expand **Inspect role instructions and answers** for the saved details.
No paper order is sent. See [docs/agent-review.md](docs/agent-review.md).

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.review_smoke --output /tmp/arbitrade-review-results
```

## Apply reviewed paper decisions

Open the live chart for the ticker you want and choose **Trade → Automation → Play**. The panel shows **Starting…**, then reviews the latest closed candle using the account at Start. This first review is read-only. Keep the dashboard open for later candle closes. A reviewed trade on a new candle can fill on the next eligible quote if the account still qualifies. **Stop** cancels pending automation orders. The bot starts stopped after a restart.

An SMA crossover makes a trade eligible for review. An order requires clear chart evidence that agrees with the frozen SMA and a reviewer who affirms the exact buy, sell or close. When the evidence is unclear, **Wait** stays flat and **Hold** keeps existing shares. Both show **No order**. **Skipped** gives the reason when recorded candles, model review or order timing prevent execution.

The three-row outcome table shows the SMA signal, AI decision, execution status and balances. Gray arrows mark filled entries below their candles and exits above. Expand the chevron for the explanation, execution details and saved chart. Ask Desk Assistant about the selected decision or use **Voice** to discuss it. **Decision history** lets you select an earlier record or follow the latest again. On a phone the outcome and conversation share the Trade sheet. [Approval and fill rules](docs/paper-automation.md)

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.automation_smoke --output /tmp/arbitrade-automation-results
```

The controlled browser check covers both waiting and supported trades and compares the account with SQLite. [Wait-policy verification](docs/verification.md#part-43-wait-policy)

## Discuss a recorded decision by voice

Select the waveform beside **Send** in **AI → Desk Assistant** to start voice with the most recent saved decision by default. **Voice** on a paper decision opens chat with that record selected. The ticker and time identify the record. Select the square to end the call and **Transcript** for captions. **Mic on** indicates active microphone capture. [Live speech](docs/live-speech.md)

The Mac browser uses the Mac microphone and speakers even with the backend on
Omarchy. Open the localhost tunnel URL in Safari/Chrome; WebRTC audio connects
directly to OpenAI. No SSH audio forwarding is needed. The key stays on Omarchy.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.voice_smoke --output /tmp/arbitrade-voice-results
```

This browser check uses actual local WebRTC with mocked provider/captions and a
synthetic microphone. A separate live-provider synthetic-input session produced
correct audio/captions; the physical Mac microphone/speaker check is pending.

## Files and environment

`backend/live.py` owns feed lifecycle, recording and snapshot derivation;
`backend/yahoo_stream.py` reuses yfinance subscription and decoding;
`backend/main.py` supplies HTTP/WebSocket routes. `backend/history.py`,
`candles.py`, `timeframes.py` and `observations.py` provide data rules and storage.
`frontend/src/useMarketChart.js` owns the chart and socket lifecycle. `CandleChart.js` presents the chart, hover card and replay controls.
`chart-data.js` adapts candles and nullable volume and formats Eastern Time for the interface. API timestamps, raw audit payloads and stored records use UTC.
`vite.config.js` proxies
both HTTP and WebSocket requests. `scripts/verify_live.py` checks transport;
`scripts/ui_smoke.py` and `ui_smoke.mjs` run the automated browser checks.
Major prompts are preserved under `prompts/`, including prompts 08, 08a and the approved 08b UI-testing request.
The [AI-use record](AI-USE.md) identifies the coding assistance used for the desk redesign.

Confirmed environment: Linux/Omarchy, Python 3.14.8 at `/usr/bin/python`,
FastAPI 0.156.8, Uvicorn 0.54.0, Node 26.13.0, npm 11.20.0, Vue 3.5.45,
Vite 8.3.7, Lightweight Charts 5.3.0, yfinance 1.8.0, websockets 16.1.1,
exchange-calendars 4.13.2, OpenAI 3.52.0 and OpenAI Agents SDK 0.24.0.
Approved Python additions live in `backend/.packages` with pins in
`backend/requirements-yahoo.txt`, `backend/requirements-calendar.txt` and
`backend/requirements-openai.txt`.
Approved playwright-core 1.65.0 was added to the frontend dev dependencies
and lockfile. No virtual environment was created. Follow `AGENTS.md` before installing or changing dependencies.

### arbitrade Desk Assistant

Trade, AI, Backtest and voice transcripts share the same bubble layout and arrival animation. Your messages appear on the right and assistant replies on the left. In AI, Send and the voice waveform sit beside the message field. The animation follows your device’s reduced-motion setting.

Open **AI → Desk Assistant**, then send a question about the decision rules
or explicitly ask for a new chart assessment. The assistant asks for
clarification on messages such as “Should I wait?” Expand **Tools and
results** to see what actually ran. Chat and the chart's Decision API result
show the same choice and returned choice probability when available. An older
snapshot result stays in the chat history with its original chart timestamp.
Ask for a new assessment and a comparison to use the latest successful
assessment for the same ticker and Live or Replay mode in that chat.
**New chat** starts with an empty transcript and assessment history.

`POST /api/desk-agent` also accepts a saved `decision_id` from Trade → Automation. Each turn reads the current execution status of that record. Follow-ups share a conversation scoped to the selected decision. This read-only path gives the model the same facts as Voice, including the linked fill and account.

For ordinary chart questions, the endpoint accepts a `question` and optional visible-chart
`capture`. The browser adapter
`askDeskAgent(question, { includeChart: true })` uses the same PNG capture as
the classroom Decision API. The endpoint returns `answer` and the actual
`tool_results`, including structured errors. Chart decisions use the existing
classroom audit store and are ineligible for orders. The agent uses the
backend's existing `OPENAI_API_KEY` configuration.

Browser SmokeTest with controlled providers:

```sh
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.desk_chat_smoke
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.desk_chat_smoke --conversation
```

The check exercises rule lookup, clarification, chart assessment, timeout,
and a delayed response. See the
[verification log](docs/verification.md#desk-assistant-chat--november-17-2026)
for the real OpenAI check with constructed chart data.

## Access from the Mac

Omarchy runs the dashboard and API as enabled systemd user services. User lingering starts them at boot. Both retry five seconds after an unexpected exit. Check them with `systemctl --user is-active arbitrade-api arbitrade-dashboard`. The installed units are copied from `deploy/systemd/`. The active API release is pinned by a systemd user drop-in. [AI workspace rollout and verification](docs/verification.md#ai-workspace-rollout-on-omarchy).

On a desktop connected to the private Tailscale network, open [arbitrade](https://omarchy.tail18f12c.ts.net:8449/). Omarchy must be awake and reachable. For SSH access, open the tunnel
from the Mac to forward the dashboard and its API and WebSocket traffic:

```bash
ssh -fN -M -S /tmp/arbitrade-mac-tunnel.sock -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -L 127.0.0.1:5173:127.0.0.1:5173 omarchy
```

Open http://127.0.0.1:5173 in the Mac browser. Source stays on Omarchy.
Stop the tunnel with `ssh -S /tmp/arbitrade-mac-tunnel.sock -O exit omarchy`.
November 10: Mac Browser connection and all five timeframes passed using stored
observations. November 11: fresh live quote-to-screen passed in project Chromium
on Omarchy; the Mac tunnel was not reverified. Use the Run commands above to start services; process IDs and log paths are
session-specific. Yahoo is enabled by default unless `ARBITRADE_LIVE_FEED=off`.
Noninteractive SSH needs the existing Node runtime on PATH:
`export PATH=/home/jlrj/.local/share/mise/installs/node/26.13.0/bin:$PATH`.

The live chart initially requests up to 256 recent candles. Scroll past the
left edge of the loaded candles to request earlier candles. Matching browser connections share candle and
indicator calculations. Existing historical prices remain available during a
provider refresh, and the chart retains its loaded range during a reconnect.
