"""Disposable watchlist chart receipts; no external market-data requests."""
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
import os
from pathlib import Path
from typing import Literal

from backend.main import app, lifespan
from backend.live import LiveFeed
from backend.provider_history import ProviderHistory
from backend.observations import ObservationStore
from backend.timeframes import exchange_sessions


def quote_bars(symbols, interval):
    """Yahoo inputs for the Nov 25 close, including an older comparison window."""
    sessions = exchange_sessions('NASDAQ', '2026-11-01', '2026-11-25')[-12:]
    result = {}
    for symbol in symbols:
        if symbol == 'ANT':
            continue
        # Seed a range of realistic signs and volume bands so layout evidence exercises the color scale.
        seed = sum(map(ord, symbol))
        price = {'AMD': 105, 'XLK': 105, 'XLI': 57, '^GSPC': 5010, 'SGOV': 101, 'LAES': 5.25}.get(symbol, 50 + seed % 290)
        opening = 100 if symbol in ('AMD', 'XLK') else 5 if symbol == 'LAES' else round(price / (1 + ((seed % 17) - 8) / 350), 2)
        previous = 110 if symbol in ('AMD', 'XLK') else 5 if symbol == 'LAES' else round(price / (1 + ((seed % 27) - 13) / 500), 2)
        rows = []
        for session in sessions:
            current = session == sessions[-1]
            close = price if current else previous
            volume = 1_500_000 if symbol in ('AMD', 'XLK', 'LAES') else 1_000_000 + (seed % 29 - 14) * 61_000
            if interval == '1d':
                if not current:
                    volume = None if symbol in ('AMD', 'XLK') and session == sessions[-2] else 1_000_000
                rows.append(dict(date=session.label, open=opening, close=close, volume=volume))
            else:
                # The live-stage clock is just past the first completed five-minute bar.
                rows.append(dict(timestamp=session.opened.isoformat(), open=opening, close=close, volume=100_000))
        result[symbol] = rows
    return result


class SectorHistoryFixture(LiveFeed):
    """Normal weekly aggregation of constructed daily bars at a fixed market time."""
    def __init__(self, database, symbol):
        super().__init__(database, symbol=symbol)
        now = datetime(2026, 11, 25, 22, tzinfo=UTC)
        self.as_of = now
        monday = now.date() - timedelta(days=now.weekday())
        rows = []
        for session in exchange_sessions('NASDAQ', '2026-03-02', '2026-11-25'):
            day = session.opened.date()
            weeks = (monday - (day - timedelta(days=day.weekday()))).days // 7
            price = 57 - weeks / 4 if symbol == 'XLI' else 5010
            rows.append(dict(date=session.label, open=price - 0.15, high=price + 0.3,
                             low=price - 0.4, close=price, volume=15000000 + 1000 * day.day))
        self.weekly = ProviderHistory(database.with_suffix('.' + symbol + '.json'), lambda: rows, symbol=symbol)

    def snapshot(self, timeframe='1m'):
        snapshot = super().snapshot(timeframe)
        if timeframe == '1w':
            return self.weekly.merge(snapshot, super().snapshot('1d'), '1w', self.as_of)
        return snapshot


@asynccontextmanager
async def watchlist_lifespan(application):
    database = Path(os.environ['ARBITRADE_DATABASE'])
    assert not database.exists() and os.environ['ARBITRADE_LIVE_FEED'] == 'off'
    now = datetime(2026, 11, 25, 15, 1, 10, tzinfo=UTC)
    prices = {'AAPL': 100, 'AMD': 151, 'XLI': 57, '^GSPC': 5010, 'SGOV': 101}
    with ObservationStore(database) as store:
        for symbol, price in prices.items():
            store.record(dict(id=symbol, time=int(now.timestamp() * 1000), price=price,
                              day_volume=1500, test_data=True), now, source_time_utc=now.isoformat())
    async with lifespan(application):
        subscriptions = application.state.subscriptions
        for symbol in ('XLI', '^GSPC'):
            # Keep fixture feeds across chart switches; each still serves genuine
            # socket snapshots and reads its own persisted minute observations.
            subscriptions.feeds[symbol] = SectorHistoryFixture(database, symbol)
            subscriptions.viewers[symbol] = 1
        stage = os.environ['ARBITRADE_WATCHLIST_SMOKE_STAGE']
        if stage not in ('quotes', 'live'):
            yield
            return
        from backend.watchlist_quotes import WatchlistQuotes
        clock = datetime(2026, 11, 25, 14, 35, 15, tzinfo=UTC) if stage == 'live' else datetime(2026, 11, 25, 22, tzinfo=UTC)
        service = WatchlistQuotes(downloader=quote_bars, clock=lambda: clock)
        application.state.watchlist_quotes = service
        try:
            yield
        finally:
            service.stop()


app.router.lifespan_context = watchlist_lifespan


@app.post('/api/fixture/watchlist/tick/{move}')
def publish_tick(move: Literal['up', 'down']):
    # This route is registered only by the disposable SmokeTest application.
    price, volume, second = (111.1, 120_000, 5) if move == 'up' else (98.9, 140_000, 10)
    stamp = datetime(2026, 11, 25, 14, 35, second, tzinfo=UTC)
    app.state.watchlist_quotes.accept_tick(dict(
        id='AMD', time=int(stamp.timestamp() * 1000), price=price, day_volume=volume,
        market_hours=1, quote_type=8, change=price - 110, change_percent=(price / 110 - 1) * 100,
    ))
    return {'symbol': 'AMD', 'price': price}
