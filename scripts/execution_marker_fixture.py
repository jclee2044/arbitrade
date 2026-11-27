"""A small November 10 session with known candle membership for execution markers."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
import os
from pathlib import Path

from backend.observations import ObservationStore
from backend.paper import PaperBroker
from scripts.multi_ticker_paper_fixture import Clock, app, fixture_lifespan


def seed(market, ledger):
    if market.exists() or ledger.exists():
        raise ValueError('The marker fixture requires new disposable databases')
    start = datetime(2026, 11, 10, 15, tzinfo=UTC)
    Clock.value = start
    sequence = 0
    with ObservationStore(market) as store:
        broker = PaperBroker(ledger, market, clock=Clock.now)
        broker.create_account()

        def record(symbol, price, when, *, source=None):
            Clock.value = when
            stamp = source or when
            store.record(dict(id=symbol, quote_type=8, currency='USD', price=price,
                              time=int(stamp.timestamp()*1000), test_data=True),
                         when, source_time_utc=stamp.isoformat())
            broker.catch_up_live()

        def submit(side, qty, *, symbol='AAPL', **options):
            nonlocal sequence
            sequence += 1
            return broker.execute('live', action=side, symbol=symbol, quantity=qty,
                                  request_id=f'marker-{sequence}', **options)

        finishes = [39, 40, 39, 40, 41, 40, 42, 43, 42, 41, 42, 41, 40, 41, 42,
                    43, 44, 43, 44, 45, 44, 45, 43, 42, 43, 44, 43, 42, 43, 44]
        for minute, close in enumerate(finishes):
            opened = start + timedelta(minutes=minute)
            record('AAPL', close - 0.5, opened + timedelta(seconds=1))
            record('MSFT', 25 + minute % 3, opened + timedelta(seconds=2))
            if minute == 7:
                submit('buy', 10)
                submit('buy', 1, symbol='MSFT')
            if minute == 9:
                submit('sell', 1)
            if minute == 11:
                for _ in range(3):
                    submit('buy', 1)
            if minute == 13:
                for _ in range(4):
                    submit('sell', 1)
            if minute == 16:
                submit('buy', 1, protection={'take_profit': '45'})
                submit('buy', 1)
            when = opened + timedelta(seconds=12)
            # Receipt belongs to 15:07; its delayed trade belongs to 15:06.
            source = opened - timedelta(seconds=4) if minute == 7 else when
            record('AAPL', close - 1, when, source=source)
            record('MSFT', 26 + minute % 3, opened + timedelta(seconds=13))
            if minute == 16:
                for _ in range(3):
                    submit('sell', 1)
            record('AAPL', 45 if minute == 16 else close + 0.5, opened + timedelta(seconds=32))
            record('AAPL', close, opened + timedelta(seconds=48))
        rejected = submit('sell', 500)
        assert rejected['status'] == 'rejected'
        pending = submit('buy', 1, order_type='limit', limit_price='1')
        assert pending['status'] == 'pending'
        state = broker.snapshot()
        assert len(state['fills']) == 16  # 15 AAPL fills plus one isolated MSFT buy.
        assert sum(row['origin'] == 'protective' and row['status'] == 'filled' for row in state['orders']) == 1


@asynccontextmanager
async def lifespan(application):
    seed(Path(os.environ['ARBITRADE_DATABASE']), Path(os.environ['ARBITRADE_CONFIG_DATABASE']))
    async with fixture_lifespan(application):
        yield


app.router.lifespan_context = lifespan
