# Market-open test · 2026-11-27

**Finished with failed or unverified checks** · Updated 2026-11-27T09:33:18-05:00

Scheduled for 9:31 a.m. Eastern. Started 2026-11-27T09:31:00-05:00.

## Running dashboard

**FAILED**

Quote transport `none`. Watchlist `degraded`. Chart return `failed`.

No watchlist socket snapshot or successful HTTP fallback arrived

Confirmed chart sequence incomplete

[Browser measurements and source times](dashboard-browser.json)

## Updated checkout with disposable storage

**PASS**

Quote transport `push`. Watchlist `pass`. Chart return `pass`.

New regular-session push tick matched five visible cells, timestamps and return shading

Cached revision changed while away; returned chart matched the authoritative replacement

CBRS showed **93.63** for the Yahoo update at 2026-11-27T14:31:01Z. Source time to browser arrival was 3852 ms. The visible row matched 104 ms after browser arrival.

[Browser measurements and source times](checkout-browser.json)

The SQLite check of the chart receipt returned **pass**.

Receipt 2 for AAPL matched the chart feed at 358.275 with source time 2026-11-27T14:31:00+00:00.

The check compares Yahoo data received by the application with what the local browser shows. An independent exchange price and the remote client connection are outside this measurement.

[Scheduler receipt](schedule.txt) · [Machine-readable results](result.json)
