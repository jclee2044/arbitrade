"""Exercise the production watchlist ASGI routes with in-memory clocks and downloads."""
import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch
from urllib.parse import urlencode

from fastapi import FastAPI
from backend.watchlist_quotes import BAR, WatchlistQuotes, recent_sessions, router
from backend.watchlist_stream import WatchlistStream


class Socket:
    def __init__(self, app, symbols, pause=False):
        self.inbound = asyncio.Queue()
        self.outbound = asyncio.Queue()
        self.gate = asyncio.Event()
        self.blocked = asyncio.Event()
        self.pause = pause
        self.epoch = None
        self.version = None
        self.rows = {}
        self.inbound.put_nowait({'type': 'websocket.connect'})
        self.task = asyncio.create_task(app(dict(type='websocket', path='/api/watchlist/stream',
            scheme='ws', headers=[], query_string=urlencode(dict(symbols=symbols)).encode()),
            self.inbound.get, self.send))

    async def send(self, message):
        if self.pause and message['type'] == 'websocket.send':
            self.blocked.set()
            await self.gate.wait()
        await self.outbound.put(message)

    async def next(self):
        message = await asyncio.wait_for(self.outbound.get(), 3)
        if message['type'] == 'websocket.accept':
            return await self.next()
        if message['type'] == 'websocket.close':
            return message
        packet = json.loads(message['text'])
        if self.epoch is None:
            assert packet['type'] == 'snapshot' and packet['version'] == 0
            self.epoch = packet['epoch']
        else:
            assert self.epoch == packet['epoch']
            assert packet['version'] == self.version + int(packet['type'] == 'delta')
        self.version = packet['version']
        self.rows.update(packet.get('quotes', {}))
        return packet

    async def until(self, matches):
        async with asyncio.timeout(4):
            while True:
                packet = await self.next()
                if matches(packet):
                    return packet

    async def close(self):
        self.gate.set()
        self.inbound.put_nowait({'type': 'websocket.disconnect', 'code': 1000})
        await asyncio.wait_for(self.task, 3)


class WatchlistSocketTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.now = datetime(2026, 11, 27, 15, 0, tzinfo=UTC)
        self.sessions = recent_sessions(self.now)
        self.current = self.sessions[-1]
        self.service = WatchlistQuotes(clock=lambda: self.now, downloader=lambda *_: {})
        self.addCleanup(self.service.stop)
        self.app = FastAPI()
        self.app.include_router(router)
        self.app.state.watchlist_quotes = self.service

    def socket(self, symbols, pause=False):
        ws = Socket(self.app, symbols, pause)
        self.addAsyncCleanup(ws.close)
        return ws

    def tick(self, symbol='AMD', volume=10, price=100):
        self.service.accept_tick(dict(id=symbol, price=price, time=int(self.now.timestamp()*1000), day_volume=volume))

    async def http(self, symbols):
        q = asyncio.Queue()
        async def receive():
            return dict(type='http.request', body=b'', more_body=False)
        await self.app(dict(type='http', method='GET', path='/api/watchlist/quotes', scheme='http',
                            headers=[], query_string=urlencode(dict(symbols=symbols)).encode()),
                       receive, q.put)
        status = await q.get()
        body = await q.get()
        return status['status'], json.loads(body['body'])

    async def test_atomic_handoff_burst_isolation_and_reconnect(self):
        first = self.socket('AMD,ANT', True)
        await asyncio.wait_for(first.blocked.wait(), 2)
        other = self.socket('AAPL')
        await other.until(lambda p: p.get('status') == 'unavailable')
        self.tick()
        for volume in range(11, 301):
            self.tick(volume=volume, price=999)
        first.gate.set()
        self.assertEqual((await first.next())['quotes']['ANT']['freshness'], 'unknown')
        delta = await first.until(lambda p: first.rows['AMD']['volume'] == 300)
        self.assertEqual(set(delta['quotes']), {'AMD'})
        self.assertEqual((first.rows['AMD']['price'], first.rows['AMD']['freshness']), (100, 'current'))
        self.assertTrue(other.outbound.empty())
        self.assertEqual((await self.http('AMD,ANT'))[1]['quotes'], {'AMD': first.rows['AMD']})
        await first.close()
        self.assertEqual(len(self.service.viewers), 1)
        restarted = self.socket('AMD')
        self.assertEqual((await restarted.next())['quotes']['AMD'], first.rows['AMD'])
        self.assertNotEqual(first.epoch, restarted.epoch)
        custom = self.socket('LAES')
        await custom.until(lambda p: p.get('status') == 'unavailable')
        self.tick(symbol='LAES', price=3.75, volume=400)
        await custom.until(lambda _: custom.rows['LAES']['price'] == 3.75)
        status, snapshot = await self.http('LAES')
        self.assertEqual(status, 200)
        self.assertEqual(snapshot['quotes']['LAES'], custom.rows['LAES'])
        bad = self.socket('INVALID%*')
        self.assertEqual((await bad.next())['code'], 1008)
        self.assertEqual((await self.http('INVALID%*'))[0], 422)

    async def test_unserviceable_slow_socket_leaves_and_resyncs(self):
        with patch('backend.watchlist_socket.SEND_TIMEOUT', .05):
            slow = self.socket('AMD', True)
            await asyncio.wait_for(slow.blocked.wait(), 2)
            self.tick()
            self.assertEqual((await slow.next())['code'], 1013)
            await slow.task
        self.assertEqual(self.service.viewers, set())
        recovered = self.socket('AMD')
        self.assertEqual((await recovered.next())['quotes']['AMD']['volume'], 10)

    async def test_quiet_age_disconnect_close_correction_holiday_and_rollover(self):
        ws = self.socket('AMD')
        self.tick()
        await ws.until(lambda _: ws.rows['AMD']['freshness'] == 'current')
        self.now += BAR + timedelta(seconds=1)
        await ws.until(lambda _: ws.rows['AMD']['freshness'] == 'delayed')
        self.service.set_connected(False)
        await ws.until(lambda _: ws.rows['AMD']['freshness'] == 'disconnected')
        # Friday after Thanksgiving closes at 18:00 UTC. A tick is never the official close.
        self.assertEqual(self.current.closed.hour, 18)
        self.now = self.current.closed
        await ws.until(lambda _: ws.rows['AMD']['freshness'] == 'delayed')
        close = dict(date=self.current.label, open=98, close=101, volume=42)
        self.service.download = lambda symbols, interval: {'AMD': [close]} if interval == '1d' else {}
        with self.service.lock:
            self.service.retry_at.clear()
        await ws.until(lambda _: ws.rows['AMD']['source'] == 'daily-close')
        self.assertEqual(ws.rows['AMD']['freshness'], 'current')
        stamp = ws.rows['AMD']['asOf']
        close['close'] = 102
        with self.service.lock:
            self.service.retry_at.clear()
        await ws.until(lambda _: ws.rows['AMD']['price'] == 102)
        self.assertEqual(ws.rows['AMD']['asOf'], stamp)
        self.now += timedelta(days=1)
        self.assertEqual((await self.http('AMD'))[1]['quotes']['AMD']['freshness'], 'current')
        self.now = datetime(2026, 11, 30, 14, 30, tzinfo=UTC)
        await ws.until(lambda _: ws.rows['AMD']['freshness'] == 'prior-close')
        self.assertEqual(ws.rows['AMD']['price'], 102)

    async def test_completed_price_precedes_blocked_daily_references(self):
        gate = Event()
        self.addCleanup(gate.set)
        end = self.current.opened + 6 * BAR
        def download(symbols, interval):
            if interval == '5m':
                return {'AMD': [dict(timestamp=(end-BAR).isoformat(), open=99, close=110, volume=500)]}
            gate.wait(3)
            return {'AMD': [dict(date=self.current.label, open=100), dict(date=self.sessions[-2].label, close=125)]}
        self.service.download = download
        ws = self.socket('AMD')
        await ws.until(lambda _: ws.rows['AMD']['price'] == 110)
        row = ws.rows['AMD']
        self.assertEqual((row['asOf'], row['freshness']), ('2026-11-27T15:00:00Z', 'current'))
        self.assertIsNone(row['previousChange'])
        self.assertIsNone(row['volume'])
        gate.set()
        await ws.until(lambda _: ws.rows['AMD']['previousClose'] == 125)
        self.assertAlmostEqual(ws.rows['AMD']['previousChange'], -12)
        self.assertAlmostEqual(ws.rows['AMD']['openChange'], 10)

    async def test_legacy_unknown_zero_and_future_cache_yield_to_valid_bar(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'watch.json'
            stamp = self.sessions[-2].closed.isoformat()
            rows = {'AMD': dict(session=self.sessions[-2].label, price=10, asOf=stamp, volume=0, rvol=0)}
            path.write_text(json.dumps(dict(quotes=rows, refreshedAt=stamp)))
            original = path.read_bytes()
            saved = WatchlistQuotes(path, clock=lambda: self.now, enabled=False)
            row = saved.get(['AMD'])['quotes']['AMD']
            self.assertEqual(row['freshness'], 'prior-close')
            self.assertIsNone(row['volume'])
            self.assertIsNone(row['rvolAsOf'])
            self.assertEqual(path.read_bytes(), original)
        self.service.quotes['AMD'] = dict(asOf=(self.now+BAR).isoformat(), price=900, session=self.current.label)
        self.assertNotIn('AMD', self.service.get(['AMD'])['quotes'])
        self.tick(price=11)
        self.assertEqual(self.service.get(['AMD'])['quotes']['AMD']['price'], 11)
        self.service.ticks.clear()
        worker = self.service.worker
        if worker:
            await asyncio.to_thread(worker.join, 2)
        self.service.download = lambda _, interval: {'AMD': [dict(timestamp=(self.now-BAR).isoformat(), close=10)]} if interval == '5m' else {}
        self.service.retry_at.clear()
        ws = self.socket('AMD')
        await ws.until(lambda _: ws.rows['AMD']['price'] == 10)

    async def test_open_session_rejects_unconfirmed_close_and_retains_true_zero_counter(self):
        self.service.quotes['AMD'] = dict(session=self.current.label, source='daily-close', price=999,
                                           asOf=self.now.isoformat())
        ws = self.socket('AMD')
        self.assertEqual((await ws.next())['quotes']['AMD']['freshness'], 'unknown')
        self.tick(volume=0)
        await ws.until(lambda _: ws.rows['AMD']['source'] == 'tick')
        self.assertEqual((ws.rows['AMD']['price'], ws.rows['AMD']['volume']), (100, 0))
        self.assertEqual(ws.rows['AMD']['volumeAsOf'], ws.rows['AMD']['asOf'])
        self.now -= BAR
        self.assertNotIn('AMD', (await self.http('AMD'))[1]['quotes'])

    async def test_releasing_one_viewer_preserves_shared_upstream_lease(self):
        stream = WatchlistStream(self.service.accept_tick, client_factory=lambda **_: None)
        # Inspect lease ownership without opening a transport.
        stream.task = asyncio.current_task()
        a, b = object(), object()
        stream.request(['AMD','AAPL'], 15, a)
        stream.request(['AMD'], 15, b)
        await asyncio.sleep(0)
        self.assertEqual(stream._wanted(), {'AMD', 'AAPL'})
        stream.release(a)
        await asyncio.sleep(0)
        self.assertEqual(stream._wanted(), {'AMD'})
        stream.release(b)
        await asyncio.sleep(0)
        self.assertEqual(stream._wanted(), set())
