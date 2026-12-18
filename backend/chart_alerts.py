"""Per-installation, one-shot alerts on confirmed regular-session closes."""

import asyncio
from bisect import bisect_right
from collections import defaultdict
from contextlib import closing
from datetime import UTC, datetime
from decimal import Decimal
import json
import logging
import os
import re
import sqlite3
from urllib.parse import urlencode

from fastapi import APIRouter, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field, model_validator
from typing import Annotated, Literal

from backend.candles import utc_datetime
from backend.indicators import prepare_candles, validate_settings
from backend.market_analysis_models import session_moves
from backend.retest_alerts import Retest, advance, notice_body
from backend.timeframes import EASTERN, Frame, TIMEFRAMES, sessions_for_chart
from backend.watchlist_symbols import ROSTER, valid_chart_symbol

try:
    from cryptography.hazmat.primitives.asymmetric import ec
    from backend.web_push import WebPush, validate_subscription
except ModuleNotFoundError as error:
    if error.name not in {'cryptography', 'jwt'}:
        raise
    WebPush = None

router = APIRouter(prefix='/api/chart-alerts')
logger = logging.getLogger(__name__)
TICKER_LABELS = {item['symbol']: item.get('label', item['symbol']) for item in ROSTER['market']}
Device = Annotated[str, Header(alias='X-Alert-Device', min_length=36, max_length=36)]


class Rule(BaseModel):
    id: int | None = Field(default=None, gt=0)
    kind: Literal['above', 'below', 'cross']
    price: Decimal | None = Field(default=None, gt=0, max_digits=15, decimal_places=8)
    average: Literal['sma', 'ema'] | None = None
    window: int | None = Field(default=None, ge=1, le=200)
    average_frame: Frame | None = None
    direction: Literal['above', 'below', 'either'] | None = None

    @model_validator(mode='after')
    def valid_settings(self):
        if self.kind == 'cross':
            if not (self.average and self.window and self.direction and self.average_frame in TIMEFRAMES):
                raise ValueError('Choose a moving average and direction')
        elif self.price is None:
            raise ValueError('Enter a positive price')
        return self


class SaveAlerts(BaseModel):
    rules: list[Rule] = Field(max_length=3)
    subscription: dict | None = None


class ArmRetest(BaseModel):
    rule: Retest
    subscription: dict | None = None


class SaveMarketAlerts(BaseModel):
    enabled: bool
    subscription: dict | None = None


# Exclude retired rules during reads and delivery, while retaining their saved records.
SUPPORTED_ALERTS = """(SELECT * FROM chart_alerts
    WHERE frame != '1mo' AND COALESCE(json_extract(settings, '$.average_frame'), '') != '1mo')"""


def alert_payload(symbol, frame, rule, direction, identifier):
    title = TICKER_LABELS.get(symbol, symbol)
    if rule.kind == 'cross':
        label = {'1d': '1D', '1w': '1W'}.get(rule.average_frame, rule.average_frame)
        body = f'Crossed {direction} {rule.average.upper()} {rule.window} ({label}) at close.'
    else:
        price = format(rule.price, ',f')
        dollars, _, cents = price.partition('.')
        body = f'Closed {direction} ${dollars}.{cents.rstrip("0").ljust(2, "0")}'
    return dict(title=title, body=body, tag=f'chart-alert-{identifier}',
                url='/?' + urlencode({'chart-alert': symbol, 'interval': frame}))


def market_summary_payload(revision, report):
    change = (report.get('quote') or {}).get('change_pct')
    if change is None:
        benchmark = 'SPY’s session move was unavailable.'
    elif change == 0:
        benchmark = 'SPY was flat.'
    else:
        direction = 'rose' if change > 0 else 'fell'
        benchmark = f'SPY {direction} {abs(change):.2f}%.'
    moves = session_moves(report)
    if moves['up'] or moves['down']:
        breadth = f'{moves["up"]} rose and {moves["down"]} fell on the watchlist.'
    elif moves['flat']:
        breadth = 'All quoted watchlist tickers were flat.'
    else:
        breadth = 'Watchlist moves were unavailable.'
    query = urlencode({'market-alert': 'summary', 'revision': revision, 'slot': report['slot']})
    return dict(title='Market Analysis', body=f'{benchmark} {breadth}', tag=f'market-summary-{report["slot"]}', url='/?' + query)


