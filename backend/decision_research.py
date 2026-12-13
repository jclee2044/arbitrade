"""Read-only screenshot intake, daily tactic comparison and market context."""
import asyncio
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from itertools import groupby
import re
import subprocess
from threading import Lock
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.candles import utc_label
from backend.chart_decisions import decode_png
from backend.chart_history import weekly_bars
from backend.daily_history import daily_studies
from backend.daily_strategy import VARIANTS, VERSION, decision
from backend.decision_provider import ProviderFailure
from backend.provider_history import MARKET_ZONE, ProviderHistory, months_before
from backend.relative_strength import BENCHMARK, download_index_daily, week
from backend.sector_performance import price_window, sector_benchmark
from backend.watchlist_symbols import ROSTER, ROSTER_NAMES, valid_chart_symbol
from backend.weinstein import MARKET, relative_change, trend

router = APIRouter(prefix='/api/decisions')
BENCHMARKS = {item['symbol']: item['label'] for item in ROSTER['market']}


class ScreenshotRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    image: str = Field(max_length=8_000_000)


class ComparisonRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    tickers: list[Annotated[str, Field(max_length=24)]] = Field(min_length=2, max_length=8)

    @field_validator('tickers')
    @classmethod
    def validate_tickers(cls, tickers):
        tickers = [ticker.strip().upper() for ticker in tickers]
        if len(set(tickers)) != len(tickers) or not all(map(valid_chart_symbol, tickers)):
            raise ValueError('Use distinct, valid ticker symbols')
        return tickers


def screenshot_candidates(image):
    png, _, _ = decode_png(image)
    result = subprocess.run(['/usr/bin/tesseract', 'stdin', 'stdout', '-l', 'eng', '--psm', '11'],
                            input=png, capture_output=True, timeout=8, check=True)
    aliases = {label: ticker for ticker, label in BENCHMARKS.items()}
    tokens = re.findall(r'(?<![A-Za-z0-9.^-])\^?[A-Z][A-Z0-9.-]*(?![A-Za-z0-9^-])',
                        result.stdout.decode('utf-8', errors='replace'))
    candidates = (aliases.get(token.rstrip('.'), token.rstrip('.')) for token in tokens)
    return list(dict.fromkeys(ticker for ticker in candidates if ticker in ROSTER_NAMES))


@lru_cache(maxsize=2)
def schedule(day):
    import exchange_calendars

    calendar = exchange_calendars.get_calendar('NASDAQ', start=months_before(day, 36), end=day)
    return tuple((stamp.date().isoformat(), row.open.to_pydatetime(), row.close.to_pydatetime())
                 for stamp, row in calendar.schedule.iterrows())


def completed_bars(rows, fetched_at, sessions, limit=None):
    """Use a continuous suffix ending at the expected close. A pre-close fetch
    can contain a forming bar for the same date, so require receipt after close.
    """
    by_date = {row['date']: row for row in rows}
    bars = []
    for label, opened, closed in reversed(sessions if limit is None else sessions[-limit:]):
        if label not in by_date or fetched_at is None or fetched_at < closed:
            break
        bars.append(dict(by_date[label], timestamp=utc_label(opened)))
    return bars[::-1]


def compare_performance(stock, benchmark):
    stock_days, stock_weeks = stock
    benchmark_days, benchmark_weeks = benchmark
    windows = [reading for length in (1, 20) if (reading := price_window(stock_days, benchmark_days, length))]
    change = relative_change(stock_weeks, benchmark_weeks)
    strength = (dict(weeks=13, from_session=stock_weeks[-14]['date'], through=stock_weeks[-1]['date'],
                     change_pct=change) if change is not None else None)
    status = 'ok' if len(windows) == 2 and strength else 'partial' if windows or strength else 'unavailable'
    return dict(status=status, windows=windows, relative_strength=strength)


def weekly_trend(weeks):
    reading = trend(weeks)
    if reading:
        return dict(reading, through=weeks[-1]['date'], close=weeks[-1]['close'])
    return None


