"""Persist scheduled and on-demand watchlist reports independently of open browsers."""
import asyncio
from contextlib import closing
from datetime import UTC, date, datetime, time, timedelta
from hashlib import sha256
from itertools import groupby
import json
import logging
import math
import re
import sqlite3
from statistics import fmean

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.decision_research import completed_bars, schedule
from backend.indicators import sma_values
from backend.market_analysis_chat import ReportQuestion, ReportReference, answer_question
from backend.market_analysis_guidance import POLICY, assessment_evidence, in_breakout_range
from backend.market_analysis_models import display_market_summary
from backend.provider_history import MARKET_ZONE
from backend.watchlist_quotes import yahoo_bars
from backend.watchlist_symbols import valid_chart_symbol
from backend.weinstein import GROUPS, MARKET, VERSION, LABELS, analyze, favorable, relative_change, trend

router = APIRouter(prefix='/api/market-analysis')
DEFAULT_TIMES = ('10:00', '13:00', '16:00')
DEFAULTS = ['AAPL', 'MSFT', 'JPM', 'CAT', 'JNJ', 'AMD', 'NVDA', 'GOOG', 'AMZN',
            'META', 'TSLA', 'BAC', 'PFE', 'XOM/XLE', 'TGT/XLP']
FIVE_MINUTES = timedelta(minutes=5)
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


class Settings(Selection):
    times: list[str] = Field(min_length=1, max_length=24 * 60)

    @field_validator('times')
    @classmethod
    def validate_times(cls, values):
        if len(set(values)) != len(values) or any(not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', value, re.ASCII)
                                                  for value in values):
            raise ValueError('Choose distinct Eastern times in HH:MM format.')
        return sorted(values)


class TickerSummaryRequest(ReportReference):
    ticker: str = Field(min_length=1, max_length=16)


def slots(now, times=DEFAULT_TIMES):
    local_day = now.astimezone(MARKET_ZONE).date()
    now = now.astimezone(UTC)
    clocks = [time.fromisoformat(value) for value in times]
    dates = [local_day + timedelta(days=offset) for offset in range(-2, 3)]
    candidates = [datetime.combine(day, clock, MARKET_ZONE) for day in dates for clock in clocks]
    # Skip nonexistent wall times in spring and run ambiguous fall times once.
    valid = [(stamp.astimezone(UTC), stamp) for stamp in candidates
             if stamp.astimezone(UTC).astimezone(MARKET_ZONE) == stamp]
    return max(x for x in valid if x[0] <= now)[1], min(x for x in valid if x[0] > now)[1]


def weekly_bars(days, receipt, weeks):
    rows = []
    for week in weeks:
        if receipt is None or receipt < week[-1][2] or any(d not in days for d, _, _ in week):
            rows.clear()
            continue
        bars = [days[d] for d, _, _ in week]
        volume = sum(b['volume'] for b in bars) if all(b.get('volume') and b['volume'] > 0 for b in bars) else None
        rows.append(dict(date=week[-1][0], open=bars[0]['open'], high=max(b['high'] for b in bars),
                         low=min(b['low'] for b in bars), close=bars[-1]['close'], volume=volume))
    return rows


def price_reading(days, receipt, session, previous, cutoff, intraday):
    day, _, close_time = session
    prior = days.get(previous[0], {}).get('close')
    close = as_of = None
    if cutoff >= close_time:
        if receipt and receipt >= close_time:
            close, as_of = days.get(day, {}).get('close'), close_time
    else:
        bar_end = cutoff - timedelta(minutes=cutoff.minute % 5, seconds=cutoff.second, microseconds=cutoff.microsecond)
        target = bar_end - FIVE_MINUTES
        for bar in intraday:
            if datetime.fromisoformat(bar['timestamp']) == target:
                close, as_of = bar['close'], bar_end
                break
    if not close or not math.isfinite(close) or close <= 0:
        return None
    return dict(price=close, as_of=as_of.isoformat(), change_pct=100*(close/prior-1) if prior else None)


def daily_evidence(days, receipt, sessions):
    bars = completed_bars(days.values(), receipt, sessions, limit=200)
    latest = bars[-1] if bars else {}

    def sma(window):
        return float(sma_values(bars[-window:], {'window': window})[-1]) if len(bars) >= window else None

    volume = latest.get('volume')
    return dict(as_of=sessions[-1][2].isoformat(), close=latest.get('close'), sma50=sma(50), sma200=sma(200),
                bar_volume=volume if volume is not None and volume > 0 else None)


