"""Closed benchmark bars and 52-week Mansfield warm-up for the active chart."""
from collections import deque
from datetime import UTC, date, datetime, timedelta
from itertools import groupby

from backend.candles import utc_label
from backend.provider_history import MARKET_ZONE, ProviderHistory, intraday_rows
from backend.timeframes import TIMEFRAMES, exchange_sessions, sessions_for_chart

BENCHMARK = '^SPOEXEUP'
BENCHMARK_NAME = 'S&P 100 Equal Weight'


def week(day):
    return date.fromisoformat(day).isocalendar()[:2]


def download_index_daily():
    import yfinance as yf

    # Yahoo's daily and weekly responses for this index can contain only the
    # latest bar. Its hourly history carries the regular-session closing bars.
    frame = yf.Ticker(BENCHMARK).history(period='2y', interval='1h', auto_adjust=False,
                                         actions=False, prepost=False, timeout=10, raise_errors=True)
    if frame.empty:
        return []
    hours = {row['timestamp']: row for row in intraday_rows(frame)}
    start, end = min(hours)[:10], max(hours)[:10]
    days = []
    for session in exchange_sessions('NASDAQ', start, end):
        final_hour = utc_label(session.opened + timedelta(hours=(len(session.minutes) - 1) // 60))
        if final_hour in hours:
            days.append(dict(hours[final_hour], date=session.label))
    return days


def closed_daily(provider, now):
    provider.refresh(now)
    with provider.state_lock:
        rows, fetched_at, error = provider.rows, provider.fetched_at, provider.error
    return {row['date']: row['close'] for row in rows}, min(fetched_at, now) if fetched_at else None, error


def mansfield_value(close, benchmark_close, prior_sum):
    if not benchmark_close or benchmark_close <= 0 or not prior_sum or close <= 0:
        return None
    ratio = close / benchmark_close
    return 100 * (52 * ratio / (prior_sum + ratio) - 1)


def prior_weekly_sums(sessions, instrument, benchmark):
    """Sum 51 prior weeks using the last shared close in each week."""
    return prior_weekly_sums_by_label((s.label for s in sessions), instrument, benchmark)


def prior_weekly_sums_by_label(labels, instrument, benchmark):
    history = deque(maxlen=51)
    sums = {}
    for key, members in groupby(labels, key=week):
        if len(history) == 51 and None not in history:
            sums[key] = sum(history)
        # The index feed can miss an early close. Use the latest same-day
        # pair within that week, never an unmatched close or another week.
        day = next((day for day in reversed(list(members)) if day in instrument and day in benchmark), None)
        history.append(instrument[day] / benchmark[day] if day else None)
    return sums


class RelativeStrengthHistory:
    def __init__(self, database, clock=lambda: datetime.now(UTC)):
        self.clock = clock
        self.benchmark = ProviderHistory(database.with_suffix('.relative-strength-index.history.json'),
                                         downloader=download_index_daily, background=True, symbol=BENCHMARK)

    def reference(self, instrument, timeframe):
        now = self.clock()
        result = dict(benchmark=BENCHMARK, name=BENCHMARK_NAME, rows=[])
        base, base_at, base_error = closed_daily(self.benchmark, now)
        stock, stock_at, stock_error = closed_daily(instrument, now) if instrument else ({}, None, None)
        # Start the native interval download while the weekly inputs load.
        intraday = self.benchmark.intraday_history(timeframe) if TIMEFRAMES[timeframe] else None
        if intraday is not None:
            intraday.refresh(now)
        if instrument is None:
            return dict(result, status='loading')
        if not stock_at or not base_at:
            return dict(result, status='unavailable' if stock_error or base_error else 'loading')
        start = min(base)
        end = now.astimezone(MARKET_ZONE).date().isoformat()
        if start > end:
            return dict(result, status='unavailable')
        sessions = exchange_sessions('NASDAQ', start, end)
        stock = {s.label: stock[s.label] for s in sessions if s.closed <= stock_at and s.label in stock}
        base = {s.label: base[s.label] for s in sessions if s.closed <= base_at and s.label in base}
        sums = prior_weekly_sums(sessions, stock, base)
        if intraday is not None:
            snapshot = self.benchmark.merge_intraday(dict(candles=[], coverage=[]), timeframe, now, None)
            if snapshot['historical']['status'] == 'unavailable':
                return dict(result, status='loading')
            bars = ((row['timestamp'], status['interval_end'], status['session'], row['close'])
                    for row, status in zip(snapshot['candles'], snapshot['coverage'])
                    if status['complete'])
        else:
            # Include the full current week in the calendar so a
            # forming period cannot be mistaken for a completed one.
            periods = sessions if timeframe == '1d' else sessions_for_chart(
                'NASDAQ', timeframe, date.fromisoformat(start), date.fromisoformat(end))
            bars = ((utc_label(p.opened), utc_label(p.closed), day, base[day])
                    for p in periods if p.label >= start and p.closed <= base_at
                    and (day := p.closed.astimezone(MARKET_ZONE).date().isoformat()) in base)
        result['rows'] = [dict(timestamp=timestamp, interval_end=interval_end, close=close, prior_sum=sums[week(day)])
                          for timestamp, interval_end, day, close in bars if week(day) in sums]
        return dict(result, status='ready' if result['rows'] else 'unavailable')
