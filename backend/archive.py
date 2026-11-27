"""Verified day partitions of derived Yahoo minute candles, with SQLite as the fallback."""
from contextlib import closing
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
from tempfile import NamedTemporaryFile

from backend.candles import utc_datetime
from backend.watchlist_symbols import valid_chart_symbol

FIELDS = ('timestamp', 'open', 'high', 'low', 'close', 'volume')


class ProjectionChanged(ValueError):
    """The minute projection must catch up to the requested market view."""


def _bounds(day):
    parsed = date.fromisoformat(day)
    if parsed.isoformat() != day:
        raise ValueError('Invalid archived UTC day')
    return day + 'T00:00:00Z', (parsed + timedelta(days=1)).isoformat() + 'T00:00:00Z'


def _path(database, symbol, day, digest):
    if not valid_chart_symbol(symbol) or not re.fullmatch(r'[0-9a-f]{64}', digest):
        raise ValueError('Invalid archived partition identifier')
    day = date.fromisoformat(day).isoformat()
    return Path(database).with_suffix('.archive') / f'{symbol}-{day}-{digest}.parquet'


def _table(rows, symbol, day):
    import pyarrow as pa

    columns = {'timestamp': pa.array([c['timestamp'] for c in rows], type=pa.string())}
    for field in FIELDS[1:]:
        values = [c[field] for c in rows]
        present = [v for v in values if v is not None]
        if all(type(v) is int and -(2**63) <= v < 2**63 for v in present):
            columns[field] = pa.array(values, type=pa.int64())
        elif all(type(v) is float for v in present):
            columns[field] = pa.array(values, type=pa.float64())
        else:
            # A double cannot encode all allowed Python integers or preserve a
            # mixed int/float column's original scalar types.
            columns[field] = pa.array([json.dumps(v, allow_nan=False) if v is not None else None
                                       for v in values], type=pa.string())
    return pa.table(columns).replace_schema_metadata({'symbol': symbol, 'day': day, 'format': 'arbitrade-minute-v1'})


def read_partition(path, digest, symbol, day):
    import pyarrow as pa
    import pyarrow.parquet as pq

    data = Path(path).read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError('Archived market history checksum changed')
    table = pq.ParquetFile(pa.BufferReader(data)).read()
    metadata = table.schema.metadata or {}
    if (tuple(table.column_names) != FIELDS or metadata.get(b'symbol') != symbol.encode()
            or metadata.get(b'day') != day.encode() or metadata.get(b'format') != b'arbitrade-minute-v1'):
        raise ValueError('Unexpected archived market history schema')
    text_numbers = [k for k in FIELDS[1:] if pa.types.is_string(table.schema.field(k).type)]
    rows = table.to_pylist()
    start, end = _bounds(day)
    previous = ''
    for row in rows:
        stamp = row['timestamp']
        if not start <= stamp < end or stamp <= previous:
            raise ValueError('Invalid archived minute order')
        previous = stamp
        for key in text_numbers:
            if row[key] is not None:
                row[key] = json.loads(row[key])
    return rows


def _has_manifest(store):
    return store.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='minute_archive'").fetchone()


def read_range(store, database, symbol, start=None, end=None):
    from backend.minute_store import read_range as sqlite_range

    if not _has_manifest(store):
        return sqlite_range(store, symbol, start, end)
    result = []
    cursor = start
    partitions = store.execute('''SELECT a.day,a.sha256 FROM minute_archive a JOIN minute_state s
        ON s.symbol=a.symbol AND s.dev=a.dev AND s.ino=a.ino AND a.receipt<=s.receipt
        WHERE a.symbol=? ORDER BY a.day''', (symbol,))
    for day, digest in partitions:
        try:
            lower, upper = _bounds(day)
        except (TypeError, ValueError, OverflowError):
            return sqlite_range(store, symbol, start, end)
        if (start is not None and upper <= start) or (end is not None and lower >= end):
            continue
        if cursor is None or cursor < lower:
            result.extend(sqlite_range(store, symbol, cursor, lower))
        left, right = max(start or lower, lower), min(end or upper, upper)
        try:
            rows = read_partition(_path(database, symbol, day, digest), digest, symbol, day)
        except (OSError, TypeError, ValueError, ImportError):
            result.extend(sqlite_range(store, symbol, left, right))
        else:
            result.extend(c for c in rows if left <= c['timestamp'] < right)
        cursor = right
    if cursor is None or end is None or cursor < end:
        result.extend(sqlite_range(store, symbol, cursor, end))
    return result


