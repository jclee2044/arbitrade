"""Fixture-only filesystem damage and late-receipt controls on an isolated archive."""
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

from backend import archive, history
from backend.observations import ObservationStore
from backend.snapshot_cache import SnapshotCache
from scripts import chart_benchmark_fixture as base

app = base.app
DAY = '2026-11-09'
CANDLE = base.LAST_SESSION.replace(day=9) + timedelta(minutes=208, seconds=10)


def cold_start():
    # Clear disposable process caches to exercise disk reads as on restart.
    history._minute_cache.cache_clear()
    app.state.chart_snapshots = SnapshotCache()


def export_session():
    feed = app.state.feed
    feed.snapshot('1m')
    exported = archive.export_day(feed.database, 'AAPL', DAY, now=base.AS_OF)
    app.state.exported = Path(exported['path'])
    assert app.state.exported.is_relative_to(feed.database.parent), 'Fixture expected a disposable archive'
    cold_start()


@asynccontextmanager
async def lifespan(application):
    async with base.lifespan(application):
        export_session()
        application.state.archive_reads = []
        reader = archive.read_partition

        def measured(path, digest, symbol, day):
            try:
                rows = reader(path, digest, symbol, day)
            except Exception:
                application.state.archive_reads.append(dict(day=str(day), rows=0, outcome='failed'))
                raise
            application.state.archive_reads.append(dict(day=str(day), rows=len(rows), outcome='read'))
            return rows

        with patch.object(archive, 'read_partition', measured):
            yield


app.router.lifespan_context = lifespan


@app.get('/api/benchmark/archive')
def trace():
    return dict(reads=app.state.archive_reads,
                file_bytes=app.state.exported.stat().st_size if app.state.exported.exists() else None)


@app.post('/api/benchmark/archive/damage')
def damage():
    assert app.state.exported.is_relative_to(app.state.feed.database.parent)
    app.state.exported.write_bytes(b'DAMAGED disposable fixture partition')
    cold_start()
    return trace()


@app.post('/api/benchmark/archive/repair')
def repair():
    export_session()
    return trace()


@app.post('/api/benchmark/archive/correct')
def correct():
    with ObservationStore(app.state.feed.database) as store:
        original, = store.connection.execute(
            'SELECT id FROM observations WHERE ticker=? AND source_time_utc=?',
            ('AAPL', CANDLE.isoformat())).fetchone()
        change = store.record(base.quote('AAPL', CANDLE, 777, 1000+10*208), base.AS_OF,
                              source_time_utc=CANDLE.isoformat(), supersedes_id=original)
    return dict(receipt=change['receipt_id'], original=original)
