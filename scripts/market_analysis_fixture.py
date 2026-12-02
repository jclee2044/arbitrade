"""Scheduled mobile report fixture with fixed ET time and cutoff-probing bars."""
from contextlib import asynccontextmanager
from datetime import datetime
import os
import asyncio

from backend.observations import ObservationStore
from backend.main import app, lifespan
from backend.decision_research import schedule
from backend.market_analysis import MarketAnalysis, build_report
from backend.provider_history import MARKET_ZONE

NOW = datetime(2026,12,2,13,7,tzinfo=MARKET_ZONE)


class History:
    def __init__(self):
        self.history_slots = asyncio.Semaphore(4)
        self.bars = [dict(date=d, close=50+i*.1, high=51+i*.1, volume=1000)
                     for i,(d,_,_) in enumerate(schedule(NOW.date()))]

    def cached_rows(self, ticker, now):
        return self.bars, NOW


def intraday(symbols, interval):
    return {ticker:[dict(timestamp=NOW.replace(minute=55,hour=12).isoformat(), close=145),
                    dict(timestamp=NOW.replace(minute=0).isoformat(), close=999)]
            for ticker in symbols}


@asynccontextmanager
async def controlled(application):
    with ObservationStore(os.environ['ARBITRADE_DATABASE']):
        pass
    async with lifespan(application):
        history = History()
        service = application.state.market_analysis = MarketAnalysis(application.state.indicator_store.path,
            lambda tickers,slot: build_report(history,tickers,slot,clock=lambda:NOW,fetch_bars=intraday),
            clock=lambda:NOW)
        await service.run_once()
        task = asyncio.create_task(service.run())
        try:
            yield
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


app.router.lifespan_context = controlled
