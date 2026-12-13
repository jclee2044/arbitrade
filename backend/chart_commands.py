"""Construct agent-requested charts from completed regular-session OHLCV."""
import asyncio
import base64
from bisect import bisect_right
from datetime import UTC, date, datetime, timedelta
from itertools import groupby
import json
import math
from statistics import fmean
from typing import Annotated, Literal
import zlib

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from backend.decision_research import schedule
from backend.indicators import INDICATOR_TYPES
from backend.provider_history import MARKET_ZONE
from backend.relative_strength import BENCHMARK, BENCHMARK_NAME, prior_weekly_sums_by_label, week
from backend.timeframes import Frame, TIMEFRAMES
from backend.watchlist_symbols import valid_chart_symbol

OHLCV = ('open', 'high', 'low', 'close', 'volume')
DEFAULT_CHART_BARS = 60
MAX_CHART_BARS = 240

StartDate = Annotated[date, Field(description='First Eastern date to include (YYYY-MM-DD). Use with end_date for a date range; pass null when requesting the latest candles.')]
EndDate = Annotated[date, Field(description='Last Eastern date to include (YYYY-MM-DD). Pass null to end at the chart cutoff.')]
BarCount = Annotated[int, Field(ge=1, le=MAX_CHART_BARS, strict=True,
    description=f'Number of candles ending at end_date or the cutoff. Defaults to {DEFAULT_CHART_BARS} without start_date. Pass null with start_date.')]


class ChartWindowTooWide(ValueError):
    pass


