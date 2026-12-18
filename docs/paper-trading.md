# Local paper trading

Approved automation and manual trades use the same receipt-driven Python broker.
Automation adds its reviewed-decision, freshness and account checks before submitting
and filling an order. [Automation approval and deduplication](paper-automation.md)

The dashboard's **Trade → Orders** panel shows USD cash, the selected ticker's
whole shares and P&L, plus the account's order history, rejection reasons and
linked fills. Enter a supported U.S. stock ticker such as MSFT or BRK-B in the
Live chart before submitting. Accounts start at **$1,000** with cash shared
across tickers. **Open positions** shows holdings and valuation across tickers.
Buy shares, sell a specified quantity, or close the selected position. Automation
records **Hold** to keep an existing position or **Wait** to stay flat. Both are
recorded without an order. All trades use the paper simulator.

Buy/sell quantities must be integer JSON numbers from 1 through 2147483647,
excluding booleans, strings and fractional numbers. The UI validates before
submission; invalid trade requests reaching execution become audited rejected
orders. A sell larger than current shares and a close from cash are rejected.
Close takes no quantity: it sells the entire remaining position at execution,
including changes caused by earlier pending orders.

## Order lifecycle and simulated execution

A submission records intent and a receipt-ID boundary. Only a later eligible Yahoo receipt for the same stock and account can change an order to filled. Live submissions use the recorder's high-water ID. Replay uses the cursor and virtual clock of its current session. Completed bars, chart pins, watchlist prices, and strategy recommendations supply no executable price.

| Submitted type | Buy condition | Sell condition |
| --- | --- | --- |
| Market | First eligible ask or last | First eligible bid or last |
| Limit | Price ≤ limit | Price ≥ limit |
| Stop | Price ≥ stop activates a market buy | Price ≤ stop activates a market sell |
| Stop-limit | Price ≥ stop activates a buy limit | Price ≤ stop activates a sell limit |

The current Yahoo stock-price receipt must contain a usable positive last trade to qualify. A quote-only message cannot advance an order. The broker uses the finite positive bid and ask carried together on a qualifying receipt when bid ≤ ask. Buys use the ask, and sells and closes use the bid. If a valid pair is unavailable, it uses the last trade on that receipt. Each fill stores its price source (`ask`, `bid` or `last`), original observation ID, receipt ID, source timestamp, executed-at receipt timestamp and unmodified market payload. The timestamp applies to the receipt's source observation. Independent quote timestamps, available size and execution at the displayed price are unverified.

Conditional orders evaluate the executable side for both triggering and filling. The triggering receipt may fill the order. A buy stop at $100 can fill at $107 if the next ask gaps up to $107. A buy stop-limit with that stop and a $102 ceiling activates at $107 and stays open. A later eligible ask of $98 fills it at $98, even though the price has moved back below the stop. Sells use the reverse inequalities. Equality counts, and an eligible improvement always uses the observed price.

All orders require a valid first-delivery stock receipt with a regular-session source timestamp. An explicit non-stock type or non-USD currency excludes the receipt. Older Yahoo stock payloads can omit type or currency. Exact repeats, explicit revisions and future source timestamps are skipped. Legacy manual market orders and closes permit a delayed regular-session source price received after submission. Conditional orders additionally require source time at or after submission, receipt time in the same regular session, and source-to-receipt age of at most 30 seconds. This age uses the recorded receipt clock, including during recovery. Existing automation approval, deadline and quote freshness checks still apply. The session calendar includes holidays and early closes.

Open orders persist across market closes and backend restarts until filled, rejected or cancelled. Stops waiting for the first crossing and activated stop-limits both have durable status `pending`; the trigger timestamp and IDs distinguish them. An eligible pending order may be cancelled by account and order ID. Concurrent fills and cancellations serialize in SQLite. Independent pending orders reserve neither shares nor cash. The broker processes them in order-ID order and rechecks balances at execution. An order that fails that check receives a rejection reason. Each order has at most one whole-quantity fill. Fees remain zero.

