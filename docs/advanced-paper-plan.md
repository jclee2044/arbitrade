# Advanced paper trading implementation plan

## Discovery and design review

Local main is at `2e9e5e5` with two local commits and existing unstaged assignment, market-data and dashboard changes. The current handoff accurately identifies the uncommitted tree and earlier 187-test result. Production services and the personal ledger are outside the verification target. The relevant code is in `backend/paper.py`, `pnl.py`, `automation.py`, `live.py`, `main.py`, `replay.py`, and the Vue chart and PaperTrading components. Existing SQLite tables, serial broker catch-up, guarded automation and production-lifespan multi-ticker fixture provide the implementation base.

The execution transaction already owns receipt progress, FIFO ordering, all-or-nothing fills and cost basis. Extend it directly. Keep strategy decisions separate from order types. The installed Yahoo schema includes optional bid and ask. Trust a finite positive, noncrossed pair from the same eligible receipt, otherwise disclose last-trade pricing. Never mix streams or look up a bar for an execution. Legacy market orders permit delayed regular-session source prices. Conditional evaluations additionally need a fresh, in-session receipt. Automation approval continues to apply to the original automated order. Existing SQLite initialization uses executescript, which commits implicitly; apply additive migration and backfills within the subsequent explicit write transaction. Preserve legacy request payload equality and historical IDs.

One protection group owns a disjoint quantity of one position. Its sibling exits refer to the same shares. Process independent orders in ID order without reservations. Re-read pending status/quantity after earlier orders in the same transaction. Consume unprotected shares first on independent sells, then reduce newer groups before older ones. Entry-attached exits start on a later receipt than the fill. Using the bid or last as the trailing reference avoids tracking a theoretical sale at the ask. Use a compact order event ledger to explain trigger/adjustment/cancellation/resize. These choices support later translation of familiar order terms without adding a brokerage adapter.

The existing chart library (Lightweight Charts 5.3) has no native shared-shaft stacked marker. Use a price-series drawing primitive. Map execution time to the displayed candle's actual half-open coverage interval; avoid nearest-bar placement across gaps. One authoritative fill ID contributes one chevron regardless of quantity or origin. Preserve the application's explicit replay account lifecycle. Compare against photo 1 using the V-shaped strokes, overlap, shaft and wick separation; photos 2 and 3 are context for a future layout. Limit additional controls to the existing panel. No package changes are required.

## Implementation and acceptance gates

| Sequence | Objective and affected components | Gate before advancing |
| --- | --- | --- |
| 0 | Verify handoff, inspect backend, frontend, dependencies, Git state and isolated tests. Review transaction boundaries, migration compatibility, quote reliability, resource competition, chart mapping and layout. | Existing backend discovery, Vite build and multi-ticker browser baseline recorded. Complete dependency and acceptance plan reviewed. |
| 1 | Add the order model, migration, validation and cancel contract to PaperBroker, SQLite and the paper action transport. Keep legacy callers compatible and conditional intents safe during implementation. | Disposable pre-change database (including live/replay and original ledger) upgrades twice without loss; old/new requests retry, conflicts and scoped cancel work; paper, P&L and automation regressions pass. |
| 2 | Implement side-specific prices and market, limit, stop and stop-limit evaluation in the existing receipt transaction. Persist stop activation and fill pricing provenance. | Deterministic sequence tests cover both sides, breakout, gaps, improvement, unfilled activated limit, cancellation, FIFO resources, invalid/stale receipts, rollback and restart; broker and automation regressions pass. |
| 3 | Add bracket configuration, attachment, OCO, fixed/percent trailing high-water persistence, ownership and resize logic. Reuse backend subscriptions and runtime worker. | Entry activates only on fill, either leg cancels its sibling, trails ratchet through restart, reductions/closure reconcile, retries and failed transactions cannot double-exit; scoped replay, automation shutdown and closed-page/backend worker verification pass. |
| 4 | Expose draft validation, submission, retry, attach, cancellation and lifecycle in the existing Vue panel. Keep API, order entry and layout separable. | Browser submits and cancels advanced orders, attaches trailing protection, receives actual fills and rejection/status, and captures controls. Existing market/P&L flows and production build pass. |
| 5 | Join authoritative fills to account/symbol, integrate a chart primitive and deterministic screenshot fixture. Handle viewport clipping, large stacks, duplicate reads, cached chart switches and replay receipt cutoffs. | Check singles, stacked buys/sells, mixed sides, share-count independence, all origins, replay, refresh, ticker changes, timeframe regrouping, pan/zoom and phone. Inspect actual rendered screenshots against photo 1. |
| 6 | Run full relevant regression and integration checks, document architecture, file roles, simulation limits, migration, screenshots, observed results and handoff. | Re-run full backend discovery, build and relevant paper, automation, P&L, chart and multi-ticker Chromium workflows; inspect evidence and working changes for student review. |