class WindowStudy(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal['sma', 'ema', 'price_range']
    timeframe: Literal['chart', Frame]
    window: int = Field(ge=1, le=500, strict=True)


class MansfieldStudy(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal['relative_strength']
    timeframe: Literal['chart']
    window: None


Study = WindowStudy | MansfieldStudy


class ChartRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    ticker: str = Field(min_length=1, max_length=16)
    timeframe: Frame
    focus: str = Field(min_length=1, max_length=500)
    indicators: list[Study] | None = Field(default=None, max_length=6,
        description='Requested studies. For a 200-day SMA use kind sma, timeframe 1d, window 200. '
                    'For Mansfield RS use relative_strength, chart, null. [] gives price and volume only.')
    start_date: StartDate | None = None
    end_date: EndDate | None = None
    bar_count: BarCount | None = None

    @field_validator('ticker')
    @classmethod
    def validate_ticker(cls, value):
        if not valid_chart_symbol(value.upper()):
            raise ValueError('Invalid ticker')
        return value.upper()

    @model_validator(mode='after')
    def validate_window(self):
        if self.start_date and self.end_date and self.start_date > self.end_date:
            raise ValueError('start_date must be on or before end_date')
        if self.start_date and self.bar_count is not None:
            raise ValueError('Use start_date or bar_count')
        return self

    def window_cutoff(self, cutoff):
        if self.end_date and self.end_date < cutoff.astimezone(MARKET_ZONE).date():
            return datetime.combine(self.end_date + timedelta(days=1), datetime.min.time(), MARKET_ZONE)
        return cutoff

    def studies(self):
        if self.indicators is not None:
            return self.indicators
        return [WindowStudy(kind='sma', timeframe='1d', window=n) for n in (50, 200)] if self.timeframe in ('1d', '1w') else []


def chart_calendar(cutoff):
    # Include the entire exchange week so an unfinished week stays open.
    day = cutoff.astimezone(MARKET_ZONE).date()
    return schedule(day + timedelta(days=6 - day.weekday()))


def combine(rows):
    return dict(open=rows[0]['open'], high=max(b['high'] for b in rows), low=min(b['low'] for b in rows),
                close=rows[-1]['close'], volume=sum(b['volume'] for b in rows) if all(b.get('volume') for b in rows) else None)


def periods(frame, data, calendar, cutoff, *, include_since=None):
    """(bar close, optional bar) pairs. Missing completed periods interrupt studies."""
    minutes = TIMEFRAMES[frame]
    output = []
    if not minutes:
        days = data.get('1d', {})
        def key(session):
            day = session[0]
            return week(day) if frame == '1w' else day
        for index, (_, members) in enumerate(groupby(calendar, key)):
            group = list(members)
            end = int(group[-1][2].timestamp())
            if end > cutoff:
                break
            if index == 0 and frame == '1w':
                continue  # The calendar can start in the middle of its first period.
            bars = [days.get(s[0]) for s in group]
            row = dict(combine(bars), time=group[-1][0]) if all(bars) else None
            if frame == '1w' and group[-1][0] in data.get('saved_weekly', {}):
                row = data['saved_weekly'][group[-1][0]]
            output.append((end, row))
        return output

    native = data.get(frame)
    source = native if native is not None else data.get('1m', {})
    if not source and include_since is None:
        return []
    first = min(min(source, default=cutoff), include_since if include_since is not None else cutoff)
    step = minutes * 60
    for _, opened, closed in calendar:
        start, stop = int(opened.timestamp()), int(closed.timestamp())
        if stop <= first or start >= cutoff:
            continue
        for stamp in range(start, min(stop, cutoff), step):
            end = min(stamp + step, stop)
            if end > cutoff:
                break
            if native is not None:
                bar = native.get(stamp)
            else:
                pieces = [source.get(t) for t in range(stamp, end, 60)]
                bar = combine(pieces) if all(pieces) else None
            if bar:
                bar = dict(bar, time=datetime.fromtimestamp(stamp, UTC).isoformat())
            output.append((end, bar))
    return output


def indexed_rows(rows, frame, receipt, cutoff):
    if receipt is None:
        return {}
    boundary = min(cutoff, int(receipt.timestamp()))
    result = {}
    for bar in rows:
        if frame == '1d':
            stamp = bar['date']
        else:
            stamp = int(datetime.fromisoformat(bar['timestamp']).timestamp())
            # The final session bar may be shorter. Its actual close is checked by periods().
            if stamp >= boundary:
                continue
        result[stamp] = {k: bar[k] for k in OHLCV}
        result[stamp]['volume'] = bar.get('volume') or None
    return result


def completed_source(rows, frame, receipt, cutoff, calendar):
    values = indexed_rows(rows, frame, receipt, cutoff)
    if not values:
        return {}
    boundary = min(cutoff, int(receipt.timestamp()))
    if frame == '1d':
        return {day: values[day] for day, _, closed in calendar if int(closed.timestamp()) <= boundary and day in values}
    closes = {day: int(closed.timestamp()) for day, _, closed in calendar}
    return {stamp: bar for stamp, bar in values.items()
            if (closed := closes.get(datetime.fromtimestamp(stamp, UTC).date().isoformat()))
            and min(stamp + 60 * TIMEFRAMES[frame], closed) <= boundary}


def aligned_study(series, spec, displayed):
    ends, values = [], []
    for present, group in groupby(series, lambda item: item[1] is not None):
        rows = list(group)
        ends.extend(end for end, _ in rows)
        if present:
            calculated = INDICATOR_TYPES[spec.kind].calculate([bar for _, bar in rows], {'window':spec.window})
            values.extend(float(v) if v is not None else None for v in calculated)
        else:
            values.extend([None] * len(rows))
    return [values[i] if (i := bisect_right(ends, end) - 1) >= 0 else None for end, _ in displayed]


def make_view(request, stock, benchmark, calendar, cutoff):
    cutoff = int(request.window_cutoff(cutoff).timestamp())
    start = int(datetime.combine(request.start_date, datetime.min.time(), MARKET_ZONE).timestamp()) if request.start_date else None
    frames = {}
    def series(frame):
        if frame not in frames:
            frames[frame] = periods(frame, stock, calendar, cutoff, include_since=start if frame == request.timeframe else None)
        return frames[frame]
    chart = series(request.timeframe)
    window = [(end, bar) for end, bar in chart if start is None or end >= start]
    if start is not None and len(window) > MAX_CHART_BARS:
        raise ChartWindowTooWide
    displayed = [(end, bar) for end, bar in window if bar]
    if start is None:
        displayed = displayed[-(request.bar_count or DEFAULT_CHART_BARS):]
    if not displayed:
        return [], [], None, len(window)
    studies = []
    for spec in request.studies():
        frame = request.timeframe if spec.timeframe == 'chart' else spec.timeframe
        if spec.kind == 'relative_strength':
            label = f'Mansfield RS vs {BENCHMARK_NAME}'
            other = dict(periods(frame, benchmark, calendar, cutoff))
            sums = prior_weekly_sums_by_label((s[0] for s in calendar),
                {day: b['close'] for day,b in stock.get('1d', {}).items()},
                {day: b['close'] for day,b in benchmark.get('1d', {}).items()})
            values = []
            for end, bar in displayed:
                divisor = other.get(end)
                prior = sums.get(week(datetime.fromtimestamp(end, MARKET_ZONE).date().isoformat()))
                ratio = bar['close'] / divisor['close'] if divisor and divisor['close'] > 0 else None
                values.append(100 * (52 * ratio / (prior + ratio) - 1) if ratio and prior else None)
            pane = 'separate'
        else:
            label = f'{spec.kind.upper().replace("_", " ")} {spec.window} ({frame})'
            values = aligned_study(series(frame), spec, displayed)
            if spec.kind == 'sma' and frame == '1d':
                values = [v if v is not None else bar.get(f'sma{spec.window}') for v, (_,bar) in zip(values,displayed)]
            pane = INDICATOR_TYPES[spec.kind].pane
        studies.append(dict(label=label, pane=pane, values=values))
    bars = [dict(bar, closed=end) for end, bar in displayed]
    # Use consecutive expected bars immediately before the last plotted close.
    count = 4 if request.timeframe == '1w' else 20
    last_index = bisect_right([end for end, _ in chart], displayed[-1][0])
    prior_volumes = [b and b['volume'] for _, b in chart[max(0,last_index-1-count):last_index-1]]
    mean = fmean(prior_volumes) if len(prior_volumes)==count and all(prior_volumes) else None
    expected = len(window) if start is not None else sum(end >= displayed[0][0] for end, _ in window)
    return bars, studies, mean, expected


def pack_source(data):
    packed = {frame: [[stamp, *(rows[stamp][k] for k in OHLCV)] for stamp in sorted(rows)] for frame,rows in data.items()}
    return base64.b64encode(zlib.compress(json.dumps(packed, separators=(',', ':'), allow_nan=False).encode())).decode()


def unpack_source(blob):
    if not blob:
        return {}
    return {frame:{stamp:dict(zip(OHLCV, values)) for stamp,*values in rows}
            for frame,rows in json.loads(zlib.decompress(base64.b64decode(blob))).items()}


def merge_archives(saved, refreshed):
    """At the same report cutoff, a retry may supply bars missing from the first receipt."""
    merged = dict(refreshed)
    for symbol, original in saved.items():
        if symbol not in refreshed or original == refreshed[symbol]:
            merged[symbol] = original
            continue
        first = unpack_source(original)
        later = unpack_source(refreshed[symbol])
        merged[symbol] = pack_source({frame: rows | first.get(frame, {}) for frame, rows in (first | later).items()})
    return merged


def download_report_minutes(tickers):
    import yfinance as yf
    data = yf.download(tickers, period='5d', interval='1m', group_by='ticker', threads=4,
                       progress=False, auto_adjust=False, actions=False, prepost=False, timeout=8)
    result = {}
    for ticker in tickers:
        if data.empty or ticker not in data.columns.get_level_values(0):
            continue
        frame = data[ticker].dropna(subset=['Open','High','Low','Close'])
        rows = []
        for t, o, h, l, c, v in frame[['Open','High','Low','Close','Volume']].itertuples(name=None):
            if all(math.isfinite(p) and p > 0 for p in (o,h,l,c)):
                rows.append(dict(timestamp=t.to_pydatetime().isoformat(),open=o,high=h,low=l,close=c,
                                 volume=v if math.isfinite(v) and v>0 else None))
        result[ticker] = rows
    return result


async def live_source(research, ticker, frames, cutoff, calendar):
    async def load(frame):
        async with research.history_slots:
            if frame == '1d':
                rows, receipt = await asyncio.to_thread(research.cached_rows, ticker, research.clock())
            else:
                rows, receipt = await asyncio.to_thread(research.cached_interval, ticker, frame, research.clock())
        return frame, await asyncio.to_thread(completed_source, rows, frame, receipt, int(cutoff.timestamp()), calendar)
    return dict(await asyncio.gather(*(load(frame) for frame in frames)))
