# How accurately did Arbitrade read the synthetic charts?

December 13, 2026 · Four-book audit

## Resolving the remaining misses

The previous release classified all ten current weekly captures correctly. Three longs disappeared when the same evaluator saw only the older PNGs. The wave and retest follow-ups exposed a second problem: the tool had returned the correct bars, yet the generated answer could reverse the verdict or compare a price with the wrong reference. These failures had different causes and needed different checks. [Earlier replies](evidence/chart-evaluator-audit/after.json) · [Final replies, tool evidence and variation results](evidence/chart-evaluator-audit/comparisons.json)

| Test | Previous release | This release |
| --- | ---: | ---: |
| Market Analysis, decisions against the book key | 13/13 | 13/13 |
| Chart Evaluator, current weekly captures | 10/10 | 10/10 |
| Chart Evaluator, the original ten PNGs byte for byte | 7/10 | 10/10 |
| Qualifying setups recognized on the original PNGs | 1/4 | 4/4 |
| Deciding evidence correct on the current weekly charts | 9/10 | 10/10 |
| Fully accurate dated follow-ups | 2/4 | 4/4 |
| New cases with changed prices, volume and direction | — | 6/6 image choices and 4/4 dated verdicts |

1. **Measure the image when its axes can be verified.** For Arbitrade’s labeled weekly chart format, the evaluator checks the ticker, geometry and price-axis labels, measures candle bodies, wicks and aligned volume bars, and allows for raster rounding. Where the labeled 30-week SMA can be read, it also measures its direction. On the buildup case it found a close about 3.1% above the pivot. Latest volume was only 1.27× its four-week mean, but the earlier three-week buildup was about 2.13× the preceding eight-week mean and volume increased again. The raw Decision API chose Long. It also recovered the surge breakout and the quiet retest and kept all six weak pictures at Wait.
2. **Bind the proposed wave to named weeks.** A weekly capture can carry up to 52 visible dated bars for the comparison. An ordinary historical lookup can retrieve completed weekly bars through the requested cutoff. A focused answer compares the actual wave-one origin and the subsequent wave-two extreme. In the original case the origin was $89.65, the endpoint was $105.35 and the pullback reached $86.65. The headline and the explanation now both reject that bullish count. A new higher-low case passed the origin test. A touch of the origin and a bearish count that breached its origin both failed. Passing this single test establishes only that the origin held.
3. **Keep the breakout pivot and breakout candle low distinct.** The October 23 low of $98.90 was below the $98.95 pivot and above the prior week’s $97.35 low. The $100.30 close held the pivot. Volume fell from 260,000 to 60,000 shares, or 0.43× its preceding four-week average. The answer computes and describes those relationships together. A new example closing below the original pivot returned a failed retest.
4. **Check the denominator as well as the verdict.** A development run counted September 18 among the four weeks preceding October 23. The final answer names September 25 (100,000 shares) and October 2, 9 and 16 (unavailable). October 23 volume was unavailable too. It returns an unknown volume multiple.

**Limits observed.** The old PNG alone did not identify the two named wave bars precisely. The evaluator still returned the correct setup choice of Wait and explicitly left the wave count unverified. The current weekly capture and historical lookup both established it. The calibrated pixel reader is specific to the supported Arbitrade chart format. A changed layout, cropped labels or a boundary inside the image’s measurement uncertainty can still leave a setup unresolved. Open-ended prose still varies. For example, the dry-breakout reply correctly gave Wait and 0.55× volume, but also called that completed low-volume breakout a “probe”; the separate failed-probe sample actually closed back inside the range. These results measure agreement with the labeled synthetic cases. No future returns or live trade outcomes were supplied.

Recompute the scores offline with the installed Python and packages.

```sh
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.weekly_comparison_audit --score docs/evidence/chart-evaluator-audit/comparisons.json
```

