"""Bounded, constructed prices with one qualifying breakout and a short listing."""
from contextlib import asynccontextmanager
from datetime import UTC, datetime
import os
from pathlib import Path

from backend.backtest_refresh import build
from backend.backtest_window import completed_rows, periods
from backend.provider_history import MARKET_ZONE
from scripts.history_fixture import app, lifespan as chart_lifespan


@asynccontextmanager
async def lifespan(application):
    async with chart_lifespan(application):
        now = datetime.now(UTC)
        day = now.astimezone(MARKET_ZONE).date()
        sessions,weeks = periods(day)
        surge = {d for d,_,_ in weeks[75]}
        instruments = {'IBM':('IBM','XLK','stock'),'AAPL':('Apple','XLK','stock'),
                       'IPO':('Short history','XLK','stock'),'SPY':('SPY',None,'benchmark'),'XLK':('XLK',None,'benchmark')}
        prices = {}
        for symbol in instruments:
            bars = []
            for i,(d,_,cl) in enumerate(sessions):
                if cl>now or symbol=='IPO' and i<len(sessions)-40:
                    continue
                price=100+i*(.08 if symbol in ('IBM','AAPL') else .03)
                bars.append(dict(date=d,open=price-.02,high=price+.025,low=price-.03,close=price,
                                 volume=4000 if symbol=='IBM' and d in surge else 1000))
            prices[symbol]=(completed_rows(bars,now,now),now)
        target = max(prices['IBM'][0])
        build(Path(os.environ['ARBITRADE_DATABASE']).with_suffix('.backtest.sqlite3'),instruments,prices,day,now,target)
        yield


app.router.lifespan_context = lifespan