def invalidate(store, source, symbol, state, revision, now, tail):
    """Remove suspect coverage in the same transaction that publishes updated SQLite rows."""
    if tail == '' or not _has_manifest(store):
        return
    days = {day for day, in store.execute('SELECT day FROM minute_archive WHERE symbol=?', (symbol,))}
    if not days or (tail and tail[:10] > max(days)):
        return
    if (state is None or (state['dev'], state['ino']) != revision[:2] or
            (state['next_activation'] and now >= utc_datetime(state['next_activation']))):
        dirty = days
    elif tail:
        dirty = {day for day in days if day >= tail[:10]}
    else:
        dirty = set()
        rows = source.execute('''SELECT o.source_time_utc, parent.source_time_utc
            FROM receipts r CROSS JOIN observations o ON o.id=r.observation_id
            LEFT JOIN observations parent ON parent.id=o.supersedes_observation_id
            WHERE r.id>? AND r.id<=? AND o.ticker=? AND o.provider='yahoo' ''',
                              (state['receipt'], revision[-1], symbol))
        for stamps in rows:
            for stamp in stamps:
                if stamp is not None:
                    minute = utc_datetime(stamp)
                    dirty.add(minute.date().isoformat())
                    dirty.add((minute + timedelta(minutes=1)).date().isoformat())
            if days.issubset(dirty):
                break
    store.executemany('DELETE FROM minute_archive WHERE symbol=? AND day=?', ((symbol, d) for d in dirty & days))


def export_day(database, symbol, day, *, now=None):
    import pyarrow.parquet as pq
    from backend import minute_store
    from backend.history import live_receipt_revision

    database = Path(database).resolve()
    day = date.fromisoformat(str(day)).isoformat()
    symbol = symbol.strip().upper()
    directory = _path(database, symbol, day, '0' * 64).parent
    start, end = _bounds(day)
    now = utc_datetime(now) if now is not None else datetime.now(UTC)
    if utc_datetime(end) > now:
        raise ValueError('Only completed UTC days can be archived')
    sidecar = minute_store.store_path(database)
    if not sidecar.is_file():
        raise ProjectionChanged('Seed the current minute projection before exporting')
    with closing(sqlite3.connect(sidecar.as_uri() + '?mode=rw', uri=True)) as store, store:
        store.row_factory = sqlite3.Row
        store.execute('BEGIN')
        if store.execute('PRAGMA application_id').fetchone()[0] != minute_store.APPLICATION_ID:
            raise ValueError('Unrecognized minute projection')
        state = store.execute('SELECT * FROM minute_state WHERE symbol=?', (symbol,)).fetchone()
        revision = live_receipt_revision(database)
        if state is None or (state['dev'], state['ino'], state['receipt']) != revision:
            raise ProjectionChanged('Minute projection requires refresh')
        if utc_datetime(state['built_at']) > now:
            raise ValueError('Choose an export clock at or after the projection cutoff')
        if state['next_activation'] and utc_datetime(state['next_activation']) <= now:
            raise ProjectionChanged('Projection must include inputs that became visible before export')
        rows = minute_store.read_range(store, symbol, start, end)
        if not rows:
            raise ValueError('No stored minute candles on the selected UTC day')
        store.commit()
        directory.mkdir(exist_ok=True)
        with NamedTemporaryFile(dir=directory, suffix='.tmp', delete=False) as temporary:
            temp = Path(temporary.name)
        try:
            pq.write_table(_table(rows, symbol, day), temp, compression='zstd')
            data = temp.read_bytes()
            digest = sha256(data).hexdigest()
            restored = read_partition(temp, digest, symbol, day)
            if json.dumps(restored, allow_nan=False) != json.dumps(rows, allow_nan=False):
                raise ValueError('Parquet round-trip does not match stored minute candles')
            target = _path(database, symbol, day, digest)
            store.execute('BEGIN IMMEDIATE')
            updated = store.execute('SELECT * FROM minute_state WHERE symbol=?', (symbol,)).fetchone()
            if updated != state or live_receipt_revision(database) != revision:
                raise ProjectionChanged('Minute projection changed during export')
            if not target.is_file() or sha256(target.read_bytes()).hexdigest() != digest:
                os.replace(temp, target)
            store.execute('''CREATE TABLE IF NOT EXISTS minute_archive (
                symbol TEXT, day TEXT, dev INTEGER, ino INTEGER, receipt INTEGER, sha256 TEXT,
                PRIMARY KEY(symbol,day)) WITHOUT ROWID''')
            store.execute('INSERT OR REPLACE INTO minute_archive VALUES (?,?,?,?,?,?)',
                          (symbol, day, *revision, digest))
        finally:
            temp.unlink(missing_ok=True)
    return dict(path=str(target), rows=len(rows), symbol=symbol, day=day, receipt_id=revision[-1], sha256=digest)
