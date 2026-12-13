# Chart indicators

In the **Indicators** tab, select any combination of 10, 20, 30, 50, 100 and 200 candles for SMA and EMA. The 200-day SMA is the only preset enabled by default on desktop and mobile. SMA uses solid royal blue and EMA uses dashed amber. The 10-period lines are 0.5 px, 20 and 30 are 1 px, 100 is 1.5 px, and 200 is 2 px. At 50 periods the SMA is 1 px and the EMA is 1.5 px. Each preset deepens the shade. The legend groups presets by family and lookback and shows the same color, thickness and dash pattern alongside the period and source interval. Selecting a period again removes it. Desktop selections are saved per symbol. Mobile selections carry across symbols.

Use the indicator API to create or edit named SMA, EMA and rolling range instances.
Saved instances plot whenever you reopen their symbol and timeframe. A gap means
warm-up is incomplete or the candle is still forming.

The available types and settings come from Python through FastAPI.

| Type | Inputs from the last N completed candles | Calculation | Units | Display |
| --- | --- | --- | --- | --- |
| `sma` | closes | sum of closes / N | Instrument quote price (USD for AAPL) | Price pane |
| `ema` | closes | first value = SMA of the first N completed closes, then previous EMA + (2 / (N + 1)) × (new close − previous EMA) | Instrument quote price | Price pane, dashed |
| `price_range` | highs and lows | highest high − lowest low | Quote-price difference (USD for AAPL), not percent | Separate indicator pane |

All three use a positive whole-number `window`, default 20. Each named instance owns
its validated settings. Window 2 and window 3 can coexist without affecting one
another. Names are trimmed, 1–80 characters, unique within the symbol/timeframe
(case-sensitive). Invalid settings or duplicate names produce an explanation
and leave existing entries unchanged. Use `PATCH /api/indicators/{id}` to edit a saved window.

The existing paired-SMA/crossover controls remain compatible, and their
calculation now calls the same registered SMA implementation. Those paired
query controls are in **Indicators → Confirmed crossovers → Crossover windows**. Expanding Confirmed crossovers displays the short and long averages and confirmed events. Collapsing it restores the selected overlays.

## Market Structure

Turn on **Smart Money Concepts** in **Indicators** to show swing points, BOS and CHoCH. The indicator starts off on page load. Open **Overlays and recent signals** to show or hide each overlay. The indicator remembers those choices while the dashboard is open. The 20 most recent enabled break signals from loaded history appear newest first. Selecting a row opens its confirming candle. Green denotes a bullish break and rose a bearish break. BOS uses a solid line and CHoCH a dashed line. Each line spans the broken swing and its confirming candle. The label is centered over the visible part of that line.

### Relative Strength

The agent chart uses the same Mansfield formula, benchmark and price → relative strength → volume order as the Live chart. [Example with TTWO](evidence/chart-inspection/ttwo-price-strength-volume.png)

The **Relative Strength** toggle sits under Smart Money Concepts and works independently of the price overlays. The panel shares the price and volume time axis. It shows the curve and percentage scale without a heading or status captions. The dashed zero line bisects the pane, and automatic scaling uses equal positive and negative bounds. Drag its right axis to rescale, or drag vertically inside the pane on a phone. Double-click the right axis to reset automatic scaling. Grab a horizontal divider with a mouse or finger to resize the two neighboring panes.

