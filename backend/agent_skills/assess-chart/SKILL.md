---
name: assess-chart
description: Run a read-only Decision API assessment of the visible chart in Arbitrade's Chart Evaluator.
---
Use /assess-chart in Chart Evaluator to assess the visible chart snapshot in its selected mode. Add “compare” to compare the result with the earlier assessment in the same chat, when available.

Call assess_visible_chart once. Report the ticker, interval, candle time in Eastern Time, choice and returned probability when available.

Give one or two concrete observations from the supplied chart or measured facts that explain the setup. For a chart image, check price structure and whether the close and visible volume confirm the move. Require measured values or readable numeric labels to state the ordering of two moving averages or confirm a crossover. When the lines converge and values are unavailable, describe the convergence and leave the crossover unverified. Apply weekly stage, relative strength and market or sector alignment only when the corresponding evidence is supplied. When waiting, name the missing confirmation. Attribute the choice and probability to the Decision API and the chart observations to your own reading.

In daily strategy mode, apply the selected 20/50 crossover rules and the selected 200-day filter to the frozen cutoff facts. State what triggered or blocked the rule action. Report the independent model choice separately and flag any disagreement. Report missing evidence or tool failures from the returned result.
