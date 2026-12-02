# Assignment Decision API

The main **Decision API** button captures the actual visible chart, including
volume and displayed overlays. It does not reconstruct a frozen chart from database
rows. The capture uses the last visible candle as its cutoff, as in the classroom
example. Scroll or zoom before capturing to choose the evidence. A forming candle
is permitted.

## Input and choice contract

`POST /api/decisions` accepts `{"capture": {...}}` with exactly these fields:

- `image`: PNG data URL from the live chart canvas.
- `ticker`, `interval`, `captured_at`, `candle_timestamp`, `visible_candles`.
- `last_quote_at`, `last_source_at` (nullable), `is_stale`, `volume_status`.

The server rejects extra capture fields, invalid timestamps/counts and invalid or
blank PNGs before calling the provider. Bounds, CRC and decoded image validation
reuse the existing PNG validator. Snapshot-bound PNGs from the paper workflow are
rejected by this classroom handler. Source times are provider-derived, not independently
verified. Freshness is conservative: disconnected, replay, missing-source-time and
old data are marked stale. Unknown volume is unavailable, never invented as zero.

The outgoing request contains one `input_text` caveat, one `input_json` object
with only identifying context, one `input_image`, and one choice question.
No OHLCV arrays, calculated indicator values, crossover labels, balances, positions,
strategy rules or prior answers are sent separately from the image. Static choice
instructions match the supplied assignment. Choices are exactly `long`, `short`,
`wait`, without position-aware hold/exit meanings. The backend uses OpenAI Decisions
`POST /v1/decisions` with `gpt-6-luna` through the existing HTTP adapter.
[Official Decisions guide](https://developers.openai.com/api/docs/guides/decisions).

## Display, storage and errors

The summary prioritizes the validated choice/status and ticker, interval, freshness
and volume status. **Decision details** contains the record ID, provider/model and
saved context/question/answer, including timestamps. The PNG remains saved without
an on-page preview or image link. It retains optional confidence/probabilities when
supplied without requiring them. The model supplies no written rationale. Failures
show missing credentials, timeout, refusal, malformed response or provider error;
none substitutes a wait choice. Invalid capture input returns HTTP 422. Provider
errors are stored with a null choice and sanitized codes, never arbitrary provider
text or credentials. There is one bounded provider call and no retry or reviewer.

The additive `classroom_decisions` SQLite table stores the image and result separately
from paper decisions. `GET /api/decisions/{id}` retrieves a saved result and
`GET /api/decisions/{id}/image` retrieves its exact PNG. This path never reads
market records, looks up an account, or creates paper orders/automation attempts.
Long/short are interpretations only. It does not add a chart marker.

**Review paper proposal** retains the prior snapshot/image analyst/reviewer controls.
**Trade → Automation** continues using its existing buy/sell/hold/wait/close
workflow and frozen numeric evidence. Classroom records cannot be applied through
that workflow. Existing paper records are preserved. Voice continues to use paper
decision records; it does not automatically discuss a classroom result.

## Educational flowchart

Four concise stages appear under **How the Decision API works**:

```mermaid
flowchart TD
    A[Capture visible chart and context] --> B[Validate and ask OpenAI for long, short or wait]
    B --> C[Validate and save answer or error]
    C --> D[Display result]
```

## Configuration and verification

Use project-root `.env` beside frontend/backend; `.env.example` is a placeholder.
Precedence: existing process environment, root `.env`, legacy `backend/.env` fallback.
Restart FastAPI after changes. No credential values need to be displayed or moved.
Both `.env` paths are already ignored by Git. No new package is required.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m unittest backend.test_classroom_decisions backend.test_automation -v
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.classroom_smoke --output /tmp/arbitrade-classroom-results
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.automation_smoke --output /tmp/arbitrade-classroom-automation
```

The classroom SmokeTest starts isolated services and Chromium, captures the chart,
compares visible answers with storage, audits the outgoing image/context payload,
checks all paper records and cleans up. It tests long/short/wait and controlled
malformed/timeout/provider failures without loading `.env` or making a live model
request. The automation browser check separately exercises the paper path.
See [verification](verification.md) for observed results and limitations.

## Ticker comparison and market overview

In Live, expand **Compare tickers and market** in the AI panel. The screenshot
picker accepts PNG, JPEG and WebP. Vue normalizes the upload to a bounded PNG.
Use visible ticker labels in a watchlist, a screener or multiple chart headers.
Confirm the suggested symbols in **Tickers to compare**. Add off-roster symbols
manually and narrow the list to two through eight. Screenshots are processed in
memory on Omarchy by Tesseract 5 with English language data. Market prices and
signals come from Yahoo daily bars. Only ticker candidates come from the image.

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
agreement at the stated close and carry no return estimate. The UI shows the
top result among the tickers with usable history.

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
The classroom SmokeTest above exercises both views using constructed daily
history and the installed local OCR binary.
