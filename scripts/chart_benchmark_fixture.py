"""Offline benchmark. Exercise the production feed and snapshot path on a fixed clock."""
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
import os
from pathlib import Path
from time import perf_counter, time_ns
from unittest.mock import patch

import backend.main as main
from backend.observations import ObservationStore

app = main.app
AS_OF = datetime(2026, 11, 11, 21, 1, tzinfo=UTC)
LAST_SESSION = datetime(2026, 11, 11, 14, 30, tzinfo=UTC)


class MarketClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return AS_OF.astimezone(tz) if tz else AS_OF.replace(tzinfo=None)


class TimedReceiptStore(ObservationStore):
    def record(self, *args, **kwargs):
        result = super().record(*args, **kwargs)
        self.committed_ms = time_ns() / 1_000_000
        return result


def quote(symbol, stamp, price, cumulative):
    return dict(id=symbol, time=int(stamp.timestamp()*1000), price=price,
                day_volume=cumulative, test_data=True)


@asynccontextmanager
async def lifespan(application):
    database = Path(os.environ['ARBITRADE_DATABASE'])
    assert not database.exists(), 'Benchmark requires disposable storage'
    with ObservationStore(database) as store:
        for day in (9, 10, 11):
            start = LAST_SESSION.replace(day=day)
            for minute in range(240):
                stamp = start + timedelta(minutes=minute, seconds=10)
                for symbol, base in (('AAPL', 100), ('MSFT', 400)):
                    price = base + day + minute / 100
                    store.record(quote(symbol, stamp, price, 1000 + 10*minute),
                                 stamp, source_time_utc=stamp.isoformat())

    application.state.build_timings = []
    application.state.receipt_count = 0
    shared = main.shared_snapshot

    async def timed_snapshot(feed, key, build):
        start = perf_counter()
        elapsed_build = None

        def timed_build(*args):
            nonlocal elapsed_build
            began = perf_counter()
            try:
                return build(*args)
            finally:
                elapsed_build = (perf_counter() - began) * 1000

        result = await shared(feed, key, timed_build)
        application.state.build_timings.append(dict(symbol=feed.symbol, frame=key[1],
            build_ms=elapsed_build, shared_ms=(perf_counter()-start)*1000))
        return result

    with (patch('backend.history.datetime', MarketClock), patch('backend.live.datetime', MarketClock),
          patch.object(main, 'shared_snapshot', timed_snapshot)):
        async with main.lifespan(application):
            yield


app.router.lifespan_context = lifespan


@app.get('/api/benchmark/builds')
def builds():
    return app.state.build_timings


@app.post('/api/benchmark/receipt')
def add_receipt():
    number = app.state.receipt_count
    minute = 240 + number
    stamp = LAST_SESSION + timedelta(minutes=minute, seconds=10)
    price = 120 + number / 10
    with TimedReceiptStore(app.state.feed.database) as store:
        app.state.feed.accept(quote('AAPL', stamp, price, 1000 + 10*minute), store)
    app.state.receipt_count += 1
    return dict(close=price, timestamp=stamp.replace(second=0).isoformat(), committed_ms=store.committed_ms)
