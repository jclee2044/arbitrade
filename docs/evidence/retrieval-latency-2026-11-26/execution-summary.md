# Arbitrade retrieval latency · November 27, 2026

On Omarchy, the 31-symbol watchlist’s accepted-tick-to-paint p95 fell from **922.78 to 33.95 ms**. The 59-symbol view reached **35.45 ms**. The five-process median cold watchlist wait fell by **734.10 ms**. A returning AAPL chart painted its cached data at **28.8 ms p95** and reached server confirmation at **44.1 ms p95**. All 30 unchanged AAPL returns received a row-free acknowledgement.

| Operation | n per revision | Before p50 / p95, ms | After p50 / p95, ms | Change p50 / p95, ms | Change p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 31-symbol watchlist tick → paint, production | 30 | 488.03 / 922.78 | 25.81 / 33.95 | -462.22 / -888.83 | -94.7% / -96.3% |
| 59-symbol watchlist tick → paint, all sectors | 30 | 488.09 / 941.63 | 27.88 / 35.45 | -460.21 / -906.18 | -94.3% / -96.2% |
| Cold watchlist navigation → correct AMD row | 5 | 1,339.7 / 1,423.4 | 605.6 / 717.7 | -734.10 / -705.70 | -54.8% / -49.6% |
| Fresh browser against warm watchlist service | 11 | 274 / 292.1 | 278.3 / 298.4 | +4.30 / +6.30 | +1.6% / +2.2% |
| AAPL return → first correct paint | 30 | 44.4 / 46.5 | 22.2 / 28.8 | -22.20 / -17.70 | -50.0% / -38.1% |
| AAPL return → server-confirmed paint | 30 | 44.4 / 46.5 | 36.7 / 44.1 | -7.70 / -2.40 | -17.3% / -5.2% |
| Committed minute → plotted candle | 30 | 63.2 / 73.53 | 62.37 / 98.56 | -0.83 / +25.03 | -1.3% / +34.0% |

Median watchlist update payload fell from 6,384 to 472 bytes for 31 symbols and from 12,302 to 471 bytes for 59 in the matched two-roster workload. The 30 AAPL returns went from 178,993 to 379 median bytes. A dedicated test restored the same 512 verified bars on six returns, including messages received after first paint. Each return fell from 358,131 bytes to 378 bytes with zero candle or study rows retransmitted. The ordinary chart update fell from 70,794 to 2,247 median bytes. Bytes are decoded application payloads.

**Regressions.** Committed-candle p95 increased by 25.03 ms and the first committed update took 222.07 ms. The local p95 met the 100 ms budget with 1.44 ms to spare. Warm watchlist navigation regressed by 6.30 ms at p95. The full HTTP fallback grew from 6,359 to 9,448 bytes with freshness metadata and took 4.00 ms at p95, up from 3.38 ms. With injected delay, chart-update p95 went from 187.08 to 238.17 ms in five trials.

**Exact values.** SQL, HTTP, WebSocket and Chromium agreed on the saved November 16 10:17 a.m. Eastern candle. Its close was 354.04 and its observed volume was 8,602,961 − 8,535,291 = 67,670 shares. The fixture tests checked all 59 displayed rows, unavailable fields, a 720-bar corrected history, original-receipt replay, and exclusion of unconfirmed previews from decisions and automation. All 26 in-window ambiguous zeros in the frozen provider files displayed unavailable volume. Observations and receipts stayed intact.

The original application and workload fingerprints matched the saved November 26 pair. The observer was then updated on both source copies to time first paint and confirmation independently. The comparison used the same fixtures, actions and sample order with stable fingerprints. Paint is measured at browser animation-frame boundaries. Changes are in the shared checkout for student review. Verification used separate loopback services. The normal Vite server can serve the frontend edits. The running backend was not restarted and no deployment, trade or Git staging occurred.

Exchange completeness, live upstream delay, and the user’s actual remote connection remain unverified. [Detailed results and commands](../../verification.md#scheduled-retrieval-execution--november-27-2026) · [Matched fingerprints](after-run.json) · [All percentile changes](comparison.json)
