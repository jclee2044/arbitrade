"""Persist scheduled ET watchlist reports independently of open browsers."""
import asyncio
from contextlib import closing
from datetime import UTC, date, datetime, timedelta
from itertools import groupby
import json
import logging
import math
import sqlite3

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.decision_research import schedule
from backend.provider_history import MARKET_ZONE
from backend.watchlist_quotes import yahoo_bars
from backend.watchlist_symbols import valid_chart_symbol
from backend.weinstein import GROUPS, MARKET, VERSION, LABELS, analyze, favorable, trend

router = APIRouter(prefix='/api/market-analysis')
HOURS = (10, 13, 16)
DEFAULTS = ['AAPL', 'MSFT', 'JPM', 'CAT', 'JNJ']
SECTORS = frozenset('XLB XLC XLE XLF XLI XLK XLP XLRE XLU XLV XLY'.split())


class Selection(BaseModel):
    model_config = ConfigDict(extra='forbid')
    tickers: list[str] = Field(min_length=1, max_length=50)

    @field_validator('tickers')
    @classmethod
    def validate_list(cls, values):
        result, seen = [], set()
        for text in values:
            ticker, sep, sector = text.strip().upper().partition('/')
            if (not valid_chart_symbol(ticker) or ticker.startswith('^') or ticker in seen
                    or (sep and sector not in SECTORS)):
                raise ValueError('Choose distinct tickers, optionally followed by / and a US sector ETF.')
            seen.add(ticker)
            result.append(ticker + sep + sector)
        return result


def slots(now):
    local = now.astimezone(MARKET_ZONE)
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
    times = [midnight + timedelta(days=d, hours=h) for d in (-1, 0, 1) for h in HOURS]
    return max(t for t in times if t <= local), min(t for t in times if t > local)


def weekly_bars(days, receipt, weeks):
    rows = []
    for week in weeks:
        if receipt is None or receipt < week[-1][2] or any(d not in days for d, _, _ in week):
            rows.clear()
            continue
        bars = [days[d] for d, _, _ in week]
        volume = sum(b['volume'] for b in bars) if all(b.get('volume') and b['volume'] > 0 for b in bars) else None
        rows.append(dict(date=week[-1][0], high=max(b['high'] for b in bars), close=bars[-1]['close'], volume=volume))
    return rows


def price_reading(days, receipt, session, previous, cutoff, intraday):
    day, _, close_time = session
    prior = days.get(previous[0], {}).get('close')
    close = as_of = None
    if cutoff >= close_time:
        if receipt and receipt >= close_time:
            close, as_of = days.get(day, {}).get('close'), close_time
    else:
        target = cutoff - timedelta(minutes=5)
        for bar in intraday:
            if datetime.fromisoformat(bar['timestamp']) == target:
                close, as_of = bar['close'], cutoff
                break
    if not close or not math.isfinite(close) or close <= 0:
        return None
    return dict(price=close, as_of=as_of.isoformat(), change_pct=100*(close/prior-1) if prior else None)


async def build_report(research, selection, slot, *, clock=lambda: datetime.now(UTC), fetch_bars=yahoo_bars):
    generated = clock()
    calendar = schedule(slot.date()+timedelta(days=7))
    weeks = [list(g) for _,g in groupby(calendar, lambda s: date.fromisoformat(s[0]).isocalendar()[:2])]
    weeks = [w for w in weeks if w[-1][2] <= slot][-52:]
    previous, session = [s for s in calendar if s[1] <= slot][-2:]
    sectors = {}
    for value in selection:
        ticker, _, sector = value.partition('/')
        sectors[ticker] = sector or GROUPS.get(ticker)
    symbols = sorted(set(sectors) | {s for s in sectors.values() if s} | {MARKET})

    async def prices():
        if session[1] <= slot < session[2]:
            try:
                return await asyncio.to_thread(fetch_bars, symbols, '5m')
            except Exception:
                logging.getLogger(__name__).warning('Five-minute report prices unavailable')
        return {}

    async def daily(ticker):
        async with research.history_slots:
            bars, receipt = await asyncio.to_thread(research.cached_rows, ticker, generated)
        return {b['date']: b for b in bars}, receipt

    intraday, histories = await asyncio.gather(prices(), asyncio.gather(*(daily(t) for t in symbols)))
    weekly, quotes = {}, {}
    for ticker, (days, receipt) in zip(symbols, histories):
        weekly[ticker] = weekly_bars(days, receipt, weeks)
        quotes[ticker] = price_reading(days, receipt, session, previous, slot, intraday.get(ticker, []))
    market = weekly[MARKET]
    entries = []
    for ticker, sector in sectors.items():
        result = analyze(weekly[ticker], market, weekly.get(sector, []))
        quote = quotes[ticker]
        if result['status'] == 'candidate' and quote:
            if quote['price'] < result['resistance']:
                note = 'Price has fallen below the breakout level.'
            elif quote['price'] > result['resistance']*1.05:
                note = 'Price has moved beyond the entry range.'
            else:
                note = 'Price is still within the breakout range.'
        else:
            note = None
        entries.append(dict(ticker=ticker, sector=sector, quote=quote, note=note, **result))
    order = {'candidate': 0, 'wait': 1, 'incomplete': 2, 'unavailable': 3}
    entries.sort(key=lambda r: (order[r['status']],
                                -r['relative_pct'] if r['status'] == 'candidate' else 0, r['ticker']))
    return dict(slot=slot.isoformat(), generated_at=clock().isoformat(), week=weeks[-1][-1][0],
                session=session[0], market=favorable(trend(market)), benchmark=MARKET, quote=quotes[MARKET],
                entries=entries, rule_version=VERSION, source='Yahoo regular-session bars')