def weekly_preview(days, receipt, sessions, weeks):
    if not weeks:
        return []
    chart_dates = {bar['date'] for bar in weeks}
    first = next(index for index, session in enumerate(sessions) if session[0] == weeks[0]['date'])
    # Start with enough daily history to calculate the 200-session average at
    # the first visible weekly close. A missing close restarts both windows.
    usable = (days.get(label) if receipt and receipt >= closed else None
              for label, _, closed in sessions[max(0, first - 199):])
    averages = {}
    for complete, group in groupby(usable, key=bool):
        if not complete:
            continue
        bars = list(group)
        sma50 = sma_values(bars, {'window': 50})
        sma200 = sma_values(bars, {'window': 200})
        for bar, short, long in zip(bars, sma50, sma200):
            if bar['date'] in chart_dates:
                averages[bar['date']] = (float(short) if short is not None else None,
                                         float(long) if long is not None else None)

    preview = []
    for bar in weeks:
        short, long = averages.get(bar['date'], (None, None))
        preview.append(dict(time=bar['date'], open=bar['open'], high=bar['high'], low=bar['low'], close=bar['close'],
                            sma50=short, sma200=long))
    return preview


def weekly_evidence(bars):
    if not bars:
        return None
    prior = bars[-13:-1]
    volumes = [bar['volume'] for bar in prior[-4:]]
    mean = fmean(volumes) if len(volumes) == 4 and all(volumes) else None
    last = bars[-1]
    return dict(week=last['date'], close=last['close'], trend=trend(bars),
                prior_12_week_high=max(bar['high'] for bar in prior) if len(prior) == 12 else None,
                prior_12_week_low=min(bar['low'] for bar in prior) if len(prior) == 12 else None,
                bar_volume=last['volume'], prior_4_week_mean_volume=mean,
                volume_vs_prior_4_weeks=last['volume'] / mean if last['volume'] and mean else None)


async def build_report(research, selection, slot, *, clock=lambda: datetime.now(UTC), fetch_bars=yahoo_bars):
    generated = clock()
    calendar = schedule(slot.date()+timedelta(days=7))
    weeks = [list(g) for _,g in groupby(calendar, lambda s: date.fromisoformat(s[0]).isocalendar()[:2])]
    weeks = [w for w in weeks if w[-1][2] <= slot][-52:]
    weekly_close = {week[-1][0]: week[-1][2].isoformat() for week in weeks}
    complete_sessions = [s for s in calendar if s[2] <= slot]
    previous, session = [s for s in calendar if s[1] + FIVE_MINUTES <= slot][-2:]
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
    weekly, quotes, daily_studies, previews = {}, {}, {}, {}
    for ticker, (days, receipt) in zip(symbols, histories):
        weekly[ticker] = weekly_bars(days, receipt, weeks)
        quotes[ticker] = price_reading(days, receipt, session, previous, slot, intraday.get(ticker, []))
        if ticker in sectors:
            daily_studies[ticker] = daily_evidence(days, receipt, complete_sessions)
            previews[ticker] = weekly_preview(days, receipt, complete_sessions, weekly[ticker][-26:])
    weekly_studies = {ticker: weekly_evidence(bars) for ticker, bars in weekly.items()}
    market = weekly[MARKET]
    entries = []
    for ticker, sector in sectors.items():
        stock, group = weekly[ticker], weekly.get(sector, [])
        result = analyze(stock, market, group)
        quote = quotes[ticker]
        entry_in_range = None
        note = None
        if result['status'] == 'candidate' and quote:
            entry_in_range = in_breakout_range(quote['price'], result['resistance'])
            if quote['price'] < result['resistance']:
                note = 'Price has fallen below the breakout level.'
            else:
                note = 'Price is still within the breakout range.' if entry_in_range else 'Price has moved beyond the entry range.'
        preview = previews[ticker]
        week_close = weekly_close[preview[-1]['time']] if preview else None
        entries.append(dict(ticker=ticker, sector=sector, quote=quote, note=note, preview=preview,
                            entry_in_range=entry_in_range,
                            preview_closed_at=week_close, daily_evidence=daily_studies[ticker],
                            weekly_evidence=weekly_studies[ticker], sector_evidence=weekly_studies.get(sector),
                            relative_to_market_pct=relative_change(stock, market),
                            relative_to_sector_pct=relative_change(stock, group), **result))
    order = {'candidate': 0, 'wait': 1, 'incomplete': 2, 'unavailable': 3}
    entries.sort(key=lambda r: (order[r['status']],
                                -r['relative_pct'] if r.get('relative_pct') is not None else math.inf, r['ticker']))
    return dict(slot=slot.isoformat(), generated_at=clock().isoformat(), week=weeks[-1][-1][0],
                session=session[0], market=favorable(trend(market)), benchmark=MARKET, quote=quotes[MARKET],
                entries=entries, rule_version=VERSION, source='Yahoo regular-session bars',
                benchmark_evidence=weekly_studies[MARKET],
                benchmark_recent_closes=[[bar['date'], bar['close']] for bar in market[-26:]])


