"""Additional ordered synthetic ticks for the expanded-roster and recovery check."""
from datetime import UTC, datetime, timedelta
from time import time_ns

from fastapi import HTTPException

from scripts.watchlist_fixture import app


@app.post('/api/fixture/watchlist/sequence/{number}')
def accept_sequence(number: int):
    # These synthetic ticks exercise the open view and the expanded roster.
    if not 0 <= number <= 100:
        raise HTTPException(422, 'Sequence outside the fixture')
    when = datetime(2026, 11, 25, 14, 35, 1, tzinfo=UTC) + timedelta(milliseconds=100 * number)
    app.state.watchlist_quotes.accept_tick(dict(id='AMD', time=int(when.timestamp() * 1000),
        price=120 + number / 10, day_volume=(150 + number) * 1000, market_hours=1))
    return {'acceptedMs': time_ns() / 1e6}