def screen(ticker, bars):
    entry = dict(ticker=ticker, rank=None, session=bars[-1]['date'] if bars else None)
    if len(bars) < 200:
        return dict(entry, status='unavailable',
                    reason='missing_latest_close' if not bars else 'insufficient_contiguous_sessions')
    study = daily_studies(bars)[-1]
    close = bars[-1]['close']
    rules = {}
    for variant, label in VARIANTS.items():
        action, reason = decision(study, close, variant, shares=0)
        rules[variant] = dict(label=label, action=action, reason=reason)
    confirmations = sum(rule['action'] == 'buy' for rule in rules.values())
    return dict(entry, status='entry' if confirmations else 'wait', close=close, **study,
                rules=rules, confirmations=confirmations, spread_pct=100 * (study['sma20'] / study['sma50'] - 1))


class DecisionResearch:
    def __init__(self, database, *, enabled=True, clock=lambda: datetime.now(UTC), provider_factory=ProviderHistory):
        self.cache_root = database.with_suffix('.decision-history')
        self.enabled = enabled
        self.clock = clock
        self.provider_factory = provider_factory
        self.history_slots = asyncio.Semaphore(4)
        self.ocr_slots = asyncio.Semaphore(1)
        self.provider_lock = Lock()
        self.provider = lru_cache(maxsize=64)(self.new_provider)

    def new_provider(self, ticker):
        options = dict(downloader=download_index_daily) if ticker == BENCHMARK else {}
        return self.provider_factory(self.cache_root / f'{ticker}.json', symbol=ticker, **options)

    def cached_rows(self, ticker, now):
        with self.provider_lock:
            provider = self.provider(ticker)
        provider.refresh(now)
        with provider.state_lock:
            return provider.rows, provider.fetched_at

    def cached_interval(self, ticker, timeframe, now):
        with self.provider_lock:
            provider = self.provider(ticker).intraday_history(timeframe)
        provider.refresh(now)
        with provider.state_lock:
            return provider.rows, provider.fetched_at

    async def daily_history(self, ticker, now):
        if not self.enabled:
            return [], None
        async with self.history_slots:
            return await asyncio.to_thread(self.cached_rows, ticker, now)

    async def histories(self, tickers, now, *, limit=None):
        sessions = [session for session in schedule(now.astimezone(MARKET_ZONE).date()) if session[2] <= now]

        async def load(ticker):
            rows, fetched_at = await self.daily_history(ticker, now)
            return completed_bars(rows, fetched_at, sessions, limit=limit)

        return sessions[-1], await asyncio.gather(*(load(ticker) for ticker in tickers))

    async def sector_classification(self, ticker):
        async with self.history_slots:
            try:
                return await asyncio.wait_for(asyncio.to_thread(sector_benchmark, ticker), timeout=12)
            except TimeoutError:
                return None

    async def comparison_bars(self, symbols, now, cutoff, *, weeks_count):
        day = cutoff.astimezone(MARKET_ZONE).date()
        calendar = await asyncio.to_thread(schedule, day + timedelta(days=6-day.weekday()))
        sessions = [session for session in calendar if session[2] <= cutoff]
        weeks = [list(group) for _, group in groupby(calendar, key=lambda row: week(row[0]))]
        completed_weeks = [group for group in weeks if group[-1][2] <= cutoff][-weeks_count:]

        async def load(ticker):
            rows, receipt = await self.daily_history(ticker, now)
            daily = completed_bars(rows, receipt, sessions, limit=21)
            weekly = weekly_bars({row['date']: row for row in rows}, receipt, completed_weeks)
            return daily, weekly

        data = await asyncio.gather(*(load(symbol) for symbol in symbols))
        return sessions[-1][0], dict(zip(symbols, data))

    async def sector_performance(self, ticker, *, cutoff=None):
        now = self.clock()
        cutoff = min(now, cutoff) if cutoff else now
        classification = await self.sector_classification(ticker)
        if classification is None:
            return dict(ticker=ticker, status='unavailable', windows=[], relative_strength=None)
        benchmark = classification['benchmark']
        through, history = await self.comparison_bars([ticker, benchmark], now, cutoff, weeks_count=14)
        return dict(ticker=ticker, **classification, **compare_performance(history[ticker], history[benchmark]), through=through,
                    source='Yahoo regular-session closing prices')

    async def chart_context(self, ticker, *, cutoff=None):
        now = self.clock()
        cutoff = min(now, cutoff) if cutoff else now
        classification = await self.sector_classification(ticker)
        benchmarks = [MARKET]
        if classification:
            benchmarks.append(classification['benchmark'])
        symbols = list(dict.fromkeys([ticker, *benchmarks]))
        through, history = await self.comparison_bars(symbols, now, cutoff, weeks_count=34)
        charts = {symbol: weekly_trend(weeks) for symbol, (_, weeks) in history.items()}
        comparisons = {symbol: compare_performance(history[ticker], history[symbol])
                       for symbol in benchmarks if ticker != symbol}
        if len(comparisons) == 2 and all(charts.values()) and all(row['status'] == 'ok' for row in comparisons.values()):
            status = 'ok'
        else:
            status = 'partial' if any(charts.values()) or any(row['status'] != 'unavailable'
                                                             for row in comparisons.values()) else 'unavailable'
        return dict(ticker=ticker, market=MARKET, sector=classification, through=through, status=status,
                    weekly_trends=charts, comparisons=comparisons, source='Yahoo regular-session closing prices')

    async def compare(self, tickers):
        now = self.clock()
        session, histories = await self.histories(tickers, now)
        entries = await asyncio.to_thread(lambda: [screen(ticker, bars) for ticker, bars in zip(tickers, histories)])
        ranked = sorted((row for row in entries if row['status'] == 'entry'),
                        key=lambda row: (-row['confirmations'], -row['spread_pct'], row['ticker']))
        for rank, row in enumerate(ranked, 1):
            row['rank'] = rank
        return dict(session=session[0], as_of=utc_label(session[2]), source='Yahoo daily history',
                    rule_version=VERSION, leader=ranked[0]['ticker'] if ranked else None,
                    results=ranked + [row for row in entries if row['rank'] is None])

    async def market(self):
        session, histories = await self.histories(BENCHMARKS, self.clock(), limit=2)
        benchmarks = []
        for (ticker, label), bars in zip(BENCHMARKS.items(), histories):
            change = (100 * (bars[-1]['close'] / bars[-2]['close'] - 1)) if len(bars) == 2 else None
            benchmarks.append(dict(ticker=ticker, label=label, change_pct=change))
        changes = [row['change_pct'] for row in benchmarks if row['change_pct'] is not None]
        if len(changes) < len(BENCHMARKS):
            status, guidance = 'incomplete', 'Wait for all four benchmark closes before using this market read.'
        elif sum(change > 0 for change in changes) >= 3:
            status, guidance = 'broadly higher', 'Review fresh long setups that pass your daily entry rules.'
        elif sum(change < 0 for change in changes) >= 3:
            status, guidance = 'broadly lower', 'Be selective with new long setups and wait for a qualifying signal.'
        elif all(change == 0 for change in changes):
            status, guidance = 'flat', 'Look for a qualifying ticker signal before considering a paper entry.'
        else:
            status, guidance = 'mixed', 'Review each setup on its own evidence and wait when the entry rules are unmet.'
        return dict(session=session[0], as_of=utc_label(session[2]), source='Yahoo daily history',
                    status=status, guidance=guidance, benchmarks=benchmarks)


@router.post('/screenshot-tickers')
async def read_tickers(body: ScreenshotRequest, request: Request):
    try:
        async with request.app.state.decision_research.ocr_slots:
            tickers = await asyncio.to_thread(screenshot_candidates, body.image)
    except ProviderFailure as error:
        raise HTTPException(422, error.code) from None
    except subprocess.TimeoutExpired:
        raise HTTPException(504, 'screenshot_read_timed_out') from None
    except (OSError, subprocess.CalledProcessError):
        raise HTTPException(503, 'local_screenshot_reader_unavailable') from None
    return dict(tickers=tickers)


@router.post('/compare')
async def compare_tickers(body: ComparisonRequest, request: Request):
    return await request.app.state.decision_research.compare(body.tickers)


@router.get('/sector-performance')
async def compare_sector(request: Request, ticker: Annotated[str, Query(min_length=1, max_length=16)]):
    ticker = ticker.strip().upper()
    if not valid_chart_symbol(ticker):
        raise HTTPException(422, 'invalid_ticker')
    return await request.app.state.decision_research.sector_performance(ticker)


@router.get('/market-overview')
async def market_overview(request: Request):
    return await request.app.state.decision_research.market()
