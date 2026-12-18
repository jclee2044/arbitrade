"""Regular-session Yahoo watchlist quotes. Observed streaming counters are separate."""
from datetime import UTC, datetime, timedelta
from functools import lru_cache
import json
import math
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock, Thread
import time

from fastapi import APIRouter, HTTPException, Query, Request, WebSocket

from backend.candles import utc_datetime, utc_label
from backend.provider_history import MARKET_ZONE
from backend.timeframes import exchange_sessions
from backend.watchlist_socket import stream_quotes
from backend.watchlist_symbols import INDEX_SYMBOLS, valid_chart_symbol
from backend.watchlist_ticks import accept_tick, overlay_tick

router = APIRouter()
BAR = timedelta(minutes=5)
MAX_SYMBOL_QUERY = 6000
RVOL_SESSIONS = 10


@lru_cache(maxsize=2)
def sessions_through(day):
    return exchange_sessions('NASDAQ', (day - timedelta(days=35)).isoformat(), day.isoformat())


def recent_sessions(now):
    sessions = sessions_through(now.astimezone(MARKET_ZONE).date())
    return [s for s in sessions if s.opened <= now]


def yahoo_bars(symbols, interval):
    import yfinance as yf
    frame = yf.download(list(symbols), period='1mo', interval=interval, group_by='ticker',
                        auto_adjust=False, prepost=False, actions=False, threads=4,
                        progress=False, timeout=6, multi_level_index=True)
    result = {}
    if frame is None or frame.empty:
        return result
    available_symbols = set(frame.columns.get_level_values(0))
    for symbol in symbols:
        if symbol not in available_symbols:
            continue
        fields = ['Open', 'Close', 'Volume']
        if interval == '5m' and 'Low' in frame[symbol]:
            fields.append('Low')
        rows = frame[symbol][fields].dropna(subset=['Open', 'Close'], how='all')
        bars = []
        for stamp, opening, close, volume, *low in rows.itertuples(index=True, name=None):
            timing = (dict(date=stamp.date().isoformat()) if interval == '1d'
                      else dict(timestamp=stamp.to_pydatetime().astimezone(UTC).isoformat()))
            # yfinance converts missing volume into zero. It cannot confirm a zero print.
            bars.append(dict(**timing, open=opening, close=close,
                             volume=volume if volume > 0 else None))
            if low and 0 < low[0] <= min(opening, close) and math.isfinite(low[0]):
                bars[-1]['low'] = low[0]
        result[symbol] = bars
    return result


def number(value, minimum):
    if type(value) in (int, float) and math.isfinite(value) and value >= minimum:
        return value
    return None


def predates_cache(row, cached, now):
    stamp = cached.get('asOf') if cached else None
    if not isinstance(stamp, str):
        return False
    try:
        return utc_datetime(row['asOf']) < utc_datetime(stamp) <= now
    except (ValueError, OverflowError):
        # A legacy cache with an unreadable date should yield to a dated download.
        return False


def pct(price, baseline):
    if baseline is not None and baseline > 0:
        return (price / baseline - 1) * 100
    return None


