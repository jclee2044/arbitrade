"""Read-only screenshot intake, daily tactic comparison and market context."""
import asyncio
from datetime import UTC, datetime
from functools import lru_cache
import re
import subprocess
from threading import Lock
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.candles import utc_label
from backend.chart_decisions import decode_png
from backend.daily_history import daily_studies
from backend.daily_strategy import VARIANTS, VERSION, decision
from backend.decision_provider import ProviderFailure
from backend.provider_history import MARKET_ZONE, ProviderHistory, months_before
from backend.watchlist_symbols import ROSTER, ROSTER_NAMES, valid_chart_symbol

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
        return self.provider_factory(self.cache_root / f'{ticker}.json', symbol=ticker)

    def cached_rows(self, ticker, now):
        with self.provider_lock:
            provider = self.provider(ticker)
        provider.refresh(now)
        with provider.state_lock:
            return provider.rows, provider.fetched_at

    async def histories(self, tickers, now, *, limit=None):
        sessions = [session for session in schedule(now.astimezone(MARKET_ZONE).date()) if session[2] <= now]

        async def load(ticker):
            if not self.enabled:
                return []
            async with self.history_slots:
                rows, fetched_at = await asyncio.to_thread(self.cached_rows, ticker, now)
            return completed_bars(rows, fetched_at, sessions, limit=limit)

        return sessions[-1], await asyncio.gather(*(load(ticker) for ticker in tickers))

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


@router.get('/market-overview')
async def market_overview(request: Request):
    return await request.app.state.decision_research.market()
