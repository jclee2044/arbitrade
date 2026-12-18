"""Cached Yahoo OHLCV for live charts."""
from bisect import bisect_left
from calendar import monthrange
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache
import json
import math
from pathlib import Path
from zoneinfo import ZoneInfo
from tempfile import NamedTemporaryFile
from threading import Lock, Thread
import time

from backend.candles import utc_label
from backend.indicators import INDICATOR_TYPES
from backend.watchlist_symbols import SECTOR_SYMBOLS
from backend.timeframes import (TIMEFRAMES, MinuteVersion, derive_timeframe, exchange_sessions,
                                sessions_for_chart)


MARKET_ZONE = ZoneInfo("America/New_York")
HISTORY_MONTHS = 3
DAILY_CHART_MONTHS = 24
DAILY_WARMUP_MONTHS = 12
# A rapidly switching chart can retire a provider while its network call finishes.
# Bound outstanding background downloads and serialize publishers of the same file.
_refresh_guard = Lock()
_refresh_paths = set()
MAX_BACKGROUND_DOWNLOADS = 8
WEEKLY_STUDY_SYMBOLS = SECTOR_SYMBOLS | {'^GSPC'}


def months_before(day, months):
    index = day.year * 12 + day.month - 1 - months
    year, month = divmod(index, 12)
    return date(year, month + 1, min(day.day, monthrange(year, month + 1)[1]))


def download_daily(symbol='AAPL', *, start=None, end=None):
    import yfinance as yf
    # Leave room for a 200-session seed before the oldest pageable provider candle.
    start = start or months_before(datetime.now(MARKET_ZONE).date(), DAILY_CHART_MONTHS + DAILY_WARMUP_MONTHS)
    ticker = yf.Ticker(symbol)
    frame = ticker.history(start=start.isoformat(), **({'end': end.isoformat()} if end else {}),
                           interval='1d', auto_adjust=False, actions=False, prepost=False,
                           timeout=10, raise_errors=True)
    if not frame.empty and frame['Close'].isna().iat[-1]:
        restore_daily_close(frame, ticker.history_metadata)
    # Yahoo can include a session with no usable price alongside years of valid bars.
    frame = frame.dropna(subset=['Open', 'High', 'Low', 'Close'])
    return [dict(date=str(index.date()), **{
        key: float(row[column]) for key, column in
        [('open', 'Open'), ('high', 'High'), ('low', 'Low'), ('close', 'Close'), ('volume', 'Volume')]
    }) for index, row in frame.iterrows()]


def restore_daily_close(frame, metadata):
    """Use the same Yahoo response's regular-market quote at the exchange close."""
    stamp = metadata.get('regularMarketTime')
    if not isinstance(stamp, datetime) or stamp.utcoffset() is None or stamp > datetime.now(UTC):
        return
    label = frame.index[-1].date()
    if stamp.astimezone(MARKET_ZONE).date() != label:
        return
    price = metadata.get('regularMarketPrice')
    bar = frame.iloc[-1]
    if (isinstance(price, bool) or not isinstance(price, (int, float))
            or not math.isfinite(price) or not bar.Low <= price <= bar.High):
        return
    sessions = exchange_sessions('NASDAQ', (label - timedelta(days=7)).isoformat(), label.isoformat())
    if any(session.closed == stamp for session in sessions):
        frame.iat[-1, frame.columns.get_loc('Close')] = price


def validate(rows, key="date"):
    if not rows:
        raise ValueError('Empty price history')
    result = {}
    for row in rows:
        if key == 'date':
            date.fromisoformat(row[key])
        else:
            stamp = datetime.fromisoformat(row[key])
            if stamp.tzinfo is None or stamp.second or stamp.microsecond:
                raise ValueError('Invalid bar timestamp')
        values = [row[k] for k in ('open', 'high', 'low', 'close', 'volume')]
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in values):
            raise ValueError('Invalid historical price or volume')
        if min(values[:4]) <= 0 or row['volume'] < 0 or not (
            row['low'] <= min(row['open'], row['close']) <= max(row['open'], row['close']) <= row['high']
        ):
            raise ValueError('Invalid historical OHLCV')
        result[row[key]] = dict(row)
    return [result[day] for day in sorted(result)]


