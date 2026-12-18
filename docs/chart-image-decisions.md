# Chart assessment Decision API

The `/assess-chart` skill in Chart Evaluator captures the actual visible chart, including
volume and displayed overlays. It does not reconstruct a frozen chart from database
rows. The capture uses the last visible candle as its cutoff. Scroll or zoom before capturing to choose the evidence. A forming candle
is permitted.

## Input and choice contract

`POST /api/decisions` accepts `{"capture": {...}}` with these fields:

- `image`: PNG data URL from the live chart canvas.
- `ticker`, `interval`, `captured_at`, `candle_timestamp`, `visible_candles`.
- `last_quote_at`, `last_source_at` (nullable), `is_stale`, `volume_status`.
- Optional `weekly_readings` for a weekly capture, bound to its cutoff and visible history. The latest and previous visible bar carry high, low, close, volume, completion, prior range and comparable participation. Other intervals use the regular capture.
- Optional `data_mode` (`live` or `replay`). Older captures can omit it.

The server rejects extra capture fields, invalid timestamps/counts and invalid or
blank PNGs before calling the provider. Bounds, CRC and decoded image validation
reuse the existing PNG validator. Snapshot-bound PNGs from the paper workflow are
rejected by this image-only handler. Source times are provider-derived, not independently
verified. During regular hours the capture uses source quote freshness. Between
regular sessions, the exchange calendar and the rightmost visible candle
determine whether a Live chart reaches the expected period. Weekly stamps
identify the week. Candle and volume coverage are separate. The chat disclosure shows
**Regular session closed** or **Older chart**. Replay remains historical and
unknown volume stays unavailable.

