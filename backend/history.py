"""Read the local one-minute candle source using the standard library."""

import csv
from contextlib import closing, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from pathlib import Path
import sqlite3
from threading import Lock

from backend.candles import form_candles, utc_datetime
from backend import minute_store
from backend.indicators import with_averages, DEFAULT_SHORT, DEFAULT_LONG
from backend.observations import DEFAULT_DATABASE
from backend.timeframes import MinuteVersion, derive_timeframe

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SUPPLIED_CSV = PROJECT_ROOT / "prompts" / "data" / "sample-candles.csv"
SAMPLE_CSV = Path(__file__).resolve().parent / "data" / "sample-candles.csv"
FIELDS = ["timestamp", "open", "high", "low", "close", "volume"]
_pinned = ContextVar('chart_live_minutes', default=None)
MAX_CACHED_MINUTES = 65_536


@contextmanager
def pin_live_minutes(receipt_revision=None, as_of=None):
    """Keep a chart and all its cross-timeframe studies on the same input."""
    view = {}
    token = _pinned.set((view, receipt_revision, as_of))
    try:
        yield view
    finally:
        _pinned.reset(token)


@dataclass(frozen=True)
class LiveMinutes:
    revision: tuple
    built_at: datetime
    next_activation: datetime | None
    candles: list
    unbucketed: list

    def valid(self, revision, now):
        return (self.revision == revision and self.built_at <= now
                and (self.next_activation is None or now < self.next_activation))


class MinuteCache:
    def __init__(self):
        self.lock = Lock()
        self.entry = None


@lru_cache(maxsize=8)
def _minute_cache(path, symbol):
    """Bound symbol churn while sharing the input bars across chart subscriptions."""
    return MinuteCache()


def _receipt_revision(path, connection):
    stat = path.stat()
    last_id, = connection.execute('SELECT COALESCE(MAX(id), 0) FROM receipts').fetchone()
    return stat.st_dev, stat.st_ino, last_id


def live_receipt_revision(database):
    path = Path(database).resolve()
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as connection:
        return _receipt_revision(path, connection)


def live_minutes_revision(database, symbol, now=None):
    """Return the revision of reusable live data, or None for a required rebuild."""
    path = Path(database).resolve()
    entry = _minute_cache(path, symbol).entry
    if entry and entry.valid(live_receipt_revision(path), now or datetime.now(UTC)):
        return entry.revision, entry.built_at
    return None


def _read_live_minutes(path, connection, symbol, now, pinned_revision=None):
    cache = _minute_cache(path, symbol)
    with cache.lock:
        latest = _receipt_revision(path, connection)
        revision = pinned_revision or latest
        if revision[:2] != latest[:2] or revision[-1] > latest[-1]:
            raise RuntimeError('Receipt database changed while building the chart')
        entry = cache.entry
        if entry is None or not entry.valid(revision, now):
            # Pin the exact receipt prefix examined even if a commit races this read.
            base = minute_store.load(path, connection, symbol, revision, now, form_candles, previous=entry)
            entry = LiveMinutes(revision, now, base['next_activation'],
                                base['candles'], base['unbucketed_observation_ids'])
            if revision == latest:
                cache.entry = entry if len(entry.candles) + len(entry.unbucketed) <= MAX_CACHED_MINUTES else None
        return entry


def _live_input(path, symbol, now):
    scope = _pinned.get()
    view, revision, pinned_at = scope if scope is not None else (None, None, None)
    key = (path, symbol)
    if view is not None and key in view:
        return view[key]
    now = pinned_at or now
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as connection:
        result = now, _read_live_minutes(path, connection, symbol, now, revision)
    if view is not None:
        view[key] = result
    return result


def load_history(path: Path | None = None) -> list[dict[str, str | float | int]]:
    """Return numeric candles ordered by their UTC minute-start timestamps.

    Prefer a supplied prompt data file; otherwise use the synthetic sample.
    Each candle covers [timestamp, timestamp + one minute). No aggregation is
    performed here; these one-minute rows are the source for future timeframes.
    """
    if path is None:
        path = SUPPLIED_CSV if SUPPLIED_CSV.is_file() else SAMPLE_CSV

    candles = []
    with path.open(newline="", encoding="utf-8") as source:
        reader = csv.DictReader(source)
        if reader.fieldnames != FIELDS:
            raise ValueError(f"Expected CSV fields: {','.join(FIELDS)}")
        for row in reader:
            candles.append({
                "timestamp": row["timestamp"],
                "open": float(row["open"]),
                "high": float(row["high"]),
                "low": float(row["low"]),
                "close": float(row["close"]),
                "volume": int(row["volume"]),
            })

    return sorted(candles, key=lambda candle: datetime.fromisoformat(candle["timestamp"]))


def history_response(symbol='AAPL', timeframe='1m', *, as_of=None, source='sample',
                     calendar=None, database=DEFAULT_DATABASE, sessions=None,
                     short_window=DEFAULT_SHORT, long_window=DEFAULT_LONG, receipt_limit=None,
                     quote_filter=None, live_minutes=False, source_minute_from=None, extended_hours=False,
                     include_averages=True):
    now = utc_datetime(as_of) if as_of is not None else datetime.now(UTC)
    symbol = symbol.strip().upper()
    if not symbol:
        raise ValueError('Symbol is required')
    if calendar is None:
        if symbol != 'AAPL':
            raise ValueError('Specify an exchange calendar for symbols other than AAPL')
        calendar = 'NASDAQ'
    if source == 'sample':
        if symbol != 'AAPL':
            raise ValueError('The synthetic sample is labelled AAPL only')
        versions = [MinuteVersion(c, utc_datetime(c['timestamp']) + timedelta(minutes=1)) for c in load_history()]
        unbucketed = []
    elif source == 'observations':
        path = Path(database).resolve()
        if not path.is_file():
            raise ValueError('Observation database does not exist')
        if live_minutes and as_of is None and receipt_limit is None and quote_filter is None:
            now, entry = _live_input(path, symbol, now)
            candles, unbucketed = entry.candles, list(entry.unbucketed)
        else:
            with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as connection:
                base = form_candles(connection, symbol, as_of=now, available_at=now,
                                    receipt_limit=receipt_limit, quote_filter=quote_filter,
                                    source_minute_from=source_minute_from)
                candles, unbucketed = base['candles'], base['unbucketed_observation_ids']
        # Snapshot is already filtered to receipts and source ticks visible at now.
        versions = [MinuteVersion(c, now) for c in candles]
    else:
        raise ValueError('Unsupported history source')
    result = derive_timeframe(versions, timeframe, as_of=now, calendar=calendar, sessions=sessions,
                              extended_hours=extended_hours)
    if source == 'observations':
        for status in result['coverage']:
            status.update(volume_provenance='yahoo_quote_counter',
                          volume_scope='Observed cumulative-volume change; not Yahoo reported bar volume')
    result.update(symbol=symbol, source=source, unbucketed_observation_ids=unbucketed)
    return with_averages(result, short_window, long_window) if include_averages else result
