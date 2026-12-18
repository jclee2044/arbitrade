# Apply reviewed decisions to paper trading

Open **Trade → Automation** and click **Play**. **Starting…** means the server is
registering the run. If the response is lost, the panel checks the same request
before a retry can create another run. The opening review uses the latest closed regular-session
candle, the applied SMA windows and the account at Start. It can record **Wait**,
**Hold**, or a trade proposal for review. Orders can come from candles that
close after Start. Cash indexes are analysis-only. Keep the dashboard open so
it can render and capture completed candles. Replay uses its manual controls.

For every newly completed candle, the server claims a durable candle key and
freezes its market/account snapshot. Intraday reviews freeze the latest 200
chart candles with earlier recorded observations for indicator warm-up. The
snapshot records the start of that source range. Vue renders those records with the
shared manual-chart renderer and native PNG export. The fresh capture goes to
the existing analyst/reviewer services. No stale preview is reused. A missing or
invalid capture becomes a saved failed decision with a skipped execution. With a
valid capture, unclear or conflicting visual evidence can support waiting.
The outcome row shows the SMA signal, proposal and short reason, paper action
and balances. Missing SMA history, gaps in the observed bars, review timeouts
and expired trade signals have distinct outcomes. A fill shows its saved cash,
shares and P&L. Details includes the original snapshot, review, explanation and
chart image when available. Decision history lets you revisit an attempt.
Focusing the chat pins the decision during follow-ups. Voice uses that same
selection. Gray entry and exit arrows mark simulated fills on the execution candle.

**Stop** disables the run in SQLite and cancels its pending
orders in the simulator transaction. Late model replies can finish their saved
analysis but cannot execute. The UI stops initiating captures immediately and
waits for server confirmation; a network failure is shown as an unconfirmed
Stop, with retry available. Changing chart account/symbol/interval/SMA windows
requests Stop; unmounting sends a Stop request. Server restart disables every
run and cancels pending automation orders before market catch-up. Start again
explicitly after restart. Browser crashes/network outages cannot deliver a Stop
request; pending orders still face the short age limit below. New analyses need
an open browser and working transport. Automation is off by default.

## Accounts and approval

Start on an observation source containing constructed `test_data` automatically
selects a separate `test-...` paper account, initially $1,000 cash/zero shares.
Its ID appears in Details, survives restart for deduplication and never
shares balances with the ordinary live account. SmokeTest uses disposable
SQLite files and removes this account with them. A newly tainted/mismatched live
snapshot is skipped rather than permitted to trade the live account; Start again
selects the test account. Account identity stays fixed throughout a decision.

Application requires all of these checks inside the simulator transaction:

- The run is still enabled and the decision belongs to its account, strategy,
  symbol, interval and completed candle.
- The stored snapshot hash, same-image hashes and complete input match the saved
  decision. For a trade, the analyst must find sufficient, readable chart
  evidence that agrees with Python's SMA calculation. The reviewer must
  independently affirm the exact action and Python must save `trade_supported`.
- Python's frozen account/strategy rules pass: buy on up, sell/close on down;
  hold requires holdings and wait requires flat cash. Buy/sell use the frozen
  configured whole-share size. A changed simulator size skips the decision.
- Constructed data can execute only within its isolated test account. It retains
  its ordinary decision-level `paper_order_eligible=false`; the automation test
  route separately permits a fully reviewed, complete test simulation.

An SMA crossover makes a trade eligible for evaluation. When evidence leaves
unresolved uncertainty, WAIT stays flat and HOLD preserves the open position.
A reviewed WAIT or HOLD is recorded as `no_order` with one short reason.
Unsupported trades, reviewer disagreement, output or provider failures and
stale or stopped decisions are recorded as `skipped` with their own audit codes.
No new order or fill is created in either case. Buy and sell submit the configured
size. Close exits the whole current position.

## Fill rules, Stop and deduplication