Each phase records its commands, outcome and corrections in [verification](verification.md#advanced-paper-trading). Deterministic tests use temporary storage, never the personal portfolio. There is no deployment or commit in this plan.

## Phase results

| Phase | Verification result |
| --- | --- |
| 0 · Discovery | Passed. Verified the handoff against the working tree, reviewed the plan and passed the 187-test baseline, browser smoke and build. |
| 1 · Order model | Passed. Upgraded a historical fixture twice, retained its original ledger and idempotency keys, and checked the versioned HTTP actions and scoped cancellation. |
| 2 · Matching | Passed. Forty-three combined tests covered market and conditional execution, quote improvement, gaps, FIFO competition, session boundaries, rollback and recovery. |
| 3 · Position protection | Passed. Fifty-four combined tests covered ownership and OCO. A real backend restart restored subscriptions and completed an exit without any frontend. Three additional edge cases passed before final discovery. |
| 4 · Panel | Passed. Five draft tests, build, advanced controls and existing manual Chromium flows passed. Ticket layout and API ownership were reviewed independently. |
| 5 · Markers | Passed. Five marker tests, independently measured browser pixels, SQL, actual automated/protective fills and reference-inspected desktop/mobile captures agreed. The frozen chart also retained the arrows. |
| 6 · Final integration | Passed. All 220 Python tests, 10 JavaScript tests, production build, 10 Chromium workflows and headless restart verification passed. New code is ready for review in the checkout. |

## Review map

| Area | Files changed for this feature | What to review |
| --- | --- | --- |
| Order intent and matching | `backend/paper.py`, `backend/paper_orders.py` | Backward-compatible initialization, request IDs, pending orders, quote selection, trigger latching, atomic fill and cursor updates. |
| Position protection | `backend/paper_protection.py` | Parent/child requests, shared OCO quantity, trailing trigger history, group cancellation and position resizing within the broker transaction. |
| Transport and approval | `backend/main.py`, `backend/automation.py` | Server-owned submission boundaries, scoped cancel and versioned actions, automation stop/restart cancellation and ordinary broker subscriptions. Existing P&L, replay and market-data modules supply inputs. |
| Ticket and order management | `frontend/src/paper-order-draft.js`, `usePaperTrading.js`, `PaperOrderEntry.js`, `PaperTrading.js`, `main.js`, `style.css` | Pure validation and payloads, account-scoped polling and retries, conditional controls and lifecycle display. |
| Chart | `frontend/src/execution-markers.js`, `useMarketChart.js`, `CandleChart.js`, `main.js` | Authoritative fills, coverage and replay cutoff, native chart-coordinate drawing, accessible counts and chart capture. |
| Backend regression tests | `backend/test_order_intents.py`, `test_paper_api.py`, `test_paper_migration.py`, `test_conditional_orders.py`, `test_conditional_receipts.py`, `test_position_protection.py`, `test_paper.py`, `test_automation.py` | Old ledger upgrade, invalid input, competing orders, eligible receipts, delegated exits, real approval guards, transaction and restart recovery. |
| Browser and headless verification | `scripts/multi_ticker_paper_fixture.py`, `multi_ticker_paper_smoke.py`, `advanced_orders_smoke.mjs`, `execution_marker_fixture.py`, `execution_marker_smoke.mjs`, `automation_smoke.mjs`, `protection_recovery_smoke.py`, `test_paper_order_draft.mjs`, `test_execution_markers.mjs` | Disposable services, SQL assertions, chart pixels and headless worker evidence. |
| Documentation and evidence | `README.md`, `docs/paper-trading.md`, `docs/design-pipeline.md`, this plan, `docs/verification.md`, `docs/evidence/advanced-paper-2026-11-27/`, `prompts/165-advanced-paper-trading.md`, `handoffs/current.md` | Semantics, migrations, simulation limits, student review, verification record and repeatable commands. |

The [paper trading guide](paper-trading.md) describes the public contract and the [ticket relocation](paper-trading.md#using-and-relocating-the-ticket). The [verification record](verification.md#advanced-paper-trading) identifies the checks that ran and links their evidence. The working tree also contains earlier assignment, market-data and dashboard work outside this feature.