The receipt cursor, triggers, orders, fills, cash, shares, cost basis, P&L and associated audit changes commit together under `BEGIN IMMEDIATE`. An error rolls that receipt back for retry. Historical candle marks remain a separate valuation step. Price parameters accept up to eight fractional digits, from $0.00000001 up to (excluding) $1 billion. Money uses decimal arithmetic and SQLite text storage.

Accepted orders stay pending with the feed disabled, no next eligible receipt,
or at replay end. The backend keeps each live subscription active while its
ticker has an open position or a pending order, including when the user changes
charts or closes the page. Startup restores the subscriptions from SQLite.
The server processes committed receipts in receipt-ID order independently of
the dashboard, and marks each open position with the same ticker's completed
one-minute observed close. Realized P&L uses that ticker's weighted-average
cost and its sell fills. The dashboard reports the price and time of the last
valuation. Startup, live account reads and submissions also recover committed
receipts after the saved cursor.

## Brackets, OCO and trailing protection

A buy can carry a fixed stop-loss or a trailing stop, a take-profit, or both a stop and a take-profit. Until the entry fills, only its configuration is durable. The entry fill creates sell orders for its actual filled quantity in the same transaction. The children are behind that receipt's ID boundary. A cancelled or rejected entry creates no children. Submit a separate `protect` action with a share count to attach exits to an existing position.

Each group protects a disjoint quantity of one account and symbol. A fixed stop is a sell stop-market order. A take-profit is a sell limit. A trailing stop is a sell stop with a changing trigger. When either member of a pair fills, its sibling is cancelled atomically. Cancelling either pending member explicitly cancels the whole group. An independent sale uses unprotected shares first. If fewer shares remain than the outstanding groups cover, the newest groups shrink or cancel first. A close cancels all exits on the closed position. The broker re-reads each candidate before matching, so a sibling cancellation or resize is effective even on the same receipt. A new attachment exceeding unprotected shares is rejected and audited.

Trailing stops use the fresh eligible sell-side reference. With a valid pair this is the bid, otherwise the last trade. A fresh entry fill can initialize the high-water mark. An existing-position attachment, or a delayed market entry, begins tracking on the first eligible subsequent receipt. The dollar trigger is the high minus the distance, floored at zero. Percentage distance must be greater than zero and below 100; the trigger is the high multiplied by (1 − percent / 100). A new high advances the trigger; declines never lower it. Each advance records the high, old/new trigger and receipt. Activation state, trigger and high survive process restart.

The position's subscription and the backend receipt worker keep protection active independently of the chart or AI run. Stopping AI or restarting the backend cancels its pending reviewed entries under the existing approval rules. Protective children have independent request IDs and deterministic rules. An attached stop only executes on a qualifying recorded receipt. A feed interruption can leave it pending, and an exit after a gap can realize a price below the trigger.

## Reading execution markers

Each gray chevron represents one completed fill in the selected paper account and symbol. Buys point up below the candle low. Sells, including a close or protective exit, point down above the candle high. The closest chevron points toward the wick and additional fills extend the stack outward along a shared shaft. A ten-share fill produces one arrow. Two buys and four sells produce two chevrons below the candle and four above.

The chart joins authoritative fills to their filled orders, filters by account and symbol, and counts each fill ID once. It places a fill in the loaded candle whose start is at or before `executed_at` and whose backend `interval_end` is strictly later. A fill exactly on the boundary belongs to the next candle if one exists. The source timestamp stays in the audit record. A delayed print received after its source candle ended can therefore appear in a later candle. A time outside every loaded interval has no marker.

Changing the Live timeframe regroups the same fill IDs using the new coverage intervals. The chart waits for verified candles when switching tickers or restoring cached data. In replay, a fill also needs a receipt ID at or before the currently revealed cursor. A new replay session starts its own account. The native price-series primitive redraws from candle time and wick price during panning, zooming and resizing. A stack extending beyond the pane has an exact-count disclosure beneath the chart. Screen readers can read the count on each side of every marked candle.

