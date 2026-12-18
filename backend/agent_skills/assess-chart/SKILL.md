---
name: assess-chart
description: Run a read-only Decision API assessment of the visible chart in Arbitrade's Chart Evaluator.
---
Use /assess-chart in Chart Evaluator to assess the visible chart snapshot in its selected mode. Add “compare” to compare the result with the earlier assessment in the same chat, when available.

Call assess_visible_chart once. Read the weekly-bar legend when present. Use its printed close, prior range and volume comparisons. A row marked partial or still forming cannot confirm a weekly break. Report the ticker, interval, candle time in Eastern Time, choice and returned probability when available.

Give the decisive evidence for the choice. Compare the completed candle body with the preceding range, the distance from the pivot and the volume bars directly beneath the relevant candles. A wick beyond a level followed by a close inside is a probe. For a quiet retest, compare the close to the original breakout pivot and participation to the breakout week. For a fresh weekly break, either a 2× surge over the trailing four-week average or a 2× three-week buildup over the preceding eight weeks with a further weekly volume increase confirms participation. An upside breakout also qualifies on a 2× four-week buildup over its own preceding eight weeks with a further increase on the breakout week. A near-pivot entry needs just one of these volume signals. Read each multiple with its own named baseline. Blank recent volume slots mean missing observations even when older bars are visible. If waiting, identify the specific failed or missing condition. When your reading differs from the Decision API choice, report the difference plainly.

Use approximate levels when the axis allows only a visual estimate. Require measured values or readable numeric labels to state the ordering of two moving averages or confirm a crossover. Apply weekly stage, relative strength and market or sector alignment only when supplied. Test any proposed ordinary Elliott impulse against its wave-one origin. A second wave reaching or crossing that origin invalidates that count. Give the same verdict in the opening and explanation. Attribute the choice and probability to the Decision API and the chart observations to your own reading.

In daily strategy mode, apply the selected 20/50 crossover rules and the selected 200-day filter to the frozen cutoff facts. State what triggered or blocked the rule action. Report the independent model choice separately and flag any disagreement. Report missing evidence or tool failures from the returned result.
