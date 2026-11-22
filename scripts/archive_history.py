"""Publish a verified Parquet partition of observed minute candles for a completed UTC day."""
import argparse
from contextlib import closing
from datetime import UTC, date, datetime
import json
from pathlib import Path
import re
import sqlite3

from backend import archive, minute_store
from backend.candles import form_candles
from backend.history import live_receipt_revision
from backend.observations import DEFAULT_DATABASE


def publish(database, symbol, day):
    import pyarrow.parquet  # Check the optional dependency before preparing data.

    path = Path(database).resolve()
    symbol = symbol.strip().upper()
    if not re.fullmatch(r'[A-Z][A-Z0-9.-]{0,15}', symbol):
        raise ValueError('Enter a valid ticker')
    if day >= datetime.now(UTC).date():
        raise ValueError('Choose a completed UTC day')
    for attempt in range(2):
        now = datetime.now(UTC)
        with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as source:
            revision = live_receipt_revision(path)
            minute_store.load(path, source, symbol, revision, now, form_candles)
        try:
            return archive.export_day(path, symbol, day, now=now)
        except archive.ProjectionChanged:
            if attempt:
                raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=DEFAULT_DATABASE)
    parser.add_argument('--symbol', required=True)
    parser.add_argument('--day', type=date.fromisoformat, required=True, help='UTC date, YYYY-MM-DD')
    args = parser.parse_args()
    try:
        print(json.dumps(publish(args.database, args.symbol, args.day), indent=2, default=str))
    except (ValueError, OSError, sqlite3.Error, ImportError) as error:
        parser.exit(1, f'Archive export failed: {error}\n')
