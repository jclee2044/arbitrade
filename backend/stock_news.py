"""Ticker news and issuer lookup from Massive Stocks Basic with a shared request budget."""

from collections import OrderedDict, deque
from datetime import datetime, timedelta, UTC
from functools import lru_cache
import os
from pathlib import Path
import re
from threading import Lock
from time import monotonic
from urllib.parse import parse_qs, quote, urlencode, urlsplit

from backend.stock_research_data import ResearchUnavailable, https_link, read_json, short_text, stock_symbol, timestamp

ENDPOINT = 'https://api.massive.com/v2/reference/news'
TICKER_OVERVIEW = 'https://api.massive.com/v3/reference/tickers'
CACHE_SECONDS = 300
STALE_SECONDS = 1800


def massive_key():
    key = os.getenv('MASSIVE_API_KEY', '').strip()
    if not key and (path := os.getenv('ARBITRADE_MASSIVE_KEY_FILE')):
        try:
            file = Path(path)
            if file.stat().st_mode & 0o077 == 0:
                key = file.read_text().strip()
        except (OSError, UnicodeError):
            return ''
    return key if key.isascii() and key.isprintable() and not any(char.isspace() for char in key) and len(key) <= 256 else ''


class StockNews:
    def __init__(self, *, key=massive_key, read=read_json, clock=monotonic, now=lambda: datetime.now(UTC)):
        self.key = key
        self.read = read
        self.clock = clock
        self.now = now
        self.lock = Lock()
        self.requests = deque()
        self.cache = OrderedDict()
        self.lookup_cik = lru_cache(maxsize=128)(self.fetch_cik)

    def reserve_request(self, moment):
        while self.requests and moment - self.requests[0] >= 60:
            self.requests.popleft()
        if len(self.requests) >= 5:
            raise ResearchUnavailable('rate_limited')
        self.requests.append(moment)

    def resolve_cik(self, symbol):
        return self.lookup_cik(stock_symbol(symbol), int(self.clock() // 3600))

    def fetch_cik(self, symbol, _hour):
        key = self.key()
        if not key:
            raise ResearchUnavailable('massive_key_not_configured')
        with self.lock:
            self.reserve_request(self.clock())
        url = f'{TICKER_OVERVIEW}/{quote(symbol, safe="")}'
        try:
            data = self.read(url, {'Authorization': f'Bearer {key}'})
        except ResearchUnavailable as error:
            if str(error) == 'not_found':
                return None
            raise
        row = data.get('results')
        if data.get('status') != 'OK' or not isinstance(row, dict) or row.get('ticker') != symbol:
            raise ResearchUnavailable('invalid_ticker_reference')
        cik = row.get('cik')
        if row.get('locale') != 'us' or row.get('market') != 'stocks' or not isinstance(cik, str):
            return None
        return int(cik) if re.fullmatch(r'[0-9]{1,10}', cik) and int(cik) else None

    def get(self, ticker, days=7):
        try:
            symbol = stock_symbol(ticker)
            if type(days) is not int or not 1 <= days <= 30:
                raise ResearchUnavailable('invalid_news_window')
            key = self.key()
            if not key:
                raise ResearchUnavailable('massive_key_not_configured')
        except ResearchUnavailable as error:
            return dict(status='unavailable', ticker=ticker, error_code=str(error), sources=[])

        with self.lock:
            moment = self.clock()
            cache_key = (symbol, days)
            cached = self.cache.get(cache_key)
            if cached and moment - cached[0] < CACHE_SECONDS:
                self.cache.move_to_end(cache_key)
                return cached[1]
            try:
                self.reserve_request(moment)
                result = self.fetch(symbol, days, key)
            except ResearchUnavailable as error:
                if cached and cached[1]['sources'] and moment - cached[0] < STALE_SECONDS and str(error) != 'access_denied':
                    return {**cached[1], 'status': 'stale', 'error_code': str(error)}
                return dict(status='unavailable', ticker=symbol, error_code=str(error), sources=[])
            self.cache[cache_key] = self.clock(), result
            self.cache.move_to_end(cache_key)
            if len(self.cache) > 64:
                self.cache.popitem(last=False)
            return result

    def fetch(self, symbol, days, key):
        end = self.now()
        start = end - timedelta(days=days)
        query = urlencode({'ticker': symbol, 'published_utc.gte': start.isoformat(),
                           'published_utc.lte': end.isoformat(), 'sort': 'published_utc', 'order': 'desc', 'limit': 20})
        data = self.read(f'{ENDPOINT}?{query}', {'Authorization': f'Bearer {key}'})
        rows = data.get('results')
        if rows is None and data.get('status') == 'OK' and data.get('count') == 0:
            rows = []
        if data.get('status') != 'OK' or not isinstance(rows, list):
            raise ResearchUnavailable('invalid_news_response')
        sources = []
        seen_ids, seen_links = set(), set()
        for row in rows[:20]:
            if not isinstance(row, dict) or not isinstance(row.get('tickers'), list) or symbol not in row['tickers']:
                continue
            url = https_link(row.get('article_url'))
            published = timestamp(row.get('published_utc'))
            title = short_text(row.get('title'), 300)
            publisher = row.get('publisher')
            outlet = short_text(publisher.get('name') if isinstance(publisher, dict) else None, 120)
            ident = short_text(row.get('id'), 128)
            if not (url and published and start <= published <= end and title and outlet):
                continue
            canonical = url.partition('#')[0].partition('?')[0]
            if (ident and ident in seen_ids) or canonical in seen_links:
                continue
            seen_ids.add(ident)
            seen_links.add(canonical)
            sources.append(dict(title=title, publisher=outlet, url=url, published_at=published.isoformat()))
        if rows and not sources:
            raise ResearchUnavailable('no_valid_news_records')
        return dict(status='ok' if sources else 'empty', ticker=symbol, provider='Massive',
                    fetched_at=end.isoformat(), sources=sorted(sources, key=lambda row: row['published_at'], reverse=True)[:5])

    def watchlist_candidates(self, symbols):
        key = self.key()
        if not key:
            raise ResearchUnavailable('massive_key_not_configured')
        end = self.now()
        start = end - timedelta(hours=72)
        headers = {'Authorization': f'Bearer {key}'}
        query = {'published_utc.gte': start.isoformat(), 'published_utc.lte': end.isoformat(),
                 'sort': 'published_utc', 'order': 'desc', 'limit': 1000}
        entries, seen_ids, seen_links = [], set(), set()
        partial = True
        for page in range(2):
            try:
                with self.lock:
                    self.reserve_request(self.clock())
                data = self.read(f'{ENDPOINT}?{urlencode(query)}', headers, max_bytes=8_000_000)
                rows = data.get('results', [] if data.get('count') == 0 else None)
                if data.get('status') != 'OK' or not isinstance(rows, list):
                    raise ResearchUnavailable('invalid_news_response')
            except ResearchUnavailable:
                if not page:
                    raise
                break
            for row in rows:
                if not isinstance(row, dict) or not isinstance(row.get('tickers'), list):
                    continue
                matched = sorted({ticker for ticker in row['tickers']
                                  if isinstance(ticker, str) and ticker in symbols})
                if not matched:
                    continue
                url = https_link(row.get('article_url'))
                published = timestamp(row.get('published_utc'))
                title = short_text(row.get('title'), 300)
                publisher = row.get('publisher')
                outlet = short_text(publisher.get('name') if isinstance(publisher, dict) else None, 120)
                ident = short_text(row.get('id'), 128)
                if not (url and published and start <= published <= end and title and outlet):
                    continue
                canonical = url.partition('#')[0].partition('?')[0]
                if (ident and ident in seen_ids) or canonical in seen_links:
                    continue
                seen_ids.add(ident)
                seen_links.add(canonical)
                entries.append(dict(title=title, publisher=outlet, url=url, published_at=published.isoformat(),
                                    tickers=matched, description=short_text(row.get('description'), 450)))
            link = data.get('next_url')
            if not link:
                partial = False
                break
            try:
                cursors = parse_qs(urlsplit(link).query).get('cursor') if isinstance(link, str) else None
            except ValueError:
                cursors = None
            if not cursors or len(cursors) != 1 or len(cursors[0]) > 2048:
                break
            # Send credentials only to the configured endpoint and carry over only the opaque cursor.
            query = {'cursor': cursors[0]}
        return entries, partial


stock_news = StockNews()
