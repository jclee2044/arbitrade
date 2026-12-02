"""Constructed benchmark and ticker prices served through the production API."""
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
import json
import os
from pathlib import Path

from backend.indicator_store import IndicatorStore
from backend.live import LiveFeed
from backend.main import app, setup_paper
from backend.observations import ObservationStore
from backend.provider_history import MARKET_ZONE, ProviderHistory
from backend.relative_strength import RelativeStrengthHistory, week
from backend.timeframes import exchange_sessions


@asynccontextmanager
async def lifespan(application):
    database = Path(os.environ['ARBITRADE_DATABASE'])
    now = datetime.now(UTC)
    today = now.astimezone(MARKET_ZONE).date()
    sessions = [s for s in exchange_sessions('NASDAQ', (today - timedelta(days=450)).isoformat(), today.isoformat())
                if s.closed <= now]
    with ObservationStore(database):
        pass

    def seed(path, prices):
        rows = [dict(date=s.label, open=p, high=p + 1, low=p - 1, close=p, volume=100)
                for s, p in zip(sessions, prices) if p is not None]
        path.write_text(json.dumps(dict(fetched_at=now.isoformat(), rows=rows)))

    index = RelativeStrengthHistory(database, clock=lambda: now)
    benchmark = [100] * len(sessions)
    # A missing week-end close must leave a gap on that date and still let
    # that week contribute its last shared session to the rolling average.
    missing = next(i for i in range(len(sessions) - 25, len(sessions) - 15)
                   if week(sessions[i].label) != week(sessions[i + 1].label))
    benchmark[missing] = None
    seed(index.benchmark.path, benchmark)
    stock = database.with_suffix('.history.json')
    seed(stock, [100] * (len(sessions) - 4) + [103, 95, 105, 110])
    application.state.feed = LiveFeed(database)
    application.state.feed.history = ProviderHistory(stock)
    application.state.feed.history.next_attempt = float('inf')
    application.state.relative_strength = RelativeStrengthHistory(database, clock=lambda: now)
    application.state.relative_strength.benchmark.next_attempt = float('inf')
    application.state.indicator_store = IndicatorStore(os.environ['ARBITRADE_CONFIG_DATABASE'])
    setup_paper(application)
    try:
        yield
    finally:
        await application.state.subscriptions.stop()


app.router.lifespan_context = lifespan
