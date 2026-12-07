# Mobile market analysis and three-iteration evaluation

**The final screen matched all 13 constructed rule scenarios. Three of its five historical holdout signals gained over four weeks.** Five signals give little precision about the next trade. The stricter rules improved agreement with the checklist and reduced opportunities substantially.

## Using the report

Open **AI → Market analysis** in Live mode. On desktop the left panel initially expands to 70% of the window beside the chart. Drag its right edge to choose the width it opens to on this browser. On phones the report fills the workspace. The gear opens settings for 1–50 symbols and the daily run times on the private workstation. A fresh installation starts with 15 symbols. Existing configurations retain their saved lists. Type a symbol and press **Enter** to add a pill. Use its **×** to remove it. Choose a group under **Add from watchlist** and press **Add group** to include several tickers at once. Existing pills and sector pairs stay in place. Enter a pair such as `TGT/XLP` to choose a sector proxy. A stock with an unknown group remains incomplete until a proxy is supplied. Saving a change triggers a report at the most recent cutoff in the selected schedule.

The default schedule is **10 am, 1 pm and 4 pm America/New_York**. The AI preview shows **New report** until that device opens it. The page shows a generation timestamp, an overall recommendation and session breadth, measured as the number of watched tickers up, down, flat or unavailable against their previous regular close. The ranked rows put breakout candidates ahead of Wait, Incomplete and Unavailable. Within each recommendation, the screen orders tickers by 13-week strength versus SPY where available. Each row shows up to 26 completed weekly candles, a thin solid-blue 50-day SMA, a thicker and darker dashed 200-day SMA and the breakout level when visible. Each plotted SMA point uses the daily closes available at that weekly close. Tap a row to enlarge the chart and see the legend, latest completed daily SMA readings, chart decision, generated explanation and separate price timestamp. On weekends, holidays and after early closes the price timestamp shows the last regular close.

For scheduled reports, the service saves the cutoff evidence before calling the models. With the backend OpenAI key configured, the Decisions API receives each available weekly PNG with the exact 50-day and 200-day SMAs, aligned stock-to-SPY and stock-to-sector relative strength, the latest completed daily and weekly bar volume, and the completed weekly volume comparison. The inputs include Weinstein’s market, sector and stock checks. The result keeps the original provider choice and checks directional calls against the cutoff evidence. A Long requires a confirmed weekly breakout and a quote within the entry range. A Short requires a documented weekly breakdown, declining stock, market and sector trends, negative relative strength against SPY and a quote still below support. An unsupported directional response is displayed as Wait.

