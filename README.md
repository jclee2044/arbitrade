# arbitrade

A personal trading workstation with a Vue frontend, a Python/FastAPI backend, and SQLite market and simulation records. The chart, indicators, AI analysis, and simulated account share the same candle context.

In **Live → AI**, follow a breakout-retest discussion with “A notification.” Choose a push when the zone holds at the close or after a stronger-volume reclaim. For example, “Notify me when LAES trades into $3.00–$3.10 and the daily close is at least $3.00. Record whether pullback volume was lighter than breakout volume.” Review the proposed criteria and tap **Enable retest alert**. The server monitors the rule. In the mobile chart bell, open **Custom** and tap its row to inspect progress, see the volume comparison or remove that watch. [Zone-hold example](docs/evidence/retest-alerts/zone-hold.png)

Search the [swing chart-review knowledge base](docs/swing-knowledge.md) for 33 research lessons from 20 videos, source evidence, risk checks and example chart assessments.

See the [proposed platform and indicator priorities](docs/platform-and-indicator-research.md) for the daily and weekly swing-trading workflow.

In **AI → Chart Evaluator**, try “Show me TTWO’s 30-minute chart with the 200-day SMA and relative strength.” The assistant can choose another ticker or interval itself. Its chart tool sends the resulting picture to the parent assistant for interpretation. The picture includes candles, volume and the requested studies. The SMA uses 200 completed daily closes, and Mansfield relative strength compares the stock with the S&P 100 Equal Weight index. Market Analysis can request the same charts from the selected report’s saved history. The stock previews in the report show price and moving averages. [Example TTWO chart](docs/evidence/chart-inspection/ttwo-price-strength-volume.png)

