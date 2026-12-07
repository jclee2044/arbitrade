# Design pipeline

The Omarchy deployment uses persistent systemd user services for the pinned API and compiled dashboard. Desktop clients can use the existing private HTTPS route. See the [desktop access instructions](../README.md#access-from-the-mac).

The browser title and wordmark accessibility labels use lowercase **arbitrade**. The opening screen reads **Opening Arbitrade**. The tab uses the diamond favicon. The web manifest and Apple Home Screen title use **Arbitrade** for the installed notification source. The installed app uses the lowercase i and diamond icon with the existing manifest identity.

The desktop wordmark row uses Warm parchment (`#f2e1be`) with a `#d3be96` divider. The phone masthead uses emerald.

## Mobile chart alerts

The Live chart bell opens a 270 px charcoal popover with three independent rules. The text selector starts on the chart's interval and moves between alert intervals for the same ticker while the chart stays in place. The selected interval has a highlighted box. An interval with one or more enabled rules has a small dot above the right side of its label. The panel slides down from the bell and closes on an outside tap, Escape or a save with no other draft edits. The form is editable as soon as it opens. Saved rules load in the background and update only fields the user has yet to edit. Browser notification setup also runs in the background. The first push subscription is requested from the user's Save tap. Three rows cover a close above a price, a close below a price, and a close across a chosen SMA or EMA with a direction. Moving averages declared on a different interval use confirmed values available by each chart candle's close.

The FastAPI worker shares chart feeds for armed tickers. It compares adjacent confirmed regular-session closes and stores the trigger and pending payload in the alert database before delivery. Web Push uses the installation's saved subscription and a persistent VAPID identity. The service worker shows the ticker and trigger, then opens the ticker and interval when the user taps the notification. See the [controlled SmokeTest](verification.md#mobile-chart-alerts-and-iphone-notifications).

## Paper outcome and decision conversation

Play acknowledges Start separately from the chart review. Automation evaluates
the latest closed regular-session candle as a read-only opening review. Later
closed candles can execute after independent review and a fresh eligible quote.
The paper panels read committed broker state during quote catch-up. The outcome
surfaces missing SMA history, provider timeouts and expired signals.
[Paper automation workflow](paper-automation.md)

Trade, AI, Backtest and the Voice transcript use the same message bubbles. Questions appear on the right and replies on the left in light gray. AI uses the diamond’s light blue for outgoing bubbles. Each new bubble fades and springs into place over 250 ms when motion is enabled. Streaming captions update their existing bubble.

Desk Assistant sits inside a cream frame in the Automation panel. Messages, a white writing area and the two actions share that frame on desktop and phone. The chat composer uses a paper plane for Send and a four-bar waveform for Voice. Both controls have accessible names and use the same green circles on desktop and phone.

Trade → Automation joins a saved attempt to its order, fill and per-fill account entry. The selected attempt provides the signal, proposal and reason. The outcome sits under the chart on desktop and inside the open Trade sheet on a phone. Each gray arrow comes from a fill in the displayed ledger and uses the fill candle. The selected crossover has a separate label on the signal candle.

Focusing chat, opening Details or selecting history pins the record. The UI continues to follow that order from pending through filled. Text and voice submit its decision ID. FastAPI resolves the same saved data for both. The text agent can read the decision, reviewer and execution facts and has no trading tools. [Design mockup](mockups/part-43-paper-outcome.png) · [Verified implementation](verification.md#part-43-paper-outcome-and-grounded-chat)

## Starred watchlist · December 2, 2026

The Vue watchlist renders Starred between Market and Sector on desktop and phone. Its rows open the chart and use the shared quote subscription for instruments in the quote roster. Only the star in the open chart’s header adds or removes a ticker. A filled icon marks a starred chart on both layouts. Removal asks for confirmation. The browser storage key carries forward existing mobile favorites and candle alert settings. See the [starring behavior](verification.md#chart-only-starring) and the [star appearance check](verification.md#chart-star-fill).

## AI workspace and market analysis

In Live mode, AI leads with a light-blue Market analysis card. It shows the last run time, overall recommendation, a three-line excerpt of the report summary and session breadth. Opening the card marks the report read on that device. The back arrow returns focus to the card and preserves the chat.

On desktop, the shared tab strip and the research section at the bottom use emerald. The AI cards sit over 34 triangles and four quadrilaterals that share moving edges. The gradient uses blues from the spinning diamond, with violet, lilac, teal and pale pink accents set to 8–12% of the mix. The selected AI tab has an ice-blue underline and shows a thicker white underline when it has keyboard focus.

The desktop report opens from the left rail over 650 ms. Its initial width is 70% of the viewport. The emerald tab strip extends to the moving edge and settles 10 px shorter than the AI strip. The smaller report title, back arrow and settings icon are cream, and the date is pale green. The drawer reveals a wider crop of the shared facet field at a fixed scale, with `#79AED1` as a fallback. During expansion, the AI cards glide right and fade while the report content slides into place. The report scrolls independently while the chart remains visible at its existing scale. Escape goes back from settings or closes the report. Reduced-motion mode keeps the facets still and opens and closes the panel immediately.

On phones, the surrounding AI workspace uses the same cream surface as Watchlist and Chart. Light blue accents the market card, assistant frame, conversation controls and selected AI tab. The report opens as a full-screen view.

Desk Assistant has its own frame. The paper plane and waveform sit next to the message field. The waveform starts a call with the selected saved decision or opens the decision picker when a record is needed. The microphone status, record switcher and optional transcript appear inside chat. An active-session shortcut in the masthead returns to the composer. Chart assessment retains the current candle context and its review and analysis actions.
The report header groups the back arrow, title, run timestamp and settings gear.
The summary shows the report-level recommendation and session breadth. The weekly
breakout screen and 13-week strength versus SPY order the rows. Each row overlays
the daily 50/200 SMAs at the weekly candle dates and expands its chart with a legend.
Desktop rows use the extra width for the sector ETF, session price change, 13-week
strength versus SPY, last completed weekly volume versus the prior four-week average,
the breakout level, and the last completed daily close’s position versus the two SMAs.
Missing readings show a dash. Expanding a desktop row moves the same weekly chart down and left to fill 45% of the detail area. The row height, header readings and evidence transition with it and reverse on collapse. Reduced motion switches directly between layouts. The ticker paragraph sits to its right, with the decision and evidence underneath. Phone rows expand to a full-width chart.
The desktop report remembers its dragged width in browser storage and fits it to narrower windows. The scroll thumb appears when the pointer is over it or while dragging it. The width resize area occupies the outermost 10 px, immediately to the right of the scrollbar. It and the resize area along the top of report chat have no visible grip marks and accept arrow keys, Home and End. Phone reports fill the workspace. The parchment chat stays at the bottom of the scrolling view. The desktop composer uses 28 px controls and smaller type to leave more room for the report. Its caret displays **Expand replies** when closed and **Collapse replies** when open. Reduced motion switches the replies immediately. Report cards use cream, and outgoing chat uses black text. The chat API loads the report by settings revision and slot and checks its generation timestamp. The reply uses the ranked findings and conversation turns scoped to that report.

The report’s Back, Settings, reply caret and Send buttons stay borderless while hovered, pressed and focused on desktop and phones. Keyboard focus tints the icon buttons and underlines Send.
The 50-day line is 1 px and solid. The darker 200-day line is 2 px and dashed.
The expanded row also displays the latest daily SMA values, Decisions API choice,
generated explanation, comparative strength and volume. FastAPI writes scheduled
cutoff reports before processing their chart calls. The Decisions request includes the weekly
market, sector and stock checks alongside those measures. The model uses the
book-informed research rules, and the service checks directional proposals against
the price levels and cutoff evidence before showing them.
It saves one Decisions assessment per available chart, then a Responses request
reads the same images and writes one to three complete market overview sentences of up to 120 characters each.
FastAPI validates the sentences before saving the paragraph. Older reports show the complete opening sentences
that fit the same overview budget, with the original report retained in SQLite. The first expansion of a ticker
requests its paragraph with the original cutoff evidence, chart decision and saved overview.
Concurrent opens share that request. SQLite stores the result against the settings revision,
cutoff, report generation and ticker so subsequent opens reuse it. The models can describe
Weinstein stages or tentative patterns when the supplied bars support them. The gear edits the
shared tickers and daily Eastern run times. The ticker editor adds pills on Enter
and removes them with an individually named button. Saving sends the ordered ticker
strings, including sector pairs, through the existing settings route. The group picker
reads the chart's Starred list and the shared Watchlist roster. It appends tickers to the
draft once per underlying symbol, preserving any existing sector pair. Settings uses
cream frames, smaller labels and run times that wrap across the available width.
Long ticker and time lists scroll within their own areas. The action row keeps
**Cancel** and the emerald **Save** button visible. The light-blue **Run fresh analysis** button
at the bottom queues an on-demand report with the same pipeline and the request
time as its cutoff. The previous report remains visible while it runs. [Evaluation and source rules](weinstein-market-analysis.md).

## Mobile workspace · November 29, 2026

The shared Vue workstation uses phone navigation and a dedicated stylesheet at widths up to 700 px. The chart stays mounted and measured while reading the watchlist, choosing tools or asking for an AI assessment. The mobile instrument header puts the company name beside the ticker and the favorite star and candle notification bell at the right. The masthead and AI tab load the original brand artwork. The desktop rail keeps its own menu and collapse state.

The bottom navigation reserves four equal columns for Watchlist, Chart, AI and Backtest. A single highlight slides between the centered labels and icons, and the Chart icon keeps a steady stroke color. The incoming screen slides in from the destination’s side and fades to full opacity over 240 ms. Reduced motion makes both changes immediate. Mobile screen content scrolls inside the workspace between the masthead and navigation. Tab changes reset the workspace scroll to the top while keeping the browser viewport fixed.

The phone page background matches the emerald masthead and refresh region when Safari exposes it during a pull. The scrollable workspace and bottom navigation have their own cream backgrounds. [WebKit safe-area background behavior](https://webkit.org/blog/7929/designing-websites-for-iphone-x/).

The mobile Watchlist opens directly to the Market section. The desktop Watchlist displays a pane heading. Watchlist tables show the desktop fields in order: price or index level, change since open, change since previous close, volume, and RVOL. On mobile, wide rows scroll horizontally inside the table.

The Market analysis back arrow and active AI tab return to the summary. The Watchlist accepts an inward swipe from the right edge to open the current chart. Chart accepts an inward swipe from the left edge to open Watchlist and from the right edge to open AI. The AI workspace accepts an inward swipe from the left edge to open Chart and from the right edge to open Backtest. Backtest accepts an inward swipe from the left edge to return to AI. A single touch starts within 24 CSS pixels of the edge and commits on release after at least 64 CSS pixels of predominantly horizontal travel. The strip reserves single touches over the chart canvas. The plot interior pans, the timeframe selector and drawing controls handle their own gestures, and sheets take priority while open. Vertical drags scroll the Watchlist workspace, and the quote tables scroll horizontally from the interior.

On an edge swipe, the browser's View Transition API captures the scrollable workspace before and after navigation. The two views stay side by side and travel one workspace width over 360 ms. The masthead and bottom navigation stay in place. Browsers without the API use the existing tab entrance motion, and reduced motion switches immediately.

The phone chart locks page scrolling and uses a compact right axis. A one-finger drag on the phone plot can start in any direction. The mobile candlestick popup follows above the current finger position and closes when crosshair inspection ends on release. Mobile price and time pinches use the initial finger orientation. The same chart stays behind the bottom tool sheets. Mobile navigation uses cream with a tinted selection highlight. The space below the tab labels counts toward the phone home indicator clearance, so the chart can extend closer to the bottom of the screen. AI uses a light-blue highlight. The timeframe selector slides its highlight across the intervals. The approved [inverted masthead](mobile-inverted-header.png) uses a dedicated [on-emerald wordmark](../frontend/public/brand/arbitrade-wordmark-on-emerald.svg) on phones. A refresh pull reveals a twelve-spoke wheel above the masthead. On release, the app fetches the dashboard HTML with the browser cache bypassed and compares its entry scripts and stylesheets with those in the open document. A different bundle triggers a full page reload. An unchanged bundle or a failed version check remounts the workspace beneath the same wheel. The mobile tab is stored in browser session storage so both reload paths restore the selected screen. The strip settles from its actual release height when the new chart is ready, or after four seconds on a slow connection. The wheel fades and shrinks before the strip reaches zero. The refresh wheel stays still when reduced motion is enabled. The mobile navigation and timeframe controls share pointer tracking and release-to-select. A navigation tap commits on release. Horizontal drags preview the destination, and upward or diagonal movement cancels the gesture. Compact watchlist rows retain all price, change and volume columns. Horizontal zoom keeps the center of the plot fixed, including at the latest candle. Hold one finger in place and move the other to zoom around the time under the stationary finger. If one finger lifts first, the chart holds its position until both fingers are up. A fresh drag pans again. Volume receives about 24% of the mobile pane height. Backtest opens the daily strategy from the fourth tab. Indicators, Draw and Trade share a charcoal surface and a sticky 48 px grip. The visible grip is 38 × 4 px. A downward drag starting in the upper half of the viewport resizes the sheet and keeps its bottom edge fixed, including when the drag starts on the backdrop. A slow drag keeps the new height on release. A downward flick from the same area, a grip tap or a backdrop tap dismisses the sheet. The grip still resizes in both directions. Content below the viewport midpoint scrolls normally. Indicator labels occupy one horizontally scrollable row. Mobile SMA/EMA presets share a persistent layout across tickers, initially the 200-day SMA on the daily chart. Live caches distinguish the mobile layout, and Replay reads the same choices at its current receipt. Desktop charts also start with only the 200-day SMA and save preset choices per ticker. Chart-library attribution is available in Indicators → Feed details. The [parchment navigation concept](mobile-parchment-navigation.png) previews an alternative bottom bar. Vertical volume pinches anchor at zero with a reserved label width. Dragging across the timeframe row previews an interval before connecting on release. The masthead owns pull-to-refresh so chart drags and sheet scrolling can operate independently.

Orders and Automation share one viewport-height desktop panel and one bottom-anchored mobile sheet. The phone opens at 68% of the viewport and preserves its dragged height across tabs. Order actions show only their icons. Tooltips and accessible names identify each action. Protection and the P&L breakdown expand on demand.

The mobile Paper trading title and drag handle share a sticky header. Opening Trade resets the sheet scroll position. Mobile paper-account polling requests balances, fills, orders and the latest P&L valuation for each position. Indexed reads support both current summaries and 50-row history pages in reverse ledger order. Opening P&L history loads the latest page for the selected account and symbol. Older pages use an exclusive row-ID cursor. Desktop and existing API clients continue to receive the full history by default.

## Watchlist sector toggle · November 28, 2026

The Sector header button is centered vertically at the right edge, with an
18 px desktop button and a 44 × 36 px phone tap target. Outward chevrons expand
every sector when any dropdown is closed. Inward chevrons collapse every
sector when all are open. Individual
arrows and the bulk button share the same expansion state and update the
displayed quote roster.

Pending rows render without a price-status pill during initial loading and
refresh. Previously displayed values stay visible where available. Freshness
labels return when quote results are available, and connection failures can
still show Offline.

## Chart ticker entry · November 28, 2026

The desktop chart header puts the ticker field to the left of the instrument name.
The compact field fits four capital letters and keeps only A–Z from typed or
pasted text, converting it to uppercase as it is entered.
In Live, Enter or leaving the edited field applies the symbol through the
chart's existing selection flow. On desktop, Enter also ends editing by
moving focus out of the field. An empty field restores the current symbol.
In Live, pressing slash opens the chart and selects the ticker for replacement.
Clicking or tapping the field selects the entire ticker for replacement.
Replay displays the symbol and name for the recorded instrument. Vue and
FastAPI both read names from the shared roster. Its chart-only entries, such
as TTWO, are available through ticker entry. For symbols outside that roster,
FastAPI checks the Nasdaq Trader U.S. listing directories for the exact
security name and uses Yahoo Finance when the directory has no match. The
listing directory refreshes at most once per hour during successful lookups
and keeps its last complete copy in memory when a refresh fails. The chart
loads independently. [Nasdaq Trader directory](https://www.nasdaqtrader.com/Trader.aspx?id=symboldirdefs) · [Yahoo lookup reference](https://ranaroussi.github.io/yfinance/reference/api/yfinance.Search.html)

## Proposed swing-trading workflow · November 28, 2026

The [platform and indicator research](platform-and-indicator-research.md) ranks a linked daily and weekly stock view, market and sector comparisons, volume baselines and saved price levels as the next chart improvements. It proposes reusing the existing sector studies, watchlist, paper ticket and replay. The proposed features have no runnable SmokeTest yet.

## Dashboard startup

Omarchy serves the compiled Vue JavaScript and CSS on port 5173. The initial HTML displays a full-screen emerald opening surface with **Opening Arbitrade** tucked under the blue diamond and 20 shuffled market-themed status lines below the title. Each status pairs a gerund with a noun phrase in five words or fewer and appears in parchment. The lines rotate every two seconds while the workspace is loading. The diamond's projected facets turn right to left from a simulated flick every 1.5 seconds while the workspace loads. Angular velocity decays under viscous drag and constant friction, reaching zero 1.12 seconds into each turn. Once the starting view has rendered its data or a settled unavailable state and at least two seconds have elapsed, two foreground animation frames let the workspace paint behind the cover. Once layout is ready, the opening code measures the diamond’s position and width. The diamond then expands over 960 ms. A CSS diamond cutout in the original gradient exposes the live workspace as it grows. If readiness drops or the page moves to the background during the reveal, the opening cover returns and waits for the same checks. The mobile opening gradient meets the status bar’s emerald at the top. During the expansion, emerald spreads down through the opening backdrop before the diamond reaches that edge. The mounted masthead is solid emerald. The cutout fills the available web viewport, including the top safe area on Home Screen installs that expose it. The diamond and its two lines sit slightly above center. On phones, the expanding rim blends from blue to emerald at the mounted masthead’s lower edge, then fades at the top of the viewport. The workspace keeps the masthead and bottom navigation controls clear of device insets. Reduced motion uses the original static diamond and a direct reveal after the same wait. The masthead pull-to-refresh uses the segmented wheel.

Vue opens the chart socket while the opening screen is visible and gives its first snapshot priority over paper-account and automation reads. Startup waits for the initially visible chart, its instrument label and paper-account snapshot used for execution markers, plus the watchlist when shown. The account starts with fills, positions and totals. The regular desktop poll retrieves the full P&L history after the workspace is visible. A restored mobile Backtest or AI tab waits for its initial history or saved Market Analysis request. A disconnected live chart stays covered while it reconnects. After 15 seconds the status reads **Still waiting for workspace data…** while the opening continues. Opening Trade starts its reads immediately, and a three-second fallback covers a disconnected chart. Feed details reports browser-local navigation timing. [Opening SmokeTest](verification.md#data-ready-startup-on-omarchy).

## Advanced paper orders and execution markers · November 27, 2026

Vue enables the advanced ticket and cancellation controls when the account advertises `order_protocol_version: 2`. The running Omarchy API still used the earlier protocol at the [November 28 deployment check](verification.md#paper-trading-ui-inventory--november-28-2026).

The ticket, the broker and the chart share the selected account. Vue builds a typed intent with a stable request ID. FastAPI supplies the submission boundary. Python evaluates eligible recorded receipts and atomically commits fills, balances, position changes, protective exits and the receipt cursor. Entry protection becomes active at the fill boundary. The same broker advances stops, resizes protected quantities and cancels OCO siblings without a browser or an active strategy.

The chart reads the ticket account snapshot, or the matched automation ledger when the Automation tab is selected. It joins fills to orders and groups them with the displayed candle coverage. Buy and sell stacks have independent counts. A price-series primitive anchors the shared-shaft gray chevrons to the candle wicks. Replay additionally limits fills to its account and revealed receipt ID. The ticket component can move within the Vue layout while preserving its controller, payload builder, account poll and API. [Component responsibilities, execution policy and fixture commands](paper-trading.md) · [Implementation plan](advanced-paper-plan.md)

### Compact ticket concepts for student review

- **Inline ticket.** Put Action, Order type, Shares, Protection and the order button in one row above the chart. Display cash and shares held beside the symbol. Show the limit price, stop price or both only when the selected order type needs them. Buy and Sell use whole shares, Close covers the remaining holdings, and Protect applies to unprotected shares.
- **Trade popover.** Use a single chart-header control to open the ticket. Show only the fields for the chosen action. A paired stop-loss and take-profit shares one protected quantity. The stop can use a fixed price or a trail in dollars or percent.
- **Bottom dock.** Use a narrow footer for order entry and the count of working items. Opening Orders shows pending terms, status and cancellation. A pair appears as one row and cancels as a group. Positions, History and Automation are adjacent. Keep order-event detail with the relevant order.

Each concept places Paper and Real in one account switch and labels the Live or Replay data control separately. Switching accounts keeps the chart in place and uses the selected account's own draft. Replay offers Paper. The Real preview shows a disconnected broker and a disabled review action. A future connected Real ticket would review the broker account, side, quantity and terms before submission. These are mockups for review. [Mockup verification](verification.md#compact-paper-trading-mockups--november-28-2026)

The November 29 revision draws on the professor’s grouped control row. The chart header keeps Live/Replay in the market-data context. The trading row starts with a joined document/wallet toggle for Paper/Real, followed by action, direction, order type, exit type, quantity and applicable prices. Only the active account half is filled. At smaller widths, selected values replace full option groups and the Terms control gathers the remaining fields. The preview switches account visuals locally and shows the Real route locked while the broker is disconnected. [One-row preview check](verification.md#one-row-trade-ticket-preview)

The revised desktop preview places the light-maroon row above the symbol and company name. Paper uses a blank sheet icon. Long and Short select distinct sample entry and exit prices. Short remains a preview choice because the current paper engine requires nonnegative holdings. The prior mobile design remains in its own preview. [Desktop revision and reference comparison](verification.md#desktop-trade-row-and-short-preview)

The flush desktop mockup joins the ticket to the masthead, watchlist rail and right edge. The rail handle sits below the ticket. The rose controls, selected border and maroon Send fill distinguish their roles. The mockup adds Reset for the draft and a compact estimated-risk and reward/risk readout from the selected entry, stop, target and quantity. The stop estimate uses the planned prices and excludes gap and slippage effects. [Desktop preview check](verification.md#flush-desktop-trade-row-preview) · [Book research](platform-and-indicator-research.md#ranked-features-and-indicators)

The ice-blue desktop option uses the AI diamond’s pale blue facets for the row and active choices, with a darker blue Send control. [Color preview check](verification.md#ice-blue-desktop-trade-row-preview)

## Live paper valuation and quote delivery · November 27, 2026

The recorder commits each receipt before signaling the paper worker. The worker processes durable receipts in order outside the API event loop. Its P&L calculation reads the minutes eligible for a completed-close mark, including revisions to its latest mark. [Production browser and recorder checks](verification.md#market-open-dashboard-stall-and-live-repair--november-27-2026)

## Watchlist push and recent charts · November 27, 2026

The visible watchlist subscribes to its current roster. During a sector toggle, previously displayed quotes stay visible while the replacement connection starts. A full snapshot starts each connection. Consecutive deltas carry changed rows, and a gap triggers a new snapshot. HTTP supplies a fallback. Rows carry the price source and separate times for price, cumulative volume and comparable-window RVOL. A completed five-minute price can appear while daily references are still loading.

Recent Live charts retain adapted candles, studies and viewport within six entries and 24,000 total rows. Returning to a chart paints a dated preview. Capture and decision inputs become available after server confirmation. An unchanged page receives a small acknowledgement with feed status. Older corrections trigger an authoritative replacement. Replay uses its receipt cutoff. Weekly sector charts fetch their independent S&P 500 reference on each visit. [Execution measurements and correctness checks](evidence/retrieval-latency-2026-11-26/execution-summary.md)

Live AI accepts a watchlist or multi-chart screenshot and suggests registered ticker labels through local OCR. The editable input drives a read-only comparison using confirmed daily closes and the three existing daily entry rules. The market button reads the four watchlist benchmarks at the latest completed close and gives paper-research guidance. [API and rule contract](classroom-decisions.md#ticker-comparison-and-market-overview)

## Watchlist and chart retrieval audit · November 26, 2026

The [retrieval plan](watchlist-latency-plan.md) prioritizes push delivery of changed watchlist rows, explicit source freshness and validated reuse of recently plotted charts. It includes baseline timings, the scheduled implementation workload and checks for late corrections, data provenance and replay isolation. The benchmarks use disposable services and frozen or constructed input.

## Watchlist · November 26, 2026

All four tabs share one responsive sidebar width. The eye tab reads the shared roster and requests quotes for displayed symbols. The default view has 29 symbols and the fully expanded view has 50 across Market, Sector and Benchmark ETFs. During regular hours, FastAPI shares one Yahoo streaming connection across recently requested watchlist symbols. The original visible panel polled once per second. The November 27 implementation above subscribes to changed rows. Cached regular-session bars supply reference prices, comparable-window RVOL and a fallback when ticks are unavailable. Row selection follows the chart’s existing symbol and timeframe flow. Weekly sector views add a 30-week simple moving average and an aligned S&P 500 price ratio. Replay uses its own recorded history. See the [roster](watchlist-roster.md), [company chart](watchlist-company-chart.md) and [verification record](verification.md#watchlist-implementation--november-26-2026).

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
bars for indicator warm-up. The UI requests another page immediately when the
viewport passes the first loaded candle and retains its viewport on prepend.
The backend can page daily, weekly and monthly Live snapshots through the downloaded daily
cache and calculate studies before the initial page is selected. An extra year
of daily closes supplies the Live daily SMA and EMA presets' warm-up before
the oldest downloadable candle shown on the chart. Deep local
observations remain visible beyond the download window. The receipt stream is the point-in-time source for replay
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

Moving averages use solid royal blue for SMA and dashed amber for EMA. Lookback
counts set line widths in four steps from 0.5 to 2 px. Each preset deepens its
shade, including presets that share a width. When crossover windows share a
width, the pair uses adjacent widths so the longer window still reads heavier.
The chart legend uses rising diagonal swatches beside full-width labels and
keeps them in a scrollable row on phones. The legend and selected-candle summary
repeat each line's shade, width and pattern. Selected preset borders match the
corresponding shade. Weekly sector, Market analysis, backtest and frozen charts
use the same styling rules.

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
earliest loaded period. D and W initially fit the full window. Replay and paper trading read recorded
observations. The repeatable backfill and browser checks are documented in the README.

The instrument heading leads straight into timeframe controls. Prompt67 removes
the separate latest-price label, value and candle-to-candle change row.

The header wordmark links home to the chart using existing in-app navigation, with keyboard activation and preserved chart state.
Its left edge lines up with the Watchlist icon in the expanded sidebar on desktop and phones.
The header's minimum height is 54.4 px on desktop and 44.8 px on phones, 80% of the previous heights. The smaller wordmark and controls fit within the bar, and its height token also positions the sticky sidebar and Trade drawer.

The main chart height is 20% taller: desktop `clamp(366px, 55.2vh, 588px)` and phone `clamp(306px, 46.8vh, 426px)`.

The default workspace pairs the chart with the Indicators menu. The AI diamond opens a summary of the selected candle. The summary compares its close (or latest price) with its own open, displays its Eastern Time, and distinguishes a forming interval and partial coverage. Hover inspects OHLC and available share volume without changing the selection. Clicking a candle or choosing a confirmed crossover pins the candle for review. Chart assessment and Desk Assistant share the light-blue AI rail on desktop and the AI workspace on phones.

The chart opens with the TradingView logo disabled at every width. The text credit and link are in **Indicators → Feed details**. Resizing updates the axis labels and gestures while keeping the logo disabled.

Chart axes, crosshairs, hover cards and saved chart images use America/New_York. The same zone applies to replay, signals, paper records and backtest displays. Replay bounds show an explicit Eastern offset and retain subsecond precision. APIs, storage and raw audit payloads retain UTC timestamps.

Dragging or horizontal scrolling toward the first loaded candle requests earlier history. Replay retains its receipt-prefix limit. Live revisions and rollover retain the visible logical range when the reader is away from the tail. Live charts use the provider history described above. Vertical wheel input on the price plot and ctrl-wheel pinch use an amplified exponential change to the logical horizontal range, anchored under the pointer. Horizontal wheel swipes use the same range controller for panning. Main-chart zoom uses a 0.0088-per-pixel logarithmic coefficient and horizontal wheel pan uses a 0.8 multiplier, both 20% below prompt61; right-axis scaling retains its separate sensitivity. `chart-gestures.js` adds frame-driven exponential decay after wheel/pinch release, using zoom/pan decay times of 300/360ms and a 2.2-second safety limit; each new input replaces the previous release tail, including small OS momentum events. Mouse and touch drags use the library kinetic scrolling. Per-event limits and an eight-interval minimum bound zoom. New input, candle selection, reconnects, blur and unmount cancel custom momentum; animation frames and listeners are cleaned up. The right-hand price axis uses a more sensitive center-preserving vertical transform for pointer dragging and wheel input, through the public price-range API. Pointer capture keeps dragging responsive outside the axis; release/blur cancels the drag, and double-click restores auto scaling. Horizontal time range is preserved during price scaling. Vertical wheel input over the volume pane scales only the histogram from zero. Both panes share the time axis. On phones, volume gestures exclusively scale the histogram and the candlestick plot supports horizontal panning and pinch zoom. The dashboard suppresses browser pinch magnification while allowing ordinary scrolling and browser keyboard zoom. Safari trackpad gestures over the plot adjust the chart time range.

The emerald sidebar has four keyboard-accessible icon tabs and a collapse button. Indicators includes one [Smart Money Concepts](chart-indicators.md#market-structure) switch for swing points, BOS and CHoCH. Its settings allow each overlay to be hidden individually. Swing labels mark the confirmed pivot candle. Break labels are centered over the visible line between a swing and the closing candle that broke it. The panel lists recent signals for candle inspection. Indicators also toggles 10/20/30/50/100/200-period SMA and EMA overlays. Confirmed crossovers starts collapsed below Moving Averages. Expanding it focuses the chart on the selected strategy’s two SMAs. Selecting an entry in the newest-first list opens that candle in the evidence card. The chart arrows show confirmed crossover direction. Collapsing the disclosure restores the chosen overlays and preserves the replay position.

The [Relative Strength](chart-indicators.md#relative-strength) toggle under Smart Money Concepts inserts a pane between price and volume. All three panes share one time scale. The pane shows the curve, percentage scale and Mansfield-style zero line, with independent vertical scaling. On Live, the benchmark request runs alongside candle loading. The plain horizontal dividers resize with mouse or touch. Chart layers stack below the Indicators, Draw, and Trade menus.

Desktop and mobile share seven selectable exchange-session intervals. The backend also supports monthly aggregation. Python calculates EMA from an initial SMA and weights each subsequent completed close by `2 / (window + 1)`. Weekly and monthly bars aggregate scheduled sessions up to the first or last trading day of their period. The same calendar and receipt cutoff govern live/history, replay and frozen decisions. The existing chart configuration database stores explicit preset choices by symbol, timeframe, type and period.

The parchment header contains the wordmark, mode and an emerald Trade toggle. It opens an inset parchment paper account card with cream space above and below and a maroon top rule beside the chart, or as a drawer on smaller screens. Closing it restores the full desktop chart width. Orders holds orders and P&L, and Automation holds the controls and audit. The header provides a stop control throughout an active run. Indicators has a Moving Averages heading with smaller SMA and EMA subheadings. Four fixed icon positions sit above independently scrolling controls. A horizontal slide passes through the menus in icon order and respects reduced motion. Pointer selection uses an underline, which becomes thicker for keyboard focus. When collapsed, the panel leaves a 4.6 px green strip. Its full-size chevron handle projects from the right edge on desktop and from the bottom on phones. The AI tab uses the blue brand diamond. It presents observed prices and indicators immediately. Decision API captures the actual visible chart and requests long/short/wait using pixels and identifying context only. The summary prioritizes the choice/status and compact freshness/volume context; model metadata and saved context/question/answer are under Decision details. A short expandable flow explains the process. Images remain saved without a screenshot preview or image link. Review paper proposal opens the separate frozen-data, position-aware analyst/reviewer workflow; paper automation retains that workflow. Voice chat discusses saved paper decisions by ID. See [classroom contract](classroom-decisions.md).

`main.js` keeps the chart and tool components mounted as navigation changes. Inactive panels leave the tab order immediately. The outgoing panel keeps its height through the slide, then the viewport fits the selected panel. A mounted chart canvas can still produce the native PNG used by automation. Draft SMA inputs become active strategy windows when the user applies them. The price and volume panes fill the workspace below the timeframe controls and active study legend. The Indicators tab ends with Feed details, which contains source timestamps, upstream status and age, FastAPI transport, cache status and the health check.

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

Vue opens at 1D with the last Live ticker saved in browser storage, defaulting to AAPL. The Live ticker field normalizes the submitted
symbol and opens matching history plus live updates for the current timeframe.
Watchlist stocks, indices, and benchmark ETFs also use the current timeframe.
When the ticker changes, the chart restores automatic price and volume scaling.
When the first candles arrive, the newest sits about 90% across the price pane.
Automatic price scaling uses the visible candle highs and lows with equal top
and bottom margins. Price overlays and signal markers share that scale.
Other tickers have separate Yahoo caches and share their upstream subscription
between active charts and the live paper account. The chart uses the U.S.
regular-session calendar.
Switching to another interval in the 1m, 5m, 15m, 30m, 1h, 1d and 1w selector preserves the active ticker.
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
Python INDICATOR_TYPES registry -> /api/indicators/types -> named-indicator API metadata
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

`scripts.indicator_smoke` uses isolated observation and settings databases. It
creates named studies through HTTP, toggles a preset in Chromium and compares
chart values, saved settings, replay prefixes, batch results and forming gaps. See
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
Vue buy/sell/close + stable request UUID
 -> FastAPI /api/paper/actions -> PaperBroker.execute (shared with automation)
 -> existing mutable config SQLite: audited pending/rejected order
 -> next eligible newly received quote (live durable catch-up / replay next only)
 -> recheck FIFO cash/shares -> one transaction: fill + order + balances + receipt cursor
 -> /api/paper/account -> Vue balances/history and a confirmation for each new manual fill
```

The manual ticket offers Buy shares, Sell shares and Close position. Reviewed
automation decisions can record Hold and Wait without submitting orders.
The error dialog offers Retry for an unconfirmed request and sends the original
intent. Pending orders remain quiet. A confirmed manual fill shows the actual
price and quantity while the browser plays the bundled D6–D7 metallic chime.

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
ineligible. Buy requires up and sell/close down. An eligible crossover only starts
evaluation. The reviewer must independently affirm the exact trade, and Python
rechecks the account and any chart evidence. For unclear evidence, a valid hold
or wait records a no-order outcome with a short reason. Controlled
browser/SQL audits cover acceptance, rejection and jointly accepted unaffordable
buy; a separate live wait/down/sufficient plus reviewer accept matched Python and
saved snapshot/image. No call leads to execution. See agent-review.md/verification.md.


Prompt21 connects explicitly enabled reviewed decisions to the paper simulator:

```text
Start -> durable run/account/strategy and baseline time
 -> newly completed live-chart candle -> unique durable claim
 -> saved cutoff snapshot -> shared frozen renderer/native PNG capture
 -> analyst + reviewer once -> saved decision ID -> trade support and enabled/account/image/age checks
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
 -> real Playwright Chromium: replay -> enable EMA preset -> inspect SMA crossover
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

Drawing Tools presents Trend Line, Zigzag, Freehand and Eraser as icon rows. Zigzag stores each clicked or tapped point as a time, fractional bar offset and price. The second point creates a polyline, and subsequent points extend it. On mobile, a thumb drag updates the live endpoint and fixes a corner after a clear change in direction and enough travel on either side of the turn. Another drag extends the same polyline. Enter and Escape finish the drawing and keep its segments. Toggling the tool off also finishes it. The whole zigzag is one undo step. Clicking a trend line in Drawing Tools shows a handle at each endpoint. Each handle drag updates that endpoint’s time, fractional bar offset and price and records one undo step. Overlays groups the Fibonacci Retracement button and the three presets under the Risk/Reward heading. A Fibonacci drag stores each anchor's time, fractional bar offset and price. The overlay interpolates in price from the swing end (0%) back to the swing start (100%) at 23.6%, 38.2%, 50%, 61.8% and 78.6%. It projects those prices and shades the six bands between the anchors as the user drags. Dragging opposite corners of a risk/reward box sets its bounds and previews the selected ratio before release. Each box stores entry and risk per share and derives its target from the fixed reward multiple. The emerald and maroon fills use 50% opacity. Both overlays show four corner handles as the selection indicator. Delete and Backspace remove the selected overlay and record the removal in drawing undo history. Dragging a corner keeps the opposite corner fixed, preserves Fibonacci anchor direction and keeps the risk/reward ratio fixed. The eraser samples the path of a pressed pointer and removes whole drawings it crosses. Undo restores a complete sweep and tracks edits per mode, symbol and timeframe. The visible-chart Decision API capture includes the drawing overlay.

Extended Hours Shading is a default-off toggle in the shared Drawing Tools panel. The price and volume series attach bottom-layer primitives so the shading renders before the grid, series and price lines. Chart captures include the shading. It groups adjacent candles by session date and phase, uses two yellow tones and keeps a narrow unshaded seam between adjacent extended sessions. Mobile uses stronger fills and darker label text for contrast. The price pane uses regular-weight Pre and Post labels at all zoom levels when they fit. It identifies phases from server coverage metadata, with the regular open and close supplied by the exchange calendar in Eastern time. Live keeps the regular provider history and aggregates a separate recent Yahoo one-minute download requested with `prepost=True`. Each extended session ends its last candle at the session boundary. Unavailable extended-hours volume remains a gap, and observed counter deltas retain separate provenance. Replay shows extended-hours candles at the recorded receipt cutoff. Daily and weekly bars use regular-session trades. [Nasdaq session hours](https://www.nasdaq.com/market-activity/stock-market-holiday-schedule) · [Early-close session schedule](https://www.nasdaqtrader.com/TraderNews.aspx?id=UTP2026-34)

The desktop and mobile intraday chart draws a dotted separator in the price
and volume panes when a candle starts a new Eastern date. The separator is
centered on the first plotted candle, including premarket when available.
The earliest loaded candle needs a preceding candle to establish a date change.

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