One Responses call reads the same images, measured indicators, validated decisions, session breadth and SPY context. It returns the market overview and overall paper-research recommendation. The first expansion of a ticker row requests its own paragraph using the saved overview, chart, chart decision and cutoff evidence. The ticker explanation compares the latest completed daily close with both SMAs when their values are available. It can use Weinstein’s stages when the prior trend and weekly structure support them. It can describe setups such as an inverted cup and handle, a head and shoulders, or the double bottom covered in Weinstein’s “Double-Barreled Action” section. It calls a pattern confirmed only after a completed close through the relevant level. Elliott Wave counts are optional interpretations with a level that would invalidate them. The guidance also draws on O’Neil’s pivot and extension review, Grimes’s distinction between a break and a failed probe, McDowell’s timeframe and invalidation checks, and the swing lessons on timeframe alignment. [Weinstein, Chapters 2 and 4](https://studylib.net/doc/28447378/weinstein--stan---stan-weinsteins-secrets-for-profiting-i...) · [Book research](platform-and-indicator-research.md#what-the-four-books-contribute) · [Swing lessons](swing-knowledge.md)

Reopening a row reuses the saved paragraph, including after reload. Existing saved paragraphs remain available. A failed paragraph request shows labeled saved evidence for that report. A missing chart is identified separately. The rule-based ranks and measured breadth are available without a model response. Chart decisions carry no paper-order eligibility.

A restart catches up the latest due slot and resumes saved pending model work. SQLite keeps reports by slot and settings revision. A delayed data source can trigger up to two cutoff-data refreshes. Unchanged evidence reuses its saved model results.

Open a desktop row to see its chart and legend on the left, its paragraph on the right and the remaining evidence below. The **Ask about this report** field stays along the bottom of the screen. Drag its top grip to resize the replies and use the caret to hide or show them. Its replies can compare the ranked tickers or explain the agent’s assessment using the saved report. Follow-up questions share that report’s conversation. Opening a newly generated report starts a fresh conversation.

Below the ranked rows, **Run fresh analysis** uses the saved ticker list and the request time as the cutoff. The worker queues one manual run at a time, and the previous report stays visible until the new report is saved. The daily Eastern schedule continues independently of manual requests.

## What the screen measures

Stan Weinstein's *Secrets for Profiting in Bull and Bear Markets* describes a market → industry group → stock selection process. The supplied PDF discusses trend and the 30-week moving average on pp. 37–45, industry confirmation on pp. 105–111, overhead resistance, volume and comparative strength on pp. 135–155, and reviews the long-entry checklist on p. 175. PDF page numbers include front matter. On pp. 144–146 his Allied Signal and Goodyear examples illustrate why a price breakout with weak volume deserves a different reading from a breakout on roughly triple normal volume.

| Principle | Implementation in the final report |
| --- | --- |
| Broad market and group trend | SPY and a sector ETF must each close above their 30-week SMA with a nondeclining average measured over four weeks. A sector ETF is a broad proxy for the book’s narrower industry groups. |
| Stock trend and breakout | The stock must close above its own flat or rising 30-week SMA and exceed the highest high of the preceding 12 weeks. Only completed exchange weeks contribute. |
| Daily trend context | The 50-day and 200-day SMAs use consecutive completed regular-session closes through the cutoff. The weekly chart samples those same averages at each weekly close. Missing sessions or a pre-close receipt leave the affected values and plotted segments unavailable. The daily averages support the weekly review. |
| Relative strength | The stock/SPY close ratio must improve over 13 completed weeks. The model also receives the stock/sector-ETF ratio change when the dates align. |
| Breakout volume | The completed week must show at least twice the prior four-week mean, or the preceding three-week mean must be at least twice the preceding eight-week mean with a further volume increase on breakout. Volume comes from downloaded Yahoo daily bars, aggregated over completed exchange weeks. A missing day’s volume leaves the affected comparison unknown. |
| Proximity to entry and overhead supply | The weekly close must be within 5% above resistance. Two or more older weekly highs between the close and 10% above it flag possible overhead supply. The lookback covers weeks outside the 12-week base and within the prior year. |
| Intraday context | During the regular session, the report uses the five-minute bar ending on or immediately before the cutoff. At and after the close it uses the completed daily bar. Before the first five-minute bar completes, it uses the previous regular close. A weekly candidate gets a note when the cutoff price moves outside its breakout range. |

These lookbacks, trend thresholds and ETF choices are explicit approximations. The fixed historical screen covers long breakout selection. Generated stage and pattern descriptions are discretionary readings of the cutoff evidence. The 13 scenario judgments measure consistency with constructed cases and do not represent independent expert chart labels.

## Three iterations

The same stock-weeks and outcome definition were used for all three versions. Counts show how small the final sample became.

| Iteration | Rule cases matched | Development gains, 2011–2020 | Holdout gains, 2021–2025 | Holdout signals beating SPY | Improvement identified after testing |
| --- | ---: | ---: | ---: | ---: | --- |
| 1 · Weekly trend and breakout | 5/13 | 396/674 (58.8%) | 174/328 (53.0%) | 151/328 (46.0%) | Add market and group confirmation, relative strength and both volume patterns. The first screen accepted dry breakouts and weak groups. |
| 2 · Context and volume | 11/13 | 26/37 (70.3%) | 9/15 (60.0%) | 8/15 (53.3%) | Add breakout distance and overhead supply. This version accepted both extended entries and the overhead-resistance scenario. |
| 3 · Entry distance and overhead supply | 13/13 | 12/15 (80.0%) | 3/5 (60.0%) | 3/5 (60.0%) | Collect prospective alerts across more stocks and market regimes. Have a reviewer independently mark base boundaries and overhead supply before revising the proxies. |

Across all 3,072 eligible holdout stock-weeks, **1,674 (54.5%) gained** and **1,505 (49.0%) beat SPY**. The final version retained five of those 3,072 opportunities. Its observed four-week gain rate equaled iteration 2’s. SPY itself subsequently gained in 135/184 weeks when the market filter was favorable and 42/72 weeks when it was unmet. An unmet long-entry filter often coincided with later gains.

## Data and method

- The frozen evaluation panel contains AAPL, AMD, IBM, BA, CAT, DE, AXP, BAC, JPM, JNJ, PFE and MRK, four sector ETFs and SPY. Data came from Yahoo daily bars for 2010–2025 using the installed yfinance client with price auto-adjustment disabled. The aggregation retained only weeks with every expected NYSE session. Complete weeks at both ends of each observation were required.
- At each completed week, the algorithm reads 52 weeks through that close. The simulated entry is the following week's open. The outcome is a strictly positive price return through the fourth subsequent weekly close. The SPY comparison uses identical entry and exit dates. The score excludes dividends, costs, slippage and overlapping-position constraints. These are signal outcomes, not portfolio returns.
- The development period contained 6,216 eligible stock-weeks. The later period was scored after fixing the three cumulative rule sets. The present-day stock selection introduces survivorship bias. Historical Yahoo data can include revisions. Four-week observation windows overlap, so the counts are not independent trades. These results do not establish the accuracy of a real-time 10 am or 1 pm trading strategy.
- Frozen inputs and the evaluator permit offline replication. The compressed panel has SHA-256 `905b6c70a25ce63c91b0c6b9425e426a1da5c2116ba9e78239fca7ce554a9497`. [Weekly observations](evidence/weinstein-analysis/weekly.json.gz) · [Evaluation script and scenarios](../scripts/weinstein_evaluation.py)

Run the evaluator for each iteration and sample from the project root.

```sh
for version in 1 2 3; do
  for sample in development holdout; do
    env PYTHONPATH=backend/.packages /usr/bin/python -m scripts.weinstein_evaluation --iteration "$version" --sample "$sample"
  done
done
```

The UI SmokeTest starts disposable FastAPI and Vue services with constructed prices and controlled model responses. It opens Chromium, verifies the ranked rows, expansion, chart images and market summary, inspects the saved decisions and model requests, saves and reopens a custom list and schedule, runs and retries fresh reports, then cleans up.

```sh
env PYTHONPATH=backend/.packages /usr/bin/python -m scripts.market_analysis_smoke
```