Arbitrade divides the selected instrument's closed candle price by the official **S&P 100 Equal Weight Price Return Index** for that same interval. The plotted percentage is `100 × (ratio ÷ 52-week mean − 1)`. The mean uses the prior 51 completed weekly closing ratios plus the current candle's ratio. At zero the current ratio equals that mean. On an intraday chart this keeps a weekly baseline while letting the current ratio change at the selected interval's close. [S&P index specification](https://www.spglobal.com/spdji/en/indices/equity/sp-100-equal-weight-index/) · [Weinstein's Chart 4-13 and zero-line discussion](https://tfal.in/wp-content/uploads/2023/09/5_6303041528252072246.pdf#page=120)

Yahoo's hourly `^SPOEXEUP` bars supply closing index levels on scheduled US equity sessions. The selected symbol's daily history supplies the weekly warm-up. Each warm-up week uses the last session with a close from both instruments. This handles occasional missing index closes on shortened sessions without pairing prices from different dates. Shorter chart intervals use corresponding Yahoo index bars. Live requests benchmark and candle data in parallel and retries promptly while the benchmark loads. Missing benchmark bars, incomplete candles and weeks with no matching pair leave gaps in the panel. The curve is blank in Replay because the Yahoo history download has no receipt-time versions.

Run `env PYTHONPATH=backend/.packages /usr/bin/python -m scripts.relative_strength_smoke` to verify the chart on desktop and phone-sized Chromium with disposable services and prices.

A swing high is strictly higher than the highs of the two ended candles on either side. A swing low uses the corresponding strict comparison of lows. Each new confirmed swing replaces the tracked level on its side. A later ended candle must close strictly beyond that level to break it, and consumes that swing. The first confirmed break seeds direction and is labeled BOS. Later breaks in the current direction are BOS. A break in the opposite direction is CHoCH and sets the new direction. The rules apply to the loaded bars in the selected symbol and timeframe. Loading additional earlier history can supply a prior swing or bias. Replay uses the candles available at its current receipt.

Once both candles to its right have closed, a swing label appears at the pivot candle. The first confirmed high and low are labeled **H** and **L**. Later pivots compare with the previous confirmed swing on the same side. Highs use **HH**, **LH** or **EQH**, and lows use **HL**, **LL** or **EQL**. Equal highs and lows use exact price equality.

The chart calculates these annotations from its verified candle snapshot. The same indicator SmokeTest below exercises them with a constructed MSFT replay. [TradingView reference for companion overlays](https://www.tradingview.com/script/CnB3fSph-Smart-Money-Concepts-SMC-LuxAlgo/).

## Calculation contract and extension

`backend/indicators.py` defines `IndicatorType` and the `INDICATOR_TYPES`
registry. A type contains a label, description, units, display pane (`price` or
`separate`), settings metadata and a pure Python calculator. Supported setting
metadata is an integer field with label, minimum and default. Validation is
strict: booleans, fractions, strings, missing/extra fields and values below the
minimum are rejected before persistence/calculation. Vue renders
lines from the calculated rows.

A calculator receives:

1. Completed candle dictionaries in chronological order, with the standard
   timestamp/open/high/low/close/volume fields. Completion uses existing `ended`
   metadata. Coverage completeness remains a separate label, so a partially
   captured ended candle still contributes its available prices.
2. A fresh dictionary of that instance's validated settings. Do not mutate the
   candle input. Do not read feeds, storage or future observations in calculators.

It returns one number (preferably an exact Fraction) or `None` for **each input
completed candle**, in the same order. For N-window calculations, the first
N−1 outputs are gaps. `indicator_rows` validates settings, filters to completed
candles, checks output length, aligns the results to **every chart candle time**
(including a gap at forming candles) and serializes numeric values as floats.
It does not create missing market candles or treat warm-up as zero.

To add a type, implement a pure calculator and register its metadata, for
example following `range_values` / `price_range` in that file:

```python
INDICATOR_TYPES['my_type'] = IndicatorType(
    label='My indicator', description='Describe the calculation and inputs.',
    units='price difference', pane='separate',
    settings={'window': dict(label='Window', type='integer', minimum=1, default=20)},
    calculate=my_calculator,
)
```

The catalog, UI form, named-instance transport, persistence and rendering use
that registration. No new Vue calculation is needed. A unit test registers a
constant type and exercises the generic output path. The paired SMA
uses `indicator_rows('sma', ..., exact=True)` before comparing sides, preserving
its full-precision crossover and tie rules.

Calculations consume the snapshot supplied by the existing live or replay
pipeline. A late revision changes values only when available in that snapshot;
replay never reads future selected observations. Windows count actual completed
candles across sessions, not invented consecutive intervals. Large-history
performance remains future work; range currently scans its rolling window.

## Saved configuration and transport

Default settings file: `backend/data/chart-config.sqlite3`, selected separately
with `ARBITRADE_CONFIG_DATABASE=/absolute/path/chart-config.sqlite3`. Keep it
separate from `ARBITRADE_DATABASE` (recorded observations). The indicator store initializes its settings tables. Creating a
named indicator writes configuration only. Replay still opens recorded sessions
read-only. No fixture configurations are added to the production settings file.

`chart_indicators` stores id, symbol, timeframe, name, type and settings JSON,
with a unique (symbol, timeframe, name) constraint. Each operation opens/closes
its own connection; insert validation happens before the transaction.

`indicator_presets` stores an enabled flag for each explicit choice keyed by symbol, timeframe, kind and period. Reading an untouched chart applies the default selections. A named indicator can share a preset's display name because the two configurations have independent identities.

- `GET /api/indicators/types`: types, descriptions, units, pane and setting rules.
- `GET /api/indicators?symbol=AAPL&timeframe=1m`: saved named configurations.
- `GET /api/indicator-presets?symbol=AAPL&timeframe=1m` returns enabled presets.
- `PUT /api/indicator-presets/ema/30` with `{"symbol":"AAPL","timeframe":"1m","enabled":true}` sets a preset and returns the chart's enabled selections. Retrying the same request keeps its state.
- `PATCH /api/indicators/{id}` with `{"settings":{"window":30}}` updates a named window.
- `POST /api/indicators`: creates an instance (201); invalid input 422;
  duplicate name 409. Example body:

```json
{"symbol":"AAPL","timeframe":"1m","name":"Range 2","type":"price_range","settings":{"window":2}}
```

HTTP history with `include_status=true` and live/replay WebSocket messages add
separate `indicators` (named) and `presets` arrays containing the configuration, units/pane and
`rows: [{"timestamp": "...", "value": 5.0}]`. Live periodic status reflects
new settings. A replay `{"action":"refresh"}` reloads configured indicators at
the **same** replay position/clock; adding an instance does not require advancing
or restarting replay. `next` retains its earlier behavior. Timeframe changes
reopen that timeframe's configuration; returning to 1m restores its instances.

## Repeatable browser verification

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.indicator_smoke --output /tmp/arbitrade-indicator-results
```

This starts feed-off FastAPI/Vite on 18000/15173 and system Chromium with the
existing Playwright dependency. It creates a labeled fixture in one disposable
SQLite database and saves settings to a **different** disposable database.
It toggles presets in the UI, creates named instances via HTTP and checks chart
values, saved settings and the observation file. It checks Market Structure
with a 48-receipt MSFT replay and compares plotted moving-average strokes with
their labeled swatches on desktop and mobile. It cleans up the browser,
services and both databases.

Constructed (high, low) pairs: (12,9), (15,10), (13,11). Completed outputs:

| Candle | Range 2 | Range 3 | Named SMA 2 (closes 12,15,13) |
| --- | --- | --- | --- |
| First | Unavailable | Unavailable | Unavailable |
| Second | 15−9 = 6 | Unavailable | 13.5 |
| Third | 15−10 = **5** | 15−9 = **6** | **14** |

Verified November 11, 2026: Range 2/Range 3 created through the UI, third-candle
values 5/6, refresh restored settings and values, zero window explained the error
and kept both valid entries. Named SMA creation uses the same interface. Replay
prefixes show forming gaps and final values equal batch. Observations stayed
byte-identical (6 source observations / 6 receipts). Settings SQL contained the
three named instances with independent windows 2/3/2. Desktop/mobile screenshots
visually reviewed. Existing SMA crossover UI regression also passed.

[Report](screenshots/indicators-2026-11-11/report.json),
[range chart](screenshots/indicators-2026-11-11/range-lines.png),
[verification/failures](verification.md). This proves the constructed reference;
actual fresh provider indicator-to-screen verification remains pending.