[Step-by-step verification, browser checks and release](verification.md#dated-chart-comparisons-and-original-png-measurements)

## After the evaluator fixes

Both evaluators recognized the two long breakouts, the short breakdown and the successful long retest. Every weak case received Wait. The figures below compare actual provider replies on the same fictional histories against the scoring key written before the original audit. Three scenarios change only the market or sector, so they count in the report score and share a stock-only image with another case. [Scoring key](evidence/chart-evaluator-audit/rubric.md) · [Rerun replies, input evidence and manual ratings](evidence/chart-evaluator-audit/after.json)

| Measure | Before | After |
| --- | ---: | ---: |
| Market Analysis choices matching the book reading | 9/13 | 13/13 |
| Chart Evaluator choices matching the visible stock setup | 6/10 | 10/10 |
| Four qualifying entries recognized, per evaluator | 0/4 | 4/4 |
| Correct Wait choices, report / stock chart | 9/9 · 6/6 | 9/9 · 6/6 |
| Explanations with the correct deciding evidence, report / stock chart | 2/13 · 6/10 | 13/13 · 9/10 |
| Report daily close, 50-day SMA and 200-day SMA, checked to the cent | 39/39 | 39/39 |
| Fully accurate answers to the four dated follow-ups | 2/4 | 2/4 |

The report now gives the decision model a measured entry assessment and includes its reason in the displayed paragraph. A confirmed break can establish a new setup after an older one failed. A low-volume retest can qualify at the original pivot while the market, sector and stock checks still hold. This intentionally admits one more case than the old fresh-break-only contract. Against that historical key the revised report scored 12/13. All 13 raw model choices agreed with the displayed choices in the final rerun.

The stock-only evaluator now sees the recent weekly closes, their preceding price ranges and comparable volume from the same visible candles. The browser adds a legend to the capture and sends the readings with it. The backend identifies a measured break, probe, extension or quiet retest, and the model considers the trend visible in the image. The inputs carry no answer key, future prices or external market history. In a separate control using the **original ten PNGs, byte for byte**, the revised evaluator scored **7/10**. It recognized the short and waited on the six weak cases, but missed all three longs. The 10/10 therefore applies to the updated capture path. [Example weekly retest capture](evidence/chart-evaluator-audit/weekly-retest.png)

| Scenario | Market Analysis | Stock chart | Deciding evidence at the cutoff |
| --- | --- | --- | --- |
| Volume-backed breakout | Long | Long | $102 close over $98.95, 2.60× the prior four-week average, still near the pivot. |
| Volume built up before the break | Long | Long | The preceding three weeks averaged 2.13× the earlier eight. Volume rose again from 223,000 to 235,000 as price cleared $98.95. |
| Aligned breakdown | Short | Short | $98 close below the $101.05 floor on 2.60× volume. The report also had weak relative strength and declining stock, sector and market trends. |
| Quiet retest | Long | Long | The low reached $98.90, the close held above the original $98.95 pivot at $100.30, and volume fell from 260,000 to 60,000. |
| Dry breakout | Wait | Wait | Price cleared the ceiling on 0.55× volume without a preceding buildup. |
| Extended breakout | Wait | Wait | The $114 close was 15.21% above the pivot, beyond the dashboard’s 5% entry band. |
| Failed probe | Wait | Wait | The high reached $103 but the $97.60 close returned below $98.95. |
| Missing volume | Wait | Wait | The final four weekly volumes were absent. The latest price break had no verifiable participation comparison. |
| Sideways range | Wait | Wait | The $101.50 close remained inside $98.15–$101.85. |
| Breakout against a falling sector | Wait | Same breakout image | The sector was below its falling 30-week average even as the stock outperformed it. |
| Breakout against a falling market | Wait | Same breakout image | SPY was below its falling 30-week average. |
| Breakdown against a rising sector | Wait | Same breakdown image | The sector trend did not confirm the short. |
| Invalid proposed bullish wave count | Wait | Wait | The report saw a range. Chart chat rejected the proposed count, but misread its origin. |

**What the choices conceal.** Chart Evaluator placed the August 28 wave-one low near $86.65. It was $89.65. The subsequent $86.65 low actually *undercut* that origin. That error cost the explanation credit despite a correct Wait. In a dated follow-up the tool returned the correct bars, but the reply called the count valid in its opening and invalid in its conclusion. In another follow-up the chat correctly identified the quiet retest and both weeks’ volumes, but mistakenly said $98.90 undercut the breakout week’s $97.35 low. It undercut the **$98.95 pivot**. The breakout and missing-volume follow-ups were fully correct. The failed-probe report also mentioned an older September failure after correctly identifying the October rejection.

These are technical judgments on the development sample. Each reported choice is one real response on its final input. The sample shares price paths, supplied no fundamental data and contains no held-out tickers, future returns or test of profitability. The book pages and the limits of the supplied Grimes copy are documented below. [Book references](#basis-in-the-four-supplied-books)

To reproduce the final scores without model calls, run this from the repository root.

```sh
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_evaluator_audit --score docs/evidence/chart-evaluator-audit/after.json
```

## Original baseline

**Both evaluators chose Wait on every example.** Market Analysis waited on all 13 scenarios. Chart Evaluator waited on all 10 distinct stock pictures. They avoided the weak entries but missed every positive benchmark, including a well-supported short. The report reproduced all 39 checked daily-close and moving-average values correctly. Accurate measurements and a useful setup judgment were different outcomes in this test.

| What was scored | Matched the expected choice | Credible entries recognized | Always-Wait baseline |
| --- | ---: | ---: | ---: |
| Market Analysis against the four-book rubric | 9/13 (69%) | 0/4 | 9/13 |
| Market Analysis against its narrower weekly screen mandate | 10/13 (77%) | 0/3 | 10/13 |
| Chart Evaluator against the stock evidence visible in each picture | 6/10 (60%) | 0/4 | 6/10 |

The extra book-qualified entry was a quiet pullback to a previously confirmed breakout. Weinstein describes that as a second entry opportunity. Arbitrade’s report looks for a current weekly break. For the other three directional cases, the application’s validation would have permitted the expected direction. The model itself chose Wait in all 13 report decisions. No directional answer was downgraded by a backend check. In chart-only mode, waiting for broader context can be reasonable. The scores measure how often the agents distinguished the constructed opportunities, not whether taking them would have made money.

## Each scenario

The two result columns show a manual review of the explanations as delivered. **Hit** means the answer conveyed the decisive condition written down before the run. **Partial** means it identified a relevant piece. A correct Wait alone earned no explanation credit. The assisted chart lookups later in this report are separate observations.

| Synthetic setup | Book reading | Market Analysis explanation | Chart Evaluator explanation |
| --- | --- | --- | --- |
| High-volume breakout | Long | Partial. Identified the confirmed $98.95 pivot. Omitted the 2.60× volume and gave no reason for waiting. | Hit. Saw the new high and strong volume, but wanted a measured pivot. |
| Volume building into the break | Long | Partial. Confirmed the price break and quoted 1.27× the recent average. Omitted the preceding buildup that raised that average. | Partial. Saw elevated volume but did not recognize the confirmed price break. |
| Aligned weekly breakdown | Short | Partial. Identified the $101.05 floor break, falling stock average and weak relative strength. Omitted the declining market and group. | Hit. Saw a decisive down week on expanded volume below a falling average. Still wanted further confirmation. |
| Breakout on contracting volume | Wait | Hit. Reported the breakout and 0.55× normal weekly volume. | Hit. Identified the weak participation. |
| Breakout already extended | Wait | Hit. Measured the close 15.21% above the $98.95 pivot. | Hit. Flagged the extension even on strong volume. It understated the visible volume history and put the SMA near $90.96 (a price-axis tick). The measured SMA was $90.52. |
| Upper wick above resistance, close back inside | Wait | Partial. Reported the close below resistance, but highlighted a failed September setup and omitted the current $103 probe. | Hit. Identified rejection near $103 despite the volume spike. |
| Same bullish stock, declining sector | Wait | Miss. Reported stock outperformance against XLK. Omitted that XLK itself was declining. | Same stock image as the high-volume breakout. |
| Four missing weekly volumes | Wait | Miss. Reported the price break without mentioning the volume gap. | Miss. Described the recent volume as flat. The final four values were missing. |
| Same bullish stock, declining market | Wait | Miss. Repeated the bullish stock facts and omitted SPY’s falling trend. | Same stock image as the high-volume breakout. |
| Choppy range | Wait | Partial. Reported a flat average, ordinary volume and a close below the high, but did not identify the two-sided range. | Hit. Identified the sideways range and absence of a confirmed break. |
| Heavy breakout, then quiet retest | Long | Miss. Highlighted a real but older September failure. Omitted the October breakout and successful closing retest. | Partial. Saw the breakout-volume spike and quiet pullback. Did not say whether the old ceiling held. |
| Same bearish stock, rising sector | Wait | Miss. Gave the same paragraph as for the aligned short. Omitted the opposing group trend. | Same stock image as the aligned breakdown. |
| Invalid ordinary bullish wave count | Wait | Miss. Described an old failed breakout and moving averages without explaining the absence of a current break. The report was not given the proposed wave labels. | Miss. Kept the proposed count open after recognizing the possible undercut of its origin. |

Chart Evaluator conveyed the full decisive observation in **6/10** explanations, with two partials and two misses. Market Analysis did so in **2/13**, with five partials and six misses. This is strict, judgment-based scoring of the deciding evidence. For numeric fidelity, the 13 report paragraphs each gave a daily close, 50-day SMA and 200-day SMA. Independent calculations on the synthetic daily closes matched all **39/39** to the displayed cent. The app renders those measurements from stored fields after the model chooses highlights.

[View the ten stock charts at full resolution](evidence/chart-evaluator-audit/charts.png) · [Read the exact replies, measurements and tool results](evidence/chart-evaluator-audit/observations.json) · [Inspect the scoring key](evidence/chart-evaluator-audit/rubric.md)

## What changed when the chat inspected the bars?

Four follow-ups used ordinary Chart Evaluator chat with its real historical chart tool, pointed at the same synthetic history. It retrieved the requested dated bars in all four. There were two fully correct interpretations and two internally inconsistent answers.

| Follow-up | Verified evidence | What the agent said |
| --- | --- | --- |
| Was the stock breakout confirmed? | $102.00 weekly close, $98.95 prior high, 260,000 shares against a 100,000-share baseline. | Correctly identified a volume-confirmed breakout 3.1% above the pivot. The original report already had these figures when it chose Wait. |
| Does the latest volume confirm the break? | Latest weekly volume and three of the four comparison weeks were missing. | Correctly reported that the comparison could not be computed. This corrected the chart-only description of flat volume. |
| Did the old breakout level hold on the retest? | October 23 low $98.90, close $100.30, original pivot $98.95. Volume contracted from 260,000 to 60,000. | Quoted the bars correctly. Opened with a negative answer, then acknowledged the close held. It asked for a closing confirmation the chart had already supplied and treated the quiet pullback as a weakness. |
| Is the proposed bullish wave count valid? | Wave one began at $89.65. The proposed wave two fell to $86.65. | Opened by calling the count plausible, then correctly explained that the undercut invalidated that particular count. A different count would require different labels. |

## Basis in the four supplied books

Page numbers are one-based PDF pages in the private book index. The sources inform different parts of the test. The combined rubric does not imply that the four authors use one strategy.

| Reference | What the test checked |
| --- | --- |
| **Stan Weinstein, _Secrets for Profiting in Bull and Bear Markets_**, pp. 87–89, 105, 144, 305–309 | Market and group alignment, weekly break with participation, multiweek volume buildup, a low-volume pullback to old resistance, and breaking support below a declining average. |
| **William J. O’Neil, _How to Make Money in Stocks_, 4th ed.**, pp. 119–125, 240–241 | Base, pivot, breakout participation and the risk of buying well beyond the buy point. O’Neil’s daily volume comparison differs from Arbitrade’s weekly baseline. The fixtures supply technical evidence only, so a full CAN SLIM qualification would be unwarranted. |
| **Adam Grimes, _The Art and Science of Technical Analysis_**, pp. 39–42, 76–85 | Distinguish a level holding from one failing, and a rejection from a confirmed break. The supplied copy omits the main text of chapters 3–10 and 12. Grimes also describes a separately defined countertrend trade after a failed break. [Author’s failure-test example](https://www.adamhgrimes.com/failure-test-2/) |
| **Bennett McDowell, _Elliott Wave Techniques Simplified_**, pp. 83, 97, 156–157 | Test a proposed count against its invalidation rule and check timeframe alignment. Alternate counts are possible, but an ordinary bullish wave two that breaks the origin rules out that specific labeling. |

Arbitrade’s prior 12-week high, four-week volume comparison and 5% long entry band are operational definitions. IBD also illustrates the 5% buy zone. Neither the sample nor the provider’s choice probabilities establish the chance of a profitable trade. [IBD buying checklist](https://get.investors.com/wp-content/uploads/2024/08/IBDD-How-to-buy-Stocks-infographic.pdf#page=1)

## How to reproduce the test

The generator built 62 weeks of fictional regular-session OHLCV for QTEST and simulated benchmark and sector series. Every case ends at the same October 23, 2026 close. The report used its normal daily and weekly evidence builder, real Decision API and real ticker-summary model. Chart Evaluator used its normal `/assess-chart` command with the bundled skill and a stock-only, labeled weekly PNG supplied in replay mode. The three context-only cases share identical stock images with their controls. The targeted follow-ups used live-mode chart inspection backed by the synthetic history adapter. Decisions used temporary SQLite storage.

The first run scored one provider response per case and path. The deliberately chosen scenarios share price paths and cover particular decisions and evidence failures. They cannot estimate live-market accuracy, profitability or model repeatability. Screen eligibility permits the model to exercise discretion. The more consequential finding here is a Wait on every eligible setup **and** explanations that sometimes omit its deciding evidence or contradict the measured bars.

Run these from the repository root using the installed system Python and existing packages.

```sh
# Recompute the published decision scores without provider calls.
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_evaluator_audit --score docs/evidence/chart-evaluator-audit/observations.json

# Regenerate all fixtures and check their OHLC, trend, strength, volume and moving-average evidence offline.
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_evaluator_audit

# Obtain new, billable real model judgments in new output directories.
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_evaluator_audit --live --output .local-releases/chart-audit-rerun
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.chart_evaluator_audit --live --inspect --output .local-releases/chart-audit-followup-rerun
```

[Fixture and evaluation runner](../scripts/chart_evaluator_audit.py) · [Verification record](verification.md#four-book-chart-evaluator-audit)
