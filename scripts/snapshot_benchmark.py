"""Profile backend construction on a frozen SQLite backup and optional sibling Yahoo caches."""
import argparse
import asyncio
from collections import defaultdict
from contextlib import ExitStack, closing
from datetime import UTC, datetime
import hashlib
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest.mock import patch

from backend import history
from backend.indicator_store import IndicatorStore
from backend.indicators import DEFAULT_LONG, DEFAULT_SHORT, with_averages
from backend.live import LiveFeed
from backend.main import app, live_page, named_indicators, shared_snapshot
from backend.provider_history import ProviderHistory


def benchmark(database, iterations, shared=False):
    uri = database.resolve().as_uri() + '?mode=ro'
    with closing(sqlite3.connect(uri, uri=True)) as connection:
        count, last_id, clock = connection.execute(
            "SELECT COUNT(*), MAX(r.id), MAX(r.received_at_utc) FROM receipts r "
            "JOIN observations o ON o.id=r.observation_id WHERE o.ticker='AAPL' AND o.provider='yahoo'"
        ).fetchone()
    if not count:
        raise ValueError('The backup must contain saved AAPL receipts')
    cutoff = datetime.fromisoformat(clock)

    class FrozenClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return cutoff.astimezone(tz or UTC)

    rows, digests = [], {}
    with TemporaryDirectory() as scratch, ExitStack() as stack:
        feed = LiveFeed(database)
        feed.status = 'disabled'
        cache = database.with_suffix('.history.json')
        if cache.exists():
            feed.history = ProviderHistory(cache)
        def offline_refresh(cache, now):
            # Preserve each capture's real fetched_at, which determines bar completion.
            # A frozen provider cannot produce a newer capture during this benchmark.
            cache.next_attempt = float('inf')

        stack.enter_context(patch.object(ProviderHistory, 'refresh', offline_refresh))
        stack.enter_context(patch('backend.history.datetime', FrozenClock))
        stack.enter_context(patch('backend.live.datetime', FrozenClock))
        app.state.indicator_store = IndicatorStore(Path(scratch) / 'config.sqlite3')
        stages = defaultdict(float)
        runner = stack.enter_context(asyncio.Runner()) if shared else None

        def timed(name, call):
            def run(*args, **kwargs):
                start = perf_counter()
                result = call(*args, **kwargs)
                stages[name] += (perf_counter() - start) * 1000
                return result
            return run

        for name in ('form_candles', 'derive_timeframe'):
            stack.enter_context(patch.object(history, name, timed(name, getattr(history, name))))
        stack.enter_context(patch.object(ProviderHistory, 'merge', timed('merge', ProviderHistory.merge)))
        for cycle in range(iterations):
            for frame in ('1m', '1d'):
                stages.clear()
                start = perf_counter()
                shared_hit = None
                if shared:
                    key = ('AAPL', frame, True, DEFAULT_SHORT, DEFAULT_LONG)
                    shared_hit = True
                    def build(settings, source):
                        nonlocal shared_hit
                        shared_hit = False
                        return named_indicators(source(frame), 'AAPL', frame, source, settings=settings)
                    snapshot = runner.run(shared_snapshot(feed, key, build))
                else:
                    snapshot = with_averages(feed.snapshot(frame))
                    snapshot = named_indicators(snapshot, 'AAPL', frame, feed.snapshot)
                page = live_page(snapshot)
                payload = timed('encode', json.dumps)(page, separators=(',', ':'), allow_nan=False).encode()
                elapsed = (perf_counter() - start) * 1000
                digest = hashlib.sha256(payload).hexdigest()
                if digests.setdefault(frame, digest) != digest:
                    raise ValueError('Frozen page changed between requests')
                rows.append(dict(cycle=cycle + 1, frame=frame, total_ms=round(elapsed, 1),
                                 stage_ms={k: round(v, 1) for k, v in stages.items()},
                                 excluded=len(snapshot['excluded_out_of_session_minutes']),
                                 unbucketed=len(snapshot['unbucketed_observation_ids']),
                                 shared_hit=shared_hit,
                                 total_bars=len(snapshot['candles']), page_bars=len(page['candles']),
                                 payload_bytes=len(payload)))
    return dict(symbol='AAPL', receipts=count, last_receipt=last_id, frozen_at=clock,
                provider_cache=cache.exists(), page_sha256=digests, runs=rows)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('database', type=Path, help='Frozen, disposable market database')
    parser.add_argument('--iterations', type=int, default=3)
    parser.add_argument('--shared', action='store_true', help='Use the live WebSocket shared snapshot cache')
    args = parser.parse_args()
    if args.iterations < 1:
        parser.error('--iterations must be positive')
    print(json.dumps(benchmark(args.database, args.iterations, args.shared), indent=2))