The deterministic marker fixture places a ten-share buy in one candle and two buys with four sells in another. [Single buy](evidence/advanced-paper-2026-11-27/single-buy.png) · [Mixed stacks](evidence/advanced-paper-2026-11-27/mixed-stacks.png) · [Desktop chart](evidence/advanced-paper-2026-11-27/desktop-chart.png) · [Mobile chart](evidence/advanced-paper-2026-11-27/mobile-chart.png)

## Using and relocating the ticket

Under **Trade → Orders**, choose the order type and quantity, enter the displayed prices and submit with **Buy shares** or **Sell shares**. For a breakout entry, choose **Stop** and enter the buy threshold. For entry protection, select a fixed price or trailing distance, optionally enable a target, then submit the buy. The **Pending orders** list shows limits, triggers, execution state, group and parent links, and each trailing high-water mark. **Cancel protection** cancels both live legs in that group. [Advanced ticket](evidence/advanced-paper-2026-11-27/advanced-stop-limit-controls.png) · [Active trailing stop](evidence/advanced-paper-2026-11-27/active-trailing-stop-orders.png)

| Source | Responsibility |
| --- | --- |
| `backend/main.py`, `backend/live.py` | Supply live or replay submission boundaries, transport results, subscriptions and background receipt delivery. |
| `backend/paper.py`, `backend/paper_orders.py` | Own accounts, intent validation, matching, executable price selection, triggers, cancellation, transactions and recovery. |
| `backend/paper_protection.py` | Validate exit configuration, create child requests and orders, maintain disjoint ownership, advance trails and resolve OCO groups. |
| `backend/pnl.py`, `backend/automation.py` | Account for durable fills and valuations, and enforce approval on automated orders. |
| `frontend/src/paper-order-draft.js` | Represent the draft, determine field visibility, validate the active fields and build the API payload. |
| `frontend/src/usePaperTrading.js`, `frontend/src/main.js` | Own the draft and one account poll at workstation scope. Submit, cancel and retry requests, and discard responses from obsolete accounts. |
| `frontend/src/PaperOrderEntry.js`, `frontend/src/PaperTrading.js` | Render the ticket and the account's balances, pending orders, history and P&L. |
| `frontend/src/PaperOrderFeedback.js` | Show request errors and confirmed manual fills above the workspace. |
| `frontend/src/useMarketChart.js`, `frontend/src/execution-markers.js`, `frontend/src/CandleChart.js` | Join fills to verified candle coverage, render price-series arrows, and present exact counts for clipped stacks and assistive technology. |

To place the ticket above the chart later, mount `PaperOrderEntry` there with the existing `paper` prop and style its rows for the new space. Keep the controller in `main.js` and leave account history in `PaperTrading`. The backend request contract and polling lifetime already support this arrangement.

## Accounts, persistence and replay isolation

Paper tables live in the **existing mutable chart-config SQLite database**,
`backend/data/chart-config.sqlite3` (`ARBITRADE_CONFIG_DATABASE`). This reuses
existing SQLite state alongside named indicators without writing execution
state into immutable recorded market observations. `ARBITRADE_DATABASE` still
selects the separately read observation database. Tests use disposable copies.

The live account ID is `live`, retained across refresh and backend restart.
Its first creation records the current last saved receipt, so preexisting
history cannot immediately fill a new order. It is bound to the observation
file path; using another observation database requires separate account state.

Each replay connection has its **own** `replay-<uuid>` account. New orders match
the replay ticker and use the current receipt and clock. Only `next` delivers its newly revealed
observation to execution. Reading account state and indicator `refresh` cannot
peek ahead or fill against future rows already stored on disk. Live receipts
never update replay accounts; replay does not spend live paper cash.

Restarting/reconnecting replay (including selection/window/timeframe changes)
creates a new $1,000 simulation account. Prior replay orders/fills remain in
SQLite for audit and can be read by account ID; their inactive sessions accept
no new actions. Retrying an already recorded request remains idempotent even
when the replay session is closed. Resuming an old replay execution account is
not implemented. The UI labels this behavior explicitly.

Stored tables:

