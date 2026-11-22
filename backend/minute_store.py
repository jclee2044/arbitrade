"""Atomic, rebuildable SQLite projection of receipt-visible Yahoo minute candles."""
from bisect import bisect_left
from contextlib import closing
from datetime import timedelta
import json
from pathlib import Path
import sqlite3

from backend import archive
from backend.candles import indexed_source_time, utc_datetime, utc_label

APPLICATION_ID = 0x414D494E  # AMIN, the Arbitrade derived minute projection


def store_path(path):
    return Path(path).with_suffix('.minutes.sqlite3')


def read_range(connection, symbol, start=None, end=None):
    """Read six-field candles in the half-open UTC range, inside the caller's transaction."""
    query = 'SELECT candle FROM minute_bars WHERE symbol=?'
    params = [symbol]
    if start is not None:
        query += ' AND timestamp >= ?'
        params.append(start)
    if end is not None:
        query += ' AND timestamp < ?'
        params.append(end)
    return [json.loads(row[0]) for row in connection.execute(query + ' ORDER BY timestamp', params)]


def _changed_tail(source, symbol, previous, receipt, now, last):
    """Return the earliest affected source minute, an empty string, or None for full rebuild."""
    if receipt - previous > 2048:
        return None
    rows = source.execute('''
        SELECT o.source_time_utc, o.supersedes_observation_id, r.received_at_utc
        FROM receipts r CROSS JOIN observations o ON o.id=r.observation_id
        WHERE r.id>? AND r.id<=? AND o.provider='yahoo' AND o.ticker=?
    ''', (previous, receipt, symbol))
    earliest = ''
    for stamp, supersedes, received in rows:
        if stamp is None or supersedes is not None or not indexed_source_time(stamp):
            return None
        timestamp = utc_datetime(stamp)
        minute = utc_label(timestamp.replace(second=0, microsecond=0))
        if timestamp > now or utc_datetime(received) > now or (last and minute < last):
            return None
        if not earliest or minute < earliest:
            earliest = minute
    return earliest


def _project(store, path, source, symbol, revision, now, build, previous):
    dev, ino, receipt = revision
    def derive(**bounds):
        return build(source, symbol, as_of=now, available_at=now, receipt_limit=receipt,
                     track_activation=True, **bounds)

    # A reader gets either the old projection or the complete replacement. A
    # concurrent writer must recheck the committed watermark after obtaining its lock.
    store.execute('BEGIN IMMEDIATE')
    state = store.execute('SELECT * FROM minute_state WHERE symbol=?', (symbol,)).fetchone()
    same_source = state is not None and (state['dev'], state['ino']) == (dev, ino)
    if same_source and (state['receipt'] > receipt or utc_datetime(state['built_at']) > now):
        return derive()  # Older pinned readers may never replace a newer projection.
    next_activation = utc_datetime(state['next_activation']) if same_source and state['next_activation'] else None
    current_time = same_source and (next_activation is None or now < next_activation)
    tail = None
    if current_time and receipt == state['receipt']:
        return dict(candles=archive.read_range(store, path, symbol), unbucketed_observation_ids=json.loads(state['unbucketed']),
                    next_activation=next_activation)
    if current_time and state['tail_safe'] and next_activation is None:
        last, = store.execute('SELECT MAX(timestamp) FROM minute_bars WHERE symbol=?', (symbol,)).fetchone()
        tail = _changed_tail(source, symbol, state['receipt'], receipt, now, last)
    archive.invalidate(store, source, symbol, state, revision, now, tail)
    if tail is None:
        result = derive()
        rows = result['candles']
        store.execute('DELETE FROM minute_bars WHERE symbol=?', (symbol,))
    else:
        rows = []
        if tail:
            # Reconstruct every observation tied at the preceding minute baseline.
            boundary = utc_datetime(tail) - timedelta(minutes=1)
            part = derive(source_minute_from=boundary)
            rows = [c for c in part['candles'] if c['timestamp'] >= tail]
            store.execute('DELETE FROM minute_bars WHERE symbol=? AND timestamp>=?', (symbol, tail))
        result = dict(unbucketed_observation_ids=json.loads(state['unbucketed']), next_activation=None, tail_safe=True)
    store.executemany('INSERT INTO minute_bars VALUES (?,?,?)',
                      ((symbol, c['timestamp'], json.dumps(c, separators=(',', ':'), allow_nan=False)) for c in rows))
    store.execute('''INSERT INTO minute_state VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(symbol) DO UPDATE SET dev=excluded.dev, ino=excluded.ino, receipt=excluded.receipt,
        built_at=excluded.built_at, next_activation=excluded.next_activation,
        unbucketed=excluded.unbucketed, tail_safe=excluded.tail_safe''',
                  (symbol, dev, ino, receipt, now.isoformat(),
                   result['next_activation'].isoformat() if result['next_activation'] else None,
                   json.dumps(result['unbucketed_observation_ids']), int(result['tail_safe'])))
    if tail is not None:
        prior_revision = (state['dev'], state['ino'], state['receipt'])
        if previous is not None and previous.valid(prior_revision, now):
            # The verified prefix remains identical. A new quote must not reread
            # every archived trading day just to refresh the last minute.
            candles = previous.candles
            if tail:
                index = bisect_left(candles, tail, key=lambda c: c['timestamp'])
                candles = candles[:index] + rows
            result['candles'] = candles
        else:
            result['candles'] = archive.read_range(store, path, symbol)
    return result


def load(path, source, symbol, revision, now, build, *, previous=None):
    """Read the sidecar or rebuild from the authoritative receipt prefix if unavailable."""
    try:
        with closing(sqlite3.connect(store_path(path), timeout=1)) as store, store:
            store.row_factory = sqlite3.Row
            app_id, = store.execute('PRAGMA application_id').fetchone()
            if app_id == 0:
                store.execute('BEGIN IMMEDIATE')
                app_id, = store.execute('PRAGMA application_id').fetchone()
                if app_id == 0:
                    version, = store.execute('PRAGMA user_version').fetchone()
                    if version or store.execute('SELECT 1 FROM sqlite_schema LIMIT 1').fetchone():
                        raise sqlite3.DatabaseError('Minute projection path belongs to another database')
                    store.execute('''CREATE TABLE minute_state (
                        symbol TEXT PRIMARY KEY, dev INTEGER, ino INTEGER, receipt INTEGER,
                        built_at TEXT, next_activation TEXT, unbucketed TEXT, tail_safe INTEGER)''')
                    store.execute('''CREATE TABLE minute_bars (
                        symbol TEXT, timestamp TEXT, candle TEXT,
                        PRIMARY KEY(symbol,timestamp)) WITHOUT ROWID''')
                    store.execute(f'PRAGMA application_id={APPLICATION_ID}')
                    store.execute('PRAGMA user_version=1')
                    app_id = APPLICATION_ID
                store.commit()
            version, = store.execute('PRAGMA user_version').fetchone()
            if app_id != APPLICATION_ID or version != 1:
                raise sqlite3.DatabaseError('Unsupported minute projection format')
            return _project(store, path, source, symbol, revision, now, build, previous)
    except (sqlite3.Error, json.JSONDecodeError):
        # A locked, damaged, or read-only sidecar must never stop the live chart.
        return build(source, symbol, as_of=now, available_at=now,
                     receipt_limit=revision[-1], track_activation=True)