The outgoing request includes the chart PNG, capture metadata, a short note on
forming candles, volume and source timestamps, and one choice question. The
question asks for a read-only decision on the actual trade setup as of capture
time. It calls for `wait` when the supplied evidence is insufficient, unclear, or
stale. The three choices are `long`, `short` and `wait`. The model reads the
displayed price, volume, overlays and indicators from the PNG. On weekly charts the browser uses up to the 14 rightmost visible bars to calculate the accompanying readings. The choice model also receives a description of their price and volume structure. Gaps, unconfirmed weeks and incompatible volume sources leave comparisons unavailable. Market and sector series require their own evidence. The question includes the shared book and swing guidance.
The model applies each check only when the capture supports it. For example, it
can read a visible pivot, while a sector comparison requires supplied sector
evidence. [Market Analysis](weinstein-market-analysis.md) adds measured weekly
context through its own chart request. The backend uses OpenAI Decisions
`POST /v1/decisions` with `gpt-6-luna` through the existing HTTP adapter.
[Official Decisions guide](https://developers.openai.com/api/docs/guides/decisions).

### Dated weekly comparisons

Weekly captures may include up to 52 visible dated bars with price, completion and volume source. The API verifies order, count and agreement with the last two displayed bars. The usual Decision API request keeps its two-bar summary. A dated comparison reads the bounded history locally as needed. For example, ask whether a proposed weekly wave two breached the low where wave one began, giving both wave-one dates. Or name the breakout week and the retest week and ask whether the original pivot held. In Live, an ordinary dated lookup can use completed historical weeks. In Replay and visible-only assessments, a missing dated history leaves the comparison unverified.

For supported older, labeled Arbitrade weekly PNGs, the API can give the choice model an approximate reading of the printed axes, candle and volume geometry and labeled SMA. The original PNG is preserved. [Examples and limitations](chart-evaluator-audit.md#resolving-the-remaining-misses)

## Display, storage and errors

The chat reply explains the setup using the available chart evidence. **Tools and results** shows the validated choice, status, ticker, interval, freshness, volume status, record ID, provider, model and saved context. The Decision API provides the choice and optional confidence or probabilities. Chart Evaluator writes its own evidence-based explanation. SQLite retains the PNG. Failures
show missing credentials, timeout, refusal, malformed response or provider error;
none substitutes a wait choice. Invalid capture input returns HTTP 422. Provider
errors are stored with a null choice and sanitized codes, never arbitrary provider
text or credentials. There is one bounded provider call and no retry or reviewer.

The additive `classroom_decisions` SQLite table stores the image and result separately
from paper decisions. `GET /api/decisions/{id}` retrieves a saved result and
`GET /api/decisions/{id}/image` retrieves its exact PNG. This path never reads
market records, looks up an account, or creates paper orders/automation attempts.
Long/short are interpretations only. It does not add a chart marker.

**Trade → Automation** uses the separate buy/sell/hold/wait/close
workflow and frozen numeric evidence. Chart image records cannot be applied through
that workflow. Existing paper records are preserved. Voice continues to use paper
decision records; it does not automatically discuss an image-only result.

## Decision flow

The chart decision follows four stages.

```mermaid
flowchart TD
    A[Capture visible chart and context] --> B[Validate and ask OpenAI for long, short or wait]
    B --> C[Validate and save answer or error]
    C --> D[Display result]
```

## Configuration and verification

Use repository-root `.env` beside frontend/backend; `.env.example` is a placeholder.
Precedence: existing process environment, root `.env`, legacy `backend/.env` fallback.
Restart FastAPI after changes. No credential values need to be displayed or moved.
Both `.env` paths are already ignored by Git. No new package is required.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m unittest backend.test_classroom_decisions backend.test_automation -v
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.classroom_smoke --output /tmp/arbitrade-classroom-results
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.automation_smoke --output /tmp/arbitrade-classroom-automation
```

The chart image SmokeTest starts isolated services and Chromium, captures the chart,
compares visible answers with storage, audits the outgoing image/context payload,
checks all paper records and cleans up. It tests long/short/wait and controlled
malformed/timeout/provider failures without loading `.env` or making a live model
request. The automation browser check separately exercises the paper path.
See [verification](verification.md) for observed results and limitations.

## Ticker comparison and market overview

For visual comparison, use [Split view on the desktop Live chart](../README.md#compare-charts-on-desktop). The chart research API accepts two to eight tickers. Its screenshot endpoint extracts registered ticker labels from a PNG in memory on Omarchy using Tesseract 5 and English language data. Market prices and signals come from Yahoo daily bars.

| Endpoint | Input | Output |
| --- | --- | --- |
| `POST /api/decisions/screenshot-tickers` | `{"image":"data:image/png;base64,…"}` | `tickers` recognized from the registered roster, with watchlist index aliases resolved |
| `POST /api/decisions/compare` | `{"tickers":["AAPL","MSFT"]}` | Expected session, source, rule version, optional leader and per-ticker facts, rule verdicts and rank |
| `GET /api/decisions/market-overview` | None | Expected session, source, four close-to-close percentage changes, market read and guidance |

The screen evaluates each ticker from a hypothetical flat position. It applies
the existing daily 20/50 baseline and the SMA 200 and EMA 200 variants to at
least 200 consecutive completed sessions ending on the same expected date.
Only a new upward crossover on that date can qualify. The two filtered
variants require the close to be strictly above their respective averages.
Entries rank by the number of variants passing, then by descending percentage
spread between SMA 20 and SMA 50, then ticker alphabetically. A missing latest
bar or missing warm-up leaves the symbol unranked. These ranks describe rule
agreement at the stated close and carry no return estimate. The endpoint returns the top result among tickers with usable history.

The four benchmarks are equally counted. Three or more moves in one direction
yield **broadly higher** or **broadly lower**, respectively. Four zero moves
yield **flat**. Other complete readings yield **mixed**. Missing either close
for any benchmark yields **incomplete**, with the available moves still visible.
During open hours the latest completed session is generally the prior session.
The screen can briefly show incomplete after the close while a post-close Yahoo
download is pending. `as_of` is the expected session's scheduled close in UTC.

This research path runs without a model call. Provider history is cached beside
the observation database in its own directory. Screenshot bytes and comparison
results are transient, and the research endpoints have no paper order actions.
The chart image SmokeTest above exercises the endpoints with constructed daily history and the installed local OCR binary.