- `paper_accounts`: ID/mode, observation file, USD cash, creation time, last receipt.
- `paper_positions`: whole shares by account/symbol (nonnegative).
- `paper_orders`: ID/account/request ID/symbol/side/quantity/submission time,
  receipt boundary/status/rejection reason.
- `paper_fills`: unique linked order, quantity/price/zero fees, original
  observation ID and receipt ID, source/execution timestamps, decoded market
  observation payload. Observation IDs refer to the file recorded on the account.
- `paper_requests`: stable ID + canonical intent, order link or no-order result.
  Original invalid quantity is retained in this intent even if order quantity
  is unavailable. Hold/wait are audited here without creating orders.

### Backward-compatible migration

Startup checks the existing columns inside an explicit SQLite write transaction, adds missing terms and relationship columns, creates the event table and indexes, then runs the existing P&L backfill. Existing market orders default to `market`, historical fills to `last`, and ordinary orders to `manual`. Stored automation-attempt links identify historical automated orders. Existing cancellation reasons are copied to the dedicated cancellation field. No new fill, order, account, request or replay ID is assigned to historical data. Legacy request JSON and the original columns remain readable. The frozen old-schema migration test compares every pre-existing row on two successive startups.

`paper_orders` stores limit/stop prices, stop activation time and receipt/observation IDs, origin, cancellation reason, the entry configuration, parent/group/role and trail distance/high. The durable `stop_price` holds the current effective trailing trigger. The first child ID identifies its protection group. Each generated child has an internal request record linking it to its entry or attachment request. `paper_order_events` records trigger, protection activation, resizing, trailing advancement and cancellation. `paper_fills.price_source` identifies the executable quote used for the fill. Ordinary account polling omits the event history; request `GET /api/paper/account?account_id=live&include_events=true` to inspect it.

## Request retries and the shared execution function

Vue generates one UUID for each explicit intent. The error dialog offers
**Retry** when the server could have received the request and its outcome remains
unconfirmed. Retry resends the same ID and exact intent. The server uses the
account and request IDs to return the same order's current status without
creating a duplicate. Reusing an ID with different details returns HTTP 409.
Validation and broker rejections show the specific reason so the user can correct
the order. Request IDs and their results remain durable in SQLite.

The account poll distinguishes accepted pending orders from fills. A newly
confirmed manual fill submitted in the current account view shows the ticker,
quantity, and fill price. When browser audio is available, it plays the D6–D7
metallic chime with 115 ms between strikes and a gradual stereo decay. Reloaded
history stays silent.

Both HTTP and approved automation call `PaperBroker.execute(...)` in
`backend/paper.py`. Server/runner code owns the market context; no client fill
price, observation ID or replay clock is accepted as execution context.

```python
broker.catch_up_live()
order = broker.execute(
    'live', request_id='stable-id-for-this-intent', action='buy', symbol='AAPL',
    quantity=4, after_receipt_id=broker.market_cursor(),
)
```

`execute` submits/validates/deduplicates; receipt delivery through
`observe`/`catch_up_live` fills pending requests. A decision agent must generate
one stable ID per intended action and reuse it on retries, rather than creating
a new ID for a transport retry.

- `GET /api/paper/account?account_id=live`: balances/positions/orders/fills,
  simulation/currency/zero-fee metadata. Live reads can process newly arrived
  committed receipts; replay reads cannot advance execution.
- `POST /api/paper/actions`:

```json
{"account_id":"live","request_id":"stable-id-for-this-intent","action":"buy","symbol":"AAPL","quantity":4}
```

Response contains `result` and current `state`. Business rejection is a normal
response with `status: rejected` and a reason, retaining the audit record.
Malformed/unsupported requests return 422; conflicting retry IDs return 409.
For close/hold/wait, omit quantity or send null. Manual orders support U.S. stock
tickers in Yahoo format. Reviewed automation uses AAPL.

### Advanced action examples

Send advanced requests to `POST /api/paper/v2/actions`. An older server rejects that route. Compatible market-only clients can keep using the original action endpoint. Responses contain the current result and account state. A successful existing-position attachment returns its first protective child order; its siblings share the group ID. All requests need a fresh request ID for a new intent. Retry the same ID and intent after a transport failure.

