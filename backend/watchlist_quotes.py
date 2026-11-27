"""Regular-session Yahoo watchlist quotes. Observed streaming counters are separate."""
from datetime import UTC, datetime, timedelta
from functools import lru_cache
import json
import math
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock, Thread
import time

from fastapi import APIRouter, HTTPException, Query, Request

from backend.candles import utc_datetime, utc_label
from backend.provider_history import MARKET_ZONE
from backend.timeframes import exchange_sessions
from backend.watchlist_symbols import INDEX_SYMBOLS, ROSTER
from backend.watchlist_ticks import accept_tick, overlay_tick

router = APIRouter()
SYMBOLS = frozenset(item['symbol'] for group in ROSTER.values() for item in group) | frozenset(
    stock['symbol'] for sector in ROSTER['sectors'] for stock in sector['stocks'])
BAR = timedelta(minutes=5)


@lru_cache(maxsize=2)
def sessions_through(day):
    return exchange_sessions('NASDAQ', (day - timedelta(days=35)).isoformat(), day.isoformat())


def recent_sessions(now):
    sessions = sessions_through(now.astimezone(MARKET_ZONE).date())
    return [s for s in sessions if s.opened <= now][-11:]


def yahoo_bars(symbols, interval):
    import yfinance as yf
    frame = yf.download(list(symbols), period='1mo', interval=interval, group_by='ticker',
                        auto_adjust=False, prepost=False, actions=False, threads=4,
                        progress=False, timeout=6, multi_level_index=True)
    result = {}
    if frame is None or frame.empty:
        return result
    for symbol in symbols:
        if symbol not in frame.columns.get_level_values(0):
            continue
        rows = frame[symbol][['Open', 'Close', 'Volume']].dropna(subset=['Open', 'Close'], how='all')
        bars = []
        for stamp, opening, close, volume in rows.itertuples(index=True, name=None):
            timing = (dict(date=stamp.date().isoformat()) if interval == '1d'
                      else dict(timestamp=stamp.to_pydatetime().astimezone(UTC).isoformat()))
            # yfinance converts missing volume into zero. It cannot confirm a zero print.
            bars.append(dict(**timing, open=opening, close=close,
                             volume=volume if volume > 0 else None))
        result[symbol] = bars
    return result


def number(value, minimum):
    if type(value) in (int, float) and math.isfinite(value) and value >= minimum:
        return value
    return None


def predates_cache(row, cached):
    stamp = cached.get('asOf') if cached else None
    if not isinstance(stamp, str):
        return False
    try:
        return utc_datetime(row['asOf']) < utc_datetime(stamp)
    except (ValueError, OverflowError):
        # A legacy cache with an unreadable date should yield to a dated download.
        return False


def pct(price, baseline):
    if baseline is not None and baseline > 0:
        return (price / baseline - 1) * 100
    return None