def coverage(report):
    fields = set()
    if report['market'] is not None:
        fields.add('market')
    if report['quote']:
        fields.add('benchmark price')
    for row in report['entries']:
        if row['quote']:
            fields.add((row['ticker'], 'price'))
        if row.get('preview'):
            fields.add((row['ticker'], 'weekly chart'))
        for group, names in (('daily_evidence', ('sma50', 'sma200', 'bar_volume')),
                             ('weekly_evidence', ('bar_volume', 'volume_vs_prior_4_weeks'))):
            for name in names:
                if (row.get(group) or {}).get(name) is not None:
                    fields.add((row['ticker'], group, name))
        for key in ('relative_to_market_pct', 'relative_to_sector_pct'):
            if row.get(key) is not None:
                fields.add((row['ticker'], key))
        for key, passed in row.get('checks', {}).items():
            if passed is not None:
                fields.add((row['ticker'], key))
    return fields


class MarketAnalysis:
    def __init__(self, path, builder, *, models=None, clock=lambda: datetime.now(UTC), enabled=True):
        self.path, self.builder, self.clock, self.models = path, builder, clock, models
        self.enabled = enabled
        self.wakeup = asyncio.Event()
        self.manual_request = None
        self.manual_status = None
        self.summary_tasks = {}
        self.summary_slots = asyncio.Semaphore(3)
        with closing(sqlite3.connect(path)) as db, db:
            db.execute('CREATE TABLE IF NOT EXISTS analysis_list (id INTEGER PRIMARY KEY, revision INTEGER, tickers TEXT)')
            db.execute('INSERT OR IGNORE INTO analysis_list VALUES (1,1,?)', (json.dumps(DEFAULTS),))
            db.execute('CREATE TABLE IF NOT EXISTS analysis_schedule (id INTEGER PRIMARY KEY, times TEXT)')
            db.execute('INSERT OR IGNORE INTO analysis_schedule VALUES (1,?)', (json.dumps(DEFAULT_TIMES),))
            db.execute('''CREATE TABLE IF NOT EXISTS market_reports (
                slot TEXT, revision INTEGER, body TEXT, attempts INTEGER, PRIMARY KEY(slot,revision))''')
            db.execute('''CREATE TABLE IF NOT EXISTS market_ticker_summaries (
                revision INTEGER, slot TEXT, generated_at TEXT, ticker TEXT, summary TEXT,
                PRIMARY KEY(revision, slot, generated_at, ticker))''')

    def state(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN')
            revision, tickers, times = self.configuration(db)
            row = db.execute('''SELECT body FROM market_reports WHERE revision=?
                ORDER BY julianday(slot) DESC, slot DESC LIMIT 1''',
                             (revision,)).fetchone()
            report = self.report_with_summaries(db, revision, row)
        analysis = report and report.get('analysis')
        if analysis and analysis.get('summary'):
            analysis['summary'] = display_market_summary(analysis['summary'])
        due, upcoming = slots(self.clock(), times)
        manual_status = self.manual_status if self.manual_request and (
            self.manual_status == 'running' or self.manual_request[0] == revision) else None
        return dict(revision=revision, tickers=tickers, times=times, report=report,
                    due=due.isoformat(), next=upcoming.isoformat(), labels=LABELS, manual_status=manual_status)

    @staticmethod
    def configuration(db):
        revision, tickers, times = db.execute('''SELECT revision,tickers,times FROM analysis_list
            JOIN analysis_schedule USING (id) WHERE id=1''').fetchone()
        return revision, json.loads(tickers), json.loads(times)

    def save(self, tickers, times=None):
        encoded = json.dumps(tickers)
        with closing(sqlite3.connect(self.path)) as db, db:
            changed = 0
            if times is not None:
                schedule = json.dumps(times)
                changed = db.execute('UPDATE analysis_schedule SET times=? WHERE id=1 AND times<>?',
                                     (schedule, schedule)).rowcount
            db.execute('UPDATE analysis_list SET revision=revision+1,tickers=? WHERE id=1 AND (tickers<>? OR ?)',
                       (encoded, encoded, changed))
        self.wakeup.set()
        return self.state()

    def request_run(self):
        if not self.enabled:
            raise HTTPException(503, 'Market analysis is unavailable.')
        if self.manual_status != 'running':
            with closing(sqlite3.connect(self.path)) as db:
                revision, tickers, _ = self.configuration(db)
            self.manual_request = revision, tickers, self.clock().astimezone(MARKET_ZONE)
            self.manual_status = 'running'
            self.wakeup.set()
        return self.state()

    async def run_manual(self):
        revision, tickers, slot = self.manual_request
        try:
            report = await self.builder(tickers, slot)
            # Keep the scheduled key distinct even when the request lands exactly on a scheduled cutoff.
            report['slot'] = slot.isoformat(timespec='microseconds')
            report['trigger'] = 'manual'
            if self.models:
                self.prepare_analysis(report)
                await self.models.enrich(report, lambda _report: None)
            self.store_report(report, revision, report['slot'])
            self.manual_status = 'ready'
        except Exception as error:
            self.manual_status = 'failed'
            logging.getLogger(__name__).warning('On-demand market report failed (%s)', type(error).__name__)

    async def run_once(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN')
            revision, tickers, times = self.configuration(db)
            slot, _ = slots(self.clock(), times)
            stamp = slot.isoformat()
            prior = db.execute('SELECT body,attempts FROM market_reports WHERE slot=? AND revision=?',
                               (stamp,revision)).fetchone()
        previous = json.loads(prior[0]) if prior else None

        def checkpoint(report):
            with closing(sqlite3.connect(self.path)) as db, db:
                db.execute('UPDATE market_reports SET body=? WHERE slot=? AND revision=?',
                           (json.dumps(report, allow_nan=False), stamp, revision))

        if self.models and previous and previous.get('analysis', {}).get('status') == 'pending':
            await self.models.enrich(previous, checkpoint)
            return

        if previous:
            missing = (previous['market'] is None or not previous['quote'] or any(
                not row['quote'] or row['status'] == 'unavailable' or 'preview' not in row
                for row in previous['entries']))
            elapsed = (self.clock() - datetime.fromisoformat(previous['generated_at'])).total_seconds()
            if not missing or prior[1] >= 3 or elapsed < 65:
                if self.models and 'analysis' not in previous:
                    self.prepare_analysis(previous)
                    checkpoint(previous)
                    await self.models.enrich(previous, checkpoint)
                return

        report = await self.builder(tickers, slot)
        if previous and not coverage(previous).issubset(coverage(report)):
            # Preserve evidence already published for this slot through a transient outage.
            report = previous
        if self.models and 'analysis' not in report:
            self.prepare_analysis(report)
            prior_analysis = previous.get('analysis', {}) if previous else {}
            if (prior_analysis.get('policy') == POLICY
                    and report['analysis']['evidence'] == prior_analysis.get('evidence')):
                report = previous
            elif previous:
                before = {row['ticker']: row for row in previous['entries']}
                for row in report['entries']:
                    old = before.get(row['ticker'], {})
                    if (old.get('chart_decision', {}).get('status') == 'valid'
                            and old['chart_decision'].get('policy') == POLICY
                            and assessment_evidence(previous, old) == assessment_evidence(report, row)):
                        row['chart_decision'] = old['chart_decision']
        self.store_report(report, revision, stamp)
        if self.models and report.get('analysis', {}).get('status') == 'pending':
            await self.models.enrich(report, checkpoint)

    def store_report(self, report, revision, stamp):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('''INSERT INTO market_reports VALUES (?,?,?,1) ON CONFLICT(slot,revision)
                DO UPDATE SET body=excluded.body,attempts=market_reports.attempts+1''',
                       (stamp, revision, json.dumps(report, allow_nan=False)))

    def saved_report(self, revision, slot):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN')
            row = db.execute('SELECT body FROM market_reports WHERE revision=? AND slot=?',
                             (revision, slot)).fetchone()
            return self.report_with_summaries(db, revision, row)

    @staticmethod
    def report_with_summaries(db, revision, stored):
        if not stored:
            return None
        report = json.loads(stored[0])
        summaries = dict(db.execute('''SELECT ticker, summary FROM market_ticker_summaries
            WHERE revision=? AND slot=? AND generated_at=?''', (revision, report['slot'], report['generated_at'])))
        for row in report['entries']:
            ticker = row['ticker']
            if ticker in summaries and not row.get('summary'):
                if summaries[ticker]:
                    row['summary'] = summaries[ticker]
                else:
                    row['summary_status'] = 'unavailable'
        return report

    async def ticker_summary(self, request):
        report = self.saved_report(request.revision, request.slot)
        if not report or report['generated_at'] != request.generated_at:
            raise HTTPException(409, 'This report has changed. Reopen it and try again.')
        row = next((item for item in report['entries'] if item['ticker'] == request.ticker), None)
        if row is None:
            raise HTTPException(404, 'Ticker unavailable in this report.')
        if row.get('summary'):
            return row['summary']
        if (report.get('analysis') or {}).get('status') == 'pending':
            raise HTTPException(409, 'The agent is still preparing this report.')
        if not self.models or not row.get('preview') or not row.get('preview_closed_at') or row.get('summary_status'):
            return None

        key = (request.revision, request.slot, request.generated_at, request.ticker)
        task = self.summary_tasks.get(key)
        if task is None:
            task = self.summary_tasks[key] = asyncio.create_task(self.generate_ticker_summary(key, report, row))
        return await asyncio.shield(task)

    async def generate_ticker_summary(self, key, report, row):
        try:
            async with self.summary_slots:
                summary = await self.models.summarize_ticker(report, row)
            with closing(sqlite3.connect(self.path)) as db, db:
                db.execute('INSERT INTO market_ticker_summaries VALUES (?,?,?,?,?)', (*key, summary))
            return summary
        finally:
            self.summary_tasks.pop(key, None)

    @staticmethod
    def prepare_analysis(report):
        # Existing reports already store the weekly candles. Resolve their exact
        # exchange close without fetching or replacing the saved price evidence.
        undated = [row for row in report['entries'] if row.get('preview') and not row.get('preview_closed_at')]
        if undated:
            closes = {label: closed.isoformat() for label, _, closed in schedule(date.fromisoformat(report['slot'][:10]))}
            for row in undated:
                row['preview_closed_at'] = closes.get(row['preview'][-1]['time'])
        evidence = {key: value for key, value in report.items() if key != 'generated_at'}
        digest = sha256(json.dumps(evidence, sort_keys=True, allow_nan=False).encode()).hexdigest()
        report['analysis'] = dict(status='pending', evidence=digest, policy=POLICY)

    async def run(self):
        while True:
            self.wakeup.clear()
            delay = 70
            try:
                if self.manual_status == 'running':
                    await self.run_manual()
                await self.run_once()
                with closing(sqlite3.connect(self.path)) as db:
                    _, _, times = self.configuration(db)
                now = self.clock().astimezone(UTC)
                _, upcoming = slots(now, times)
                delay = max(.05, min(delay, (upcoming - now).total_seconds()))
            except Exception as error:
                logging.getLogger(__name__).warning('Scheduled market report failed (%s)', type(error).__name__)
            try:
                await asyncio.wait_for(self.wakeup.wait(), delay)
            except TimeoutError:
                pass


@router.get('')
async def current(request: Request):
    return request.app.state.market_analysis.state()


@router.post('/run', status_code=202)
async def run_now(request: Request):
    return request.app.state.market_analysis.request_run()


@router.post('/ticker-summary')
async def ticker_summary(body: TickerSummaryRequest, request: Request):
    return dict(summary=await request.app.state.market_analysis.ticker_summary(body))


@router.post('/chat')
async def report_chat(body: ReportQuestion, request: Request):
    service = request.app.state.market_analysis
    report = await asyncio.to_thread(service.saved_report, body.revision, body.slot)
    if not report or report['generated_at'] != body.generated_at:
        raise HTTPException(409, 'This report has changed. Reopen it and ask again.')
    if (report.get('analysis') or {}).get('status') == 'pending':
        raise HTTPException(409, 'The agent is still preparing this report.')
    return await answer_question(body, report, request.app.state.classroom_decisions)


@router.put('/tickers')
async def update_tickers(body: Selection, request: Request):
    return request.app.state.market_analysis.save(body.tickers)


@router.put('/settings')
async def update_settings(body: Settings, request: Request):
    return request.app.state.market_analysis.save(body.tickers, body.times)
