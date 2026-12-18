"""Time the history endpoint and its indicator stage on five frozen trading sessions."""

from datetime import UTC, datetime, timedelta
from hashlib import sha256
import json
from statistics import median
from time import perf_counter_ns
from types import SimpleNamespace
from unittest.mock import patch

from backend import history, indicators, main


def benchmark():
    start = datetime(2026, 11, 9, 14, 30, tzinfo=UTC)
    candles = []
    for day in range(5):
        for minute in range(390):
            stamp = start + timedelta(days=day, minutes=minute)
            close = 100 + ((minute * 7 + day) % 101) / 10
            candles.append(dict(timestamp=stamp.isoformat(), open=close, high=close + .25,
                                low=close - .25, close=close, volume=1000 + minute))
    cutoff = candles[-1]['timestamp']
    selected = [dict(id=i, type=kind, settings={'window': window})
                for i, (kind, window) in enumerate([('sma', 30), ('ema', 20), ('price_range', 50)])]
    store = SimpleNamespace(snapshot_settings=lambda *a, **kw: (selected, []))
    def request():
        return main.history(as_of=datetime.fromisoformat(cutoff), include_status=True)

    def measure(fn):
        result = fn()
        with patch.object(indicators, 'sorted', create=True, wraps=sorted) as count:
            assert fn() == result
        samples = []
        for _ in range(15):
            start_ns = perf_counter_ns()
            fn()
            samples.append((perf_counter_ns() - start_ns) / 1e6)
        return dict(median_ms=round(median(samples), 3), samples_ms=[round(ms, 3) for ms in samples],
                    indicator_sorts=count.call_count, candles=len(result['candles']),
                    sha256=sha256(json.dumps(result, separators=(',', ':'), allow_nan=False).encode()).hexdigest())

    with patch.object(history, 'load_history', return_value=candles), \
         patch.object(main.app.state, 'feed', SimpleNamespace(database=None), create=True), \
         patch.object(main.app.state, 'indicator_store', store, create=True):
        full = measure(request)
        frozen = history.history_response(as_of=cutoff, include_averages=False)
        # Exclude market-data loading and timeframe aggregation for the stage timing.
        def frozen_history(*args, **kwargs):
            if kwargs.get('include_averages', True):
                return indicators.with_averages(frozen, kwargs['short_window'], kwargs['long_window'])
            return frozen
        with patch.object(main, 'history_response', frozen_history):
            stage = measure(request)
    assert full['sha256'] == stage['sha256']
    return dict(history=full, indicators=stage)


if __name__ == '__main__':
    print(json.dumps(benchmark(), indent=2))
