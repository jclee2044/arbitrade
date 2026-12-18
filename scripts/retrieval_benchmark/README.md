# Retrieval latency benchmark

From the repository root, run the same command against each revision with a fresh output directory.

```sh
/usr/bin/python -B -m scripts.retrieval_benchmark.run --output /tmp/arbitrade-retrieval-before
```

The default runs all three stages with 30 chart iterations. Use `--stages watch`, `--stages chart` or `--stages recorded` for a narrower run. Summaries are written to the output root. Stage directories hold individual samples. The recorded stage also saves its two existing verification screenshots.

The benchmark uses disposable SQLite databases, new Chromium contexts and ephemeral loopback ports. It copies the current frontend source and installed Node dependencies to scratch space, including a separate Vite cache. Yahoo input is constructed or frozen, repository dotenv loading is disabled, and the runner discards child service logs. Services stop and temporary storage is removed at exit. Keep machine load and software versions comparable between runs.

| Stage | Timed boundary and independent checks |
| --- | --- |
| Watchlist | Production Vite build served by FastAPI. One navigation with a cold in-memory quote cache and eleven further navigations with fresh browser contexts against a warm server. Both run from navigation start to the expected row through two animation frames. Thirty staggered AMD events measure server acceptance to frame-confirmed price, both returns, cumulative volume and RVOL. The fixture time is 14:35:15 UTC on November 25. The browser checks all 31 roster identities and the unavailable fields. Thirty separate localhost HTTP samples read the entire default roster response body. |
| Chart | Existing development-mode chart benchmark with a frozen two-symbol, 720-minute-per-symbol fixture. It checks actual chart-series entries and both SMAs. One cold navigation and 30 each of symbol, timeframe, SMA and older-page operations. Thirty new SQLite commits measure receipt to correct plotted value through an animation frame. Each symbol bucket includes its first visit. Bytes measure application WebSocket text before compression. |
| Saved Yahoo | The existing 177-observation fixture and a frozen receipt cutoff. Thirty rounds independently time two receipt/counter SQL queries, including connection setup, and the entire HTTP history response. SQL, HTTP, WebSocket and the visible hover must match the fixture close of 354.04 and observed volume of 67,670 shares. |

Time units are milliseconds. Summaries use nearest-rank p50 and p95. The cold navigation in each UI stage has one sample. Frame timings approximate paint. The production watch and development chart both run locally. Upstream delay, exchange completeness and the user's network require separate measurements. For a cache change, report validated and provisional paints separately. A retained older range can change what the next scroll must fetch; compare the same time span and verify the chart rows before attributing fewer bytes to caching.

The [November 26 baseline](../../docs/evidence/retrieval-latency-2026-11-26/) retains the original raw measurements before optimization. The production watch check subsequently gained explicit assertions of the visible roster and an independently derived URL for the quote endpoint.

The runner writes `fingerprint.json` with Git HEAD and separate SHA-256 digests for application inputs and benchmark workloads before and after each run. Verify that both ends of each run agree. Use the `paired-*.json` baseline for a before/after comparison. Its workload digest should match the after run, and its application digest should match any new pre-change rerun. Record changes to either digest when reporting a comparison.

The November 27 driver times first correct paint and server-confirmed chart paint separately. A cached return may already contain the requested older page. The chart samples retain the logical workload, revision acknowledgements, frame boundaries and bytes. Across versions, use the same driver on both source copies. The watchlist driver also records first available and all available prices, update bytes, and waits for the correct price, returns, volume and RVOL.

Additional checks run from the repository root with the existing dependencies.

```sh
/usr/bin/python -B -m scripts.retrieval_benchmark.cold --output /tmp/arbitrade-cold-new
/usr/bin/python -B -m scripts.retrieval_benchmark.delay --output /tmp/arbitrade-delay-new --stages watch chart --loops 5
PYTHONPATH=backend/.packages /usr/bin/python -B -m scripts.retrieval_benchmark.provider
/usr/bin/python -B -m scripts.watchlist_smoke --stage stream --output /tmp/arbitrade-watch-stream-new
/usr/bin/python -B -m scripts.chart_benchmark --verify-cache --output /tmp/arbitrade-chart-cache-new
```

The cold command starts five fresh services and browsers. The delay command adds 40 ms at market-data request entry and 40 ms per outbound market-data message or response body. The provider check simulates a 40 ms newest-window request and 80 ms for each older request. The stream SmokeTest verifies the default 29-symbol roster and the fully expanded 50-symbol roster, a two-viewer burst, session changes and recovery.