def coverage(report):
    fields = set()
    if report['market'] is not None:
        fields.add('market')
    if report['quote']:
        fields.add('benchmark price')
    for row in report['entries']:
        if row['quote']:
            fields.add((row['ticker'], 'price'))
        for key, passed in row.get('checks', {}).items():
            if passed is not None:
                fields.add((row['ticker'], key))
    return fields


class MarketAnalysis:
    def __init__(self, path, builder, *, clock=lambda: datetime.now(UTC)):
        self.path, self.builder, self.clock = path, builder, clock
        self.wakeup = asyncio.Event()
        with closing(sqlite3.connect(path)) as db, db:
            db.execute('CREATE TABLE IF NOT EXISTS analysis_list (id INTEGER PRIMARY KEY, revision INTEGER, tickers TEXT)')
            db.execute('INSERT OR IGNORE INTO analysis_list VALUES (1,1,?)', (json.dumps(DEFAULTS),))
            db.execute('''CREATE TABLE IF NOT EXISTS market_reports (
                slot TEXT, revision INTEGER, body TEXT, attempts INTEGER, PRIMARY KEY(slot,revision))''')

    def state(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN')
            revision, tickers = db.execute('SELECT revision,tickers FROM analysis_list WHERE id=1').fetchone()
            row = db.execute('SELECT body FROM market_reports WHERE revision=? ORDER BY slot DESC LIMIT 1',
                             (revision,)).fetchone()
        due, upcoming = slots(self.clock())
        return dict(revision=revision, tickers=json.loads(tickers), report=json.loads(row[0]) if row else None,
                    due=due.isoformat(), next=upcoming.isoformat(), labels=LABELS)

    def save(self, tickers):
        encoded = json.dumps(tickers)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('UPDATE analysis_list SET revision=revision+1,tickers=? WHERE id=1 AND tickers<>?', (encoded,encoded))
        self.wakeup.set()
        return self.state()

    async def run_once(self):
        slot, _ = slots(self.clock())
        stamp = slot.isoformat()
        with closing(sqlite3.connect(self.path)) as db:
            revision, tickers = db.execute('SELECT revision,tickers FROM analysis_list WHERE id=1').fetchone()
            prior = db.execute('SELECT body,attempts FROM market_reports WHERE slot=? AND revision=?',
                               (stamp,revision)).fetchone()
        if prior:
            report = json.loads(prior[0])
            missing = report['market'] is None or not report['quote'] or any(
                not row['quote'] or row['status']=='unavailable' for row in report['entries'])
            elapsed = (self.clock() - datetime.fromisoformat(report['generated_at'])).total_seconds()
            if not missing or prior[1] >= 3 or elapsed < 65:
                return
        report = await self.builder(json.loads(tickers), slot)
        if prior and not coverage(json.loads(prior[0])).issubset(coverage(report)):
            # Preserve evidence already published for this slot through a transient outage.
            report = json.loads(prior[0])
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('''INSERT INTO market_reports VALUES (?,?,?,1) ON CONFLICT(slot,revision)
                DO UPDATE SET body=excluded.body,attempts=market_reports.attempts+1''',
                       (stamp,revision,json.dumps(report, allow_nan=False)))

    async def run(self):
        while True:
            self.wakeup.clear()
            try:
                await self.run_once()
            except Exception as error:
                logging.getLogger(__name__).warning('Scheduled market report failed (%s)', type(error).__name__)
            now = self.clock()
            _, upcoming = slots(now)
            delay = max(.05, min(70, (upcoming-now).total_seconds()))
            try:
                await asyncio.wait_for(self.wakeup.wait(), delay)
            except TimeoutError:
                pass


@router.get('')
async def current(request: Request):
    return request.app.state.market_analysis.state()


@router.put('/tickers')
async def update_tickers(body: Selection, request: Request):
    return request.app.state.market_analysis.save(body.tickers)
