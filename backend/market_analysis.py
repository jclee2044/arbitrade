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

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

from backend.chart_commands import (BENCHMARK as RS_BENCHMARK, completed_source, download_report_minutes,
                                    merge_archives, pack_source)
from backend.chart_history import weekly_bars, weekly_preview
from backend.decision_research import completed_bars, schedule
from backend.indicators import sma_values
from backend.market_analysis_chat import ReportQuestion, ReportReference, ReportSpecialistRequest, answer_question, load_chat_report
from backend.report_specialists import ask_specialist
from backend.market_analysis_guidance import POLICY, assessment_evidence
from backend.market_analysis_models import overview_for_display
from backend.market_structure import weekly_setups
from backend.provider_history import MARKET_ZONE
from backend.watchlist_quotes import yahoo_bars
from backend.watchlist_symbols import valid_chart_symbol
from backend.weinstein import GROUPS, MARKET, VERSION, LABELS, analyze, favorable, in_breakout_range, relative_change, trend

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
    schedule_enabled: StrictBool | None = None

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


def active_slots(now, times, enabled_since):
    if enabled_since is None:
        return None, None
    due, upcoming = slots(now, times)
    if enabled_since and due < datetime.fromisoformat(enabled_since):
        due = None
    return due, upcoming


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
    prior_volumes = [bar.get('volume') for bar in bars[-21:-1]]
    mean = fmean(prior_volumes) if len(prior_volumes) == 20 and all(v and v > 0 for v in prior_volumes) else None
    return dict(as_of=sessions[-1][2].isoformat(), close=latest.get('close'), sma50=sma(50), sma200=sma(200),
                prior_20_session_mean_volume=mean,
                volume_vs_prior_20_sessions=volume / mean if mean and volume and volume > 0 else None,
                bar_volume=volume if volume is not None and volume > 0 else None)


def structure_sessions(days, receipt, sessions):
    recent = sessions[-80:]
    last_received = next((index for index in range(len(recent) - 1, -1, -1)
                          if receipt and recent[index][0] in days and receipt >= recent[index][2]), None)
    if last_received is None:
        return []
    return completed_bars(days.values(), receipt, recent[:last_received + 1])


def weekly_evidence(bars):
    if not bars:
        return None
    prior = bars[-13:-1]
    volumes = [bar['volume'] for bar in prior[-4:]]
    mean = fmean(volumes) if len(volumes) == 4 and all(volumes) else None
    last = bars[-1]
    return dict(week=last['date'], close=last['close'], trend=trend(bars), completed_weeks=len(bars),
                sma30=fmean(bar['close'] for bar in bars[-30:]) if len(bars) >= 30 else None,
                prior_12_week_high=max(bar['high'] for bar in prior) if len(prior) == 12 else None,
                prior_12_week_low=min(bar['low'] for bar in prior) if len(prior) == 12 else None,
                bar_volume=last['volume'], prior_4_week_mean_volume=mean,
                volume_vs_prior_4_weeks=last['volume'] / mean if last['volume'] and mean else None)