In **AI → Orchestrator** or **Chart Evaluator**, ask for a specific historical range, such as “Show me IBM daily from July 6 to July 10, 2026,” or request up to 240 candles ending on a chosen date. The lookup uses completed regular-session bars and reports the dates it found. Historical intraday coverage depends on the provider. [Chart chat SmokeTest](docs/verification.md#historical-ai-chart-coverage-on-omarchy)

In **AI → Market Analysis**, expand a ticker to see **New entry** alongside any **Paper** or **Simulated** position. A fresh long requires a weekly breakout, quiet retest or independent daily breakout with market and sector support. **Wait** can mean the stock is too extended to buy while an earlier long still warrants **Hold**. **Sell** identifies a breached protective stop. Positions have no three-month time limit. No order is placed. [Investor rules and replay](docs/weinstein-market-analysis.md#entries-and-exits) · [Full trade charts](.local-releases/20261216-investor/investor-review.pdf)

In new reports, **Watch** can surface a developing base within 10% of resistance. Expand the row to see the dated level. A breakout or retest can keep that level visible for up to four completed weeks from observation. A Watch is never a buy instruction. Within a Long grade, the list prioritizes base breakouts, retests, continuations and then extended entries.

**Sim Hold** includes an unconfirmed dip or a bearish change of character. The hybrid models **Sim Trim ½** once after price loses SMA 20 or 50, both averages fall versus five sessions earlier and price remains below SMA 20 and the broken line. The weekly stop and 200-day safeguard protect the rest. A confirmed recovery can show **Sim Buy back** for the existing position and **Wait** for a new purchase at the same time. The next open must stay in range. Use only the simulated sale proceeds. Paper positions change only through recorded trades.

A weak signal candle or falling swing structure can change Long to **Long***. Expand the card to see the reason and any distinct older resistance. This remains a research grade. See the [20-page chart review](.local-releases/20261218-hybrid/output/pdf/Arbitrade-hybrid-review.pdf), [interactive trades](.local-releases/20261218-hybrid/review.html) and [checks](docs/verification.md#hybrid-sales-and-confirmed-repurchases).

When an SMA alert appears, expand the position or ask about it in report chat. A new report compares the last completed weekly close with the 30-week average, its four-week change and 13-week relative strength versus SPY. The dated comparison helps distinguish a short-term warning from a weakening weekly trend. The protective stop still controls the simulated sale. [Compare partial sales on 75 charts](.local-releases/20261217-partial-exits/review.html) · [See 20 advances and six date checks](.local-releases/20261217-partial-exits/runs.html)

An expanded **Profit review** records an unusually fast rise far above the 30-week average. A rapid advance alone leaves the trader and weekly stops in force. [How the app identifies a rapid rise](docs/weinstein-market-analysis.md#optional-profit-review)

Expand a **Long**, `Long*` or **Watch** in a fresh Market Analysis report to compare the stock with its sector and that sector with SPY. Both percentages measure the change in a price ratio over the same 13 completed weeks. The date is the last weekly close. This adds context without changing the badge, stop or decision. [Explore 50 historical charts](.local-releases/20261217-group-participation/review.html).

After a 52-week breakout earns **Watch**, expand the ticker in a fresh Market Analysis report to see whether the old resistance held on a return. The report and direct chat compare the latest completed session’s volume with the breakout and the prior five sessions. A close back below the level ends this check. [Compare the exits, retests and 20 largest rises](.local-releases/20261217-reentry-check/review.html) · [Review the replay checks](docs/verification.md#revisiting-breakouts-and-protecting-the-largest-gains)

A strong breakout above a 52-week high can show **Watch** even if both the weekly and 50-day stops exceed the 15% risk limit. Expand the card for the retest level and both risk estimates. This flag does not open a position. [Explore the 61 updated charts](.local-releases/20261217-alignment/review.html) · [Read the entry and exit audit](docs/verification.md#distant-stops-and-a-retest-after-a-year-high)

New reports check for an established base after weakness or a consolidation near a rising 30-week average. A **Watch** means wait for confirmation. New reports can point out an intact range before breakout volume arrives. A Watch adds no order or position. A close above the 60-session high now earns Watch when only daily volume falls short. A weekly Long that remains in range names its original breakout date. Expanded reports and direct chat can compare relative strength against SPY at the prior high and the breakout. They can also show when a high is too recent for a separate continuation or when a close cleared the older resistance but fell short of the previous day’s high. [Review the failed breakouts, 50-day stops and Micron exits](.local-releases/20261217-base-reset/review.html) · [82 printable charts](.local-releases/20261217-base-reset/charts.pdf) [Compare the original rules, tighter stops and the 20 largest advances](.local-releases/20261217-fresh-ranges/review.html) · [60 printable charts](.local-releases/20261217-fresh-ranges/charts.pdf) [Compare stop distances, entry timing and the 20 largest waves](.local-releases/20261217-entry-timing/review.html) · [106 charts in PDF](.local-releases/20261217-entry-timing/charts.pdf) A close through a much older high can now flag a quiet retest at the level already cleared. [Compare the 119 charts and dated app decisions](.local-releases/20261217-stage-review/review.html) · [PDF](.local-releases/20261217-stage-review/charts.pdf) [Compare the dated charts and stops](.local-releases/20261217-pivot-plans/review.html) · [PDF](.local-releases/20261217-pivot-plans/charts.pdf) A close crossing below the 20-day SMA or a bearish 20/50 or 50/100 daily SMA cross on an existing long shows **Sim alert** or **Paper alert**. Open the card to see the trader warning and the protective stop that still governs Hold. A stop breach takes priority. No fill is assumed from the alert. [Compare the 77 charts and portfolio results](.local-releases/20261217-early-moves/review.html) · [Printable report](.local-releases/20261217-early-moves/charts.pdf) [Latest entry and exit tests](docs/verification.md#daily-continuations-and-shorter-exits)

The weekly breakout screen checks the close against the breakout level and its 5% upper limit. Long volume can qualify on a one-week surge or a three- or four-week buildup followed by a further rise on the breakout. [Review 61 dated charts and the stop tests](.local-releases/20261217-group-audit/review.html) · [PDF](.local-releases/20261217-group-audit/charts.pdf) Ticker write-ups use the saved daily and weekly readings, identify unavailable averages, and date earlier breakouts or breakdowns separately from the current decision. [Market Analysis rules and sector defaults](docs/weinstein-market-analysis.md#how-ticker-explanations-use-the-cutoff-data)

**AI → Market Analysis** starts with ten [long watchlist](docs/weinstein-market-analysis.md#long-watchlist-priority) rows. Tap a row for the reason and stop, or its ticker to open the chart. **Watch** is a developing setup. **Long** and **Long\*** are eligible within the stated range. The asterisk flags a caveat such as an extended advance, concentrated volume or a sector lagging SPY. Gold requires a fresh, confirmed base and sector leadership. It describes the setup rather than predicting a win rate. The first completed hour can provide price context. [Entry tests and limitations](.local-releases/20261218-stage2/entry/notes.md)

If a breakout still shows **Wait**, expand the row. New reports distinguish the prior weekly close from a later daily break and show when only the intraday high cleared resistance. If the daily close clears resistance within the entry band, a Wait can also explain the prior range and how far away weekly support is. [Inspect 34 charts and their replayed decisions](.local-releases/20261217-entry-audit/review.html)

**Market Analysis → Settings** lists tickers alphabetically by stock symbol, including entries with a sector ETF override such as `TGT/XLP`.

## Mobile workspace

The browser tab reads **arbitrade**. The installed app uses **Arbitrade** as its notification source and pairs a lowercase i with the blue diamond on the Home Screen icon.

At 700 px wide and below, use Watchlist, Chart, AI, and Backtest along the bottom. Trade on the chart opens the paper account in a charcoal sheet. AI shows the latest Live market report, Desk Assistant and tools for the current chart. Backtest opens four-week setup outcomes across the stock roster.

In Watchlist News, Market Analysis, and agent chats, press and hold a word, adjust the selection handles, then choose **Copy**. On desktop, drag across any passage and press **Ctrl+C** or **⌘C**.

The bottom highlight slides between tabs, and the incoming screen slides and fades into place. With reduced motion enabled, the switch is immediate. The AI screen has an animated blue gemstone background behind the cream market and assistant cards. [Omarchy rollout verification](docs/verification.md#mobile-transitions-rollout-on-omarchy).

On a Live chart, tap the bell to choose **Closes above**, **Closes below**, or an **MA cross** above, below or in either direction. You can edit as soon as the popover opens. Saved rules load in the background and preserve your edits. The selector starts on the current chart interval. Use `1m`, `5m`, `15m`, `30m`, `1hr`, `D`, or `W` to view and edit alerts for that ticker while the chart stays on its current interval. A dot marks each interval with an enabled rule. Omarchy watches confirmed regular-session candles and sends each enabled rule once. Open the bell again to edit, clear or rearm it. A price notification titles the alert with the ticker and gives the saved level in the body, for example `TTWO` and `Closed above $245.00`. Tap the notification to open its chart and interval.

On iPhone, open the private HTTPS dashboard through the Home Screen app and allow notifications when you first tap **Save alerts**. Omarchy continues to check while the app is closed. Its alert database retains the rules and the push identity across service restarts. Run `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_alerts_smoke` to exercise the layout, rule persistence and service-worker notification with disposable services and controlled closes.

For scheduled stock setups, open **AI → Market Analysis → Settings → Strong setup alerts** and select **Enable on this device**. The scheduled report must have a checked Long, a confirmed weekly breakout with volume, favorable market and sector trends, improving relative strength against both SPY and the sector, and a cutoff price still in range. A tracked alert includes the original pivot and structural invalidation level and fires once per ticker and breakout. Tap it to open the saved report and expand the ticker. [Market Analysis methodology](docs/weinstein-market-analysis.md)

On the mobile Chart tab, pinch with fingers stacked to scale prices or side by side to scale time. Horizontal zoom keeps the center of the plot fixed, including at the latest candle. Hold one finger in place and move the other to zoom around the time under the stationary finger. If one finger lifts first, the chart holds its position until both fingers are up. Swipe sideways with two fingers together to pan through time. Tap a bottom tab or swipe horizontally along the bar and release on a destination. Upward and diagonal swipes keep the current page. The mobile moving-average layout starts with the 200-day SMA on the daily chart. Added or removed presets carry across tickers in Live and Replay. Plotted indicator labels occupy one horizontally scrollable row. Indicators, Draw and Trade slide up from the bottom. Drag down slowly from anywhere in the upper half of the screen to lower the sheet. Release to keep its position, or flick down to close it. The handle also moves the sheet up or down. Below the midpoint, scroll the sheet contents as usual. Tap the handle or the dimmed chart to dismiss it. To remove a drawing, tap it, hold it, then tap **Delete drawing**. Touch drags on the volume bars and their right axis scale volume vertically. Drag one finger across the candlestick plot to pan. Hold a finger still for half a second to see the candle’s open, high, low and close. Then drag to inspect nearby candles and lift to select the last candle shown. A quick tap selects a candle without opening the bubble. The candle bubble uses the candles under its own width. It prefers below those candles when your finger is above their midpoint. When your finger is below it, the bubble clears 90% of their highs and can move up or down as you drag across the chart. For exact coordinates, double-tap and keep your finger down on the second tap. The crosshair appears immediately and follows your finger as you drag. The bubble shows Eastern time to the minute and price to the nearest cent at the crosshair. Lift to dismiss it. Drag across the timeframe row and release to load the highlighted interval. Pull down from the emerald masthead to slide the workspace down and reveal the segmented refresh wheel above the logo. You can start from the masthead even after scrolling the Watchlist. The bottom navigation stays fixed as the chart and controls slide beneath it. The chart keeps its height and the area above the masthead stays emerald. Release after a full pull to refresh or release a short pull to slide back. The app checks for a new version and reloads itself when one is available. Otherwise the wheel stays in place while the chart reconnects and fades as the masthead settles. Start another pull on the emerald strip while it settles. Pull-to-refresh also works from expanded Desk Assistant, and the wheel is bundled with the dashboard. [Mobile refresh SmokeTest](docs/verification.md#intermittent-mobile-pull-to-refresh-on-omarchy) Browser reloads and masthead refreshes restore the selected bottom tab in the same browser tab. Reloading clears session-only drawings.

The phone navigation highlight appears directly on the selected tab as you tap or drag across the row. The mobile Watchlist opens directly to the Market section. Its tables show the desktop fields in order: price or index level, change since open, change since previous close, volume, and RVOL. Wide rows scroll horizontally inside the table.

The AI overview uses the same native vertical scrolling as Watchlist. Swipe from a card to scroll the workspace when the cards extend below the screen. An overview that fits stays in place. [Mobile AI scroll verification](docs/verification.md#mobile-ai-touch-scrolling-on-omarchy)

On Chart, swipe right from the left edge to open Watchlist, or swipe left from the right edge to open AI. Swipe left from the right edge of Watchlist to reopen the current chart. On AI, swipe right from the left edge to open Chart, or swipe left from the right edge to open Backtest. On Backtest, swipe right from the left edge to return to AI. Start between the masthead and bottom navigation and release to switch. The outgoing and incoming workspaces slide together in the swipe direction in browsers that support view transitions. Reduce Motion switches immediately. From the Market Analysis report, swipe right from the left edge and release to return to the AI tab. You can also tap **Back to AI** or **AI** in the bottom navigation. Run `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.market_analysis_smoke` to check report navigation and the Watchlist gesture in Chromium.

The mobile Trade sheet opens at the top and keeps the Paper trading title centered below the drag handle as the account scrolls.

On the mobile Live chart, double-tap the candlesticks to focus the **Ticker** field and select the whole symbol. Type the replacement, then tap **Go** or tap elsewhere on the dashboard to apply it and dismiss the keyboard. Keep your finger down on the second tap to inspect exact time and price.

Run the isolated workspace SmokeTest with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.mobile_smoke`. It checks that the chart omits the TradingView logo on both layouts and after resizing to desktop, and opens the text credit in **Indicators → Feed details**. It also checks the initial 200-day SMA on both layouts, desktop ticker submission and focus, desktop preset persistence, Chart, AI and Backtest edge swipes and their slide animations, and bottom navigation motion and alignment, including switches from scrolled screens and reduced motion. It checks bottom tab spacing at several phone safe-area sizes, sheet resizing and dismissal, the Trade heading and tab restoration after a browser reload, a workspace refresh and a simulated app update.

## Around the desk

Click the arbitrade logo above the Watchlist icon to return to the chart home view.

On desktop, soft ocean-blue gemstone cuts with sky highlights fill the AI frame from the emerald tab strip to the bottom, including in Skills and expanded Desk Assistant. Market Analysis and the Watchlist News reader reveal more of the same pattern at a fixed scale as their panels open. The facets have antialiased edges and hold still when reduced motion is enabled. The report opens directly below the Warm parchment masthead with a full-width sky-blue header. The report body scrolls between the header and the anchored chat, and the scroll thumb appears on hover beside the resize edge. Run `/usr/bin/python -m scripts.watchlist_news_smoke --facets` to check both expanded backgrounds and the phone views. [Omarchy background verification](docs/verification.md#soft-blue-cuts-on-desktop-and-mobile).

On phones, the same blue facets fade in behind the AI cards and carry through to Market Analysis and its settings. Broad clouds of color follow the moving cuts. Stronger accents fade across roughly 5–30% of the scene, and the surrounding blues range evenly from medium ocean blue to pale sky blue. In Market Analysis, the sky-blue title band stays directly beneath the masthead. The report scrolls between that band and the docked Ask anything frame. Run `/usr/bin/python -m scripts.market_analysis_smoke --mobile-layout` to check the mobile layout and palette in Chromium. The AI tab stays in place when its cards fit and scrolls when the content needs more room. The background holds still with reduced motion and returns when a pull-to-refresh restores the AI tab.

On phones, Watchlist, Chart, AI and Backtest slide in tab order when tapped or reached by an edge swipe. Market Analysis and Skills slide in from the right and reverse when you go back. Desktop Market Analysis slides open from the rail and returns to it, while Skills slides within the AI rail. Reduced motion switches pages immediately. Run `/usr/bin/python -m scripts.market_analysis_smoke --page-motion` to check the transitions in Chromium.

On phones, the AI tab keeps the masthead in place when the Desk Assistant keyboard opens. The compact chat stays between Market Analysis and Skills. If the keyboard covers the composer, AI home scrolls just enough to reveal it. Dismissing the keyboard or tapping Back in full chat smoothly restores the previous AI home position and preserves the draft and conversation. The moving diamond facets and color pockets fill the viewport behind the cards and continue below them and behind the keyboard toolbar. Reduced motion restores the scroll immediately and holds the facets still. Each bottom tab remembers its own scroll position. [Mobile keyboard SmokeTest](docs/verification.md#mobile-ai-scroll-return-and-viewport-background)

In Chart Evaluator chat, open **Tools and results** above an assistant reply to see the chart snapshot, returned decision and tool details for that turn.

On the mobile AI tab, switching among **Chart Evaluator**, **Company Reporter** and **Trade Strategist** keeps the chat in its current size. Trade Strategist leaves the chart-label row blank while preserving its height. Each agent keeps its own draft and conversation. Send a message or tap the gem to open the transcript from the compact card.

- **Chart** opens the last Live ticker selected in this browser, with AAPL as the first-visit default. In Live mode, enter a ticker to the left of the instrument name and press Enter or click outside the field to load its chart. Enter exits the ticker field. On mobile, the keyboard’s Go action applies the ticker and dismisses the keyboard so the chart, Indicators, Draw and Trade are back in view. The field fits five capital letters, keeps only A–Z and converts them to uppercase. The field turns off keyboard autocorrect. Submitting an empty field restores the current ticker. Press `/` to focus the ticker field and select its contents. Click or tap the ticker field to select the whole symbol for replacement. The app includes names for all watchlist instruments and chart-only entries such as TTWO. FastAPI checks the U.S. exchange listing directories for other exact symbols, with Yahoo Finance as a fallback. If that lookup fails temporarily, the browser retries while the chart stays usable. Hover for OHLC and reported volume. Click a candle to select it for review. The chart fills the screen below the timeframe controls. Open **Feed details** at the bottom of **Indicators** for source timestamps, status, age and the connection check.
- **Watchlist** is the leftmost eye tab. Click the arrow or any sector metric to show or hide its stocks. The Sector table covers Tech/AI, Industrials, Financials and Healthcare. Use the plus or minus button in the top-right corner of the Sector frame to expand or collapse all four groups. Existing rows keep their quotes while the new subscription connects. Pending rows show no price-status pill. Select a stock, index or ETF to load it in the main chart. Sector names open the fund’s weekly chart with a 30-week average and relative strength against the S&P 500. The visible Watchlist subscribes to its current roster and receives changed rows from FastAPI. It reconnects from a full snapshot after a sequence gap and can fall back to HTTP. Prices, session returns, trading volume and return colors follow incoming quotes. Completed five-minute bars supply fallback quotes. RVOL compares cumulative volume through the same time in the ten most recent prior sessions with complete volume. It skips windows cut short by early closes or gaps in Yahoo data and shows a dash when fewer than ten complete windows are available in the one-month download. **Close** marks a regular-session closing price from Yahoo’s daily data. Row labels also identify prior, delayed, disconnected and unknown prices. Hover the price, volume and RVOL cells for their separate source times. A temporary refresh failure preserves the last received quotes. Dashes indicate unavailable data. Replay hides current quotes. [Roster](docs/watchlist-roster.md) · [Company chart](docs/watchlist-company-chart.md) · [Desktop screenshot](docs/screenshots/watchlist/desktop.png).
- **Indicators** in the emerald sidebar has a **Moving Averages** grid for SMA and EMA. On desktop and mobile, only the 200-day SMA starts enabled by default. Toggle 10, 20, 30, 50, 100 or 200 candles independently for 1m, 5m, 15m, 1hr, 1D and 1W. SMA uses solid royal blue and EMA uses dashed amber. Shorter lookbacks are lighter and thinner, from 0.5 px at 10 periods to 2 px at 200. The chart legend uses rising diagonal swatches that match the plotted colors, widths and dash patterns. On phones the legend scrolls horizontally as needed. Selections stay on the chart when its timeframe changes. Lines start once the source interval has enough completed candles. Selected buttons have a checkmark and a border matching the chart line. Desktop selections are saved per symbol. Mobile selections carry across symbols.
- **Smart Money Concepts** in Indicators turns on swing points, BOS and CHoCH. Swing labels sit above highs or below lows. BOS and CHoCH labels sit at the center of their visible break lines. **Overlays and recent signals** lets you choose which marks are visible and select a signal to inspect its confirming candle. [Calculation and browser check](docs/chart-indicators.md#market-structure)
- **Relative Strength**, under **Indicators → Smart Money Concepts**, opens a Mansfield-style curve and percentage scale between price and volume. On desktop, both toggles share the moving average presets’ mint fill at rest. Drag within the panel vertically on a phone to scale around zero. Drag either divider to resize neighboring panes. [Benchmark and calculation](docs/chart-indicators.md#relative-strength)
- **Confirmed crossovers** starts collapsed below Moving Averages in Indicators. Expand it to plot the strategy pair and see confirmed SMA crossovers newest first. Choose one to select its candle. **Crossover windows** sets the pair, initially 20 and 50. Closing the disclosure restores your selected overlays.
- **Drawing Tools**, the pencil between Indicators and AI, has icon rows for Trend Line, Zigzag, Freehand and Eraser. Select **Zigzag** and click or tap each point. The second point draws the first segment, and each additional point extends it. On mobile, drag your thumb to draw straight segments that add corners at clear changes in direction. Lift and drag again to continue the same zigzag. Press Enter or Escape to finish, or tap the active Zigzag button again in Draw on mobile. One undo removes the whole zigzag. Click a finished Freehand or Zigzag stroke to select it. Drag the selected stroke to move it, or press Delete or Backspace to remove it. On phones, tap to select, then drag to move or hold to open Delete drawing. After drawing a trend line, click it to show two handles, then drag either handle to adjust that endpoint. Under **Overlays**, select **Fibonacci Retracement**, then drag from the start of a price swing to its end. The chart previews six shaded bands with percentage and price labels. The swing end is 0% and the start is 100%. For risk/reward, select 1:2, 1:3, or 1:4 and drag between opposite corners to size the box. Click either overlay to show its four corner handles. Drag a corner to resize the overlay, drag the filled area to move it, or press Delete or Backspace to remove the selected overlay. Risk/Reward keeps the chosen ratio and also offers handles for width and for resizing around the entry price. Select Eraser, then press and drag across drawings to remove them. Press Escape to exit Eraser. If a sweep is still in progress, Escape restores the drawings from that sweep. One undo restores the drawings removed by a single completed sweep. Command-Z on Mac or Ctrl-Z on Windows and Linux undoes the latest drawing, move, resize, or erasure. Drawings stay with their symbol, timeframe, and mode until page reload.
- **Drawing Tools → Overlays → Extended Hours Shading** highlights actual premarket and after-hours candles with yellow backgrounds behind the price and volume charts. The mobile chart uses stronger shades for both sessions. The price chart labels each region Pre or Post when space permits. Choose an intraday interval from **1m** through **1hr**. Live uses recent Yahoo extended-hours history and stored quotes when available. Replay uses only receipts revealed so far. Daily and weekly candles use regular-session trades. When the most recent Yahoo daily row has a blank close, the dashboard can fill it with the same response’s regular-market price timestamped at the exchange close.
- On desktop, enabled buttons in **Indicators** and **Drawing Tools** share the same mint hover highlight.
- On desktop and mobile intraday charts, a vertical dotted line runs through the first plotted candle of each new Eastern trading day, including premarket when available.
- **AI**, the blue diamond in the sidebar, opens the Live market summary, the agent chat and Skills. The Market Analysis card shows the full summary paragraph. Open the card for the ticker breakdown, settings and report chat. In **Chart Evaluator**, send `/assess-chart` to assess the visible chart. The outcome and evidence appear in the reply, with audit details under **Tools and results**. Captures are saved without an on-page screenshot. The waveform in Desk Assistant starts a voice conversation about the current chart.
- **Backtest → Setup outcomes** compares each qualifying weekly breakout with SPY from the next week’s open through the fourth week’s close. Choose all stocks, a ticker, or **Use chart ticker**. **Compare filters** shows how many signals gained or beat SPY at each stage. Tap a signal to see its setup, then **Reveal next 4 weeks** to see the return, downside and pivot breach.
- Choose **Daily 20/50** to compare independent $1,000 accounts and inspect a ticker’s baseline, SMA 200 and EMA 200 entry filters, simulated fills and drawdown. Each study uses at most 30 calendar months, including warm-up. **Method & coverage** explains the data requirements.
- In a saved Market Analysis report, including one opened from a strong setup alert, choose **Backtest this ticker** to carry its ticker and cutoff into Backtest. **Use latest** returns to current results. Run the disposable browser and database check with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.backtest_smoke`. [Release verification](docs/verification.md#bounded-backtest-on-omarchy)

- **Trade**, the emerald button at the top right, toggles an inset parchment paper account card with a maroon top rule. Closing it expands the desktop chart. Use **Orders** to buy, sell, or close the selected U.S. stock. **Open positions** shows holdings and valuations across tickers in the same paper account. **Automation** contains the bot controls and its decision history. While automation runs, **Stop automation** is also available in the header.

The main chart is 20% taller across desktop and phone layouts. Timeframe controls
sit directly below the instrument heading; the separate last-price/change row is removed.

All four tabs share the same sidebar width. Scroll over the green sidebar to move through its controls while the tab bar stays in place. Use the green edge handle to collapse the sidebar to a 4.6 px strip or open it again. The menus slide horizontally beneath the fixed icons. A thin underline identifies the selected tab. Panel transitions honor the device’s reduced-motion setting. On phones the sidebar starts collapsed and Trade opens a drawer beneath the header. [AI and paper trading](docs/screenshots/chart-trade/ai-and-paper.png) · [Expanded chart](docs/screenshots/chart-trade/expanded-chart.png).

**Starred** appears between Market and Sector on desktop and phone. Select a row to open its chart. To remove the ticker from Starred, tap or click the filled star in the chart header and confirm. Select an empty chart star to add the ticker. The private Omarchy dashboard saves one shared Starred list and refreshes it on open, on focus, and every five seconds in visible tabs. Open or reload the dashboard in each browser where you previously starred tickers to merge them into the shared list. In Live mode, Starred requests the price, change from the open, change from the prior close, volume and relative volume for each saved ticker. A dash indicates data is unavailable. After hours, the price can come from the last completed regular-session bar or the previous session if the official close is missing. RVOL compares volume through the same point in ten prior sessions that reached that time.

In the Watchlist Sector header, outward chevrons open all sectors and inward chevrons close them on desktop and phone. Run the repeatable watchlist browser check with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.watchlist_smoke`. It starts and stops isolated services and checks Starred, the sector toggle, chart selection, quote calculations, weekly studies and phone layout with disposable data. To check chart-only star removal on the deployed frontend with disposable favorites, run `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.watchlist_smoke --starred-release frontend/dist`.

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
below the title while Vue loads the initial data. One line reads **Testing today’s alpha…**.
The opening screen stays up for at least two seconds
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
and upstream feed status separately from the browser connection. The chart’s
hover card shows the candle’s time, OHLC and available volume. Unavailable volume
leaves a gap in the histogram.

Replay uses its saved-symbol selector and restores the active Live ticker when
returning to Live mode. Manual orders use the selected ticker's recorded USD
stock quotes and completed one-minute candles for fills and P&L. Backtest has a separate ticker selector. Changing the chart symbol stops active
paper automation, consistent with changing its timeframe or mode.

Volume from saved streaming quotes is the observed change in Yahoo's cumulative
day counter. Increasing updates sharing a source timestamp are accepted in
receipt order; resets, decreases and missing baselines remain unavailable.
The hover card labels this as **Observed volume**. Downloaded Yahoo bar volume is a separate
measurement; when fresh quotes revise a cached intraday bar, the observed delta
replaces its volume without adding the two. See volume evidence.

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
from Yahoo. Daily bars also supply weekly chart candles. The first and last weeks can be partial. Daily downloads
keep usable candles when Yahoo omits an open,
high, low or close for a session. That session remains a gap in the download.
The five intraday charts use unadjusted Yahoo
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
selection and outage behavior in Chromium, checks the cache, and cleans up. It
also opens AAP through ticker entry and checks the available daily candles when
the provider omits one close.
Repeat the isolated history UI check with
`PYTHONPATH=backend/.packages /usr/bin/python -m scripts.history_smoke`.
It verifies the daily startup chart and 30-minute interval retention when
switching tickers through the chart header and Watchlist.

### Chart storage and latency

The [November 26 retrieval audit and execution plan](docs/watchlist-latency-plan.md) measures first load, accepted watchlist ticks, repeat chart visits and recovery from saved market data. The [benchmark instructions](scripts/retrieval_benchmark/README.md) describe how to repeat the comparison on Omarchy.

Recent Live charts retain their viewport, candles and studies within a six-view, 24,000-row limit. Returning to a chart shows a dated preview until the server verifies its revision. Decisions and captures wait for verification. Weekly sector charts refetch their independent benchmark. Run the isolated recovery checks with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_benchmark --verify-cache` and `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.watchlist_smoke --stage stream`. [Measured before and after](docs/evidence/retrieval-latency-2026-11-26/execution-summary.md)

The chart initially receives up to 256 candles. Daily and weekly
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
cutoff. Backtest stores bounded daily bars and precalculated strategy results in `observations.backtest.sqlite3` beside the recorder. Its historical AAPL research fixture remains available for verification.

To archive a completed UTC day of observed minutes, use the approved
locally installed PyArrow dependency from `backend/requirements-parquet.txt` and run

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

The efficiency audit records processing benchmarks, desktop and phone comparisons, and the private release checks. [Audit and measured results](docs/verification.md#dashboard-efficiency-audit-on-omarchy)

Run `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.indicator_benchmark` to measure how much time the history handler and its indicator calculations take on five fixed trading sessions. The benchmark reports candle sort counts and a digest of the full chart response. [Before and after timings](docs/verification.md#shared-candle-preparation)

Current offline workstation SmokeTest (free ports 18000/15173):

```bash
./scripts/smoke-test
```

Starts FastAPI/Vue and real Chromium, opens recorded replay, selects an EMA preset and inspects a confirmed crossover,
checks that the AI tab shows Desk Assistant without a standalone assessment frame, then runs reviewed paper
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

To check mobile hold timing, panning and bubble placement with disposable services, run the touch SmokeTest.

```bash
/usr/bin/python -c "from pathlib import Path; from scripts.history_smoke import verify; verify(Path('/tmp/arbitrade-touch-smoke'), driver='scripts/touch_crosshair_smoke.mjs', ports=(18533, 15533))"
```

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

## Decision API chart assessment

Send `/assess-chart` from Chart Evaluator. With AAPL open, expand the chat to select **Chart image** or one of the daily strategies under **Assessment mode**. Vue captures the actual visible chart,
including its volume pane and displayed indicators. FastAPI sends the PNG,
capture metadata, a note about candle and source limits, and the choice question
to OpenAI. The metadata covers the ticker, interval, capture and candle timestamps,
visible-candle count, receipt and source times, freshness and volume status.
Weekly captures include the last two visible bars with their prior ranges and volume comparisons. Dated wave and retest questions can use up to 52 visible weekly bars. Chart Evaluator can also estimate price and participation from older Arbitrade weekly PNGs when their axes and candle layout can be verified.
The model assesses the actual setup at the capture time and chooses **long**,
**short**, or **wait**. A forming candle or incomplete indicator warm-up is
allowed. The prompt asks for **wait** on stale or unclear evidence. An API error
is shown as an error. The chart question uses the shared Weinstein, O’Neil,
Grimes, McDowell and swing-lesson guidance wherever the captured evidence supports
it. Market Analysis adds measured weekly market and sector context.

The image, context, question and answer are saved; optional probabilities are
available under **Tools and results**. The disclosure shows the choice, status, freshness and volume availability. The skill is read-only.

Put `OPENAI_API_KEY=your_actual_key` in the repository-root `.env` (beside `frontend/`
and `backend/`), using `.env.example` as a template, and restart FastAPI. Process
settings take precedence, then root `.env`, then legacy `backend/.env` fallback.
Both private locations are ignored by Git. Never put credentials in frontend code.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.classroom_smoke --output /tmp/arbitrade-classroom-results
```

This command starts disposable services, exercises Chromium, checks the actual
provider payload and stored capture/result, verifies unchanged paper records and
cleans up. It uses controlled responses and makes no live model request.
See [chart assessment implementation](docs/chart-image-decisions.md).

The same guidance is used for the historical AAPL assessment API, the paper analyst and
reviewer, Desk Assistant text and voice, and Market Analysis reports and chat.
It helps interpret the evidence available to each request. The configured
simulation rules and backend checks still determine order eligibility.
See [what the four books contribute](docs/platform-and-indicator-research.md#what-the-four-books-contribute).

The [four-book chart audit](docs/chart-evaluator-audit.md) compares real Chart Evaluator and Market Analysis replies with independently labeled synthetic charts. Its [latest results](docs/chart-evaluator-audit.md#resolving-the-remaining-misses) include original-PNG controls, dated verdicts, new scenarios, remaining limits and an offline scoring command.

### Market analysis

When OpenAI reports an API billing limit, chat and voice show **OpenAI API limit reached** with a **Replenish API credits** link. The AI tab and report show the same notice when the limit interrupts Market Analysis. Use **Buy credits** or **Add to credit balance** for your API organization. [OpenAI API billing](https://platform.openai.com/settings/organization/billing/overview)

Run `/usr/bin/python -m scripts.api_billing_smoke` to check the notice, billing link, and chat recovery against disposable services in desktop and mobile Chromium.

In Live mode, the card at the top of **AI** shows the latest recommendation, run time and summary paragraph. It adds up to three checked long setups that are still in range and one alert if the latest completed close in the report confirmed a new setup, held a retest or crossed back through a tracked pivot. Select an underlined ticker to open its Live chart at the current timeframe. Select the setup or alert description to expand that ticker in the saved report. On desktop, the panel initially opens to 70% of the window. Drag the outer right edge, just past the scrollbar, to set the width for future visits in this browser. Hover over the scroll thumb to reveal it. The green tab strip extends with the panel and its controls fade into the report header. The report body shares the AI tab’s background, scrolls independently and keeps the chart visible on the right. On a phone, tap the card to open the full-screen report. **Back to AI** returns to the card and your current chat. On desktop, **Escape** also goes back. The report opens with
an overall recommendation, a market summary of up to three short sentences and session breadth across the
watched tickers. Each ranked row shows the decision’s daily price-and-volume chart, with up to 60 completed sessions. Expand the row and use the selector centered below the chart. Tap **D** for daily or **W** for weekly. Sky blue marks the selected timeframe. Swipe left across the chart to see weekly, or right to return to daily. The weekly view contains up to 26 completed weeks. Both charts use the Live chart’s solid 50-day and 200-day SMAs, sampled at each candle close. The darker, thicker line is the 200-day SMA. Between price and volume, Mansfield relative strength compares the ticker with the S&P 100 Equal Weight index. The SMAs and the relative-strength line use antialiasing to draw small changes at their measured values. The desktop rows also show the sector ETF, session move, 13-week strength versus SPY, weekly volume versus its prior four-week average, breakout level, and where the last completed daily close sits relative to the SMAs. Select the row
to open its findings, or select its underlined ticker to open the Live chart. On desktop the thumbnail slides down and left, expanding to 45% of the detail area,
with the ticker paragraph beside it and the decision, indicators and checks below.
New market overviews lead with the qualifying long setup and its level, or the main reason to wait. The next lines give the timestamped SPY quote, session breadth, count of incomplete weekly screens when applicable, and dated weekly benchmark comparison. The session line appears as soon as the report data is available, including while the model works or if it is unavailable.
On phones the expanded chart uses the row width. The image’s accessible description includes its candle count and final session date. The price and daily indicators come from the saved report cutoff and show their own dates. Closing the row returns the chart to its thumbnail. The chart follows a horizontal drag and slides into place on release. Vertical swipes scroll the report. Reduced motion makes the final switch immediate. Run `PYTHONPATH=backend/.packages PYTHON_DOTENV_DISABLED=1 /usr/bin/python -m scripts.market_analysis_smoke --book-entries` to check touch and keyboard switching in Chromium.
**Ask about this report** stays at the bottom. Its desktop frame matches the Warm parchment masthead, and the rounded **Ask anything…** field uses the same paper-plane Send control as Desk Assistant. Drag the frame’s top edge to set the reply height, or use the caret to slide the conversation open or closed. Ask about a ticker, compare
findings or ask a follow-up. Replies use the saved cutoff and the agent’s findings.
A new report starts a new conversation.
Back, Settings, the reply caret and Send stay borderless and still on hover. Keyboard focus tints the icon buttons and underlines Send.
The report, Settings and Strong setup alerts headings can receive focus without drawing a border.
Market Analysis checks new long entries and manages the stop on an open long separately. When neither a daily or weekly breakout nor a quiet retest passes the entry and risk checks, it saves Wait and the measured reason locally. Every setup that can still qualify goes to the same model with its daily and weekly charts. The overview uses one compact finding per ticker and can inspect an additional chart when it could change the recommendation. The five-session intraday archive makes those charts available on demand. Archiving and calculating the indicators use no model calls.
Open a ticker row to see its entry verdict and the deciding chart evidence at the report cutoff.
Choose **Decision evidence** to see the decision source, final verdict, measured entry condition and weekly breakout checks. Model-reviewed rows also show the agent’s original choice. **View saved inputs** opens the evidence recorded for that decision. Both chart views use the PNGs frozen for that assessment. On older reports, the default view reconstructs the indicators using saved bars. The thumbnail and expanded daily chart use the same default PNG. Switching views reads images from the private dashboard without a model call. Chart images are available for 120 hours from the report cutoff, including archived reports that render images from saved bars. After that, the dashboard deletes the stored images and displays “Chart expired after 5 days.” The report text, decision and candle data remain available.
The on-demand paragraph can add the ticker’s trend, volume or setup details. SPY provides market context.
Reopening the row reuses the paragraph saved for that report, including after a reload.
A row without a generated paragraph identifies the available saved evidence.
The requests use Weinstein’s weekly market, sector and stock review and take
daily trend, comparative strength and volume into account. Summaries can name
stages and chart patterns when the completed bars support them.
Open **Market analysis** and tap the twin arrows beside the settings gear to run a report
through the latest completed five-minute bar available at the request cutoff during the regular session.
The current report stays visible while the new one runs. While busy, the arrows spin quickly and coast to a stop every 1.5 seconds,
like the opening diamond. They stay still with reduced motion. If the run fails, use the same control to retry.
Use the report’s top-right gear to edit up to 50 tickers and their daily run times.
Run times sort from earliest to latest after editing.
To pause automatic reports, turn off **Daily run times** and select **Save**.
While daily runs are off, the saved report stays available from AI for 24 hours.
After that, open the card to refresh or change settings. Turn the schedule back on
and save to resume at the next configured time.
On mobile, **Push notifications** in Market Analysis Settings sends a two-sentence
summary when a scheduled or manual report is ready. The switch applies to this
device. On iPhone, use the Home Screen app and allow notifications when prompted.
Tap the notification to open its saved report.
Run `/usr/bin/python -m scripts.market_analysis_smoke --daily-runs` for the AI-tab
controls and `/usr/bin/python -m scripts.chart_alerts_smoke` for controlled push delivery.

The Watchlist News footer pill uses Azure Swell and dark blue type. The gradient blends from soft blue to pale sky blue
in a continuous 6.4-second left-to-right loop. It stays still when reduced
motion is enabled. Run
`/usr/bin/python -m scripts.watchlist_news_smoke --azure-swell` to check both controls.
Type a ticker and press **Enter** to add a pill. On phones, the ticker frame expands with the available height. Each pill shows the full ticker on one line with its **×** at the end. Use the **×** to remove it,
then choose **Save**. Enter a pair such as `TGT/XLP` to set a sector ETF.
The ticker and schedule panels fit the usual settings on one screen. Long lists
can scroll within their panels while **Cancel** and **Save** stay visible.
Use **Add from watchlist** to include Starred, Sector ETFs, an individual sector,
or Benchmark ETFs. Group additions skip tickers already in the list.
New installations start with 15 tickers and 10 am, 1 pm and 4 pm runs in New York time. Manual runs
use the saved ticker list and leave those scheduled times in place. On closed days the report carries the
latest regular close. The AI reviews bullish and bearish weekly chart structures. [Method and three-iteration evaluation](docs/weinstein-market-analysis.md).

After the first successful load, the AI card and Market Analysis reopen with the
last completed report from this browser. The dashboard checks for newer results
in the background and keeps the saved report visible if that request fails.

Market Analysis uses a sky-blue header with a dark blue title, timestamp and controls across the phone screen and desktop drawer. The Ask anything composer sits in a parchment frame like Watchlist story chat, with equal space above and below it before the keyboard opens. Use the composer to type or start two-way voice about the saved report. The composer stays compact as you type. Sending the first question opens the conversation to about 30% of the tab height. On phones, the composer sits directly above the keyboard while the Arbitrade masthead and Market Analysis header stay in place. On a phone, drag the chat header to resize it. Tap the header or chevron to collapse or reopen it at its last set height. Tapping outside collapses it. On desktop, drag the top edge to resize it. End a voice call to release the microphone and continue with a typed follow-up.

Report chat can call **Company Reporter** for recent headlines, reported results and SEC filings, and **Trade Strategist** for book-based trading methods. It uses saved charts for the report cutoff and dates the separate company lookup. Open **Sources** under a reply or voice transcript for the filing links and strategy citations. For example, ask “Check MSFT’s latest earnings and explain how Weinstein would confirm this breakout.”

Run the isolated browser SmokeTest with `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.market_analysis_smoke`. It checks the anchored report chat and verifies voice and typed follow-ups with disposable data and a controlled provider. Prefix the command with `ARBITRADE_REPORT_VOICE_SMOKE=1` to run the focused report chat check, including specialist calls, visible sources and saved reply scope. Add `--preview` to the SmokeTest command to test the summary cache, background updates, saved report links and Live chart navigation by click, tap and keyboard.

### Compare charts on desktop

In Live, choose **Split view** at the right of the timeframe toolbar. Enter the comparison ticker in the right pane. The timeframe above the tickers applies to both charts. Each pane has its own price scale and visible dates. Pan or zoom over either chart to change that chart, and press `/` to edit the ticker in the pane you last used. Drag the center grip to resize the charts, use its left and right arrow keys, or double-click it for equal widths. Choose **Exit split view** to return to one chart. Phones use a single chart with the timeframe selector below the volume pane.

Run the chart SmokeTest with `npm --prefix frontend run build -- --outDir /tmp/arbitrade-split-chart-build --emptyOutDir && node scripts/split_chart_smoke.mjs /tmp/arbitrade-split-chart-build`.

## Paper decision evidence

The paper analyst and reviewer use frozen candle, indicator and account data. The
[paper decisions API](docs/decisions.md) documents snapshot cutoffs and order sizes.
The [chart evidence](docs/chart-questions.md) and [review rules](docs/agent-review.md)
cover saved images, model answers and eligibility. Open **Trade → Automation**
on the dashboard to inspect reviewed decisions and execution results.

## Apply reviewed paper decisions

Open the live chart for the ticker you want and choose **Trade → Automation → Play**. The panel shows **Starting…**, then reviews the latest closed candle using the account at Start. This first review is read-only. Keep the dashboard open for later candle closes. A reviewed trade on a new candle can fill on the next eligible quote if the account still qualifies. **Stop** cancels pending automation orders. The bot starts stopped after a restart.

An SMA crossover makes a trade eligible for review. An order requires clear chart evidence that agrees with the frozen SMA and a reviewer who affirms the exact buy, sell or close. When the evidence is unclear, **Wait** stays flat and **Hold** keeps existing shares. Both show **No order**. **Skipped** gives the reason when recorded candles, model review or order timing prevent execution.

The three-row outcome table shows the SMA signal, AI decision, execution status and balances. Gray arrows mark filled entries below their candles and exits above. Expand the chevron for the explanation, execution details and saved chart. Ask Desk Assistant about the selected decision or use **Voice** to discuss it. **Decision history** lets you select an earlier record or follow the latest again. On a phone the outcome and conversation share the Trade sheet. [Approval and fill rules](docs/paper-automation.md)

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.automation_smoke --output /tmp/arbitrade-automation-results
```

The controlled browser check covers both waiting and supported trades and compares the account with SQLite. [Wait-policy verification](docs/verification.md#paper-automation-opening-review-and-timeouts-on-omarchy)

## Discuss the chart or a recorded decision by voice

Select the waveform inside the empty message box in **AI → Desk Assistant**. Voice uses the open chart’s ticker, timeframe, visible price range, recent candles and indicator readings at call start. End and start a new call to refresh that snapshot. **Voice** on a paper decision opens chat with that record selected. Use the context selector between calls to return to **Current chart** or choose another decision. Select the square to end the call and **Transcript** for captions. **Mic on** indicates active microphone capture. [Live speech](docs/live-speech.md)

Voice captions start at the first word on phones and desktops, including when you reopen an older voice conversation. On desktop, scroll up to read earlier captions and return to the bottom to follow live speech again. Run `/usr/bin/python -m scripts.desktop_voice_smoke` to check caption spacing, history and desktop scrolling with disposable services and controlled captions.

On phones, **Connected • Mic on** and **Transcript** stay above the conversation. Tap **Transcript** to show or hide captions during the call. It starts collapsed. Scroll up to read earlier messages while the agent speaks. Tap the down arrow at the lower right or scroll to the bottom to follow new captions again. Live and saved voice captions display quoted prices such as **$251.82**. [Mobile voice verification](docs/verification.md#mobile-voice-transcript)

When a spoken turn ends, the browser adds a missing question mark to recognizable English questions, such as “Which stage is TTWO in currently?” Reopened voice conversations use the same display rule. Punctuation adds no API charge. [Question mark verification](docs/verification.md#voice-question-marks)

The Mac browser uses the Mac microphone and speakers even with the backend on
Omarchy. Open the localhost tunnel URL in Safari/Chrome; WebRTC audio connects
directly to OpenAI. No SSH audio forwarding is needed. The key stays on Omarchy.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.voice_smoke --output /tmp/arbitrade-voice-results
```

This browser check uses actual local WebRTC with mocked provider captions and a
synthetic microphone. It verifies chart and saved-decision context, a provider
delegation event, and microphone cleanup. See the [verification record](docs/verification.md#chart-voice-context-on-omarchy) for provider and hardware checks.

## Files and environment

`backend/live.py` owns feed lifecycle, recording and snapshot derivation;
`backend/yahoo_stream.py` reuses yfinance subscription and decoding;
`backend/main.py` supplies HTTP/WebSocket routes. `backend/history.py`,
`candles.py`, `timeframes.py` and `observations.py` provide data rules and storage.
`frontend/src/useMarketChart.js` owns the chart and socket lifecycle. `CandleChart.js` presents the chart, hover card and replay controls.
`chart-data.js` adapts candles and nullable volume. Dashboard timestamps use Eastern time, for example **Dec 8 at 4:02 p.m.**. The four most recent calendar days read **Today**, **Yesterday**, **2 days ago** and **3 days ago**. A standalone label reads “Today at 4:02 p.m.” and a report header reads “As of today at 4:02 p.m.” Dates without a known time show only the day. Select a replay bound to edit its exact timestamp and offset. Run `/usr/bin/python -m scripts.watchlist_news_smoke --display-time` to verify the labels and midnight rollover on desktop and mobile. API timestamps, raw audit payloads and stored records use UTC.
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

Trade, AI and voice transcripts share the same bubble layout and arrival animation. Your messages appear on the right and assistant replies on the left. On desktop and phones, the empty message box shows **Voice** at its right edge. Typing swaps it for **Send** with a 160 ms Soft Pop in the same spot. Both actions use white icons on medium blue. Clearing or sending the draft brings **Voice** back. During a call, that spot holds **End voice**. The desktop Live AI row starts at 34 px and grows for longer messages. With reduced motion enabled, the composer action changes instantly.

On phones, tap the matching blue microphone immediately beside **Voice** or **Send** to dictate. **Send** appears while the mic is listening. Tap it to transcribe, insert the words at the cursor and send the complete message. Tap **Stop dictation** to insert the words and review the draft first. A clip stops after 30 seconds, and leaving the chat releases the microphone. Omarchy transcribes recordings locally with NVIDIA Parakeet TDT 0.6B v3 INT8 through sherpa-onnx. Dictation has no per-use API fee. Run `/usr/bin/python -m scripts.dictation_smoke` to check both mobile send paths, cursor insertion, retry and cleanup against disposable services. [NVIDIA model and CC BY 4.0 license](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) · [Sherpa ONNX conversion](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html)

Typed replies in Desk Assistant and Market Analysis support Markdown lists, bold, italics, inline code and links. The assistants aim for a direct answer in a few short sentences or bullets.

Between regular sessions, Chart Evaluator and chart voice use the visible chart's latest expected candle period. They mention the closure only when it matters to the answer. The chart assessment card uses a short status such as **Regular session closed** or **Older chart**.

Live AI Tools opens with **Orchestrator** selected. Ask a question in your own words. The desk routes chart and volume questions to **Chart Evaluator**, company news and earnings to **Company Reporter**, and trading methods to **Trade Strategist**. Orchestrator gives a short answer by default. Ask for more detail when you want the reasoning. A mixed question gets one answer. Expand **Worked for …** above a reply to see how the desk routed the question, which specialists worked in parallel, and the tools each one actually called. The row shows measured elapsed time, including for routed voice lookups. Open **Specialist findings** for the individual answers. Follow-ups use the same conversation to resolve the company and event. Collapse the chat to choose another specialist from the header. On desktop and mobile, each agent keeps seven days of history in the browser profile on that device. Refreshing restores the current thread. **New chat** starts a fresh thread, and **Past chats** in the expanded view lets you reopen an earlier one. Saved turns include answers, sources, activity and completed voice transcripts. A question for another specialty can still be handed off in that chat. In voice chat, Orchestrator says “the” before each agent name, as in “I’ll ask the Company Reporter and the Trade Strategist.” A mixed question can involve more than one agent. The built-in `/check-earnings` and `/assess-chart` commands go directly to their respective workflows.

When you end a Live AI call, **Voice conversation** opens in the chat with the captured transcript and any tool results. Tap its heading to collapse it. You can type a follow-up in the same thread. If the latest typed message fails, **Try again** retries that turn and keeps any new draft in the composer.

Ask “How is LAES performing against its sector?” in Live AI to get a Chart Evaluator comparison. The Decision API identifies the sector ETF and shows both symbols' latest completed session and 20-session price returns. It also shows 13-week relative strength based on the change in the stock-to-ETF closing-price ratio over completed weeks. LAES uses the technology ETF XLK. These straightforward comparisons use market data directly and work without OpenAI API quota. Expand **Worked for …** to see the lookup and its coverage.

Run `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.desk_chat_smoke --orchestrator` for the repeatable desktop, phone-width, voice and SQLite check.

Short messages such as `Test.` use the OpenAI Orchestrator like other chat messages and show the billing notice if the API credits are exhausted.

The compact agent selector uses one down chevron on desktop and phone. On desktop, the selected name and menu options use the same 13 px text. The gem opens and closes the chat. The expanded heading names the selected agent. On desktop, the chevron above **New chat** points up to expand the chat and down to collapse it. Click the message field to draft in the compact panel. Each agent keeps its own conversation and draft. In Replay, open **Desk Assistant** for chart and rules questions.

In **Chart Evaluator**, send `/assess-chart` to run the Decision API on the visible chart and selected mode. Send `/assess-chart compare` to compare with the earlier assessment in the same chat when available. You can also ask about the decision rules or request a new assessment in your own words. **Enter** or **Send**
expands it while the reply is pending. Three dots bounce while Desk Assistant
or Market Analysis chat prepares a reply. With reduced motion enabled, the
dots stay still. The transcript scrolls above the composer.
**Shift+Enter** inserts a line break.
The assistant asks for
clarification on messages such as “Should I wait?” Expand **Tools and
results** in the reply to see the tool status, choice and returned probability when available. An older
snapshot result stays in the chat history with its original chart timestamp.
Ask for a new assessment and a comparison to use the latest successful
assessment for the same ticker and Live or Replay mode in that chat.
**New chat** starts with an empty transcript and assessment history.

The dashboard loads your skills at startup. The Skills page and every typed chat share the list, including changes you just saved. Refreshing the same tab shows its last saved list while the dashboard checks for updates. Open **Skills** in the AI tab to manage saved commands and prompts in the same narrow pane. The list sits on one light reading surface with a divider between skills. Each prompt scrolls inside its row. Use **+** to add a skill, the pencil to edit its prompt, and the trash icon to delete it after confirmation. Chart Evaluator uses the saved prompt for `/assess-chart`. To restore that command after deleting it, add `/assess-chart` again with a prompt. Use the back arrow to return to the AI tab. [Skills SmokeTest](docs/verification.md#skills-shared-sheet-on-omarchy)

In Live AI, choose **/contextualize** from the slash menu and send it for the selected chart. Add a ticker, such as `/contextualize XOM`, to analyze a different stock, including stocks outside the watchlist. Chart Evaluator reads SPY, the sector ETF, and the stock. It shows each chart's weekly trend against its 30-week SMA, compares one-session and 20-session price returns, and measures the 13-week change in the stock's price ratio against each benchmark. It uses completed regular-session prices at the chart cutoff and works without OpenAI API credits. [Verification](docs/verification.md#live-chart-contextualize-skill)

In any typed AI chat, send `/check-earnings AAPL` to check the latest reported fiscal quarter, compare available prior-year revenue and diluted EPS, and open the SEC filings or the company’s Earnings tab on Earnings Hub. Company Reporter shows the links under **Sources** and can use the selected chart ticker when you omit it. Chart Evaluator can use its Live chart capture, and a single-ticker watchlist story can use its story ticker. The built-in command uses read-only SEC data and labels derived values and missing figures. For Nintendo (NTDOY), it explains the U.S. depositary-share filing coverage and links to Nintendo Investor Relations for reported results. The SEC lookup does not supply upcoming earnings dates.

Start a chat draft with `/` to open the dark Skills menu. It shows up to four commands with descriptions at a time. Scroll to see more or keep typing to filter by command. Click or tap a row, or use the arrow keys and Enter, to insert the command and continue drafting. When you add a custom skill, Arbitrade generates and saves its description once. If generation is unavailable, the menu uses a short excerpt from the skill prompt.

Run `PYTHONPATH=backend/.packages /usr/bin/python -m scripts.skills_smoke` for the Skills and slash menu SmokeTest with a controlled description model and disposable SQLite.

Open **AI → Watchlist news** and use **Ask Company Reporter…** below the headlines for company news, earnings and filings. It defaults to the current Live chart ticker, and you can name another company or ticker in your question. The frame uses the Market Analysis chat layout and meets the bottom navigation on phones. Use the microphone to dictate a question or the waveform to start a voice call. Select **Sources** to open links from a lookup. Typed replies stay available while you read individual stories and return to the list. Leaving the expanded page ends that visit’s conversation. Run `/usr/bin/python -m scripts.watchlist_news_smoke --agent` for the disposable browser check.

The AI card previews five Watchlist News headlines by default. Both AI cards use the same right arrow. In each expanded header, refresh sits beside the settings gear. Market Analysis refresh runs a fresh analysis. The Watchlist News gear lets you choose 3, 5 or 8 preview headlines in this browser. Select the **Watchlist news** heading on desktop or mobile to open the full briefing of up to 14 headlines from the same refresh. When more headlines are available than the preview shows, the ticker pill at the bottom also opens the briefing. The pill lists the first two distinct tickers in briefing order and shows the remaining count in digits, such as **LAES, AVGO, and 5 more**. Select a headline to read the story, then use Back to return to the same place in the list. On phones, swipe right from the left edge to go back. When needed, the shared editor ranks for the full briefing and includes backup candidates so that other qualifying stories can fill slots after source and date checks. When space remains, the expanded list can also include a dated material development from a primary source or checked sector reporting for a company the briefing has yet to cover. The expanded list and story reader use sky-blue headers with dark blue titles and controls. In the expanded list, the **As of** date and time sit below **Watchlist news** in the banner above the scrolling headlines. Opening the list uses no extra OpenAI or news provider requests. Run `/usr/bin/python -m scripts.watchlist_news_smoke --headlines` for the disposable browser check or `/usr/bin/python -m scripts.watchlist_news_smoke --weekend` to replay the weekend source and date cases.

In Live → AI, **Market analysis** and **Watchlist news** both have a light-blue header above a warm-white panel. The **As of** timestamp sits directly below each title in the blue header on desktop and mobile. It shows when the report was generated or the news briefing was last updated, in Eastern time. When you open AI, Watchlist news shows the last briefing saved in this browser with its original timestamp. During a news refresh, **Updating…** replaces the **As of** timestamp in the card and expanded list. The timestamp returns when the refresh ends. A complete check replaces the full list, including an empty result. On partial coverage, the dashboard keeps previously verified stories that are still in the 72-hour window and adds new verified updates. The API saves the briefing and its story details in the local configuration database so they survive a restart. The card slides to its new height. With reduced motion enabled, it resizes immediately. If the check fails, the card labels the saved briefing and offers a retry. Watchlist News checks recent SEC filings, selected investor-relations feeds, official AI sources, regulators, and original reporting for the stocks on your watchlist. It also covers confirmed OpenAI product releases as Tech/AI news. Named model launches such as GPT‑6.3 Astra and Amazon Ergo qualify during the same 72-hour window. Amazon’s model cards supply its launch dates. The headline and reader identify OpenAI by name, even when the announcement has no linked watchlist ticker. By default the card previews up to five material events from the last 72 hours. The briefing prioritizes material updates for starred stocks, then the Tech/AI section. When the editor is unavailable, a model launch can still appear if an official announcement and developer release note confirm the same release. Select an item for the verified facts, why the event matters, and original sources. If a successful scan finds none, the frame says “No new relevant updates to report.” Select a headline to open the reader with its summary, original publisher links, and a parchment chat panel with a cream text box that says **Ask about this story…**. On phones the rounded panel overlays the scrolling article and meets the bottom navigation bar. Its side inset matches the Market Analysis ticker summary cards. The end of the article can scroll clear of the panel. A pull from the masthead moves the article and chat together while the navigation stays fixed. The question box has a small inset on both sides. On tap, it slides above the keyboard while the top of the article stays anchored. Parchment covers the area behind the translucent keyboard toolbar. The conversation slides up after sending. Drag the handle to resize it or use the arrow keys with the handle focused. Use the reader's back arrow or, on a phone, swipe right from the left edge to slide back to the AI panel. Opening the reader loads or prepares the selected story’s summary. Sending a chat question creates a new model request. Run `/usr/bin/python -m scripts.watchlist_news_smoke` to check the flow with disposable services and controlled data.

In a Watchlist story, select the waveform inside the empty message box to discuss the open story and its sources. Typing puts **Send** in the same spot. Use **End voice** to release the microphone and continue in text with the call’s captions for context. Returning to the headlines also releases the microphone. Run `/usr/bin/python -m scripts.watchlist_news_smoke --voice` to check the full flow with disposable services and controlled WebRTC.

**Company Reporter** uses the Live chart ticker as the default. You can ask about another ticker or name an AI product or lab directly. Try “What changed in Nano Banana 3?” or “What has Anthropic released recently?” Typed and voice lookups can cite official Google, OpenAI and Anthropic announcements and developer release notes. Reported quarterly data and filing links come from SEC EDGAR. Where EDGAR supports deriving fourth-quarter revenue from comparable fiscal-year and nine-month filings, the UI labels it as derived. The UI leaves missing quarterly EPS unavailable. If the SEC ticker directory is unavailable, Arbitrade can use Massive to find the issuer ID and confirms the ticker in SEC submissions before reading filings.

Massive company news and issuer reference use `MASSIVE_API_KEY` from the private Omarchy API environment. Official AI sources are fetched from public publisher endpoints. In **Company Reporter**, open **Sources** to see links and lookup details for typed replies and voice lookups. It starts collapsed. Select the waveform inside the empty message box to ask about news or reported earnings by voice. The default ticker stays fixed for the call. Say a different ticker to look it up, or end and restart the call to adopt a new chart selection. **End voice** or switching agents releases the microphone. [Voice guide](docs/live-speech.md)

**Trade Strategist** answers typed and spoken questions about trading methods. Select the waveform inside the empty message box to start voice, then ask “How does Weinstein identify a Stage 2 entry?” or “Compare time-series and cross-sectional momentum.” Open **Sources** for book titles, PDF page references or research links, and the number of book PDFs loaded. **End voice** or switching agents releases the microphone. Relevant passages from the four books have first priority. Trade Strategist keeps all four original PDFs in private storage on Omarchy. A visual question such as “What is point A on Weinstein Chart 3-3?” can send one original page to the model. **Sources** lists the edition, PDF page, and figure label when available. For an unnumbered example, include the book author and the company, topic or PDF page. The Grimes copy skips the main text of chapters 3–10 and 12. Book notes and curated published sources provide supplemental coverage.

To load a text-searchable PDF on Omarchy, run this from the repository root with the corresponding book ID and edition label. Supported IDs are `weinstein`, `oneil`, `grimes` and `mcdowell`.

```bash
/usr/bin/python -m scripts.index_trade_strategist weinstein /path/to/book.pdf --edition 'Edition or copy label'
```

The local index lives in the Git-ignored `knowledge/private/` directory. Reindexing a book replaces that edition’s searchable passages after successful extraction. The next request uses the updated index. Conceptual questions use selected text. The local importer indexes captions and nearby text and uses local OCR on graphic pages with little searchable text. A figure request retrieves the original page on demand. If an exact reference is missing or ambiguous, the chat asks for the author and PDF page or figure number. To run the disposable desktop and mobile SmokeTest, use `/usr/bin/python -m scripts.trade_strategist_smoke`.

`POST /api/desk-agent` also accepts a saved `decision_id` from Trade → Automation. Each turn reads the current execution status of that record. Follow-ups share a conversation scoped to the selected decision. This read-only path gives the model the same facts as Voice, including the linked fill and account.

For ordinary chart questions, the endpoint accepts a `question` and optional visible-chart
`capture`. The browser adapter
`askDeskAgent(question, { includeChart: true })` uses the same PNG capture as
the image-only Decision API. The endpoint returns `answer` and the actual
`tool_results`, including structured errors. Chart decisions use the existing
chart decision audit store and are ineligible for orders. The agent uses the
backend's existing `OPENAI_API_KEY` configuration.

Browser SmokeTest with controlled providers:

```sh
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.desk_chat_smoke
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.desk_chat_smoke --conversation
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.desk_chat_smoke --research
```

The check exercises rule lookup, clarification, chart assessment, timeout,
and a delayed response. See the
[verification log](docs/verification.md#desk-assistant-chat--november-17-2026)
for the real OpenAI check with constructed chart data.

## Private OpenAI usage journal

Watchlist News checks for new headlines every three hours while the live Arbitrade tab or PWA is visible and focused. A shared timer covers all devices using the same watchlist. Returning after the interval triggers the overdue check. Select **Refresh watchlist news** in the expanded blue banner for an immediate refresh that restarts the timer. Opening the dashboard loads the last saved briefing and its **As of** time. Refresh rereads Massive news, direct issuer and product updates, and SEC disclosures. Supplemental research uses Axios, CNBC, Ars Technica and TechCrunch feeds matched to Tech/AI stocks and starred tickers. The filing reader follows exhibits and checks them against the SEC filing number. It can use a matching republished filing when the SEC archive is unavailable. The app also reads dated releases from Merck, American Express and Nintendo Indonesia, and Moderna’s presentation archive. OpenAI announcements come from its official sources. The server reuses recent publisher and filing lookups for one hour. The briefing can fill all 14 slots from dated releases, disclosures and corroborated reports without an OpenAI request. On a quieter day, when every eligible candidate already has a verified headline, it can also skip the editor. Remaining evidence can trigger one size-limited text request, including a pending starred story on a full news day. A company’s inclusion on an industry recognition list alone does not trigger a paid editor on a full day. Opening a story generates any missing reader summary and saves it for reuse. The private API journal records model usage per refresh and per story open. [Four historical refreshes and costs](docs/verification.md#filing-and-issuer-coverage-on-four-historical-refreshes)

On Omarchy, review the API's recent OpenAI attempts by trigger, feature, stage and model.

```bash
journalctl --user -u arbitrade-api --since yesterday -o cat -g 'OpenAI usage ' \
  | /usr/bin/python -m scripts.openai_usage
```

The journal records status, latency, retry position, provider request IDs, and token and web-search counts where available. A manual or scheduled Market Analysis run, Watchlist News refresh, or Desk chat groups its provider calls under an app-generated `trace_id`. Read the raw journal to find a trace ID and add `--trace TRACE_ID` to inspect its events. A dash in the summary indicates an unreported total. Compare the same window with OpenAI Analytics for billed dollars. Voice records session setup. Audio and provider-delegated work after WebRTC connects require provider-side usage data. The log lives in the Omarchy service journal with no dashboard route, prompt or reply text, or credentials. [Audit and verification](docs/verification.md#private-openai-usage-journal-and-december-spend)

Run `/usr/bin/python -m scripts.api_billing_smoke` to exercise the dashboard and journal using a disposable API and controlled OpenAI responses.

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
observations. November 11: fresh live quote-to-screen passed in repository Chromium
on Omarchy; the Mac tunnel was not reverified. Use the Run commands above to start services; process IDs and log paths are
session-specific. Yahoo is enabled by default unless `ARBITRADE_LIVE_FEED=off`.
Noninteractive SSH needs the existing Node runtime on PATH:
`export PATH=/home/jlrj/.local/share/mise/installs/node/26.13.0/bin:$PATH`.

The live chart initially requests up to 256 recent candles. Scroll past the
left edge of the loaded candles to request earlier candles. Matching browser connections share candle and
indicator calculations. Existing historical prices remain available during a
provider refresh, and the chart retains its loaded range during a reconnect.
