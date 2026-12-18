# Keep more of the big advances while controlling losses

Improve **cumulative portfolio return after costs** on the saved Tech/AI list relative to Arbitrade’s current Weinstein-style investor protection. Give a new rule credit only if it keeps at least as much of the large advances and does not deepen the portfolio’s worst closing drawdown. An 85% win rate is a stretch target. It cannot compensate for lower profit or higher risk.

## How to compare

1. Freeze the entry rules, watchlist, costs and position size before testing. Start each replay with the same cash, use 10% of starting cash per full position and leave unused cash idle. This is a comparison convention. Keep the original stop active throughout. Execute a close-based signal no earlier than the next session. Model gaps and charge 0.10% on each side. Repeat with 0.25% and an extra session of delay on discretionary exits.
2. Compare the same purchases first. Then check the full chronological portfolios, allowing later eligible purchases only when the stock is available. Rank by ending value after costs. Compute the largest percentage drop from a prior portfolio high using every daily close, including open holdings. Track worst trade, total losing trades in account points and calendar days held separately.
3. Measure breadth using the same 20 largest advances for each strategy. For each stock, start at a running closing low, confirm a 20% rise and end at the first 20% closing decline from the running high or the data cutoff. Rank by the gain through that endpoint. Count advances held at any point and those where the trading rules captured at least half the dollar rise per share. Include missed advances in the denominator. These labels are for evaluation only.
4. Measure how much profit survived the exit. For common purchases that rose at least 50% at a close before the original stop, divide combined realized net profit by the combined hypothetical net gain at each stock’s highest close in that same window. Also average the individual fractions with equal weight. Require both to match or beat the benchmark on fresh data. This additional diagnostic was chosen after seeing the historical results. A peak is never an order.
5. Repeat the comparison without the two largest stock contributors to the benchmark, leaving the cash uninvested. Require positive net return and an improvement in that comparison. Check if the conclusion depends on one stock or period. Report the hit rate, payoff and holding lengths, with no fixed time exit while the trend is intact.

## Candidate for a forward comparison

Keep the app’s weekly investor protection. On a fresh daily close below the 50-day SMA, after a prior close at or above it, test selling at the next open. Defer only if the position has already made a rapid advance and all three weekly checks still pass. The latest completed weekly close must be above the 30-week average, that average must be higher than four weeks ago and the stock/SPY ratio must have risen over 13 weeks. Reassess at the next fresh daily cross. The standing stop takes precedence even between reviews.

A rapid advance requires a completed weekly close at least 30% higher over the shorter of 13 weeks and the holding period, at least 30% above the 30-week average and above entry. This is an experimental app rule. Weinstein’s investor method relies on support, the longer trend and protective stops. Neither the 50-day sale nor those percentages are his prescription.

## Decision point

Keep the production rule unchanged while evaluating the candidate in parallel. Freeze the comparison before collecting fresh signals. Review after 15 new, fully closed matched entries, then again after at least 30 across different market conditions. Count a matched entry once and wait for both exits. Treat these counts as checkpoints, never proof of a statistical edge. If there are too few independent large advances, report that the result remains inconclusive. Require the guardrails above at ordinary and stressed costs and execution times before proposing a default change. A separate lower-risk option would need to retain at least 90% of benchmark profit while cutting drawdown by 20% relative.

The repeated 2023–2026 replay can nominate a candidate. It cannot independently validate it. No order, live strategy change, scheduled job or automatic monitoring is part of this goal definition.
