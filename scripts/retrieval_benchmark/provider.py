"""Time a cold one-minute provider window and its older coverage with a fixed offline transport."""
from datetime import UTC, datetime
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter, sleep
from types import SimpleNamespace
from unittest.mock import patch

import pandas as pd

from backend.provider_history import ProviderHistory, MARKET_ZONE, months_before, sessions_for_chart

NOW = datetime(2026, 11, 25, 18, tzinfo=UTC)
EMPTY = dict(candles=[], coverage=[])


class FrozenClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz or UTC)


def trial(path):
    calls = []
    def history(**request):
        recent = 'period' in request
        start = perf_counter()
        sleep(.04 if recent else .08)
        # Use the same older bar across older windows. The merger must deduplicate it.
        date = '2026-11-25' if recent else '2026-11-03'
        price = 101 if recent else 98
        frame = pd.DataFrame([dict(Open=price, High=price+1, Low=price-1, Close=price, Volume=12)],
                             index=[pd.Timestamp(date + 'T14:30Z')])
        calls.append(round((perf_counter()-start)*1000, 2))
        return frame

    ticker = SimpleNamespace(history=history)
    fake = SimpleNamespace(Ticker=lambda symbol: ticker)
    root = ProviderHistory(path, background=True)
    started = perf_counter()
    first = None
    with patch.dict('sys.modules', yfinance=fake), patch('backend.provider_history.datetime', FrozenClock):
        while perf_counter() - started < 5:
            view = root.merge_intraday(EMPTY, '1m', NOW, None)
            bars = view['candles']
            if bars and bars[-1]['timestamp'] == '2026-11-25T14:30:00Z':
                elapsed = (perf_counter()-started)*1000
                assert (bars[-1]['open'],bars[-1]['high'],bars[-1]['low'],bars[-1]['close'],bars[-1]['volume']) == (101,102,100,101,12)
                if first is None:
                    first = elapsed
                if len(bars) == 2:
                    assert bars[0]['timestamp'] == '2026-11-03T14:30:00Z' and bars[0]['close'] == 98
                    assert all(s['complete'] for s in view['coverage'])
                    return dict(first_ms=round(first,2), complete_ms=round(elapsed,2), provider_calls_ms=calls)
            sleep(.002)
    raise RuntimeError('Chart provider fixture did not converge')


if __name__ == '__main__':
    today = NOW.astimezone(MARKET_ZONE).date()
    sessions_for_chart('NASDAQ', '1m', months_before(today, 3), today)
    with TemporaryDirectory() as directory:
        print(json.dumps([trial(Path(directory)/f'{i}.json') for i in range(5)], indent=2))