def window_volume(bars, session, elapsed):
    if session.opened + elapsed > session.closed:
        return None
    values = [number(bars.get(session.opened + BAR * i, {}).get('volume'), 0)
              for i in range(elapsed // BAR)]
    if values and all(v is not None for v in values):
        return sum(values)
    return None


def quote_for(symbol, daily, intraday, sessions, now):
    session = sessions[-1]
    previous = sessions[-11:-1]
    days = {row['date']: row for row in daily}
    bars = {utc_datetime(row['timestamp']): row for row in intraday}
    closed = now >= session.closed
    today = days.get(session.label, {})
    if closed:
        price = number(today.get('close'), 0)
        opening = number(today.get('open'), 0)
        end = session.closed
    else:
        stamps = [t for t in bars if session.opened <= t and t + BAR <= now
                  and (t - session.opened) % BAR == timedelta(0) and number(bars[t].get('close'), 0)]
        if not stamps:
            return None
        last = max(stamps)
        price = number(bars[last].get('close'), 0)
        opening = number(bars.get(session.opened, {}).get('open'), 0) or number(today.get('open'), 0)
        end = last + BAR
    if not price:
        return None
    prev_close = number(days.get(previous[-1].label, {}).get('close'), 0) if previous else None
    volume = rvol = None
    if symbol not in INDEX_SYMBOLS:
        elapsed = end - session.opened
        volume = number(today.get('volume'), 0) if closed else window_volume(bars, session, elapsed)
        if volume is not None and len(previous) == 10:
            baseline = []
            for prior in previous:
                if closed and prior.closed - prior.opened == elapsed:
                    baseline.append(number(days.get(prior.label, {}).get('volume'), 0))
                else:
                    baseline.append(window_volume(bars, prior, elapsed))
            if all(v is not None for v in baseline) and sum(baseline) > 0:
                rvol = volume * len(baseline) / sum(baseline)
    return dict(price=price, openChange=pct(price, opening), previousChange=pct(price, prev_close),
                volume=volume, rvol=rvol, asOf=utc_label(end), session=session.label,
                sessionOpen=opening, previousClose=prev_close)


class WatchlistQuotes:
    def __init__(self, path=None, *, downloader=yahoo_bars, clock=lambda: datetime.now(UTC), enabled=True):
        self.path = Path(path) if path else None
        self.download = downloader
        self.clock = clock
        self.enabled = enabled
        self.lock = Lock()
        self.quotes = {}
        self.ticks = {}
        self.opening_refs = {}
        self.stream = None
        self.failures = set()
        self.retry_at = {}
        self.pending = set()
        self.active = set()
        self.worker = None
        self.stopped = False
        self.refreshed_at = None
        if self.path:
            try:
                cache = json.loads(self.path.read_text())
                self.quotes = {s: row for s, row in cache['quotes'].items() if s in SYMBOLS
                               and number(row.get('price'), 0) and row.get('asOf')}
                self.refreshed_at = cache['refreshedAt']
            except (OSError, ValueError, TypeError, KeyError, AttributeError):
                self.quotes = {}
                self.refreshed_at = None

    def accept_tick(self, message):
        symbol = message.get('id') if isinstance(message, dict) else None
        if not isinstance(symbol, str) or symbol not in SYMBOLS:
            return
        now = self.clock()
        session = recent_sessions(now)[-1]
        with self.lock:
            if self.stopped:
                return
            tick = accept_tick(self.ticks.get(symbol), message, session, now)
            if tick is not None:
                self.ticks[symbol] = tick

    def get(self, symbols):
        now = self.clock()
        session = recent_sessions(now)[-1]
        in_session = session.opened <= now < session.closed
        with self.lock:
            if self.enabled and not self.stopped:
                if self.stream is not None and in_session:
                    self.stream.request(symbols, (session.closed - now).total_seconds())
                self.pending.update(s for s in symbols if time.monotonic() >= self.retry_at.get(s, 0)
                                    and s not in self.active)
                if self.pending and self.worker is None:
                    self.worker = Thread(target=self._run, name='watchlist-quotes', daemon=True)
                    self.worker.start()
            rows = {s: self.quotes[s] for s in symbols if s in self.quotes}
            for symbol in self.ticks.keys() & set(symbols):
                tick = self.ticks[symbol]
                if tick['session'] != session.label:
                    continue
                base = rows.get(symbol)
                refs = self.opening_refs.get(symbol)
                if refs and refs['session'] == session.label and (base or {}).get('session') != session.label:
                    base = refs
                row = overlay_tick(base, tick, session)
                if row and row.get('price'):
                    rows[symbol] = row
            if (self.active | self.pending).intersection(symbols):
                status = 'loading'
            elif not rows:
                status = 'unavailable'
            elif not self.enabled or self.failures.intersection(symbols) or len(rows) != len(symbols):
                status = 'partial'
            else:
                status = 'ready'
            return dict(quotes=rows, status=status, refreshedAt=self.refreshed_at,
                        pollAfterMs=1000 if self.enabled and in_session else 60000)

    def _run(self):
        while True:
            with self.lock:
                if self.stopped or not self.pending:
                    self.worker = None
                    return
                batch = self.active = set(sorted(self.pending)[:32])
                self.pending -= batch
            now = self.clock()
            fresh = {}
            refs = {}
            refresh_after = 60
            try:
                sessions = recent_sessions(now)
                daily = self._bars(batch, '1d')
                current = sessions[-1]
                if now < current.closed:
                    refresh_after = (BAR - (now - current.opened) % BAR).total_seconds()
                else:
                    next_open = now.astimezone(MARKET_ZONE).replace(hour=9, minute=30, second=0, microsecond=0)
                    refresh_after = min(900, (next_open - now).total_seconds()) if next_open > now else 900
                # A shortened session needs earlier intraday windows even after its close.
                need_intraday = now < current.closed or any(
                    s.closed - s.opened > current.closed - current.opened for s in sessions[:-1])
                intraday = self._bars(batch, '5m') if need_intraday else {}
                for symbol in batch:
                    try:
                        days = daily.get(symbol, [])
                        row = quote_for(symbol, days, intraday.get(symbol, []), sessions, now)
                        if row is None and now < current.closed:
                            # Ticks may arrive before Yahoo publishes its first complete bar.
                            by_date = {d['date']: d for d in days}
                            opening = number(by_date.get(current.label, {}).get('open'), 0)
                            previous = number(by_date.get(sessions[-2].label, {}).get('close'), 0)
                            refs[symbol] = dict(session=current.label, sessionOpen=opening, previousClose=previous)
                    except (KeyError, ValueError, TypeError, OverflowError):
                        continue
                    if row:
                        fresh[symbol] = row
            except Exception:
                # Preserve previous samples and back off after provider/calendar failures.
                pass
            with self.lock:
                self.active = set()
                if self.stopped:
                    self.worker = None
                    return
                self.opening_refs.update(refs)
                fresh = {s: row for s, row in fresh.items() if not predates_cache(row, self.quotes.get(s))}
                self.quotes.update(fresh)
                self.failures.difference_update(fresh)
                self.failures.update(batch - fresh.keys())
                deadline = time.monotonic()
                self.retry_at.update(dict.fromkeys(batch - fresh.keys(), deadline + 60))
                self.retry_at.update(dict.fromkeys(fresh, deadline + refresh_after))
                if fresh:
                    self.refreshed_at = utc_label(now)
                    self._save()

    def _bars(self, symbols, interval):
        try:
            return self.download(symbols, interval)
        except Exception:
            # One failed resolution can still leave usable prices in the other.
            return {}

    def _save(self):
        if not self.path:
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile('w', dir=self.path.parent, suffix='.history.tmp', delete=False) as temp:
                json.dump(dict(quotes=self.quotes, refreshedAt=self.refreshed_at), temp, allow_nan=False)
            Path(temp.name).replace(self.path)
        except OSError:
            pass  # Read-only disk still permits in-memory quotes.

    def stop(self):
        with self.lock:
            self.stopped = True
            self.pending.clear()


@router.get('/api/watchlist/quotes')
def quotes(request: Request, symbols: str = Query(min_length=1, max_length=600)):
    requested = {s.strip().upper() for s in symbols.split(',')}
    if not requested <= SYMBOLS:
        raise HTTPException(422, 'Choose symbols from the watchlist')
    service = getattr(request.app.state, 'watchlist_quotes', None)
    return (service.get(requested) if service else
            dict(status='unavailable', refreshedAt=None, quotes={}))