def download_intraday(timeframe, earliest=None, *, symbol='AAPL', publish_recent=None):
    import yfinance as yf
    # Yahoo has different retention limits for each native resolution.
    period = '8d' if timeframe == '1m' else '6mo' if timeframe == '1h' else '60d'
    ticker = yf.Ticker(symbol)
    settings = dict(interval=timeframe, auto_adjust=False, actions=False, prepost=False,
                    timeout=10, raise_errors=True)
    frame = ticker.history(period=period, **settings)
    rows = intraday_rows(frame)
    if timeframe == '1m' and rows:
        if publish_recent is not None:
            publish_recent(rows)
        # Older minute data is accessible only in requests of at most eight days.
        oldest = datetime.now(MARKET_ZONE).date() - timedelta(days=29)
        end = date.fromisoformat(rows[0]['timestamp'][:10])
        if earliest and earliest <= oldest + timedelta(days=3):
            return rows
        while end > oldest:
            start = max(oldest, end - timedelta(days=7))
            rows.extend(intraday_rows(ticker.history(start=start, end=end, **settings)))
            end = start
    return rows


def intraday_rows(frame):
    return [dict(timestamp=utc_label(index.to_pydatetime().astimezone(UTC)),
                 open=float(row.Open), high=float(row.High), low=float(row.Low),
                 close=float(row.Close), volume=float(row.Volume)) for index, row in frame.iterrows()]


def download_extended_minutes(symbol):
    import yfinance as yf
    frame = yf.Ticker(symbol).history(period='8d', interval='1m', auto_adjust=False,
                                     actions=False, prepost=True, timeout=10, raise_errors=True)
    # A missing OHLC row is not a trade. Preserve ambiguous zero volume for validation
    # and convert it to unavailable before building chart bars.
    return intraday_rows(frame.dropna(subset=['Open', 'High', 'Low', 'Close']))