def market_notification_tables(summary):
    if summary:
        return 'market_summary_preferences', 'market_summary_deliveries'
    return 'market_alert_preferences', 'market_alert_deliveries'


def regular_bars(snapshot):
    return [(bar, status) for bar, status in zip(snapshot['candles'], snapshot['coverage'])
            if status['ended'] and status.get('session_phase', 'regular') == 'regular']


def adjacent(previous, current, frame):
    end, start = utc_datetime(previous['interval_end']), utc_datetime(current['timestamp'])
    if end == start:
        return True
    if end > start:
        return False
    sessions = sessions_for_chart('NASDAQ', frame, end.astimezone(EASTERN).date(), start.astimezone(EASTERN).date())
    past = next((s for s in sessions if s.closed == end), None)
    following = next((s for s in sessions if s.opened >= end), None)
    return past is not None and following is not None and following.opened == start


class AlertMarket:
    def __init__(self, feed, now):
        self.feed = feed
        self.now = now
        self.snapshots = {}
        self.averages = {}
        self.average_sources = {}

    def snapshot(self, frame):
        if frame not in self.snapshots:
            self.snapshots[frame] = self.feed.snapshot(frame, as_of=self.now)
        return self.snapshots[frame]

    def average_source(self, frame):
        if frame not in self.average_sources:
            snapshot = self.snapshot(frame)
            completed = [pair for pair in regular_bars(snapshot) if pair[1]['complete']]
            bars, statuses = zip(*completed) if completed else ((), ())
            history = getattr(self.feed, 'history', None)
            if frame == '1d' and history:
                calculate = history.daily_averages(dict(snapshot, candles=bars, coverage=statuses))
            else:
                calculate = prepare_candles(bars, statuses).rows
            self.average_sources[frame] = [status['interval_end'] for status in statuses], calculate
        return self.average_sources[frame]

    def average(self, rule):
        frame = rule.average_frame
        key = frame, rule.average, rule.window
        if key not in self.averages:
            ends, calculate = self.average_source(frame)
            rows = calculate(rule.average, validate_settings(rule.average, {'window': rule.window}))
            values = [row['value'] for row in rows]
            self.averages[key] = ends, values
        return self.averages[key]

    def trigger(self, frame, rule, armed_at):
        bars = regular_bars(self.snapshot(frame))
        if len(bars) < 2 or utc_datetime(bars[-1][1]['interval_end']).timestamp() <= armed_at:
            return None
        if rule.kind == 'cross':
            ends, averages = self.average(rule)

        def level(bar):
            if rule.kind != 'cross':
                return rule.price
            index = bisect_right(ends, bar['interval_end']) - 1
            return Decimal(str(averages[index])) if index >= 0 and averages[index] is not None else None

        first_candidate = len(bars) - 1
        while first_candidate > 1 and utc_datetime(bars[first_candidate - 1][1]['interval_end']).timestamp() > armed_at:
            first_candidate -= 1
        for index in range(first_candidate, len(bars)):
            current, status = bars[index]
            end = status['interval_end']
            if utc_datetime(end).timestamp() <= armed_at or not status['complete']:
                continue
            previous, before = bars[index - 1]
            if not before['complete'] or not adjacent(before, status, frame):
                continue
            a, b = level(before), level(status)
            if a is None or b is None:
                continue
            first = Decimal(str(previous['close'])) - a
            last = Decimal(str(current['close'])) - b
            direction = 'above' if first <= 0 < last else 'below' if first >= 0 > last else None
            wanted = rule.direction if rule.kind == 'cross' else rule.kind
            if direction and wanted in (direction, 'either'):
                return end, direction
        return None


