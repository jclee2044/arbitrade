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
from backend.indicators import indicator_rows
from backend.timeframes import EASTERN, TIMEFRAMES, sessions_for_chart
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
    average_frame: str | None = None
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


def alert_payload(symbol, frame, rule, direction, identifier):
    title = TICKER_LABELS.get(symbol, symbol)
    if rule.kind == 'cross':
        label = {'1d': '1D', '1w': '1W', '1mo': '1M'}.get(rule.average_frame, rule.average_frame)
        body = f'Crossed {direction} {rule.average.upper()} {rule.window} ({label}) at close.'
    else:
        price = format(rule.price, ',f')
        dollars, _, cents = price.partition('.')
        body = f'Closed {direction} ${dollars}.{cents.rstrip("0").ljust(2, "0")}'
    return dict(title=title, body=body, tag=f'chart-alert-{identifier}',
                url='/?' + urlencode({'chart-alert': symbol, 'interval': frame}))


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

    def snapshot(self, frame):
        if frame not in self.snapshots:
            self.snapshots[frame] = self.feed.snapshot(frame, as_of=self.now)
        return self.snapshots[frame]

    def average(self, rule):
        frame = rule.average_frame
        key = frame, rule.average, rule.window
        if key not in self.averages:
            snapshot = self.snapshot(frame)
            completed = [pair for pair in regular_bars(snapshot) if pair[1]['complete']]
            bars, statuses = zip(*completed) if completed else ((), ())
            settings = {'window': rule.window}
            history = getattr(self.feed, 'history', None)
            if frame == '1d' and history:
                rows = history.daily_average(dict(snapshot, candles=bars, coverage=statuses), rule.average, settings)
            else:
                rows = indicator_rows(rule.average, bars, statuses, settings)
            ends = [status['interval_end'] for status in statuses]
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
            """)
            connection.execute('BEGIN IMMEDIATE')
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
            rows = connection.execute('SELECT id, frame, settings, fired FROM chart_alerts WHERE device=? AND symbol=?',
                                      (device, symbol)).fetchall()
        active = {row['frame'] for row in rows if row['fired'] is None}
        return dict(public_key=self.push.public_key,
                    active_frames=[interval for interval in TIMEFRAMES if interval in active],
                    rules=[dict(json.loads(row['settings']), id=row['id'], fired=bool(row['fired']))
                           for row in rows if row['frame'] == frame])

    def save(self, device, symbol, frame, request, now):
        subscription = validate_subscription(request.subscription) if request.subscription is not None else None
        kinds = {rule.kind for rule in request.rules}
        if len(kinds) != len(request.rules):
            raise ValueError('Each alert condition can be selected once')
        with self.connection() as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            if subscription:
                endpoint = subscription['endpoint']
                connection.execute('DELETE FROM alert_devices WHERE endpoint=? AND device<>?', (endpoint, device))
                connection.execute('''INSERT INTO alert_devices VALUES (?, ?, ?) ON CONFLICT(device) DO UPDATE
                                   SET endpoint=excluded.endpoint, subscription=excluded.subscription''',
                                   (device, endpoint, json.dumps(subscription)))
            existing = connection.execute('SELECT subscription FROM alert_devices WHERE device=?', (device,)).fetchone()
            if request.rules and (not existing or existing['subscription'] is None):
                raise ValueError('Enable notifications on this device to save alerts')
            rows = connection.execute('SELECT id, kind, settings, fired FROM chart_alerts WHERE device=? AND symbol=? AND frame=?',
                                      (device, symbol, frame))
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
            count = connection.execute('SELECT COUNT(DISTINCT symbol) FROM chart_alerts WHERE fired IS NULL').fetchone()[0]
            if count > 24:
                raise ValueError('The server is already monitoring 24 tickers')
        return self.read(device, symbol, frame)

    def armed(self):
        with self.connection() as connection:
            return connection.execute('''SELECT a.* FROM chart_alerts a JOIN alert_devices d USING(device)
                WHERE a.fired IS NULL AND d.subscription IS NOT NULL ORDER BY a.id''').fetchall()

    def evaluate(self, feed, rows, now):
        market = AlertMarket(feed, now)
        for row in rows:
            rule = Rule.model_validate_json(row['settings'])
            trigger = market.trigger(row['frame'], rule, row['armed'])
            if trigger is None:
                continue
            ended, direction = trigger
            payload = alert_payload(row['symbol'], row['frame'], rule, direction, row['id'])
            with self.connection() as connection, connection:
                connection.execute('UPDATE chart_alerts SET fired=?, payload=?, retry=? WHERE id=? AND fired IS NULL',
                                   (ended, json.dumps(payload), now.timestamp(), row['id']))

    def deliver(self, now):
        with self.connection() as connection:
            rows = connection.execute('''SELECT a.id, a.device, a.payload, a.fired, d.subscription FROM chart_alerts a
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
                except (OSError, sqlite3.Error) as error:
                    logger.warning('Chart alerts will retry: %s', type(error).__name__)
                await asyncio.sleep(20)
        finally:
            for symbol in feeds:
                await subscriptions.close_chart(symbol)


def alert_route(request, device, symbol, frame):
    if not (re.fullmatch(r'[a-f0-9-]{36}', device) and valid_chart_symbol(symbol) and frame in TIMEFRAMES):
        raise HTTPException(422, 'Invalid chart selection')
    alerts = request.app.state.chart_alerts
    if alerts is None:
        raise HTTPException(503, 'Web Push is unavailable on this server')
    return alerts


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