def window_volume(bars, session, elapsed):
    if not bars or session.opened + elapsed > session.closed:
        return None
    values = []
    stamp = session.opened
    for _ in range(elapsed // BAR):
        value = number(bars.get(stamp, {}).get('volume'), 0)
        if value is None:
            return None
        values.append(value)
        stamp += BAR
    return sum(values) if values else None


def comparison_sessions(sessions, elapsed):
    return (s for s in reversed(sessions[:-1]) if s.closed - s.opened >= elapsed)


def quote_for(symbol, daily, intraday, sessions, now):
    session = sessions[-1]
    days = {row['date']: row for row in daily}
    bars = {utc_datetime(row['timestamp']): row for row in intraday}
    closed = now >= session.closed
    today = days.get(session.label, {})
    daily_close = number(today.get('close'), 0) if closed else None
    opening = number(today.get('open'), 0)
    if daily_close:
        price = daily_close
        end = session.closed
    else:
        cutoff = min(now, session.closed)
        stamps = [t for t in bars if session.opened <= t and t + BAR <= cutoff
                  and (t - session.opened) % BAR == timedelta(0) and number(bars[t].get('close'), 0)]
        if not stamps:
            return None
        last = max(stamps)
        price = number(bars[last].get('close'), 0)
        opening = number(bars.get(session.opened, {}).get('open'), 0) or opening
        end = last + BAR
    prev_close = number(days.get(sessions[-2].label, {}).get('close'), 0) if len(sessions) > 1 else None
    volume = rvol = None
    if symbol not in INDEX_SYMBOLS:
        elapsed = end - session.opened
        at_close = end == session.closed
        daily_volume = number(today.get('volume'), 0) if at_close else None
        volume = daily_volume if daily_volume is not None else window_volume(bars, session, elapsed)
        if volume is not None:
            baseline = []
            for prior in comparison_sessions(sessions, elapsed):
                historical = None
                if at_close and prior.closed - prior.opened == elapsed:
                    historical = number(days.get(prior.label, {}).get('volume'), 0)
                if historical is None:
                    historical = window_volume(bars, prior, elapsed)
                if historical is not None:
                    baseline.append(historical)
                    if len(baseline) == RVOL_SESSIONS:
                        break
            total = sum(baseline)
            if len(baseline) == RVOL_SESSIONS and total > 0:
                rvol = volume * RVOL_SESSIONS / total
    return dict(price=price, openChange=pct(price, opening), previousChange=pct(price, prev_close),
                volume=volume, rvol=rvol, asOf=utc_label(end), session=session.label,
                sessionOpen=opening, previousClose=prev_close, source='daily-close' if daily_close else 'bar')


def displayed_row(row, sessions, now, connected):
    """Classify the price by its source clock, independently of its HTTP/WS arrival."""
    if not row or not isinstance(row.get('asOf'), str):
        return None
    try:
        stamp = utc_datetime(row['asOf'])
    except (ValueError, OverflowError):
        return None
    if stamp > now:
        return None
    session = sessions[-1]
    source = row.get('source')
    if not source:
        # Only a confirmed daily bar could be stored at the exact close by
        # the legacy writer. A partial last bar never used that timestamp.
        dated_session = next((s for s in sessions if s.label == row.get('session')), None)
        if dated_session is None:
            source = 'cached'
        else:
            source = 'daily-close' if dated_session.closed == stamp else 'bar'
    if row.get('session') != session.label:
        freshness = 'prior-close' if source == 'daily-close' else 'delayed'
    elif now >= session.closed:
        freshness = 'current' if source == 'daily-close' and stamp == session.closed else 'delayed'
    elif source == 'daily-close':
        # A current-day daily close cannot be settled during its regular session.
        return None
    elif connected is False:
        freshness = 'disconnected'
    elif stamp < session.opened or now - stamp > BAR:
        freshness = 'delayed'
    else:
        freshness = 'current'
    return dict(row, source=source, freshness=freshness,
                volumeAsOf=row.get('volumeAsOf', row['asOf']) if row.get('volume') is not None else None,
                rvolAsOf=row.get('rvolAsOf', row['asOf']) if row.get('rvol') is not None else None)


UNKNOWN_ROW = dict(price=None, openChange=None, previousChange=None, volume=None, rvol=None,
                   asOf=None, volumeAsOf=None, rvolAsOf=None, session=None, source=None, freshness='unknown')


class WatchlistQuotes:
    def __init__(self, path=None, *, downloader=yahoo_bars, clock=lambda: datetime.now(UTC), enabled=True):
        self.path = Path(path) if path else None
        self.download = downloader
        self.clock = clock
        self.enabled = enabled
        self.lock = Lock()
        self.save_lock = Lock()
        self.quotes = {}
        self.ticks = {}
        self.opening_refs = {}
        self.stream = None
        self.connected = None if enabled else False
        self.viewers = set()
        self.phase = None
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
                self.quotes = {s: row for s, row in cache['quotes'].items() if valid_chart_symbol(s)
                               and number(row.get('price'), 0) and row.get('asOf')}
                if cache.get('format') != 2:
                    # Old downloaded caches have no proof that a zero was a
                    # measured volume. Stream counters were never persisted here.
                    for row in self.quotes.values():
                        if row.get('volume') == 0:
                            row.update(volume=None, rvol=None)
                        elif row.get('rvol') == 0:
                            row['rvol'] = None
                self.refreshed_at = cache['refreshedAt']
            except (OSError, ValueError, TypeError, KeyError, AttributeError):
                self.quotes = {}
                self.refreshed_at = None

    def subscribe(self, viewer):
        with self.lock:
            self.viewers.add(viewer)

    def unsubscribe(self, viewer):
        with self.lock:
            self.viewers.discard(viewer)
            if self.stream is not None:
                self.stream.release(viewer)

    def _changed(self, symbols=None):
        for viewer in self.viewers:
            if symbols is None or not viewer.symbols.isdisjoint(symbols):
                viewer.notify()

    def set_connected(self, connected):
        with self.lock:
            if self.connected != connected:
                self.connected = connected
                self._changed()

    def accept_tick(self, message):
        symbol = message.get('id') if isinstance(message, dict) else None
        if not isinstance(symbol, str) or not valid_chart_symbol(symbol):
            return
        now = self.clock()
        session = recent_sessions(now)[-1]
        with self.lock:
            if self.stopped:
                return
            tick = accept_tick(self.ticks.get(symbol), message, session, now)
            if tick is not None and tick != self.ticks.get(symbol):
                self.ticks[symbol] = tick
                self._changed((symbol,))

    def get(self, symbols, *, viewer=None):
        now = self.clock()
        sessions = recent_sessions(now)
        session = sessions[-1]
        in_session = session.opened <= now < session.closed
        with self.lock:
            if viewer is not None:
                viewer.notified = False
            phase = (session.label, in_session)
            if self.phase != phase:
                self.phase = phase
                self.retry_at.clear()
            if self.enabled and not self.stopped and (viewer is None or viewer in self.viewers):
                if self.stream is not None:
                    if in_session:
                        self.stream.request(symbols, (session.closed - now).total_seconds(), viewer)
                    elif viewer is not None:
                        self.stream.release(viewer)
                self.pending.update(s for s in symbols if time.monotonic() >= self.retry_at.get(s, 0)
                                    and s not in self.active)
                if self.pending and self.worker is None:
                    self.worker = Thread(target=self._run, name='watchlist-quotes', daemon=True)
                    self.worker.start()
            rows = {s: value for s in symbols if s in self.quotes
                    if (value := displayed_row(self.quotes[s], sessions, now, self.connected)) is not None}
            for symbol in self.ticks.keys() & set(symbols):
                tick = self.ticks[symbol]
                if tick['session'] != session.label:
                    continue
                base = rows.get(symbol)
                refs = self.opening_refs.get(symbol)
                if refs and refs['session'] == session.label and (base or {}).get('session') != session.label:
                    base = refs
                row = overlay_tick(base, tick, session)
                if row is not base and (value := displayed_row(row, sessions, now, self.connected)) is not None:
                    rows[symbol] = value
            if (self.active | self.pending).intersection(symbols):
                status = 'loading'
            elif not rows:
                status = 'unavailable'
            elif not self.enabled or self.failures.intersection(symbols) or len(rows) != len(symbols):
                status = 'partial'
            else:
                status = 'ready'
            if viewer is not None:
                rows.update(dict.fromkeys(set(symbols) - rows.keys(), UNKNOWN_ROW))
            return dict(quotes=rows, status=status, refreshedAt=self.refreshed_at, session=session.label,
                        pollAfterMs=1000 if self.enabled and in_session else 60000)

    def _known_references(self, symbol, row):
        known = self.opening_refs.get(symbol, {})
        if known.get('session') != row['session'] or row.get('source') == 'daily-close':
            return row
        opening = row.get('sessionOpen') or known.get('sessionOpen')
        previous = row.get('previousClose') or known.get('previousClose')
        row = dict(row, sessionOpen=opening, previousClose=previous)
        if 'price' in row:
            row.update(openChange=pct(row['price'], opening), previousChange=pct(row['price'], previous))
        return row

    def _publish_partial(self, rows, phase, now):
        with self.lock:
            if self.stopped or self.phase != phase:
                return
            changed = []
            for symbol, row in rows.items():
                previous = self.quotes.get(symbol)
                # Leave a fully populated equal-time row visible until the
                # second download can confirm any revisions at this stamp.
                if previous and (previous.get('asOf') == row['asOf'] or predates_cache(row, previous, now)):
                    continue
                self.quotes[symbol] = self._known_references(symbol, row)
                changed.append(symbol)
            self._changed(changed)

    def _load_batch(self, batch, sessions, now, phase):
        current = sessions[-1]
        regular = now < current.closed
        intraday = {}
        if regular and now >= current.opened + BAR:
            intraday = self._bars(batch, '5m')
            # A completed five-minute quote and matching-window volume need
            # no daily reference. Publish them while the daily request runs.
            provisional = self._bar_rows(batch, {}, intraday, sessions, now)
            self._publish_partial(provisional, phase, now)
        else:
            provisional = {}
        daily = self._bars(batch, '1d')
        if not regular:
            closes = self._bar_rows(batch, daily, {}, sessions, now)
            elapsed = current.closed - current.opened
            nearest = list(comparison_sessions(sessions, elapsed))[:RVOL_SESSIONS]
            daily_comparisons = {s.label for s in nearest if s.closed - s.opened == elapsed}
            needs_bars = batch - closes.keys()
            for symbol in closes.keys() - INDEX_SYMBOLS:
                available = {row['date'] for row in daily[symbol] if number(row.get('volume'), 0) is not None}
                # A newer five-minute window can replace an older daily comparison.
                if (closes[symbol]['volume'] is None or len(daily_comparisons) < len(nearest)
                        or not daily_comparisons.issubset(available)):
                    needs_bars.add(symbol)
            if needs_bars:
                self._publish_partial(closes, phase, now)
                intraday = self._bars(needs_bars, '5m')
                closes.update(self._bar_rows(needs_bars, daily, intraday, sessions, now))
            # If today's close and completed bars are missing, show the prior
            # session with its own timestamp rather than implying a new price.
            if len(sessions) > 1 and (missing := batch - closes.keys()):
                closes.update(self._bar_rows(missing, daily, {}, sessions[:-1], sessions[-2].closed))
            return closes, {}

        fresh = {}
        refs = {}
        prior = {}
        for symbol in batch:
            try:
                days = {d['date']: d for d in daily.get(symbol, [])}
                opening = number(days.get(current.label, {}).get('open'), 0)
                previous = number(days.get(sessions[-2].label, {}).get('close'), 0)
                refs[symbol] = dict(session=current.label, sessionOpen=opening, previousClose=previous)
                row = provisional.get(symbol)
                if row:
                    opening = row.get('sessionOpen') or opening
                    fresh[symbol] = dict(row, sessionOpen=opening, previousClose=previous,
                                         openChange=pct(row['price'], opening), previousChange=pct(row['price'], previous))
                elif previous:
                    # Before a current-session price is available, keep the
                    # last official close dated to its own trading session.
                    prior[symbol] = quote_for(symbol, list(days.values()), [], sessions[:-1], sessions[-2].closed)
            except (KeyError, ValueError, TypeError, OverflowError):
                continue
        self._publish_partial({s: row for s, row in prior.items() if row}, phase, now)
        return fresh, refs

    @staticmethod
    def _bar_rows(batch, daily, intraday, sessions, now):
        rows = {}
        for symbol in batch:
            try:
                row = quote_for(symbol, daily.get(symbol, []), intraday.get(symbol, []), sessions, now)
            except (KeyError, ValueError, TypeError, OverflowError):
                continue
            if row:
                rows[symbol] = row
        return rows

    def _run(self):
        while True:
            with self.lock:
                if self.stopped or not self.pending:
                    self.worker = None
                    return
                phase = self.phase
                batch = self.active = set(sorted(self.pending)[:32])
                self.pending -= batch
            now = self.clock()
            fresh = {}
            refs = {}
            refresh_after = 60
            try:
                sessions = recent_sessions(now)
                current = sessions[-1]
                if now < current.closed:
                    refresh_after = (BAR - (now - current.opened) % BAR).total_seconds()
                else:
                    next_open = now.astimezone(MARKET_ZONE).replace(hour=9, minute=30, second=0, microsecond=0)
                    refresh_after = min(900, (next_open - now).total_seconds()) if next_open > now else 900
                fresh, refs = self._load_batch(batch, sessions, now, phase)
            except Exception:
                # Preserve previous samples and back off after provider/calendar failures.
                pass
            with self.lock:
                self.active = set()
                if self.stopped:
                    self.worker = None
                    return
                if phase != self.phase:
                    # The download crossed an observed open/close while in flight.
                    self.pending.update(batch)
                    continue
                self.opening_refs.update({s: self._known_references(s, row) for s, row in refs.items()})
                fresh = {s: self._known_references(s, row) for s, row in fresh.items()
                         if not predates_cache(row, self.quotes.get(s), now)}
                for symbol, row in fresh.items():
                    cached = self.quotes.get(symbol, {})
                    if (row['source'] == 'bar' and cached.get('source') == 'daily-close'
                            and cached['asOf'] == row['asOf']):
                        # Keep the confirmed price if Yahoo temporarily drops the daily close.
                        if row['volume'] == cached.get('volume') and row['rvol'] is not None:
                            fresh[symbol] = dict(cached, rvol=row['rvol'])
                        else:
                            fresh[symbol] = cached
                self.quotes.update(fresh)
                self.failures.difference_update(fresh)
                self.failures.update(batch - fresh.keys())
                deadline = time.monotonic()
                retry_after = min(60, refresh_after)
                self.retry_at.update(dict.fromkeys(batch - fresh.keys(), deadline + retry_after))
                for symbol, row in fresh.items():
                    waiting_for_close = now >= current.closed and (
                        row['session'] != current.label or row['source'] != 'daily-close')
                    self.retry_at[symbol] = deadline + (retry_after if waiting_for_close else refresh_after)
                if fresh:
                    self.refreshed_at = utc_label(now)
                self._changed(batch)
                cache = dict(format=2, quotes=self.quotes.copy(), refreshedAt=self.refreshed_at) if fresh and self.path else None
            if cache is not None:
                with self.save_lock:
                    if not self.stopped:
                        self._save(cache)

    def _bars(self, symbols, interval):
        try:
            return self.download(symbols, interval)
        except Exception:
            # One failed resolution can still leave usable prices in the other.
            return {}

    def _save(self, cache):
        # Only the single download worker persists snapshots, in publication order.
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile('w', dir=self.path.parent, suffix='.history.tmp', delete=False) as temp:
                json.dump(cache, temp, allow_nan=False)
            Path(temp.name).replace(self.path)
        except OSError:
            pass  # Read-only disk still permits in-memory quotes.

    def stop(self):
        with self.lock:
            self.stopped = True
            self.pending.clear()
        # Finish any already-started replace before a successor loads this file.
        with self.save_lock:
            pass


def requested_symbols(symbols):
    return {s.strip().upper() for s in symbols.split(',')}


@router.websocket('/api/watchlist/stream')
async def watchlist_socket(websocket: WebSocket, symbols: str = Query(min_length=1, max_length=MAX_SYMBOL_QUERY)):
    requested = requested_symbols(symbols)
    if not all(map(valid_chart_symbol, requested)):
        await websocket.close(code=1008)
        return
    await stream_quotes(websocket, getattr(websocket.app.state, 'watchlist_quotes', None), requested)


@router.get('/api/watchlist/quotes')
def quotes(request: Request, symbols: str = Query(min_length=1, max_length=MAX_SYMBOL_QUERY)):
    requested = requested_symbols(symbols)
    if not all(map(valid_chart_symbol, requested)):
        raise HTTPException(422, 'Enter valid ticker symbols')
    service = getattr(request.app.state, 'watchlist_quotes', None)
    return (service.get(requested) if service else
            dict(status='unavailable', refreshedAt=None, quotes={}))