class ChartAlerts:
    @classmethod
    def if_available(cls, config_path):
        if WebPush is not None:
            return cls(config_path)
        return None

    def __init__(self, config_path):
        self.path = config_path.with_suffix('.alerts.sqlite3')
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        os.close(fd)
        with self.connection() as connection, connection:
            connection.executescript("""
                CREATE TABLE IF NOT EXISTS push_identity (id INTEGER PRIMARY KEY CHECK (id=1), private BLOB NOT NULL);
                CREATE TABLE IF NOT EXISTS alert_devices (
                    device TEXT PRIMARY KEY, endpoint TEXT UNIQUE, subscription TEXT
                );
                CREATE TABLE IF NOT EXISTS chart_alerts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    device TEXT NOT NULL REFERENCES alert_devices(device) ON DELETE CASCADE,
                    symbol TEXT NOT NULL, frame TEXT NOT NULL, kind TEXT NOT NULL, settings TEXT NOT NULL,
                    armed REAL NOT NULL, fired TEXT, payload TEXT, retry REAL,
                    UNIQUE(device, symbol, frame, kind)
                );
                CREATE TABLE IF NOT EXISTS market_alert_preferences (
                    device TEXT PRIMARY KEY REFERENCES alert_devices(device) ON DELETE CASCADE, armed REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS market_alert_deliveries (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL REFERENCES alert_devices(device) ON DELETE CASCADE,
                    ticker TEXT NOT NULL, week TEXT NOT NULL, cutoff REAL NOT NULL, payload TEXT, retry REAL,
                    UNIQUE(device, ticker, week)
                );
                CREATE TABLE IF NOT EXISTS market_summary_preferences (
                    device TEXT PRIMARY KEY REFERENCES alert_devices(device) ON DELETE CASCADE, armed REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS market_summary_deliveries (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL REFERENCES alert_devices(device) ON DELETE CASCADE,
                    report TEXT NOT NULL, cutoff REAL NOT NULL, payload TEXT, retry REAL, UNIQUE(device, report)
                );
            """)
            connection.execute('BEGIN IMMEDIATE')
            if 'progress' not in {row['name'] for row in connection.execute('PRAGMA table_info(chart_alerts)')}:
                connection.execute('ALTER TABLE chart_alerts ADD COLUMN progress TEXT')
            row = connection.execute('SELECT private FROM push_identity WHERE id=1').fetchone()
            if row is None:
                private = ec.generate_private_key(ec.SECP256R1())
                value = private.private_numbers().private_value.to_bytes(32)
                connection.execute('INSERT INTO push_identity VALUES (1, ?)', (value,))
            else:
                private = ec.derive_private_key(int.from_bytes(row['private']), ec.SECP256R1())
        self.push = WebPush(private, os.environ.get('ARBITRADE_PUSH_SUBJECT'))

    def connection(self):
        connection = sqlite3.connect(self.path)
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA foreign_keys=ON')
        return closing(connection)

    def read(self, device, symbol, frame):
        with self.connection() as connection:
            rows = connection.execute(f'SELECT id, frame, kind, settings, fired, progress, d.subscription IS NOT NULL AS connected '
                                      f'FROM {SUPPORTED_ALERTS} JOIN alert_devices d USING(device) WHERE device=? AND symbol=? ORDER BY id',
                                      (device, symbol)).fetchall()
        active = {row['frame'] for row in rows if row['fired'] is None and row['connected']}
        custom = [dict(id=row['id'], kind='retest', rule=json.loads(row['settings']),
                       connected=bool(row['connected']), **json.loads(row['progress']))
                  for row in rows if row['frame'] == frame and row['progress'] is not None]
        return dict(public_key=self.push.public_key, custom_rules=custom,
                    active_frames=[interval for interval in TIMEFRAMES if interval in active],
                    rules=[dict(json.loads(row['settings']), id=row['id'], fired=bool(row['fired']))
                           for row in rows if row['frame'] == frame and row['progress'] is None])

    def save(self, device, symbol, frame, request, now):
        subscription = validate_subscription(request.subscription) if request.subscription is not None else None
        kinds = {rule.kind for rule in request.rules}
        if len(kinds) != len(request.rules):
            raise ValueError('Each alert condition can be selected once')
        with self.connection() as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            if subscription:
                self.save_device(connection, device, subscription)
            existing = connection.execute('SELECT subscription FROM alert_devices WHERE device=?', (device,)).fetchone()
            if request.rules and (not existing or existing['subscription'] is None):
                raise ValueError('Enable notifications on this device to save alerts')
            rows = connection.execute("""SELECT id, kind, settings, fired FROM chart_alerts
                WHERE device=? AND symbol=? AND frame=? AND progress IS NULL""", (device, symbol, frame))
            old = {row['kind']: row for row in rows}
            for kind in old.keys() - kinds:
                connection.execute('DELETE FROM chart_alerts WHERE id=?', (old[kind]['id'],))
            for rule in request.rules:
                settings = rule.model_dump_json(exclude={'id'}, exclude_none=True)
                row = old.get(rule.kind)
                if row and row['settings'] == settings and (row['fired'] is None or row['id'] == rule.id):
                    continue
                if row:
                    connection.execute('DELETE FROM chart_alerts WHERE id=?', (row['id'],))
                connection.execute('INSERT INTO chart_alerts (device,symbol,frame,kind,settings,armed) VALUES (?,?,?,?,?,?)',
                                   (device, symbol, frame, rule.kind, settings, now.timestamp()))
            self.check_capacity(connection)
        return self.read(device, symbol, frame)

    @staticmethod
    def check_capacity(connection):
        count = connection.execute(f'SELECT COUNT(DISTINCT symbol) FROM {SUPPORTED_ALERTS} WHERE fired IS NULL').fetchone()[0]
        if count > 24:
            raise ValueError('The server is already monitoring 24 tickers')

    def arm_retest(self, device, symbol, frame, request, now):
        rule = request.rule
        with self.connection() as db, db:
            db.execute('BEGIN IMMEDIATE')
            if request.subscription is not None:
                self.save_device(db, device, validate_subscription(request.subscription))
            if not db.execute('SELECT 1 FROM alert_devices WHERE device=? AND subscription IS NOT NULL',
                              (device,)).fetchone():
                raise ValueError('Enable notifications on this device to start watching')
            # The original schema has a unique slot per device, symbol, frame and kind.
            # Canonical decimal levels give each distinct custom rule an idempotent slot.
            slot = 'retest:' + ':'.join(format(level.normalize(), 'f') for level in (rule.lower, rule.upper, rule.floor))
            if (rule.trigger, rule.volume_policy) != ('reclaim', 'lighter_prior'):
                slot += ':' + rule.trigger + ':' + rule.volume_policy
            db.execute("""INSERT INTO chart_alerts(device,symbol,frame,kind,settings,armed,progress)
                VALUES (?,?,?,?,?,?,?) ON CONFLICT(device,symbol,frame,kind) DO NOTHING""",
                       (device, symbol, frame, slot, rule.model_dump_json(exclude_defaults=True), now.timestamp(),
                        json.dumps(dict(phase='watching'))))
            self.check_capacity(db)
        return self.read(device, symbol, frame)

    def remove_retest(self, device, symbol, frame, identifier):
        with self.connection() as db, db:
            db.execute("""DELETE FROM chart_alerts WHERE device=? AND symbol=? AND frame=?
                AND id=? AND progress IS NOT NULL""", (device, symbol, frame, identifier))
        return self.read(device, symbol, frame)

    @staticmethod
    def save_device(connection, device, subscription):
        endpoint = subscription['endpoint']
        connection.execute('DELETE FROM alert_devices WHERE endpoint=? AND device<>?', (endpoint, device))
        connection.execute('''INSERT INTO alert_devices VALUES (?, ?, ?) ON CONFLICT(device) DO UPDATE
                           SET endpoint=excluded.endpoint, subscription=excluded.subscription''',
                           (device, endpoint, json.dumps(subscription)))

    def market_preference(self, device, *, summary=False):
        preferences, _ = market_notification_tables(summary)
        with self.connection() as db:
            enabled = db.execute(f'''SELECT 1 FROM {preferences} JOIN alert_devices USING(device)
                WHERE device=? AND subscription IS NOT NULL''', (device,)).fetchone()
        return dict(enabled=bool(enabled), public_key=self.push.public_key)

    def save_market_preference(self, device, settings, now, *, summary=False):
        preferences, deliveries = market_notification_tables(summary)
        with self.connection() as db, db:
            db.execute('BEGIN IMMEDIATE')
            if settings.enabled:
                if settings.subscription is not None:
                    self.save_device(db, device, validate_subscription(settings.subscription))
                if not db.execute('SELECT 1 FROM alert_devices WHERE device=? AND subscription IS NOT NULL',
                                  (device,)).fetchone():
                    raise ValueError('Enable notifications on this device to receive Market Analysis alerts')
                db.execute(f'INSERT OR IGNORE INTO {preferences} VALUES (?, ?)', (device, now.timestamp()))
            else:
                db.execute(f'DELETE FROM {preferences} WHERE device=?', (device,))
                db.execute(f'DELETE FROM {deliveries} WHERE device=? AND retry IS NOT NULL', (device,))
        return self.market_preference(device, summary=summary)

    def queue_market_summary(self, revision, report, now):
        cutoff = datetime.fromisoformat(report['slot']).timestamp()
        if not 0 <= now.timestamp() - cutoff < 3600 or (report.get('analysis') or {}).get('status') == 'pending':
            return
        with self.connection() as db, db:
            db.execute('''INSERT OR IGNORE INTO market_summary_deliveries (device,report,cutoff,payload,retry)
                SELECT device,?,?,?,? FROM market_summary_preferences JOIN alert_devices USING(device)
                WHERE armed<=? AND subscription IS NOT NULL''',
                       (report['slot'], cutoff, json.dumps(market_summary_payload(revision, report)), now.timestamp(), cutoff))

    def queue_market_alerts(self, revision, report, candidates, now):
        if not candidates:
            return
        cutoff = datetime.fromisoformat(report['slot']).timestamp()
        if not 0 <= now.timestamp() - cutoff < 3600:
            return
        with self.connection() as db, db:
            for row in candidates:
                ticker, week = row['ticker'], row['week']
                query = urlencode({'market-alert': ticker, 'revision': revision, 'slot': report['slot']})
                setup = row.get('weekly_setups', {}).get('long', {})
                body = 'Market, sector, relative strength and breakout volume confirmed. Price is in range.'
                if setup.get('status') in ('confirmed', 'retested') and setup.get('entry') == 'in_range':
                    week = setup['observed_on']
                    label = {'initial': 'Initial breakout', 'continuation': 'Stage 2 continuation'}.get(setup['family'], 'Weekly breakout')
                    body = f"{label} · Pivot ${setup['pivot']:,.2f} · Invalidation ${setup['invalidation']:,.2f}."
                payload = dict(title=f'{ticker} · Strong long setup',
                               body=body,
                               tag=f'market-alert-{ticker}-{week}', url='/?' + query)
                db.execute('''INSERT OR IGNORE INTO market_alert_deliveries (device,ticker,week,cutoff,payload,retry)
                    SELECT device,?,?,?,?,? FROM market_alert_preferences JOIN alert_devices USING(device)
                    WHERE armed<? AND subscription IS NOT NULL''',
                           (ticker, week, cutoff, json.dumps(payload), now.timestamp(), cutoff))

    def armed(self):
        with self.connection() as connection:
            return connection.execute(f'''SELECT a.* FROM {SUPPORTED_ALERTS} a JOIN alert_devices d USING(device)
                WHERE a.fired IS NULL AND d.subscription IS NOT NULL ORDER BY a.id''').fetchall()

    def evaluate(self, feed, rows, now):
        market = AlertMarket(feed, now)
        for row in rows:
            if row['progress'] is not None:
                self.evaluate_retest(market, row, now)
                continue
            rule = Rule.model_validate_json(row['settings'])
            trigger = market.trigger(row['frame'], rule, row['armed'])
            if trigger is None:
                continue
            ended, direction = trigger
            payload = alert_payload(row['symbol'], row['frame'], rule, direction, row['id'])
            with self.connection() as connection, connection:
                connection.execute('UPDATE chart_alerts SET fired=?, payload=?, retry=? WHERE id=? AND fired IS NULL',
                                   (ended, json.dumps(payload), now.timestamp(), row['id']))

    def evaluate_retest(self, market, row, now):
        rule = Retest.model_validate_json(row['settings'])
        frame = row['frame']
        state = json.loads(row['progress'])
        updated = advance(rule, state, regular_bars(market.snapshot(frame)), frame, row['armed'], adjacent)
        if updated == state:
            return
        phase = updated['phase']
        ended = updated['last'] if phase in ('invalidated', 'confirmed') else None
        payload = None
        if phase == 'confirmed':
            label = 'Retest zone held' if rule.trigger == 'zone_hold' else 'Retest confirmed'
            payload = json.dumps(dict(title=f"{row['symbol']} · {label}", body=notice_body(rule, updated, frame),
                tag=f"chart-alert-{row['id']}", url='/?' + urlencode({'chart-alert': row['symbol'], 'interval': frame})))
        with self.connection() as db, db:
            db.execute("""UPDATE chart_alerts SET fired=?, progress=?, payload=?, retry=?
                WHERE id=? AND progress=? AND fired IS NULL""",
                       (ended, json.dumps(updated), payload, now.timestamp() if payload else None,
                        row['id'], row['progress']))

    def deliver(self, now):
        with self.connection() as connection:
            rows = connection.execute(f'''SELECT a.id, a.device, a.payload, a.fired, d.subscription FROM {SUPPORTED_ALERTS} a
                JOIN alert_devices d USING(device) WHERE a.retry<=? ORDER BY a.retry LIMIT 12''', (now.timestamp(),)).fetchall()
        for row in rows:
            subscription = row['subscription']
            status = 0
            if subscription is None or now.timestamp() - utc_datetime(row['fired']).timestamp() > 86400:
                status = 410 if subscription is None else 422
            else:
                try:
                    status = self.push.send(json.loads(subscription), json.loads(row['payload']))
                except OSError as error:
                    logger.warning('Chart push will retry: %s', type(error).__name__)
            with self.connection() as connection, connection:
                if status in (404, 410):
                    connection.execute('UPDATE alert_devices SET subscription=NULL,endpoint=NULL WHERE device=? AND subscription IS ?',
                                       (row['device'], subscription))
                if 200 <= status < 300 or status in (404, 410, 422):
                    connection.execute('UPDATE chart_alerts SET retry=NULL,payload=NULL WHERE id=?', (row['id'],))
                else:
                    connection.execute('UPDATE chart_alerts SET retry=? WHERE id=?', (now.timestamp() + 60, row['id']))
                    if status:
                        logger.warning('Chart push returned HTTP %d', status)

    def deliver_market(self, now):
        for summary in (False, True):
            self.deliver_market_notifications(now, *market_notification_tables(summary))

    def deliver_market_notifications(self, now, preferences, deliveries):
        stamp = now.timestamp()
        with self.connection() as db, db:
            db.execute(f'DELETE FROM {deliveries} WHERE retry IS NOT NULL AND cutoff<=?', (stamp - 3600,))
            rows = db.execute(f'''SELECT a.*, d.subscription FROM {deliveries} a
                JOIN {preferences} USING(device) JOIN alert_devices d USING(device)
                WHERE a.retry<=? ORDER BY a.retry, a.id LIMIT 12''', (stamp,)).fetchall()
        for row in rows:
            subscription = row['subscription']
            if subscription is None:
                continue
            try:
                status = self.push.send(json.loads(subscription), json.loads(row['payload']))
            except OSError as error:
                logger.warning('Market Analysis push will retry: %s', type(error).__name__)
                status = 0
            with self.connection() as db, db:
                if status in (404, 410):
                    expired = db.execute('UPDATE alert_devices SET subscription=NULL,endpoint=NULL WHERE device=? AND subscription=?',
                                         (row['device'], subscription)).rowcount
                    if expired:
                        for kind in (False, True):
                            device_preferences, device_deliveries = market_notification_tables(kind)
                            db.execute(f'DELETE FROM {device_preferences} WHERE device=?', (row['device'],))
                            db.execute(f'DELETE FROM {device_deliveries} WHERE device=? AND retry IS NOT NULL', (row['device'],))
                if 200 <= status < 300:
                    db.execute(f'UPDATE {deliveries} SET payload=NULL,retry=NULL WHERE id=?', (row['id'],))
                elif status in (404, 410, 422):
                    db.execute(f'DELETE FROM {deliveries} WHERE id=?', (row['id'],))
                else:
                    db.execute(f'UPDATE {deliveries} SET retry=? WHERE id=?', (stamp + 60, row['id']))

    async def run(self, subscriptions):
        feeds = {}
        try:
            while True:
                now = datetime.now(UTC)
                try:
                    grouped = defaultdict(list)
                    for row in await asyncio.to_thread(self.armed):
                        grouped[row['symbol']].append(row)
                    for symbol in feeds.keys() - grouped.keys():
                        await subscriptions.close_chart(symbol)
                        del feeds[symbol]
                    for symbol, rows in grouped.items():
                        try:
                            if symbol not in feeds:
                                feeds[symbol] = await subscriptions.open_chart(symbol)
                            await asyncio.to_thread(self.evaluate, feeds[symbol], rows, now)
                        except (OSError, sqlite3.Error, ValueError, RuntimeError) as error:
                            logger.warning('Chart alert data will retry: %s', type(error).__name__)
                    await asyncio.to_thread(self.deliver, now)
                    await asyncio.to_thread(self.deliver_market, now)
                except (OSError, sqlite3.Error) as error:
                    logger.warning('Chart alerts will retry: %s', type(error).__name__)
                await asyncio.sleep(20)
        finally:
            for symbol in feeds:
                await subscriptions.close_chart(symbol)


