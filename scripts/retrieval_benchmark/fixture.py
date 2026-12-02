"""Accept timed synthetic ticks in the isolated watchlist browser benchmark."""
from datetime import UTC, datetime
import os
from time import time_ns

from fastapi import HTTPException
from fastapi.staticfiles import StaticFiles

from scripts.watchlist_fixture import app


@app.post('/api/bench/accepted/{number}')
def accepted(number: int):
    if not 0 <= number < 30:
        raise HTTPException(422, 'Choose an event between 0 and 29')
    # All 30 source instants precede the fixture clock at 14:35:15.
    first = datetime(2026, 11, 25, 14, 35, 1, tzinfo=UTC)
    price = 120 + number / 10
    day_volume = (150 + number) * 1000
    app.state.watchlist_quotes.accept_tick(dict(
        id='AMD', price=price, time=int(first.timestamp() * 1000) + number * 300,
        day_volume=day_volume, market_hours=1, change=price - 110,
    ))
    return dict(accepted_ms=time_ns() / 1e6, price=price, day_volume=day_volume)


app.mount('/', StaticFiles(directory=os.environ['ARBITRADE_BENCH_DIST'], html=True))
