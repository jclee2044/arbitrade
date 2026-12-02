# Mobile market analysis and three-iteration evaluation

**The final screen matched all 13 constructed rule scenarios. Three of its five historical holdout signals gained over four weeks.** Five signals give little precision about the next trade. The stricter rules improved agreement with the checklist and reduced opportunities substantially.

## Using the report

Open **Watchlist → Market analysis** in the mobile Live workspace. **Edit tickers** accepts 1–50 symbols, separated by commas or spaces. The initial list is AAPL, MSFT, JPM, CAT and JNJ. Saving triggers a report for that list at the most recent scheduled cutoff. The list is shared on the private workstation. A symbol can specify a sector proxy, for example `TGT/XLP`. A stock with an unknown group remains incomplete until a proxy is supplied.

The running Omarchy API builds reports daily at **10 am, 1 pm and 4 pm America/New_York**. The watchlist button shows **New report** until that device opens the report. The page shows the slot, generation time, next scheduled time, price timestamp, week ending date and the source. A restart catches up the latest due slot. SQLite keeps reports by slot and list revision. A delayed data source can trigger up to two refreshes of the same report. On weekends, holidays and after early closes the price timestamp shows the last regular close.

## What the screen measures

Stan Weinstein's *Secrets for Profiting in Bull and Bear Markets* describes a market → industry group → stock selection process. The supplied PDF discusses trend and the 30-week moving average on pp. 37–45, industry confirmation on pp. 105–111, overhead resistance, volume and comparative strength on pp. 135–155, and reviews the long-entry checklist on p. 175. PDF page numbers include front matter. On pp. 144–146 his Allied Signal and Goodyear examples illustrate why a price breakout with weak volume deserves a different reading from a breakout on roughly triple normal volume.

| Principle | Implementation in the final report |
| --- | --- |
| Broad market and group trend | SPY and a sector ETF must each close above their 30-week SMA with a nondeclining average measured over four weeks. A sector ETF is a broad proxy for the book’s narrower industry groups. |
| Stock trend and breakout | The stock must close above its own flat or rising 30-week SMA and exceed the highest high of the preceding 12 weeks. Only completed exchange weeks contribute. |
| Relative strength | The stock/SPY price ratio must improve over 13 weeks. This implements a simple comparative-strength trend. |
| Breakout volume | The completed week must show at least twice the prior four-week mean, or the preceding three-week mean must be at least twice the preceding eight-week mean with a further volume increase on breakout. A missing day’s volume leaves the test unknown. |
| Proximity to entry and overhead supply | The weekly close must be within 5% above resistance. Two or more older weekly highs between the close and 10% above it flag possible overhead supply. The lookback covers weeks outside the 12-week base and within the prior year. |
| Intraday context | During the regular session, the report uses the five-minute bar ending at the scheduled cutoff. At and after the close it uses the completed daily bar. A weekly candidate gets a note when the scheduled price moves outside its breakout range. |

These lookbacks, trend thresholds and ETF choices are explicit approximations. They cover long breakout selection. Distinguishing Stage 1 from Stage 3, discretionary base quality, market breadth, distribution, pullback entries, exits and stop placement would require further work. The 13 scenario judgments were written for this audit. They measure consistency with those cases and do not represent independent expert chart labels.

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

The UI SmokeTest starts disposable FastAPI and Vue services, opens Chromium, reads the report, saves and reopens a custom list, verifies the price and weekly cutoff, checks the in-app notification and cleans up.

```sh
env PYTHONPATH=backend/.packages /usr/bin/python -m scripts.market_analysis_smoke
```