Orders use the existing simulator's next eligible newly received regular-session
quote. Immediately before fill,
the same transaction rechecks approval/run state, current cash/shares, decision
age and whether it was already handled. Decision age must be between 0 and 120
seconds after candle end. The quote must be at most 30 seconds old at actual
processing time. The background broker expires queued orders after the deadline.
Orders and Automation read the latest committed broker state during catch-up.
Fees stay zero; manual orders retain their existing rules. FIFO manual orders
can consume resources first; automation then rejects insufficient cash/shares.

`automation_attempts` has a durable unique key of account/strategy/symbol/interval/
candle. The strategy ID includes both SMA windows. Claims, repeat Analyze calls
and repeated Apply calls cannot create another analysis or fill for that key.
Starting another configuration revokes the older run for the account/symbol.
One active controller is supported; another Start replaces the old run. There
is no repeat analysis for the same candle. Play can display the saved result
when the opening candle already has a decision. A restart preserves the key and
audit outcome.

The simulator commits its receipt cursor, order/fill, cash/position, fill-linked
P&L and the attempt's decision/order/fill link in one transaction. If P&L insertion
fails, the whole fill/application rolls back and the ordinary receipt recovery
can retry it. Stop's cancellation and fill transactions serialize in SQLite:
a fill committed before Stop is retained; no new fill can commit after Stop's
acknowledged disable. Independent completed-candle P&L marks retain their normal
behavior and may change while balances are unchanged.

## API and storage

- `GET /api/paper/automation?run_id=...`: run, up to 50 account attempts, saved
  decision results, account, orders, fills, summary and fill-linked P&L. Omit
  run_id for the latest.
- `POST /api/paper/automation/start`: account_id=live, symbol, interval,
  short_window, long_window. The dashboard uses `run_only` for the Start
  acknowledgment. The backend chooses isolated test routing if needed.
- `POST /api/paper/automation/{run_id}/stop`: revoke and cancel.
- `POST /api/paper/automation/claim`: run_id and candle_timestamp. Use
  `initial=true` for the already closed opening candle. An existing candle
  key returns `claimed=false` and its saved attempt.
- `POST /api/paper/automation/attempts/{id}/analyze`: capture (same PNG/manifest
  format as manual analysis) or capture_error. At most one analysis per claim;
  saves the result and attempts application only for that enabled run.
- `POST /api/paper/automation/attempts/{id}/apply`: idempotently return/apply its
  already linked decision. It cannot attach a manual/arbitrary decision ID.
- `GET /api/decisions/{id}` now also includes an application link/status when
  that decision belongs to automation.

Three additive tables in the existing state database: automation_accounts,
automation_runs and automation_attempts. Existing paper/decision tables and
historical data remain intact. The snapshot schema permits explicit test-mode
accounts; inactive replay accounts remain prohibited.

## Verification

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m unittest backend.test_automation -v
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.automation_smoke --output /tmp/arbitrade-automation-results
```

The controlled browser test clicks Start, completes a fixture up crossover,
captures a fresh PNG and compares provider and saved bytes. It retries the
approved application and observes exactly one buy of 4 shares at $20, leaving
$920 cash and 4 shares. The reviewer veto, malformed reply and provider
failure appear as skips. An uncertain down crossover shows HOLD with $920 and
4 shares. The reviewed close fills at $10, leaving $960 and zero shares, and
an uncertain up crossover shows WAIT with those same balances. Both
abstentions show **No order**. Stop and an actual restart retain the audit
trail and deduplicate the original candle. SQLite verifies order and fill
counts, balance and P&L links, the capture bytes and the other account's
unchanged balances. The test cleans up its services and disposable storage.

The [wait-policy verification](verification.md#paper-automation-opening-review-and-timeouts-on-omarchy) records
the controlled browser and unit tests. Earlier tests and a separate live chat
observation are in [verification.md](verification.md)
and screenshots/automation-2026-11-11/report.json. **Provider responses for this
feature's execution checks were mocked**, with constructed recorded prices. No
new live model request or live-account automation trade was made. The review
backend retains Yahoo ON and automation stopped; actual unattended/live-model
execution is not claimed as verified.
