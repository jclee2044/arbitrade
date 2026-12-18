"""Extensible completed-candle indicators and exact SMA crossover comparisons."""

from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from fractions import Fraction
from functools import lru_cache
from itertools import compress
from operator import itemgetter
from typing import Callable

DEFAULT_SHORT = 20
DEFAULT_LONG = 50
WINDOW = {'window': dict(label='Window', type='integer', minimum=1, default=20)}


@lru_cache(maxsize=4096, typed=True)
def exact_price(value):
    """Only memoize numeric conversion. Session, window and row order remain inputs to each study."""
    return Fraction(str(value))


def sma_values(completed, settings):
    """One exact mean or None per completed candle; input ordered oldest first."""
    size = settings['window']
    queue, total, values = deque(), Fraction(0), []
    for candle in completed:
        price = exact_price(candle['close'])
        queue.append(price)
        total += price
        if len(queue) > size:
            total -= queue.popleft()
        values.append(total / size if len(queue) == size else None)
    return values


def ema_values(completed, settings):
    size = settings['window']
    values = [None] * len(completed)
    if len(completed) < size:
        return values
    previous = sum(candle['close'] for candle in completed[:size]) / size
    values[size - 1] = previous
    alpha = 2 / (size + 1)
    for index in range(size, len(completed)):
        previous += alpha * (completed[index]['close'] - previous)
        values[index] = previous
    return values


def range_values(completed, settings):
    """Highest high minus lowest low in the last N completed candles."""
    size = settings['window']
    highs, lows, values = deque(), deque(), []
    for index, candle in enumerate(completed):
        high, low = exact_price(candle['high']), exact_price(candle['low'])
        # Keep only candidates that can still be the extreme of a future window.
        while highs and highs[-1][1] <= high:
            highs.pop()
        while lows and lows[-1][1] >= low:
            lows.pop()
        highs.append((index, high))
        lows.append((index, low))
        if highs[0][0] <= index - size:
            highs.popleft()
        if lows[0][0] <= index - size:
            lows.popleft()
        values.append(highs[0][1] - lows[0][1] if index + 1 >= size else None)
    return values


@dataclass(frozen=True)
class IndicatorType:
    label: str
    description: str
    units: str
    pane: str
    settings: dict
    calculate: Callable


# Extend this registry with a pure calculator + metadata; no Vue formula changes.
INDICATOR_TYPES = {
    'sma': IndicatorType('Simple moving average', 'Mean of the last N completed candle closes.',
                         'price', 'price', WINDOW, sma_values),
    'price_range': IndicatorType('Rolling price range', 'Highest high minus lowest low of the last N completed candles.',
                                 'price difference', 'separate', WINDOW, range_values),
    'ema': IndicatorType('Exponential moving average', 'Smoothed completed closes, seeded with the first full window mean.',
                         'price', 'price', WINDOW, ema_values),
}


def indicator_types():
    return [dict(type=key, label=kind.label, description=kind.description,
                 units=kind.units, pane=kind.pane, settings=kind.settings)
            for key, kind in INDICATOR_TYPES.items()]


def validate_settings(kind, settings):
    definition = INDICATOR_TYPES.get(kind)
    if definition is None:
        raise ValueError('Unknown indicator type')
    if not isinstance(settings, dict) or settings.keys() != definition.settings.keys():
        raise ValueError('Supply exactly these indicator settings: ' + ', '.join(definition.settings))
    result = {}
    for key, spec in definition.settings.items():
        value = settings[key]
        if spec['type'] != 'integer' or type(value) is not int or value < spec['minimum']:
            raise ValueError(f"{spec['label']} must be a positive whole number")
        result[key] = value
    return result


class PreparedCandles:
    """Chronological timestamps and completed inputs shared by pure study calculators."""

    def __init__(self, candles, coverage):
        ended = {row['timestamp']: row['ended'] for row in coverage}
        ordered = sorted(candles, key=itemgetter('timestamp'))
        self.timestamps = [c['timestamp'] for c in ordered]
        self.ended = [ended.get(stamp, False) for stamp in self.timestamps]
        self.completed = list(compress(ordered, self.ended))

    def values(self, kind, settings):
        calculated = INDICATOR_TYPES[kind].calculate(self.completed, settings)
        if len(calculated) != len(self.completed):
            raise ValueError('Indicator must return one value or gap per completed candle')
        if len(self.completed) == len(self.timestamps):
            return calculated
        values = iter(calculated)
        return [next(values) if ended else None for ended in self.ended]

    def rows(self, kind, settings, *, exact=False):
        return [dict(timestamp=stamp, value=value if exact or value is None else float(value))
                for stamp, value in zip(self.timestamps, self.values(kind, settings))]


# A live/replay build can pass the same arrays through several snapshot dictionaries.
# Keep references only during the synchronous build, never across revisions or requests.
_active_inputs = ContextVar('indicator_inputs', default=None)


@contextmanager
def indicator_batch():
    if _active_inputs.get() is not None:
        yield
    else:
        with _active_inputs.set([]):
            yield


def prepare_candles(candles, coverage):
    inputs = _active_inputs.get()
    if inputs is None:
        return PreparedCandles(candles, coverage)
    for bars, statuses, prepared in inputs:
        if bars is candles and statuses is coverage:
            return prepared
    prepared = PreparedCandles(candles, coverage)
    inputs.append((candles, coverage, prepared))
    return prepared


def indicator_rows(kind, candles, coverage, settings, *, exact=False):
    settings = validate_settings(kind, settings)
    prepared = prepare_candles(candles, coverage)
    return prepared.rows(kind, settings, exact=exact)


@indicator_batch()
def configured_indicators(snapshot, instances):
    return [dict(instance, units=INDICATOR_TYPES[instance['type']].units,
                 pane=INDICATOR_TYPES[instance['type']].pane,
                 rows=indicator_rows(instance['type'], snapshot['candles'], snapshot['coverage'], instance['settings']))
            for instance in instances]


def validate_windows(short_window, long_window):
    if (type(short_window) is not int or type(long_window) is not int
            or short_window <= 0 or long_window <= short_window):
        raise ValueError('SMA windows must be positive whole numbers with short smaller than long')


def moving_averages(candles, coverage, short_window=DEFAULT_SHORT, long_window=DEFAULT_LONG):
    validate_windows(short_window, long_window)
    prepared = prepare_candles(candles, coverage)
    short_values = prepared.values('sma', {'window': short_window})
    long_values = prepared.values('sma', {'window': long_window})
    side, rows = 0, []
    for stamp, short, long in zip(prepared.timestamps, short_values, long_values):
        row = dict(timestamp=stamp, short=float(short) if short is not None else None,
                   long=float(long) if long is not None else None, signal=None)
        if short is not None and long is not None:
            current = (short > long) - (short < long)
            if current:
                if side and current != side:
                    row['signal'] = 'up' if current > 0 else 'down'
                side = current
        rows.append(row)
    return dict(short_window=short_window, long_window=long_window, rows=rows)


def with_averages(snapshot, short_window=DEFAULT_SHORT, long_window=DEFAULT_LONG):
    return dict(snapshot, moving_averages=moving_averages(
        snapshot['candles'], snapshot['coverage'], short_window, long_window))