```json
{"account_id":"live","request_id":"breakout-1","symbol":"AAPL","action":"buy","quantity":3,"order_type":"stop_limit","stop_price":"100","limit_price":"102","protection":{"trailing_mode":"dollars","trailing_distance":"5","take_profit":"125"}}
```

```json
{"account_id":"live","request_id":"protect-existing-1","symbol":"AAPL","action":"protect","quantity":2,"protection":{"trailing_mode":"percent","trailing_distance":"4"}}
```

Use `stop_loss` for a fixed protective price. Omit inactive fields. A paired fixed stop must be below its take-profit. To cancel, send `{"account_id":"live","request_id":"cancel-1"}` to `POST /api/paper/orders/{order_id}/cancel`. The server checks ownership, session and pending status. Account snapshots advertise `order_protocol_version` for client compatibility.

## Repeatable browser SmokeTest

Run these modes from the repository root to capture the advanced controls and execution-marker fixtures separately. Each mode starts local services, operates the Vue UI in Chromium, reads the disposable ledger, saves evidence and cleans up.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.multi_ticker_paper_smoke --advanced --output /tmp/arbitrade-advanced-controls
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.multi_ticker_paper_smoke --markers --output /tmp/arbitrade-execution-markers
```

The recovery check starts two successive backend processes against the same disposable ledger, with zero frontend processes or browser pages. It checks the recovered trailing trigger, held subscription, exit, sibling cancellation and final balance. [Observed recovery](evidence/advanced-paper-2026-11-27/restart-without-frontend.json)

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.protection_recovery_smoke
```

Run the original multi-ticker smoke separately.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.multi_ticker_paper_smoke
```

The multi-ticker runner uses the production FastAPI lifecycle with a constructed
Yahoo transport. Chromium submits AAPL and MSFT trades, switches charts and
closes the page. A read-only SQLite connection verifies that the backend
keeps the MSFT stream, rejects unrelated and non-USD quotes as fill prices,
and updates the right positions independently. The runner also verifies
restoration from a persisted pending order at startup and cleans up its
browser, services and disposable databases.

Run the original AAPL regression with this command.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.paper_smoke --output /tmp/arbitrade-paper-results
```

The runner starts isolated FastAPI/Vite (18000/15173), opens system Chromium,
uses disposable observations and a disposable existing-style chart-config
account DB, operates the Vue controls, and supplies labeled constructed prices
**after** the corresponding pending request. The test-only app is
`scripts.paper_fixture:app`; production exposes no quote-injection endpoint.
The fixture has fixed regular-session source times on November 10, with actual
receipt times at the test's later arrival/submission time.

| Action | Next arriving price | Cash | Shares |
| --- | --- | --- | --- |
| Start | None | $1,000 | 0 |
| Buy 4 | $100 | $600 | 4 |
| Retry same buy | No additional fill | $600 | 4 |
| Sell 1 | $110 | $710 | 3 |
| Close remaining 3 | $105 | $1,025 | 0 |
| Sell from empty account | Rejected | $1,025 | 0 |
| Actual backend restart + refresh | Exactly 3 persisted fills | $1,025 | 0 |

The browser/SQL comparison passed on November 11, 2026. A separate replay
account also stayed pending despite saved future prices; its first newly
revealed price triggered an insufficient-cash recheck rejection and left live
cash unchanged. Exactly **three fills globally** persisted. Backend unit tests
also verify actual replay fills only against delivered observations, concurrent
retries, FIFO resource rechecks, recovery, and full rollback on injected failure.

[Checked panel after restart](screenshots/paper-2026-11-11/after-restart.png),
[full phase/SQL report](screenshots/paper-2026-11-11/report.json),
[verification and failures](verification.md). The runner removes both disposable
DBs and cleans up its browser/services. The advanced controls, marker and
protection recovery fixtures likewise use constructed receipts. Execution of an
advanced order against a new real-time Yahoo feed remains unverified.
