"""Exact security names from Nasdaq Trader's U.S. listing directories."""
import csv
from http.client import HTTPException
from threading import Lock
from time import monotonic
from urllib.request import urlopen


DIRECTORY_URL = 'https://www.nasdaqtrader.com/dynamic/SymDir/'
DIRECTORY_FILES = (
    ('nasdaqlisted.txt', ('Symbol',)),
    ('otherlisted.txt', ('ACT Symbol', 'NASDAQ Symbol')),
)


def download_names():
    names = {}
    for filename, symbol_fields in DIRECTORY_FILES:
        with urlopen(DIRECTORY_URL + filename, timeout=3) as response:
            lines = response.read().decode('utf-8-sig').splitlines()
        if not lines or not lines[-1].startswith('File Creation Time:'):
            raise ValueError(f'Incomplete symbol directory: {filename}')
        rows = csv.DictReader(lines, delimiter='|')
        if not set((*symbol_fields, 'Security Name', 'Test Issue')).issubset(rows.fieldnames or ()):
            raise ValueError(f'Invalid symbol directory columns: {filename}')
        listed = {}
        for row in rows:
            if row['Test Issue'] != 'N' or not row['Security Name']:
                continue
            for field in symbol_fields:
                symbol = row[field]
                if symbol:
                    listed[symbol] = row['Security Name'].strip()
        if not listed:
            raise ValueError(f'Empty symbol directory: {filename}')
        names.update(listed)
    # Yahoo identifies U.S. share classes with hyphens, for example BRK-B.
    for symbol, name in tuple(names.items()):
        if '.' in symbol:
            names.setdefault(symbol.replace('.', '-'), name)
    return names


class ListingNames:
    def __init__(self):
        self._names = {}
        self._next_refresh = 0
        self._lock = Lock()

    def get(self, symbol):
        with self._lock:
            if monotonic() >= self._next_refresh:
                try:
                    self._names = download_names()
                except (OSError, ValueError, HTTPException, csv.Error):
                    # Keep the last complete directory during an outage.
                    self._next_refresh = monotonic() + 60
                else:
                    self._next_refresh = monotonic() + 3600
            return self._names.get(symbol)


listing_names = ListingNames()