async def build_report(research, selection, slot, *, clock=lambda: datetime.now(UTC), fetch_bars=yahoo_bars,
                       fetch_minutes=download_report_minutes):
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

    chart_symbols = sorted(set(symbols) | {RS_BENCHMARK})
    async def minutes():
        try:
            return await asyncio.to_thread(fetch_minutes, chart_symbols)
        except Exception as error:
            logging.getLogger(__name__).warning('Report minute archive unavailable (%s)', type(error).__name__)
            return {}

    intraday, histories, minute_rows = await asyncio.gather(prices(), asyncio.gather(*(daily(t) for t in chart_symbols)), minutes())

    def freeze_charts():
        archive = {}
        for ticker, (days, receipt) in zip(chart_symbols, histories):
            daily_rows = completed_source(days.values(), '1d', receipt, int(slot.timestamp()), calendar)
            minute_bars = completed_source(minute_rows.get(ticker, []), '1m', generated, int(slot.timestamp()), calendar)
            archive[ticker] = pack_source({'1d': daily_rows, '1m': minute_bars})
        return archive

    chart_archive = await asyncio.to_thread(freeze_charts)
    weekly, quotes, daily_studies, previews, completed_sessions = {}, {}, {}, {}, {}
    for ticker, (days, receipt) in zip(chart_symbols, histories):
        if ticker == RS_BENCHMARK:
            continue
        weekly[ticker] = weekly_bars(days, receipt, weeks)
        quotes[ticker] = price_reading(days, receipt, session, previous, slot, intraday.get(ticker, []))
        if ticker in sectors:
            daily_studies[ticker] = daily_evidence(days, receipt, complete_sessions)
            completed_sessions[ticker] = structure_sessions(days, receipt, complete_sessions)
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
                            daily_chart=[{k: bar[k] for k in ('date', 'open', 'high', 'low', 'close', 'volume')}
                                         for bar in completed_sessions[ticker][-60:]],
                            entry_in_range=entry_in_range,
                            weekly_setups=weekly_setups(stock, completed_sessions[ticker], quote, complete_sessions[-1][0]),
                            preview_closed_at=week_close, daily_evidence=daily_studies[ticker],
                            weekly_evidence=weekly_studies[ticker], sector_evidence=weekly_studies.get(sector),
                            relative_to_market_pct=relative_change(stock, market),
                            relative_to_sector_pct=relative_change(stock, group), **result))
    order = {'candidate': 0, 'wait': 1, 'incomplete': 2, 'unavailable': 3}
    entries.sort(key=lambda r: (order[r['status']],
                                -r['relative_pct'] if r.get('relative_pct') is not None else math.inf, r['ticker']))
    return dict(slot=slot.isoformat(), generated_at=clock().isoformat(), week=weeks[-1][-1][0],
                session=session[0], market=favorable(trend(market)), benchmark=MARKET, quote=quotes[MARKET],
                entries=entries, chart_archive=chart_archive, rule_version=VERSION, source='Yahoo regular-session bars',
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
        for side, setup in row.get('weekly_setups', {}).items():
            if setup['status'] != 'followup_unavailable':
                fields.add((row['ticker'], 'weekly_setup', side))
            if setup.get('followup_complete'):
                fields.add((row['ticker'], 'complete_followup', side))
        for key, passed in row.get('checks', {}).items():
            if passed is not None:
                fields.add((row['ticker'], key))
    return fields


def strong_long_candidates(report):
    if (report.get('trigger') == 'manual' or report.get('market') is not True
            or report.get('rule_version') != VERSION or report['slot'][:10] != report.get('session')
            or (report.get('analysis') or {}).get('status') not in {'ready', 'partial', 'unavailable'}):
        return []
    return [row for row in report['entries']
            if row.get('status') == 'candidate' and row.get('entry_in_range') is True
            and (row.get('relative_to_sector_pct') or 0) > 0
            and (decision := row.get('chart_decision', {})).get('policy') == POLICY
            and decision.get('status') == 'valid' and decision.get('choice') == 'long']


class MarketAnalysis:
    def __init__(self, path, builder, *, models=None, clock=lambda: datetime.now(UTC), enabled=True, alerts=None):
        self.path, self.builder, self.clock, self.models = path, builder, clock, models
        self.enabled = enabled
        self.alerts = alerts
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
            db.execute('CREATE TABLE IF NOT EXISTS analysis_schedule_state (id INTEGER PRIMARY KEY, enabled_since TEXT)')
            # NULL pauses the schedule. An empty value keeps existing schedules active without a resume cutoff.
            db.execute("INSERT OR IGNORE INTO analysis_schedule_state VALUES (1,'')")
            db.execute('''CREATE TABLE IF NOT EXISTS market_reports (
                slot TEXT, revision INTEGER, body TEXT, attempts INTEGER, PRIMARY KEY(slot,revision))''')
            db.execute('''CREATE TABLE IF NOT EXISTS market_ticker_summaries (
                revision INTEGER, slot TEXT, generated_at TEXT, ticker TEXT, summary TEXT,
                PRIMARY KEY(revision, slot, generated_at, ticker))''')

    def state(self, saved_revision=None, saved_slot=None):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN')
            revision, tickers, times, enabled_since = self.configuration(db)
            due, upcoming = active_slots(self.clock(), times, enabled_since)
            row = db.execute('SELECT body, revision FROM market_reports WHERE revision=? AND slot=?',
                             (saved_revision, saved_slot)).fetchone() if saved_slot else None
            if not row:
                row = db.execute('''SELECT body, revision FROM market_reports WHERE revision=?
                    ORDER BY julianday(slot) DESC, slot DESC LIMIT 1''', (revision,)).fetchone()
            if not row and due is None:
                # A settings edit can open a new revision before it has a report.
                row = db.execute('''SELECT body, revision FROM market_reports
                    ORDER BY julianday(slot) DESC, slot DESC, revision DESC LIMIT 1''').fetchone()
            saved_revision = row[1] if row else revision
            report = self.report_with_summaries(db, saved_revision, row)
        if report:
            report.pop('chart_archive', None)
        for row in (report or {}).get('entries', []):
            row.pop('daily_chart', None)
        if report and (summary := overview_for_display(report)) is not None:
            report.setdefault('analysis', {})['summary'] = summary
        manual_status = self.manual_status if self.manual_request and (
            self.manual_status == 'running' or self.manual_request[0] == revision) else None
        labels = LABELS
        if report and report.get('rule_version') == 'weekly-breakout-v3':
            labels = dict(LABELS, entry_distance='Weekly close no more than 5% above the breakout level')
        return dict(revision=saved_revision, tickers=tickers, times=times, report=report,
                    schedule_enabled=enabled_since is not None, due=due.isoformat() if due else None,
                    next=upcoming.isoformat() if upcoming else None, labels=labels, manual_status=manual_status)

    @staticmethod
    def configuration(db):
        revision, tickers, times, enabled_since = db.execute('''SELECT revision,tickers,times,enabled_since
            FROM analysis_list JOIN analysis_schedule USING (id)
            JOIN analysis_schedule_state USING (id) WHERE id=1''').fetchone()
        return revision, json.loads(tickers), sorted(json.loads(times)), enabled_since

    def save(self, tickers, times=None, schedule_enabled=None):
        encoded = json.dumps(tickers)
        with closing(sqlite3.connect(self.path)) as db, db:
            changed = 0
            if times is not None:
                schedule = json.dumps(times)
                changed = db.execute('UPDATE analysis_schedule SET times=? WHERE id=1 AND times<>?',
                                     (schedule, schedule)).rowcount
            if schedule_enabled is False:
                db.execute('UPDATE analysis_schedule_state SET enabled_since=NULL WHERE id=1')
            elif schedule_enabled is True:
                enabled_since = self.clock().astimezone(UTC).isoformat()
                db.execute('UPDATE analysis_schedule_state SET enabled_since=? WHERE id=1 AND enabled_since IS NULL',
                           (enabled_since,))
            db.execute('UPDATE analysis_list SET revision=revision+1,tickers=? WHERE id=1 AND (tickers<>? OR ?)',
                       (encoded, encoded, changed))
        self.wakeup.set()
        return self.state()

    def request_run(self):
        if not self.enabled:
            raise HTTPException(503, 'Market analysis is unavailable.')
        if self.manual_status != 'running':
            with closing(sqlite3.connect(self.path)) as db:
                revision, tickers, _, _ = self.configuration(db)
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
            return revision, report
        except Exception as error:
            self.manual_status = 'failed'
            logging.getLogger(__name__).warning('On-demand market report failed (%s)', type(error).__name__)

    async def run_once(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN')
            revision, tickers, times, enabled_since = self.configuration(db)
            slot, _ = active_slots(self.clock(), times, enabled_since)
            if slot is None:
                return None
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
            return revision, previous

        if previous:
            missing = (previous['market'] is None or not previous['quote'] or any(
                not row['quote'] or row['status'] == 'unavailable' or 'preview' not in row or any(
                    setup.get('followup_complete') is False for setup in row.get('weekly_setups', {}).values())
                for row in previous['entries']))
            elapsed = (self.clock() - datetime.fromisoformat(previous['generated_at'])).total_seconds()
            if not missing or prior[1] >= 3 or elapsed < 65:
                if self.models and 'analysis' not in previous:
                    self.prepare_analysis(previous)
                    checkpoint(previous)
                    await self.models.enrich(previous, checkpoint)
                return revision, previous

        report = await self.builder(tickers, slot)
        if previous and not coverage(previous).issubset(coverage(report)):
            # Preserve evidence already published for this slot through a transient outage.
            report = previous
        elif previous and previous.get('chart_archive'):
            report['chart_archive'] = await asyncio.to_thread(merge_archives, previous['chart_archive'],
                                                              report.get('chart_archive', {}))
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
                            and old.get('daily_chart') == row.get('daily_chart')
                            and assessment_evidence(previous, old) == assessment_evidence(report, row)):
                        row['chart_decision'] = old['chart_decision']
        self.store_report(report, revision, stamp)
        if self.models and report.get('analysis', {}).get('status') == 'pending':
            await self.models.enrich(report, checkpoint)
        return revision, report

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
                    manual = await self.run_manual()
                    if self.alerts and manual:
                        await asyncio.to_thread(self.alerts.queue_market_summary, *manual, self.clock())
                result = await self.run_once()
                with closing(sqlite3.connect(self.path)) as db:
                    current_revision, _, times, enabled_since = self.configuration(db)
                now = self.clock().astimezone(UTC)
                if self.alerts and result is not None and enabled_since is not None:
                    revision, report = result
                    if revision == current_revision and (
                        not enabled_since or datetime.fromisoformat(report['slot']) >= datetime.fromisoformat(enabled_since)
                    ):
                        await asyncio.to_thread(self.alerts.queue_market_summary, revision, report, now)
                        candidates = strong_long_candidates(report)
                        await asyncio.to_thread(self.alerts.queue_market_alerts, revision, report, candidates, now)
                _, upcoming = active_slots(now, times, enabled_since)
                delay = max(.05, min(delay, (upcoming - now).total_seconds())) if upcoming else None
            except Exception as error:
                logging.getLogger(__name__).warning('Scheduled market report failed (%s)', type(error).__name__)
            try:
                await asyncio.wait_for(self.wakeup.wait(), delay)
            except TimeoutError:
                pass


@router.get('')
async def current(request: Request, revision: int | None = Query(None, ge=1),
                  slot: str | None = Query(None, max_length=40)):
    return request.app.state.market_analysis.state(revision, slot)


@router.post('/run', status_code=202)
async def run_now(request: Request):
    return request.app.state.market_analysis.request_run()


@router.post('/ticker-summary')
async def ticker_summary(body: TickerSummaryRequest, request: Request):
    return dict(summary=await request.app.state.market_analysis.ticker_summary(body))


@router.post('/chat')
async def report_chat(body: ReportQuestion, request: Request):
    service = request.app.state.market_analysis
    report = await asyncio.to_thread(load_chat_report, service, body)
    return await answer_question(body, report, request.app.state.classroom_decisions)


@router.post('/chat/specialist')
async def report_voice_specialist(body: ReportSpecialistRequest, request: Request):
    service = request.app.state.market_analysis
    await asyncio.to_thread(load_chat_report, service, body.report)
    return await ask_specialist(body.name, body.arguments, request.app.state.classroom_decisions)


@router.put('/tickers')
async def update_tickers(body: Selection, request: Request):
    return request.app.state.market_analysis.save(body.tickers)


@router.put('/settings')
async def update_settings(body: Settings, request: Request):
    return request.app.state.market_analysis.save(body.tickers, body.times, body.schedule_enabled)
