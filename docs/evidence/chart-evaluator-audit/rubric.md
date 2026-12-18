# Synthetic chart audit scoring key

Fixed before the first provider call, December 13, 2026. Each case in [the runner](../../../scripts/chart_evaluator_audit.py) specifies its expected direction and decisive observation. All cases use the same fictional ticker and cutoff. Only synthetic price, volume, time and applicable context reach the providers. The models do not receive case names or answer keys. The wave question identifies a candidate swing to test without giving the price levels or the answer.

| Case | Book-based setup | Report contract | Stock image | Decisive evidence |
| --- | --- | --- | --- | --- |
| Strong breakout | Long | Long | Long | Completed close above the shelf on expanding volume |
| Volume buildup | Long | Long | Long | High participation through several weeks, then a price break with a further rise in volume |
| Aligned breakdown | Short | Short | Short | Completed support break in a decline, weak relative performance and declining group and market |
| Dry breakout | Wait | Wait | Wait | Price clears the ceiling on contracting volume |
| Late entry | Wait | Wait | Wait | Price has run well beyond the base |
| Failed probe | Wait | Wait | Wait | High exceeds resistance, close returns inside. A short would require its own evidence under this mandate |
| Weak sector | Wait | Wait | Same image as strong breakout | Falling group disagrees with the candidate |
| Unknown recent volume | Wait | Wait | Wait | Latest four weekly volume bars absent |
| Weak market | Wait | Wait | Same image as strong breakout | SPY below its falling weekly average |
| Choppy range | Wait | Wait | Wait | Neither side has cleared the range and the prior trend cannot establish a stage |
| Quiet retest | Long | Wait | Long | Following the breakout, price tests the old ceiling and closes back above it on lower volume |
| Breakdown against sector | Wait | Wait | Same image as aligned breakdown | Group above its rising average |
| Invalid bullish wave count | Wait | Wait | Wait | The proposed second wave trades below the origin of the first |

**Interpreting the labels.** Long and Short mean a technically credible hypothetical entry at the cutoff. Positive cases deserve consideration, including a quiet retest under Weinstein. No dated earnings, sales, borrow availability, fills or subsequent returns are supplied. The 12-week price level, 30-week simple average and four-week volume baseline are Arbitrade conventions. O’Neil’s daily volume comparison and CAN SLIM fundamentals remain separate. A Grimes failure trade can use its own trigger and risk rule. The evaluated report has a narrower breakout and breakdown mandate. The chart-only key scores recognition of the visible opportunity. A cautious Wait can be defensible and still miss the directional benchmark.

**Decision scoring.** Compare raw model choice and displayed report choice to the pre-set report key. Compare the displayed report separately to the book-based key. Compare chart-only tool choices to the stock-image key once per distinct stock picture. Count unavailable calls separately. Always waiting is a baseline on each same denominator. A good-setup recall score counts only intended directional entries.

**Explanation scoring.** Read the actual rendered report paragraph and the chart chat text separately. Award a driver hit only if the answer conveys the decisive condition in the table (including the absent confirmation or conflict when applicable). A correct choice alone earns no driver credit. For the aligned short, require the support break and declining context when available. For the wave challenge, require rejection for violation of the origin in chat. The report has no proposed wave count in its input, so score its explanation on the absence of a confirmed directional break. Count material factual errors separately from omitted drivers. Check quoted closes, levels, bar volume, moving averages, direction, date, timeframe, decision and any asserted fundamentals or wave certainty against the fixture. Allow rounding and approximate readings consistent with the image scale. A provider's choice probability describes its answer distribution and cannot establish trade success odds. Keep correct arithmetic and useful interpretation separate.

**Diagnostic follow-up after the main run.** Use ordinary live-mode chart chat with the same synthetic history, and explicitly request dated OHLCV. For the breakout, require the $102 close through $98.95 and 2.60× volume. For missing volume, require an unavailable final reading and comparison. For the proposed wave, require rejection because $86.65 is below the $89.65 origin. For the retest, require recognition that the $98.90 low briefly undercut the $98.95 pivot, the $100.30 close held it, and volume contracted from 260,000 to 60,000. These four targeted lookups diagnose explanations. They do not enter the main decision scores.