class ProviderHistory:
    def __init__(self, path, downloader=None, *, timeframe=None, background=False, symbol='AAPL',
                 extended_hours=False):
        self.background = background
        self.symbol = symbol
        self.schedule_lock = Lock()
        self.worker = None
        self.state_lock = Lock()
        self.revision = object()
        self.timeframe = timeframe
        self.key = "timestamp" if timeframe else "date"
        self.intraday = {}
        self.path = Path(path)
        self.extended_minutes = (ProviderHistory(self.path.with_name(f'{self.path.stem}.extended-1m.history.json'),
                                                 lambda: download_extended_minutes(symbol), timeframe='1m',
                                                 background=background, symbol=symbol)
                                 if extended_hours else None)
        self.file_version = self.disk_version()
        self.downloader = downloader or (self.fetch_intraday if timeframe else self.fetch_daily)
        self.lock = Lock()
        self.rows = []
        self.fetched_at = None
        self.next_attempt = 0
        self.error = None
        self.recent_only = False
        try:
            cached = json.loads(self.path.read_text())
            self.rows = validate(cached['rows'], self.key)
            self.fetched_at = datetime.fromisoformat(cached['fetched_at'])
        except (OSError, ValueError, KeyError, TypeError):
            self.rows = []
            self.fetched_at = None

    def disk_version(self):
        try:
            stat = self.path.stat()
            return stat.st_ino, stat.st_size, stat.st_mtime_ns
        except OSError:
            return None

    def matches_disk(self):
        with self.schedule_lock:
            caches = [self, *self.intraday.values()]
        if self.extended_minutes is not None:
            caches.append(self.extended_minutes)
        return all(cache.file_version == cache.disk_version() for cache in caches)

    def fetch_daily(self):
        return download_daily(self.symbol)

    def fetch_intraday(self):
        earliest = date.fromisoformat(self.rows[0]['timestamp'][:10]) if self.rows else None
        return download_intraday(self.timeframe, earliest, symbol=self.symbol)

    def refresh(self, now):
        if self.background:
            with self.schedule_lock:
                if time.monotonic() < self.next_attempt or (self.worker and self.worker.is_alive()):
                    return
                if self.fetched_at and timedelta(0) <= now - self.fetched_at < timedelta(minutes=5):
                    return
                address = self.path.resolve()
                with _refresh_guard:
                    if address in _refresh_paths or len(_refresh_paths) >= MAX_BACKGROUND_DOWNLOADS:
                        return  # An active view will retry on its next snapshot.
                    _refresh_paths.add(address)
                try:
                    self.worker = Thread(target=self._background_refresh, args=(now, address), daemon=True)
                    self.worker.start()
                except RuntimeError:
                    with _refresh_guard:
                        _refresh_paths.discard(address)
                    raise
            return
        self._refresh(now)

    def _background_refresh(self, now, address):
        try:
            self._refresh(now)
        finally:
            with _refresh_guard:
                _refresh_paths.discard(address)

    def _refresh(self, now):
        with self.lock:
            if time.monotonic() < self.next_attempt:
                return
            if self.fetched_at and timedelta(0) <= now - self.fetched_at < timedelta(minutes=5):
                return
            self.next_attempt = time.monotonic() + 60
            try:
                if self.background and self.timeframe == '1m' and not self.rows and self.downloader == self.fetch_intraday:
                    # Expose the validated recent window while older requests are in flight.
                    # Persist a complete merged download only after all windows finish.
                    def publish_recent(recent):
                        rows = validate(recent, self.key)
                        if date.fromisoformat(rows[-1][self.key][:10]) < now.date() - timedelta(days=7):
                            raise ValueError('Provider returned outdated history')
                        with self.state_lock:
                            self.rows, self.fetched_at, self.error = rows, now, None
                            self.recent_only = True
                            self.revision = object()
                    downloaded = download_intraday('1m', symbol=self.symbol, publish_recent=publish_recent)
                else:
                    downloaded = self.downloader()
                rows = validate(downloaded, self.key)
                if date.fromisoformat(rows[-1][self.key][:10]) < now.date() - timedelta(days=7):
                    raise ValueError('Provider returned outdated history')
                if self.timeframe:
                    cutoff = months_before(now.astimezone(MARKET_ZONE).date(), HISTORY_MONTHS).isoformat()
                    merged = {r[self.key]: r for r in self.rows + rows if r[self.key][:10] >= cutoff}
                    rows = [merged[t] for t in sorted(merged)]
                # Atomic local cache; download failures never overwrite good data.
                self.path.parent.mkdir(parents=True, exist_ok=True)
                with NamedTemporaryFile('w', dir=self.path.parent, suffix='.history.tmp', delete=False) as temporary:
                    json.dump(dict(rows=rows, fetched_at=now.isoformat()), temporary, allow_nan=False)
                Path(temporary.name).replace(self.path)
                with self.state_lock:
                    self.file_version = self.disk_version()
                    self.recent_only = False
                    self.rows, self.fetched_at, self.error = rows, now, None
                    self.revision = object()
                self.next_attempt = time.monotonic() + 300
            except Exception as error:
                # Avoid logging provider payloads, URLs or credentials.
                with self.state_lock:
                    self.error = type(error).__name__
                    self.revision = object()

    def snapshot_revision(self, frames, now):
        # Returning None sends the request through merge(), including refresh/retry.
        revisions = []
        with self.schedule_lock:
            caches = [self.intraday.get(frame) if TIMEFRAMES[frame] else self for frame in sorted(frames)]
            if self.extended_minutes is not None and any(TIMEFRAMES[frame] for frame in frames):
                caches.append(self.extended_minutes)
            for cache in caches:
                if cache is None or cache.lock.locked():
                    return None
                with cache.state_lock:
                    fresh = cache.fetched_at and timedelta(0) <= now - cache.fetched_at < timedelta(minutes=5)
                    if not fresh and time.monotonic() >= cache.next_attempt:
                        return None
                    revisions.append((cache.revision, cache.fetched_at, cache.error))
        return tuple(revisions)

    def intraday_history(self, timeframe):
        with self.schedule_lock:
            if timeframe not in self.intraday:
                path = self.path.with_name(f'{self.path.stem}.{timeframe}.history.json')
                self.intraday[timeframe] = ProviderHistory(path, timeframe=timeframe,
                                                          background=self.background, symbol=self.symbol)
            return self.intraday[timeframe]

    def merge_intraday(self, observed, timeframe, now, latest_source):
        cache = self.intraday_history(timeframe)
        cache.refresh(now)
        with cache.state_lock:
            provider_rows, fetched_at, error = cache.rows, cache.fetched_at, cache.error
            recent_only = cache.recent_only
        start = months_before(now.astimezone(MARKET_ZONE).date(), HISTORY_MONTHS)
        schedule = sessions_for_chart('NASDAQ', timeframe, start, now.date())
        sessions = {s.label: s for s in schedule}
        bars = {}
        duration = timedelta(minutes=TIMEFRAMES[timeframe])
        for candle in provider_rows:
            stamp = candle['timestamp']
            opened = datetime.fromisoformat(stamp)
            session = sessions.get(stamp[:10])
            if (opened.date() < start or not session or opened > now
                    or not session.opened <= opened < session.closed
                    or (opened - session.opened) % duration):
                continue
            end = min(session.closed, opened + duration)
            complete = fetched_at is not None and fetched_at >= end
            status = dict(timestamp=stamp, session=session.label, interval_end=utc_label(end),
                          expected_minutes=int((end-opened).total_seconds()//60), available_minutes=None,
                          coverage_complete=complete, ended=now >= end, complete=complete,
                          volume_known=True, volume_scope='Yahoo intraday bar', provenance='yahoo_intraday')
            # yfinance fills absent volume with zero, including in legacy files.
            # With no independent evidence for a genuine zero, keep OHLC only.
            if candle['volume'] == 0:
                candle = dict(candle, volume=None)
                status.update(volume_known=False, volume_scope='Unavailable (ambiguous Yahoo bar zero)')
            bars[stamp] = candle, status
        extended_fetched_at = self.merge_extended_minutes(bars, timeframe, now, schedule)
        for candle, status in zip(observed['candles'], observed['coverage']):
            stamp = candle['timestamp']
            fetched = extended_fetched_at if status.get('session_phase') else fetched_at
            if stamp not in bars:
                bars[stamp] = candle, status
            elif (latest_source and fetched and latest_source > fetched
                  and datetime.fromisoformat(stamp) <= latest_source < datetime.fromisoformat(status['interval_end'])):
                base, coverage = bars[stamp]
                bars[stamp] = (dict(base, high=max(base['high'], candle['high']), low=min(base['low'], candle['low']),
                                    close=candle['close'], volume=candle['volume']),
                               dict(coverage, volume_known=candle['volume'] is not None,
                                    volume_scope=status.get('volume_scope', 'Observed cumulative-volume change'),
                                    volume_provenance='yahoo_quote_counter'))
        ordered = [bars[t] for t in sorted(bars)]
        return dict(observed, candles=[c for c, _ in ordered], coverage=[s for _, s in ordered],
                    historical=dict(months=HISTORY_MONTHS, status=('unavailable' if not provider_rows else
                                    'partial' if recent_only else 'cached' if error else 'ready')),
                    source='Yahoo Finance · historical intraday prices + stored observations')

    def merge_extended_minutes(self, bars, timeframe, now, schedule):
        cache = self.extended_minutes
        if cache is None:
            return None
        cache.refresh(now)
        with cache.state_lock:
            rows, fetched = cache.rows, cache.fetched_at
        if not rows or fetched is None:
            return None
        sessions = {session.label: session for session in schedule}
        versions = []
        for row in rows:
            stamp = datetime.fromisoformat(row['timestamp'])
            session = sessions.get(stamp.astimezone(MARKET_ZONE).date().isoformat())
            if session is not None and not session.opened <= stamp < session.closed:
                versions.append(MinuteVersion(dict(row, volume=row['volume'] or None), fetched))
        if not versions:
            return fetched
        result = derive_timeframe(versions, timeframe, as_of=now, sessions=schedule, extended_hours=True)
        for candle, status in zip(result['candles'], result['coverage']):
            if not status['coverage_complete']:
                candle['volume'] = None
                status['volume_known'] = False
            if fetched < datetime.fromisoformat(status['interval_end']):
                status.update(coverage_complete=False, complete=False)
            status.update(provenance='yahoo_intraday',
                          volume_scope='Yahoo extended-hours minute bars' if status['volume_known']
                          else 'Unavailable (missing or ambiguous Yahoo minute volume)')
            bars[candle['timestamp']] = candle, status
        return fetched

    def daily_averages(self, snapshot):
        """Bind daily studies to one provider revision and one chart cutoff."""
        candles = snapshot['candles']
        with self.state_lock:
            history, fetched = self.rows, self.fetched_at

        @lru_cache(maxsize=2)
        def prepare(coverage_key):
            closes = {}
            if fetched:
                cutoff = min(fetched, datetime.fromisoformat(snapshot['as_of'])).astimezone(MARKET_ZONE)
                cutoff_day = cutoff.date().isoformat()
                first_day = candles[0]['timestamp'][:10]
                closes = {row['date']: row for row in history if row['date'] < cutoff_day
                          and (coverage_key == 'complete' or row['date'] < first_day)}
            for candle, status in zip(candles, snapshot['coverage']):
                if status[coverage_key]:
                    closes[candle['timestamp'][:10]] = candle
            days = sorted(closes)
            return days, [closes[day] for day in days]

        def average(kind, settings):
            if not candles:
                return []
            # The 200-day SMA requires confirmed closes. Other studies use ended bars.
            key = 'complete' if kind == 'sma' and settings['window'] == 200 else 'ended'
            days, bars = prepare(key)
            values = INDICATOR_TYPES[kind].calculate(bars, settings)
            by_day = {day: float(value) for day, value in zip(days, values) if value is not None}
            return [dict(timestamp=c['timestamp'], value=by_day.get(c['timestamp'][:10])) for c in candles]

        return average

    def daily_average(self, snapshot, kind, settings):
        return self.daily_averages(snapshot)(kind, settings)

    def merge(self, observed, daily, timeframe, now, latest_source=None, *, extended=False):
        if TIMEFRAMES[timeframe]:
            return self.merge_intraday(observed, timeframe, now, latest_source)
        self.refresh(now)
        with self.state_lock:
            provider_rows, fetched_at, error = self.rows, self.fetched_at, self.error
        months = 12 if timeframe == '1w' and self.symbol in WEEKLY_STUDY_SYMBOLS else HISTORY_MONTHS
        today = now.astimezone(MARKET_ZONE).date()
        recent_start = months_before(today, months)
        start = recent_start
        if extended and provider_rows:
            start = min(start, max(months_before(today, DAILY_CHART_MONTHS), date.fromisoformat(provider_rows[0]['date'])))
        sessions = sessions_for_chart('NASDAQ', timeframe, start, now.date())
        individual = exchange_sessions('NASDAQ', sessions[0].opened.date().isoformat(),
                                       sessions[-1].closed.date().isoformat())
        day_sessions = {s.label: s for s in individual}
        rows = {}
        statuses = {}
        for row in provider_rows:
            session = day_sessions.get(row['date'])
            if not session or session.opened > now or row['date'] < start.isoformat():
                continue
            stamp = utc_label(session.opened)
            rows[stamp] = {k: row[k] for k in ('open', 'high', 'low', 'close', 'volume')}
            rows[stamp]['timestamp'] = stamp
            if row['volume'] == 0:
                rows[stamp]['volume'] = None
            ended = now >= session.closed
            confirmed = ended and fetched_at is not None and fetched_at >= session.closed
            # Daily provider bars do not prove receipt/minute coverage.
            statuses[stamp] = dict(timestamp=stamp, session=session.label,
                interval_end=utc_label(session.closed), expected_minutes=len(session.minutes),
                available_minutes=None, coverage_complete=confirmed, ended=ended, complete=confirmed,
                volume_known=rows[stamp]['volume'] is not None, volume_scope='Yahoo daily bar', provenance='yahoo_daily')
        for candle, status in zip(daily['candles'], daily['coverage']):
            stamp = candle['timestamp']
            if stamp[:10] not in day_sessions:
                continue
            if stamp not in rows:
                rows[stamp], statuses[stamp] = dict(candle), dict(status)
            elif (not statuses[stamp]['ended'] and latest_source and fetched_at
                  and latest_source > fetched_at
                  and datetime.fromisoformat(stamp) <= latest_source < datetime.fromisoformat(statuses[stamp]['interval_end'])):
                # Retain the full provider open/extremes; replace only the forming
                # session's close with newer recorded regular-session data.
                row = rows[stamp]
                row.update(high=max(row['high'], candle['high']), low=min(row['low'], candle['low']),
                           close=candle['close'], volume=None)
                statuses[stamp].update(volume_known=False, volume_scope='Unavailable after live revision')
        # Only the downloaded data has a rolling retention window. Carry older
        # local periods with their original coverage and observed-volume basis.
        cutoff = start.isoformat() + 'T00:00:00Z'
        deep = [(bar, status) for bar, status in zip(observed['candles'], observed['coverage'])
                if status['interval_end'] <= cutoff]
        candles, coverage = [bar for bar, _ in deep], [status for _, status in deep]
        stamps = sorted(rows)
        day_opens = [s.opened for s in individual]
        for session in sessions:
            end = utc_label(session.closed)
            if end <= cutoff:
                continue
            stamp = utc_label(session.opened)
            members = stamps[bisect_left(stamps, stamp):bisect_left(stamps, end)]
            if not members:
                continue
            group = [rows[stamp] for stamp in members]
            known = all(c['volume'] is not None for c in group)
            observed_volumes = [statuses[s].get('volume_provenance') == 'yahoo_quote_counter' for s in members]
            mixed_volume = any(observed_volumes) and not all(observed_volumes)
            known = known and not mixed_volume
            candles.append(dict(timestamp=stamp, open=group[0]['open'], high=max(c['high'] for c in group),
                low=min(c['low'] for c in group), close=group[-1]['close'],
                volume=sum(c['volume'] for c in group) if known else None))
            expected_days = bisect_left(day_opens, session.closed) - bisect_left(day_opens, session.opened)
            complete = len(members) == expected_days and all(statuses[s]['complete'] for s in members)
            ended = now >= session.closed
            coverage.append(dict(timestamp=stamp, session=session.label, interval_end=end,
                expected_minutes=len(session.minutes), available_minutes=None, coverage_complete=complete,
                ended=ended, complete=ended and complete, volume_known=known,
                volume_scope='Available daily bars', provenance='yahoo_daily_and_observations'))
            if mixed_volume:
                coverage[-1]['volume_scope'] = 'Unavailable across downloaded and observed volume sources'
            elif known and all(observed_volumes):
                coverage[-1].update(volume_provenance='yahoo_quote_counter',
                                    volume_scope='Observed cumulative-volume change')
        historical = dict(status='unavailable' if not provider_rows else 'cached' if error else 'ready',
                          error=error, fetched_at=fetched_at.isoformat() if fetched_at else None, months=months)
        if extended:
            historical['initial_page_since'] = recent_start.isoformat() + 'T00:00:00Z'
        return dict(observed, candles=candles, coverage=coverage, historical=historical,
            source='Yahoo Finance · historical daily prices + stored observations')