def alert_service(request, device):
    if not re.fullmatch(r'[a-f0-9-]{36}', device):
        raise HTTPException(422, 'Invalid notification device')
    alerts = request.app.state.chart_alerts
    if alerts is None:
        raise HTTPException(503, 'Web Push is unavailable on this server')
    return alerts


def alert_route(request, device, symbol, frame):
    if not (valid_chart_symbol(symbol) and frame in TIMEFRAMES):
        raise HTTPException(422, 'Invalid chart selection')
    return alert_service(request, device)


@router.get('/market-analysis')
def read_market_alerts(request: Request, response: Response, device: Device):
    response.headers['Cache-Control'] = 'no-store'
    return alert_service(request, device).market_preference(device)


@router.put('/market-analysis')
def save_market_alerts(request: Request, response: Response, device: Device, settings: SaveMarketAlerts):
    response.headers['Cache-Control'] = 'no-store'
    try:
        return alert_service(request, device).save_market_preference(device, settings, datetime.now(UTC))
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@router.get('/market-analysis/summary')
def read_market_summary_notifications(request: Request, response: Response, device: Device):
    response.headers['Cache-Control'] = 'no-store'
    return alert_service(request, device).market_preference(device, summary=True)


@router.put('/market-analysis/summary')
def save_market_summary_notifications(request: Request, response: Response, device: Device, settings: SaveMarketAlerts):
    response.headers['Cache-Control'] = 'no-store'
    try:
        return alert_service(request, device).save_market_preference(device, settings, datetime.now(UTC), summary=True)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@router.get('/{symbol}/{frame}')
def read_alerts(request: Request, response: Response, device: Device, symbol: str, frame: str):
    response.headers['Cache-Control'] = 'no-store'
    return alert_route(request, device, symbol, frame).read(device, symbol, frame)


@router.put('/{symbol}/{frame}')
def save_alerts(request: Request, response: Response, device: Device, symbol: str, frame: str, settings: SaveAlerts):
    response.headers['Cache-Control'] = 'no-store'
    alerts = alert_route(request, device, symbol, frame)
    try:
        return alerts.save(device, symbol, frame, settings, datetime.now(UTC))
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@router.put('/{symbol}/{frame}/retest')
def arm_retest(request: Request, response: Response, device: Device, symbol: str, frame: str, settings: ArmRetest):
    response.headers['Cache-Control'] = 'no-store'
    try:
        return alert_route(request, device, symbol, frame).arm_retest(device, symbol, frame, settings, datetime.now(UTC))
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@router.delete('/{symbol}/{frame}/retest/{identifier}')
def remove_retest(request: Request, response: Response, device: Device, symbol: str, frame: str, identifier: int):
    response.headers['Cache-Control'] = 'no-store'
    return alert_route(request, device, symbol, frame).remove_retest(device, symbol, frame, identifier)
