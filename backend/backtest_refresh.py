"""Publish a complete Backtest snapshot off the HTTP and live-feed paths."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, date, datetime, timedelta
import fcntl
import json
import logging
import os
from pathlib import Path
import sqlite3
import time
from tempfile import NamedTemporaryFile

from backend.backtest_window import completed_rows, periods, window_start
from backend.backtest_results import SCHEMA, compact, completed_weeks, daily_results, weekly_results
from backend.candles import utc_datetime, utc_label
from backend.provider_history import MARKET_ZONE, download_daily, validate
from backend.watchlist_symbols import ROSTER, ROSTER_NAMES
from backend.weinstein import GROUPS

VERSION = 1


def universe(config):
    stocks = {s['symbol'] for g in ROSTER['sectors'] for s in g['stocks']}
    additional = {s['symbol'] for s in ROSTER['chartOnly']}
    sectors = {s: GROUPS.get(s) for s in stocks | additional}
    if config.exists():
        with closing(sqlite3.connect(config.as_uri()+'?mode=ro', uri=True)) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='analysis_list'").fetchone():
                row = db.execute('SELECT tickers FROM analysis_list WHERE id=1').fetchone()
                for value in json.loads(row[0]) if row else []:
                    symbol, _, sector = value.partition('/')
                    sectors[symbol] = sector or GROUPS.get(symbol)
    return {s: (ROSTER_NAMES.get(s,s), sectors.get(s), 'stock' if s in sectors else 'benchmark')
            for s in sorted(set(ROSTER_NAMES) | set(sectors) | {v for v in sectors.values() if v} | {'SPY'})}


def existing_rows(source, symbol):
    if not source.exists():
        return [], None
    with closing(sqlite3.connect(source.as_uri()+'?mode=ro', uri=True)) as db:
        row = db.execute('SELECT receipt FROM symbol WHERE ticker=?',(symbol,)).fetchone()
        if not row or not row[0]:
            return [], None
        return [json.loads(r[0]) for r in db.execute('SELECT data FROM bar WHERE ticker=? ORDER BY day',(symbol,))], utc_datetime(row[0])


def combine_history(known, update):
    if not update:
        return known
    if not known or min(update) <= min(known) and max(update) >= max(known):
        return update
    # A split or correction can change the price basis. Only extend across
    # an overlap whose OHLC still matches the existing edition.
    overlap = known.keys() & update.keys()
    if overlap and all(known[d][key] == update[d][key] for d in overlap for key in ('open', 'high', 'low', 'close')):
        return known | update
    return None


def load_symbol(symbol, path, database, now, target, fetch):
    day = now.astimezone(MARKET_ZONE).date()
    floor = window_start(day)
    rows, receipt = existing_rows(path, symbol)
    bounded = completed_rows(rows, receipt, now) if receipt else {}
    needs_full = False
    cache = database.with_suffix('.decision-history') / (symbol + '.json')
    if cache.is_file():
        try:
            saved = json.loads(cache.read_text())
            stamp = utc_datetime(saved['fetched_at'])
            if receipt is None or stamp > receipt:
                rows = validate([b for b in saved['rows'] if b['date'] >= floor.isoformat()])
                local = completed_rows(rows, stamp, now)
                if local and (not bounded or max(local) >= max(bounded)):
                    combined = combine_history(bounded, local)
                    if combined is None:
                        needs_full = True
                    else:
                        bounded, receipt = combined, stamp
        except (ValueError, KeyError, OSError):
            pass
    if target not in bounded or needs_full:
        def download(start):
            fresh = validate(fetch(symbol, start=start, end=day+timedelta(days=1)))
            stamp = datetime.now(UTC)
            return completed_rows(fresh, stamp, now), stamp

        try:
            # Include the last known session in an incremental request to verify continuity.
            start = floor if needs_full or not bounded else date.fromisoformat(max(bounded))
            update, stamp = download(start)
            combined = combine_history(bounded, update)
            if start != floor and combined is None:
                update, stamp = download(floor)
                combined = combine_history(bounded, update)
            if update and combined is not None and (not bounded or max(update) >= max(bounded)):
                bounded, receipt = combined, stamp
        except Exception as error:
            logging.info('Daily Backtest history unavailable for %s (%s)', symbol, type(error).__name__)
    return symbol, bounded, receipt


def build(dest, instruments, prices, day, now, target):
    sessions, weeks = periods(day)
    with closing(sqlite3.connect(dest)) as db, db:
        db.executescript(SCHEMA)
        db.execute('INSERT INTO metadata VALUES(?,?,?,?,?,?)',(str(day),str(window_start(day)),target,
                   utc_label(now),compact(instruments),VERSION))
        db.executemany('INSERT INTO session VALUES(?,?)',[(d,utc_label(c)) for d,_,c in sessions if c <= now])
        weekly = {}
        for symbol, (name,sector,kind) in instruments.items():
            rows, receipt = prices[symbol]
            db.execute('INSERT INTO symbol VALUES(?,?,?,?,?)',(symbol,name,sector,kind,utc_label(receipt) if receipt else None))
            db.executemany('INSERT INTO bar VALUES(?,?,?)',((symbol,d,compact(b)) for d,b in rows.items()))
            db.executemany('INSERT INTO daily VALUES(?,?,?,?)',daily_results(symbol, rows, sessions))
            weekly[symbol] = completed_weeks(rows,weeks,now)
        for symbol, (_,sector,_) in instruments.items():
            if sector in weekly:
                db.executemany('INSERT INTO event VALUES(?,?,?,?,?,?,?)',
                               weekly_results(symbol,weekly[symbol],weekly['SPY'],weekly[sector]))


def refresh(database, config, *, fetch=download_daily, now=None, force=False):
    database, config = database.resolve(), config.resolve()
    path = database.with_suffix('.backtest.sqlite3')
    with path.with_suffix('.lock').open('a') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            return
        now = now or datetime.now(UTC)
        day = now.astimezone(MARKET_ZONE).date()
        symbols = universe(config)
        sessions, _ = periods(day)
        target = next(d for d,_,closed in reversed(sessions) if closed <= now)
        if path.exists() and not force:
            with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True)) as db:
                row = db.execute('SELECT day,target,roster,version,built FROM metadata').fetchone()
                if row[:4] == (str(day),target,compact(symbols),VERSION):
                    # Retry missing or late source data hourly while other results remain available.
                    if now-utc_datetime(row[4]) < timedelta(hours=1) or not db.execute(
                        'SELECT 1 FROM symbol s WHERE NOT EXISTS (SELECT 1 FROM bar WHERE ticker=s.ticker AND day=?) LIMIT 1',
                        (target,)).fetchone():
                        return
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = pool.map(lambda s:load_symbol(s,path,database,now,target,fetch),symbols)
            prices = {s:(rows,receipt) for s,rows,receipt in results}
        with NamedTemporaryFile(dir=path.parent, prefix='.backtest-',delete=False) as temp:
            candidate=Path(temp.name)
        try:
            build(candidate,symbols,prices,day,now,target)
            os.replace(candidate,path)
        finally:
            candidate.unlink(missing_ok=True)


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('database',type=Path)
    parser.add_argument('config',type=Path)
    parser.add_argument('--force',action='store_true')
    parser.add_argument('--watch',action='store_true')
    args=parser.parse_args()
    os.nice(8)
    while True:
        refresh(args.database,args.config,force=args.force)
        if not args.watch:
            break
        time.sleep(60)
